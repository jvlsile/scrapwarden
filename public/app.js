// Scrapwarden: frontend sin dependencias
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ic = (name) => `<svg class="i" aria-hidden="true"><use href="#i-${name}"/></svg>`;

const state = {
  status: {}, config: null, view: 'dashboard',
  consoleLines: [], plugins: [], updates: {}, progress: null,
  history: { players: [], fps: [], cpu: [], ram: [] },
  alertFilter: 'new', unreadAlerts: 0, me: null,
};
const can = (perm) => !perm || !!state.me?.perms.includes(perm);

// Oculta o desactiva lo que el usuario no puede usar según su rol
function applyPerms(root = document) {
  $$('[data-perm]', root).forEach(el => { el.hidden = !can(el.dataset.perm); });
  $$('[data-perm-any]', root).forEach(el => { el.hidden = !el.dataset.permAny.split(',').some(can); });
  $$('[data-perm-form]', root).forEach(el => {
    const ok = can(el.dataset.permForm);
    $$('input, select, textarea, button', el).forEach(c => { if (!c.closest('[data-perm-free]')) c.disabled = !ok || c.dataset.lockedBy === 'state'; });
    $$('.savebar', el).forEach(b => { b.hidden = !ok; });
    el.classList.toggle('is-readonly', !ok);
  });
}
const HISTORY_MAX = 60; // 5 min a 5 s por muestra

// ======================================================================
// Idiomas
// ======================================================================
const LOCALES = { es: 'es-ES', en: 'en-GB', pt: 'pt-BR', fr: 'fr-FR' };
let LANG = 'es', STR = {}, BASE = {}, WIKI = [], LANGS = [];

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};

async function fetchLang(code) {
  const r = await fetch(`i18n/${code}.json`, { cache: 'no-cache' });
  if (!r.ok) throw new Error('lang ' + code);
  return r.json();
}

// Traduce una clave. Los parámetros pueden ser { k, p } (se traducen a su vez)
function t(key, params = {}) {
  const s = STR[key] ?? BASE[key] ?? key;
  return s.replace(/\{(\w+)\}/g, (m, name) => {
    const v = params[name];
    if (v === undefined || v === null) return m;
    if (typeof v === 'object' && v.k) return t(v.k, v.p || {});
    return typeof v === 'number' ? fmtNum(v) : String(v);
  });
}
// Plural simple: clave_one / clave_other
const tn = (key, n, params = {}) => t(`${key}_${n === 1 ? 'one' : 'other'}`, { n, ...params });

function applyI18n(root = document) {
  $$('[data-i18n]', root).forEach(el => { el.textContent = t(el.dataset.i18n); });
  $$('[data-i18n-html]', root).forEach(el => { el.innerHTML = t(el.dataset.i18nHtml); });
  $$('[data-i18n-ph]', root).forEach(el => { el.placeholder = t(el.dataset.i18nPh); });
  $$('[data-i18n-title]', root).forEach(el => { el.title = t(el.dataset.i18nTitle); });
  $$('[data-i18n-aria]', root).forEach(el => { el.setAttribute('aria-label', t(el.dataset.i18nAria)); });
  document.documentElement.lang = LANG;
}

async function setLanguage(code, { save = true } = {}) {
  if (!LANGS.some(l => l.code === code)) code = 'es';
  const j = await fetchLang(code);
  if (!Object.keys(BASE).length) BASE = code === 'es' ? j.strings : (await fetchLang('es')).strings;
  LANG = code; STR = j.strings; WIKI = j.wiki || [];
  if (save) store.set('rp_lang', code);
  $$('.langSel').forEach(s => { s.value = code; });
  applyI18n();
}

async function initLanguages() {
  try { LANGS = await (await fetch('/api/languages')).json(); } catch { LANGS = [{ code: 'es', name: 'Español' }]; }
  const opts = LANGS.map(l => `<option value="${esc(l.code)}">${esc(l.name)}</option>`).join('');
  $$('.langSel').forEach(s => { s.innerHTML = opts; });
  const nav = (navigator.language || 'es').slice(0, 2);
  const initial = store.get('rp_lang') || (LANGS.some(l => l.code === nav) ? nav : 'es');
  await setLanguage(initial, { save: false });
  $$('.langSel').forEach(s => s.onchange = async () => {
    await setLanguage(s.value);
    rerenderAll();
  });
}

// Vuelve a pintar todo lo que se genera desde JS tras cambiar de idioma
function rerenderAll() {
  if ($('#app').hidden) { showAuth(setupMode); return; }
  document.title = `${t('nav.' + state.view)} | Scrapwarden`;
  renderStatus();
  renderProgress();
  renderUpdate(state.update);
  if (state.me) { $('#meRole').textContent = t('role.' + state.me.role); applyPerms(); applyLevel(); }
  go(state.view);
}

// ======================================================================
// API y utilidades
// ======================================================================
async function api(path, opts = {}) {
  const res = await fetch('/api' + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401 && !['/login', '/setup'].includes(path)) { showAuth(false); throw new Error(t('err.session_expired')); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.code ? t('err.' + data.code, data.params || {}) : (data.error || `Error ${res.status}`));
  return data;
}

function toast(msg, error = false) {
  const el = document.createElement('div');
  el.className = 'toast' + (error ? ' toast--error' : '');
  el.innerHTML = ic(error ? 'alert' : 'check') + `<span>${esc(msg)}</span>`;
  $('#toasts').append(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 220); }, error ? 6500 : 3500);
}

async function act(fn, okMsg) {
  try { const r = await fn(); if (okMsg) toast(okMsg); return r ?? true; } catch (e) { toast(e.message, true); return null; }
}

const locale = () => LOCALES[LANG] || LANG;
function fmtNum(n) { return Number(n || 0).toLocaleString(locale()); }
function fmtDur(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
  if (d) return t('time.dh', { d, h });
  if (h) return t('time.hm', { h, m });
  if (m) return t('time.m', { m });
  return t('time.s', { s: sec });
}
const fmtSize = (b) => b >= 1e9 ? (b / 1e9).toLocaleString(locale(), { maximumFractionDigits: 2 }) + ' GB' : b >= 1e6 ? (b / 1e6).toLocaleString(locale(), { maximumFractionDigits: 1 }) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' KB';
const fmtDate = (ts) => new Date(ts).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' });
const fmtTime = (ts) => new Date(ts).toLocaleTimeString(locale());
const osName = (p) => p === 'windows' ? 'Windows' : 'Linux';
const msgText = (m) => (m && typeof m === 'object' && m.k ? t(m.k, m.p || {}) : String(m ?? ''));

// ======================================================================
// Diálogos
// ======================================================================
let dialogResolve = null;
function openDialog({ title, body, actions = [], wide = false }) {
  return new Promise((resolve) => {
    dialogResolve = resolve;
    $('.dialog').classList.toggle('dialog--wide', wide);
    $('#dialogTitle').textContent = title;
    $('#dialogBody').innerHTML = body;
    $('#dialogFoot').innerHTML = '<p class="form-error" id="dialogErr"></p>' + actions.map((a, i) =>
      `<button class="btn ${a.cls || ''}" data-dlg="${i}">${esc(a.label)}</button>`).join('');
    $$('#dialogFoot [data-dlg]').forEach(b => b.onclick = () => {
      const a = actions[+b.dataset.dlg];
      if (a.validate) { const err = a.validate(); if (err) { $('#dialogErr').textContent = err; return; } }
      closeDialog(a.value !== undefined ? a.value : (a.get ? a.get() : true));
    });
    $('#dialog').hidden = false;
    const first = $('#dialogBody input:not([type=checkbox]), #dialogBody textarea') || $('#dialogFoot .btn:last-child');
    setTimeout(() => first?.focus(), 30);
  });
}
function closeDialog(value = null) {
  $('#dialog').hidden = true;
  const r = dialogResolve; dialogResolve = null;
  r?.(value);
}
$('#dialogClose').onclick = () => closeDialog(null);
$('#dialog').addEventListener('mousedown', (e) => { if (e.target.id === 'dialog') closeDialog(null); });
document.addEventListener('keydown', (e) => {
  if ($('#dialog').hidden) return;
  if (e.key === 'Escape') closeDialog(null);
  if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') { e.preventDefault(); $('#dialogFoot .btn:last-child').click(); }
});
const cancelAct = () => ({ label: t('common.cancel'), cls: 'btn-quiet', value: null });
const confirmDialog = ({ title, body, confirm, danger = false }) => openDialog({
  title, body: `<p>${body}</p>`,
  actions: [{ ...cancelAct(), value: false }, { label: confirm || t('common.confirm'), cls: danger ? 'btn-danger' : 'btn-primary', value: true }],
});
const promptDialog = ({ title, label, placeholder = '', value = '', confirm, danger = false }) => openDialog({
  title, body: `<label class="field"><span>${esc(label)}</span><input id="dlgInput" placeholder="${esc(placeholder)}" value="${esc(value)}"></label>`,
  actions: [cancelAct(), { label: confirm || t('common.ok'), cls: danger ? 'btn-danger' : 'btn-primary', get: () => $('#dlgInput').value }],
});

// ======================================================================
// Acceso
// ======================================================================
let setupMode = false;
function showAuth(setup) {
  setupMode = setup;
  $('#app').hidden = true;
  $('#auth').hidden = false;
  $('#auth2fa').hidden = true; $('#authForm').hidden = false;
  $('#authPw2Wrap').hidden = !setup;
  $('#authPw2').required = setup;
  $('#authTitle').textContent = t(setup ? 'auth.setupTitle' : 'auth.loginTitle');
  $('#authHint').textContent = t(setup ? 'auth.setupHint' : 'auth.loginHint');
  $('#authBtn').textContent = t(setup ? 'auth.setupBtn' : 'auth.loginBtn');
  $('#authPw').autocomplete = setup ? 'new-password' : 'current-password';
  if (!setup && !$('#authUser').value) $('#authUser').value = store.get('rp_user') || '';
  setTimeout(() => ($('#authUser').value ? $('#authPw') : $('#authUser')).focus(), 30);
}
$('#authForm').onsubmit = async (e) => {
  e.preventDefault();
  $('#authErr').textContent = '';
  const pw = $('#authPw').value;
  try {
    if (setupMode) {
      if (pw.length < 8) throw new Error(t('err.password_short'));
      if (pw !== $('#authPw2').value) throw new Error(t('auth.mismatch'));
      await api('/setup', { body: { username: $('#authUser').value.trim(), password: pw } });
    } else {
      const r = await api('/login', { body: { username: $('#authUser').value.trim(), password: pw } });
      if (r.need2fa) {
        state.ticket = r.ticket;
        store.set('rp_user', $('#authUser').value.trim());
        $('#authForm').hidden = true; $('#auth2fa').hidden = false; $('#tfaErr').textContent = '';
        $('#tfaCode').value = ''; setTimeout(() => $('#tfaCode').focus(), 30);
        return;
      }
    }
    store.set('rp_user', $('#authUser').value.trim());
    $('#authPw').value = $('#authPw2').value = '';
    sfx.play();
    boot();
  } catch (err) { $('#authErr').textContent = err.message; }
};
$('#auth2fa').onsubmit = async (e) => {
  e.preventDefault();
  $('#tfaErr').textContent = '';
  try {
    await api('/login/2fa', { body: { ticket: state.ticket, code: $('#tfaCode').value.trim() } });
    state.ticket = null; $('#authPw').value = '';
    $('#auth2fa').hidden = true; $('#authForm').hidden = false;
    sfx.play();
    boot();
  } catch (err) {
    $('#tfaErr').textContent = err.message;
    if (/expir/i.test(err.message) || err.message === t('err.twofa_expired')) setTimeout(() => $('#tfaBack').click(), 1500);
  }
};
$('#tfaBack').onclick = () => { state.ticket = null; $('#auth2fa').hidden = true; $('#authForm').hidden = false; $('#authPw').value = ''; $('#authPw').focus(); };
$('#logoutBtn').onclick = async () => { await api('/logout', { body: {} }).catch(() => {}); location.reload(); };

// ======================================================================
// Navegación
// ======================================================================
const VIEWS = ['dashboard', 'wizard', 'servers', 'minigames', 'stats', 'perf', 'console', 'chat', 'map', 'players', 'watch', 'tickets', 'bans', 'vip', 'store', 'staff', 'plugins', 'perms', 'config', 'rates', 'pve', 'quests', 'skills', 'friends', 'schedule', 'wipes', 'maps', 'public', 'discord', 'backups', 'install', 'admins', 'wiki', 'settings'];
function go(view) {
  if (!VIEWS.includes(view) || (view === 'admins' && !can('users') && !can('audit'))) view = 'dashboard';
  if (state.view === 'map' && view !== 'map') mapStop();
  state.view = view;
  $$('.rail a[data-view]').forEach(a => { if (a.dataset.view === view) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  $$('[data-section]').forEach(s => s.hidden = s.dataset.section !== view);
  document.title = `${t('nav.' + view)} | Scrapwarden`;
  history.replaceState(null, '', '#' + view);
  $('#rail').classList.remove('open');
  const loaders = { minigames: loadGunGame, servers: loadServers, wizard: loadWizard, dashboard: renderMini, console: renderConsole, players: loadPlayers, watch: loadWatch, plugins: loadPlugins, config: loadConfig, schedule: loadConfig, rates: loadRates, pve: loadPve, quests: loadQuests, skills: loadSkills, friends: loadFriends, stats: loadStats, wipes: loadWipes, maps: loadMaps, perf: loadPerf, public: loadPublic, discord: loadDiscord, tickets: loadTickets, bans: loadBans, vip: loadVip, store: loadStore, staff: loadStaff, backups: loadBackups, install: loadInstall, wiki: renderWiki, settings: loadAccount, map: mapStart, admins: loadAdmins, chat: loadChat };
  loaders[view]?.();
}
$$('.rail a[data-view]').forEach(a => { a.href = '#' + a.dataset.view; a.onclick = (e) => { e.preventDefault(); go(a.dataset.view); }; });
document.addEventListener('click', (e) => { const g = e.target.closest('[data-goto]'); if (g) { e.preventDefault(); if (!$('#dialog').hidden) closeDialog(); go(g.dataset.goto); } });
$('#railToggle').onclick = () => $('#rail').classList.toggle('open');

// ======================================================================
// Buscador de mapas (RustMaps)
// ======================================================================
const mf = { s: null, tab: 'results', filters: null, page: 0, lastPage: 0, total: null, results: [], details: new Map(), monus: {}, loading: false };
const mfKey = (m) => `${m.size}_${m.seed}`;
async function loadMaps() {
  try { mf.s = await api('/rustmaps'); } catch (e) { toast(e.message, true); return; }
  renderMapsShell();
  loadCustomMaps();
}
// ---------- Mapas personalizados (.map) ----------
let cm = null;
async function loadCustomMaps() { try { cm = await api('/custommaps'); renderCustomMaps(); } catch (e) { toast(e.message, true); } }
function renderCustomMaps() {
  if (!cm) return;
  const f = $('#cmPublicForm');
  if (document.activeElement !== f.publicUrl) f.publicUrl.value = cm.publicUrl || '';
  $('#cmNow').innerHTML = cm.levelurl
    ? `<p>${t('cm.nowCustom', { name: esc(cm.current?.name || cm.levelurl) })}</p><button type="button" class="btn btn-sm" id="cmClear" data-perm="wipe">${esc(t('cm.backProcedural'))}</button>`
    : `<p>${t('cm.nowProcedural', { level: esc(cm.level), size: esc(fmtNum(cm.worldsize)), seed: esc(String(cm.seed)) })}</p>`;
  const cb = $('#cmClear');
  if (cb) cb.onclick = async () => { const r = await act(() => api('/custommaps/clear', { body: {} }), t('cm.cleared')); if (r && r !== true) { cm = r; renderCustomMaps(); } };
  $('#cmList').innerHTML = cm.list.length ? cm.list.map(m => {
    const using = cm.levelurl && m.url === cm.levelurl;
    return `<li class="${using ? 'is-using' : ''}">
      <div><b>${esc(m.name)}</b><small>${m.external ? esc(t('cm.external')) : esc(fmtSize(m.size))} · ${esc(fmtDate(m.at))}${using ? ' · <span class="tag tag--ok">' + esc(t('cm.inUse')) + '</span>' : ''}</small>
      ${m.url ? `<code class="cmap-url">${esc(m.url)}</code>` : `<small class="cmap-warn">${esc(t('cm.needPublic'))}</small>`}</div>
      <div class="cmap-actions">
        ${m.url ? `<button type="button" class="btn btn-sm btn-quiet" data-cmcopy="${esc(m.url)}">${esc(t('cm.copy'))}</button>` : ''}
        ${!using ? `<button type="button" class="btn btn-sm btn-primary" data-cmuse="${esc(m.id)}" data-perm="wipe"${m.url && !cm.remote ? '' : ' disabled'}>${esc(t('cm.use'))}</button>` : ''}
        <button type="button" class="btn btn-sm btn-quiet btn-icon" data-cmdel="${esc(m.id)}" data-perm="wipe" aria-label="${esc(t('st.delete'))}"><svg class="i"><use href="#i-trash"/></svg></button>
      </div></li>`;
  }).join('') : `<li class="small">${esc(t('cm.empty'))}</li>`;
  applyPerms();
}
$('#cmPublicForm').onsubmit = async (e) => {
  e.preventDefault();
  const r = await act(() => api('/custommaps/public', { method: 'PUT', body: { publicUrl: e.target.publicUrl.value } }), t('cm.saved'));
  if (r && r !== true) { cm = r; renderCustomMaps(); }
};
$('#cmExtForm').onsubmit = async (e) => {
  e.preventDefault();
  const r = await act(() => api('/custommaps/external', { body: { name: e.target.name.value, url: e.target.url.value } }), t('cm.added'));
  if (r && r !== true) { e.target.reset(); cm = r; renderCustomMaps(); }
};
$('#cmUpload').onchange = (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  if (!/\.map$/i.test(f.name)) return toast(t('err.custommaps_not_map'), true);
  const name = f.name.replace(/\.map$/i, '').replace(/[^\w .()-]+/g, '_').slice(0, 64);
  const xhr = new XMLHttpRequest();
  $('#cmProgress').hidden = false; $('#cmBar').style.width = '0%'; $('#cmPct').textContent = '0 %';
  xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) { const p = Math.round(ev.loaded / ev.total * 100); $('#cmBar').style.width = p + '%'; $('#cmPct').textContent = `${p} % · ${fmtSize(ev.loaded)} / ${fmtSize(ev.total)}`; } };
  xhr.onload = () => {
    $('#cmProgress').hidden = true;
    let j = null; try { j = JSON.parse(xhr.responseText); } catch {}
    if (xhr.status >= 400) return toast(j?.code ? t('err.' + j.code, j.params || {}) : t('err.custommaps_upload_failed'), true);
    cm = j; renderCustomMaps(); toast(t('cm.uploaded', { name }));
  };
  xhr.onerror = () => { $('#cmProgress').hidden = true; toast(t('err.custommaps_upload_failed'), true); };
  xhr.open('POST', '/api/custommaps/upload?name=' + encodeURIComponent(name));
  xhr.setRequestHeader('Content-Type', 'application/octet-stream');
  xhr.send(f);
};
$('#cmList').onclick = async (e) => {
  const c = e.target.closest('[data-cmcopy]'), u = e.target.closest('[data-cmuse]'), d = e.target.closest('[data-cmdel]');
  if (c) { try { await navigator.clipboard.writeText(c.dataset.cmcopy); toast(t('cm.copied')); } catch { toast(c.dataset.cmcopy); } return; }
  if (u) {
    const m = cm.list.find(x => x.id === u.dataset.cmuse);
    if (!await confirmDialog({ title: t('cm.useTitle', { name: m?.name || '' }), body: t('cm.useBody'), confirm: t('cm.use') })) return;
    const r = await act(() => api('/custommaps/apply', { body: { id: u.dataset.cmuse } }), t('cm.applied'));
    if (r && r !== true) { cm = r; renderCustomMaps(); }
    return;
  }
  if (d) {
    if (!await confirmDialog({ title: t('cm.delTitle'), body: t('cm.delBody'), confirm: t('st.delete'), danger: true })) return;
    const r = await act(() => api('/custommaps/' + encodeURIComponent(d.dataset.cmdel), { method: 'DELETE' }));
    if (r && r !== true) { cm = r; renderCustomMaps(); }
  }
};
function renderMapsShell() {
  const s = mf.s; if (!s) return;
  $('#mfKeyForm').hidden = s.hasKey;
  $('#mf').hidden = !s.hasKey;
  $('#mfKeyState').textContent = s.hasKey ? t('mf.keySet', { hint: s.keyHint }) : '';
  $('#mfFavCount').textContent = s.favorites.length || '';
  $('#mfQueueCount').textContent = s.queue.length || '';
  if (!$('#mfSort').options.length) $('#mfSort').innerHTML = s.sorts.map(o => `<option value="${esc(o)}">${esc(t('mf.sort.' + o))}</option>`).join('');
  $('#mfMonus').innerHTML = s.large.map(m => {
    const st = mf.monus[m] || '';
    return `<button type="button" class="mf-monu${st ? ' is-' + st : ''}" data-monu="${esc(m)}" aria-pressed="${st ? 'true' : 'false'}">${st === 'want' ? '✓ ' : st === 'avoid' ? '✕ ' : ''}${esc(m)}</button>`;
  }).join('');
  renderMapsGrid();
}
$('#mfMonus').onclick = (e) => {
  const b = e.target.closest('[data-monu]'); if (!b) return;
  const m = b.dataset.monu, cur = mf.monus[m] || '';
  mf.monus[m] = cur === '' ? 'want' : cur === 'want' ? 'avoid' : '';
  renderMapsShell();
};
$('#mfKeyForm').onsubmit = async (e) => {
  e.preventDefault();
  const k = e.target.apiKey.value.trim(); if (!k) return;
  const r = await act(() => api('/rustmaps/key', { method: 'PUT', body: { apiKey: k } }), t('mf.keySaved'));
  if (r && r !== true) { e.target.apiKey.value = ''; mf.s = r; renderMapsShell(); }
};
$('#mfChangeKey').onclick = () => { $('#mfKeyForm').hidden = false; $('#mfKeyForm').apiKey.focus(); };
$$('[data-mftab]').forEach(b => b.onclick = () => {
  mf.tab = b.dataset.mftab;
  $$('[data-mftab]').forEach(x => x.setAttribute('aria-selected', x === b ? 'true' : 'false'));
  renderMapsGrid();
});
$('#mfForm').onsubmit = (e) => {
  e.preventDefault();
  const f = e.target;
  mf.filters = {
    sizeMin: f.sizeMin.value, sizeMax: f.sizeMax.value, sortBy: f.sortBy.value,
    monumentsMin: f.monumentsMin.value, islandsMax: f.islandsMax.value, riversMin: f.riversMin.value,
    wanted: Object.keys(mf.monus).filter(k => mf.monus[k] === 'want'), notWanted: Object.keys(mf.monus).filter(k => mf.monus[k] === 'avoid'),
  };
  mapsSearch(0);
};
async function mapsSearch(page) {
  if (!mf.filters) return;
  mf.loading = true; mf.tab = 'results';
  $$('[data-mftab]').forEach(x => x.setAttribute('aria-selected', x.dataset.mftab === 'results' ? 'true' : 'false'));
  renderMapsGrid();
  try {
    const r = await api('/rustmaps/search', { body: { ...mf.filters, page } });
    Object.assign(mf, { page: r.page, lastPage: r.lastPage, total: r.total, results: r.items });
  } catch (e) { toast(e.message, true); mf.results = []; }
  mf.loading = false;
  renderMapsGrid();
  loadThumbs(mf.results);
}
$('#mfPrev').onclick = () => mf.page > 0 && mapsSearch(mf.page - 1);
$('#mfNext').onclick = () => mf.page < mf.lastPage && mapsSearch(mf.page + 1);

// Las búsquedas no traen imagen: se piden las fichas de dos en dos para no pasar el límite de la API
let thumbRun = 0;
async function loadThumbs(list) {
  const run = ++thumbRun;
  const todo = list.filter(m => !mf.details.has(mfKey(m)));
  const worker = async () => {
    while (todo.length && run === thumbRun) {
      const m = todo.shift();
      try { mf.details.set(mfKey(m), await api('/rustmaps/map', { body: { size: m.size, seed: m.seed } })); }
      catch { mf.details.set(mfKey(m), { state: 'error' }); }
      if (run === thumbRun) renderMapsGrid();
    }
  };
  await Promise.all([worker(), worker()]);
}
function mapCard(m) {
  const d = mf.details.get(mfKey(m)) || {};
  const s = mf.s;
  const fav = s.favorites.some(f => mfKey(f) === mfKey(m));
  const queued = s.queue.findIndex(f => mfKey(f) === mfKey(m));
  const img = d.thumb || m.thumb;
  return `<button type="button" class="mf-card" data-size="${m.size}" data-seed="${m.seed}">
    <span class="mf-thumb">${img ? `<img src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="mf-ph">${esc(d.state === 'error' ? t('mf.noImage') : t('mf.loading'))}</span>`}</span>
    <span class="mf-meta"><b>${esc(fmtNum(m.size))} m</b><span class="mono">${esc(m.seed)}</span></span>
    <span class="mf-sub">${d.total ?? m.total ?? '…'} ${esc(t('mf.monumentsShort'))}${fav ? ' · ★' : ''}${queued >= 0 ? ' · ' + esc(t('mf.queuedN', { n: queued + 1 })) : ''}</span>
  </button>`;
}
function renderMapsGrid() {
  if (!mf.s) return;
  const grid = $('#mfGrid'), info = $('#mfInfo');
  let list = [];
  $('#mfPager').hidden = true;
  if (mf.tab === 'results') {
    list = mf.results;
    if (mf.loading) info.textContent = t('mf.searching');
    else if (!mf.filters) info.textContent = t('mf.startHint');
    else if (!list.length) info.textContent = t('mf.noResults');
    else {
      info.textContent = mf.total != null ? t('mf.found', { n: fmtNum(mf.total) }) : '';
      $('#mfPager').hidden = mf.lastPage <= 0;
      $('#mfPage').textContent = t('mf.page', { p: mf.page + 1, n: mf.lastPage + 1 });
      $('#mfPrev').disabled = mf.page <= 0; $('#mfNext').disabled = mf.page >= mf.lastPage;
    }
  } else if (mf.tab === 'favorites') {
    list = mf.s.favorites;
    info.textContent = list.length ? '' : t('mf.noFavorites');
  } else {
    list = mf.s.queue;
    info.innerHTML = list.length ? t('mf.queueHint') : t('mf.noQueue');
  }
  grid.innerHTML = mf.loading && mf.tab === 'results' ? '' : list.map(mapCard).join('');
}
$('#mfGrid').onclick = (e) => { const c = e.target.closest('.mf-card'); if (c) openMap(+c.dataset.size, +c.dataset.seed); };
$('#mfTry').onclick = () => {
  const size = +$('#mfTrySize').value, seed = +$('#mfTrySeed').value;
  if (!(size >= 1000 && size <= 6000) || !(seed >= 1)) return toast(t('err.rustmaps_seed'), true);
  openMap(size, seed);
};

async function openMap(size, seed) {
  let d;
  try { d = await api('/rustmaps/map', { body: { size, seed } }); } catch (e) { return toast(e.message, true); }
  mf.details.set(`${size}_${seed}`, d);
  if (d.state === 'missing') {
    const ok = await confirmDialog({ title: t('mf.missingTitle', { size: fmtNum(size), seed: String(seed) }), body: t('mf.missingBody'), confirm: t('mf.generate') });
    if (!ok) return;
    const r = await act(() => api('/rustmaps/generate', { body: { size, seed } }));
    if (!r || r === true) return;
    if (r.state === 'ready') return openMap(size, seed);
    return waitGenerated(size, seed);
  }
  if (d.state === 'generating') return waitGenerated(size, seed);
  const s = mf.s;
  const fav = s.favorites.some(f => f.size === size && f.seed === seed);
  const queued = s.queue.some(f => f.size === size && f.seed === seed);
  const b = d.biomes || {};
  const biomes = [['s', 'Snow'], ['d', 'Desert'], ['f', 'Forest'], ['t', 'Tundra'], ['j', 'Jungle']].filter(([k]) => b[k] != null)
    .map(([k, n]) => `<span class="mf-biome mf-b-${k}" style="flex:${Math.max(0.5, +b[k])}" title="${esc(t('mf.biome.' + n))} ${Math.round(b[k])} %"></span>`).join('');
  const body = `<div class="mf-detail">
    <a class="mf-big" href="${esc(d.url)}" target="_blank" rel="noopener">${d.image ? `<img src="${esc(d.image)}" alt="${esc(t('mf.mapAlt', { size, seed }))}" referrerpolicy="no-referrer">` : ''}</a>
    <div class="mf-side">
      <dl class="mf-facts">
        <dt>${esc(t('mf.size'))}</dt><dd>${esc(fmtNum(size))} m</dd>
        <dt>${esc(t('mf.seed'))}</dt><dd class="mono">${esc(seed)}</dd>
        <dt>${esc(t('mf.monumentsCount'))}</dt><dd>${esc(d.total ?? '—')}</dd>
        ${d.islands != null ? `<dt>${esc(t('mf.islands'))}</dt><dd>${esc(d.islands)}</dd>` : ''}
        ${d.land != null ? `<dt>${esc(t('mf.land'))}</dt><dd>${esc(Math.round(d.land))} %</dd>` : ''}
      </dl>
      ${biomes ? `<div class="mf-biomes" aria-label="${esc(t('mf.biomes'))}">${biomes}</div>` : ''}
      <ul class="mf-monulist">${(d.monuments || []).map(m => `<li><span>${esc(m.type)}</span>${m.n > 1 ? `<b>×${m.n}</b>` : ''}</li>`).join('')}</ul>
      <a class="small" href="${esc(d.url)}" target="_blank" rel="noopener">${esc(t('mf.openRustmaps'))}</a>
    </div>
  </div>`;
  const pick = { size, seed, thumb: d.thumb, total: d.total };
  const r = await openDialog({ title: t('mf.mapTitle', { size: fmtNum(size), seed: String(seed) }), body, wide: true, actions: [
    { label: fav ? t('mf.unfav') : t('mf.fav'), value: 'fav' },
    { label: queued ? t('mf.unqueue') : t('mf.queue'), value: 'queue' },
    { label: t('mf.apply'), value: 'apply', cls: 'btn-primary' },
  ] });
  if (r === 'fav') { const x = await act(() => api('/rustmaps/favorite', { method: 'PUT', body: { ...pick, on: !fav } })); if (x && x !== true) { mf.s = x; renderMapsShell(); } }
  if (r === 'queue') { const x = await act(() => api('/rustmaps/queue', { method: 'PUT', body: { ...pick, on: !queued } }), queued ? null : t('mf.queued')); if (x && x !== true) { mf.s = x; renderMapsShell(); } }
  if (r === 'apply') {
    if (!await confirmDialog({ title: t('mf.applyTitle'), body: t('mf.applyBody', { size: fmtNum(size), seed: String(seed) }), confirm: t('mf.apply') })) return;
    await act(() => api('/rustmaps/apply', { body: pick }), t('mf.applied'));
  }
}
async function waitGenerated(size, seed) {
  toast(t('mf.generating'));
  const started = Date.now();
  while (Date.now() - started < 8 * 60 * 1000) {
    await new Promise(r => setTimeout(r, 8000));
    let d; try { d = await api('/rustmaps/map', { body: { size, seed } }); } catch { continue; }
    if (d.state === 'ready') { toast(t('mf.generated', { seed: String(seed) })); return openMap(size, seed); }
  }
  toast(t('mf.generateSlow'), true);
}

// ======================================================================
// Control del servidor
// ======================================================================
$$('[data-act]').forEach(b => b.onclick = async () => {
  const a = b.dataset.act;
  const rm = isRemoteMode();
  if (a === 'stop' && !await confirmDialog({ title: t('act.stopTitle'), body: t(rm ? 'act.stopBodyRemote' : 'act.stopBody'), confirm: t('act.stop'), danger: true })) return;
  if (a === 'restart' && !await confirmDialog({ title: t('act.restartTitle'), body: t(rm ? 'act.restartBodyRemote' : 'act.restartBody'), confirm: t('act.restart') })) return;
  if (a === 'kill' && !await confirmDialog({ title: t('dash.kill'), body: t('act.killBody'), confirm: t('dash.kill'), danger: true })) return;
  if (a === 'stop' || a === 'restart') toast(t(a === 'stop' ? 'act.stopping' : 'act.restarting'));
  await act(() => api('/server/' + a, { body: {} }), t('act.done.' + a));
  refreshStatus();
});
$('#saveBtn').onclick = () => act(() => api('/server/save', { body: {} }), t('dash.saved'));
$('#quickSayForm').onsubmit = async (e) => {
  e.preventDefault();
  const m = $('#quickSay').value.trim(); if (!m) return;
  if (await act(() => api('/say', { body: { message: m } }), t('dash.sent'))) $('#quickSay').value = '';
};
$('#warnRestartBtn').onclick = async () => {
  const m = +$('#warnMins').value;
  if (!await confirmDialog({ title: t('dash.warned'), body: t('dash.warnedBody', { n: m }), confirm: t('dash.warnedConfirm') })) return;
  act(() => api('/server/restart-warned', { body: { minutes: m } }), t('dash.warnedDone', { n: m }));
};
$('#srvAddr').onclick = async () => {
  try { await navigator.clipboard.writeText($('#srvAddrText').textContent); toast(t('srv.copied')); }
  catch { toast(t('common.copyFailed'), true); }
};

// ======================================================================
// Estado y telemetría
// ======================================================================
async function refreshStatus() {
  try {
    const s = await api('/status');
    state.status = s;
    if (s.installer?.progress !== undefined) state.progress = s.installer.progress;
    sample(s);
    renderStatus();
    renderProgress();
  } catch {}
}

function sample(s) {
  const h = state.history, i = s.info, r = s.resources;
  const push = (k, v) => { h[k].push(v); if (h[k].length > HISTORY_MAX) h[k].shift(); };
  if (s.status === 'stopped') { for (const k in h) h[k] = []; return; }
  push('players', i ? i.Players : null);
  if (state.view === 'chat' && s.rcon) api('/players').then(l => { state.chatOnline = l; updateTargets(); }).catch(() => {});
  push('fps', i ? i.Framerate : null);
  push('cpu', r ? r.cpu : null);
  push('ram', r ? r.ramMB / 1024 : (i ? i.Memory / 1024 : null));
}

function spark(svg, values) {
  const pts = values.map((v, i) => [i, v]).filter(p => p[1] !== null && !Number.isNaN(p[1]));
  if (pts.length < 2) { svg.innerHTML = ''; return; }
  const W = 300, H = 46, pad = 4;
  const max = Math.max(...pts.map(p => p[1])), min = Math.min(...pts.map(p => p[1]));
  const span = max - min || Math.max(1, max * .1);
  const win = Math.max(12, values.length);
  const x = (i) => (i / (win - 1)) * W;
  const y = (v) => H - pad - ((v - min) / span) * (H - pad * 2);
  const offset = win - values.length;
  const line = pts.map((p, k) => `${k ? 'L' : 'M'}${x(p[0] + offset).toFixed(1)},${y(p[1]).toFixed(1)}`).join(' ');
  const area = `${line} L${x(pts[pts.length - 1][0] + offset).toFixed(1)},${H} L${x(pts[0][0] + offset).toFixed(1)},${H} Z`;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = `<path class="area" d="${area}"/><path class="line" d="${line}"/>`;
}

const FW_LABEL = { none: 'Vanilla', oxide: 'Oxide', carbon: 'Carbon' };

function renderStatus() {
  const s = state.status, i = s.info, cfg = state.config?.server;
  if (!s.status) return;
  $('#lamp').dataset.state = s.status;
  $('#srvState').textContent = t('status.' + s.status);
  $('#srvUptime').textContent = s.startedAt ? t('srv.uptime', { d: fmtDur((Date.now() - s.startedAt) / 1000) }) : (s.installed === false ? t('srv.notInstalled') : '');
  $('#srvName').textContent = i?.Hostname || cfg?.hostname || t('srv.defaultName');
  $('#srvAddrText').textContent = `client.connect ${s.mode === 'remote' && s.remoteHost ? s.remoteHost : (location.hostname || 'localhost')}:${cfg?.port || 28015}`;
  $('#srvMap').textContent = cfg ? (['Procedural Map', 'Barren'].includes(cfg.level) ? `${cfg.level} ${cfg.worldsize}` : cfg.level) : '';
  $('#srvFw').textContent = s.mode === 'remote' ? t('srv.remoteOn', { fw: FW_LABEL[s.framework] || '', host: s.remoteHost || '' }) : s.platform ? t('srv.fwOn', { fw: FW_LABEL[s.framework] || '', os: osName(s.platform) }) + (s.attached ? ' · ' + t('srv.external') : '') : '';
  const mc = $('#srvMode');
  if (s.pve !== undefined) {
    mc.hidden = false; mc.dataset.mode = s.pve ? 'pve' : 'pvp';
    mc.textContent = (s.pve ? 'PvE' : 'PvP') + (s.gatherRate && s.gatherRate !== 1 ? ` · ${fmtX(s.gatherRate)}` : '');
    mc.title = t('rt.chipTitle');
  }
  if (s.tickets) setTicketBadge(s.tickets);
  if (s.vipActive !== undefined) $('#navVip').textContent = s.vipActive || '';
  const wc = $('#srvWipe');
  wc.hidden = !s.nextWipe;
  if (s.nextWipe) { wc.textContent = t('wp.chip', { d: fmtDur((s.nextWipe - Date.now()) / 1000) }); wc.title = new Date(s.nextWipe).toLocaleString(locale()); }

  const running = s.status !== 'stopped';
  $('[data-act=start]').disabled = running || !s.installed || !!s.installer?.busy;
  $('[data-act=stop]').disabled = !running;
  $('[data-act=restart]').disabled = !running;
  $$('#saveBtn, #warnRestartBtn, #quickSayForm button').forEach(b => b.disabled = !s.rcon || (b.closest('#quickSayForm') ? !can('players.kick') : !can('server.control')));
  $('.op--danger').disabled = !running;
  applyMode();
  $('#wipeBtn').disabled = running;
  $('#wipeBtn').title = running ? t('bk.stopFirst') : '';
  $('#navPlayers').textContent = i ? i.Players : '';

  const h = state.history;
  $('#mPlayers').innerHTML = i ? `${fmtNum(i.Players)}<small>/ ${fmtNum(i.MaxPlayers)}</small>` : '—';
  $('#mPlayersSub').textContent = i ? (i.Queued || i.Joining ? t('dash.queue', { q: i.Queued, j: i.Joining }) : t('dash.noQueue')) : (running ? t('dash.waitRcon') : '');
  $('#mFps').textContent = i ? i.Framerate : '—';
  $('#mFpsSub').textContent = i ? t('dash.entities', { n: i.EntityCount }) : '';
  $('#mFpsSub').classList.toggle('warn', !!i && i.Framerate < 20);
  $('[data-metric=fps]').dataset.tone = i && i.Framerate < 20 ? 'warn' : '';
  $('#mCpu').innerHTML = s.resources ? `${s.resources.cpu}<small>%</small>` : '—';
  $('#mCpuSub').textContent = s.resources ? t('dash.cpuSub') : '';
  const ramGB = s.resources ? s.resources.ramMB / 1024 : i ? i.Memory / 1024 : null;
  $('#mRam').innerHTML = ramGB !== null ? `${ramGB.toLocaleString(locale(), { maximumFractionDigits: 1, minimumFractionDigits: 1 })}<small>GB</small>` : '—';
  $('#mRamSub').textContent = s.resources ? t('dash.ramSub') : i ? t('dash.ramUnity') : '';
  for (const k of ['players', 'fps', 'cpu', 'ram']) spark($(`[data-metric=${k}] .spark`), h[k]);

  const rows = i ? [
    [t('info.map'), i.Map], [t('info.gameTime'), i.GameTime], [t('info.uptime'), fmtDur(i.Uptime)],
    [t('info.net'), t('info.netVal', { i: Math.round(i.NetworkIn / 1024), o: Math.round(i.NetworkOut / 1024) })],
    [t('info.lastSave'), i.SaveCreatedTime ? fmtDate(i.SaveCreatedTime) : '—'],
  ] : [[t('info.installed'), t(s.installed ? 'common.yes' : 'common.no')], ['RCON', t(s.rcon ? 'info.connected' : 'info.disconnected')]];
  rows.push([t('info.framework'), FW_LABEL[s.framework] || '—']);
  rows.push([t('info.nextRestart'), s.nextRestart ? fmtDate(s.nextRestart) : t('info.none')]);
  $('#infoList').innerHTML = rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd title="${esc(v)}">${esc(v)}</dd>`).join('');

  if (state.view === 'install') renderInstallState();
}

// ======================================================================
// Progreso de instalación
// ======================================================================
const progSamples = [];
function onProgress(p) {
  if (p && (!state.progress || state.progress.task !== p.task)) progSamples.length = 0;
  state.progress = p;
  if (p) { progSamples.push({ t: Date.now(), v: p.overall }); if (progSamples.length > 40) progSamples.shift(); }
  renderProgress();
}
function eta() {
  if (progSamples.length < 5) return null;
  const a = progSamples[0], b = progSamples[progSamples.length - 1];
  const rate = (b.v - a.v) / ((b.t - a.t) / 1000); // % por segundo
  if (rate <= 0.001) return null;
  return (100 - b.v) / rate;
}
function renderProgress() {
  const p = state.progress;
  const busy = !!p;
  $('#srvProgress').hidden = !busy;
  $('#navInstall').textContent = busy ? `${Math.floor(p.overall)} %` : '';
  $('#progressCard').hidden = !busy;
  if (!busy) return;
  const pct = Math.floor(p.overall);
  $('#srvProgressFill').style.width = p.overall + '%';
  $('#srvProgressText').textContent = t('prog.short', { task: { k: 'task.' + p.task }, pct });
  $('#progTask').textContent = t('task.' + p.task);
  $('#progPhase').textContent = t('phase.' + p.phase) + (p.phase !== 'starting' ? ` · ${Math.floor(p.pct)} %` : '');
  $('#progPct').textContent = `${pct} %`;
  $('#progFill').style.width = p.overall + '%';
  $('#progBar').setAttribute('aria-valuenow', pct);
  $('#progBar').classList.toggle('is-indeterminate', p.phase === 'starting');
  $('#progDetail').textContent = p.total ? t('prog.bytes', { done: fmtSize(p.done), total: fmtSize(p.total) }) : '';
  const e = eta();
  $('#progEta').textContent = e ? t('prog.eta', { d: fmtDur(e) }) : '';
}

// ======================================================================
// Consola
// ======================================================================
function lineHtml(e) {
  const text = e.k ? t(e.k, e.p || {}) : e.line;
  let cls = 'src-' + e.source;
  if (e.source === 'server') {
    if (/exception|error|failed/i.test(text)) cls += ' is-error';
    else if (/warn/i.test(text)) cls += ' is-warn';
  }
  return `<div class="ln ${cls}"><span class="t">${fmtTime(e.t)}</span><span>${esc(text)}</span></div>`;
}
function consoleVisible(e) {
  if (e.source === 'server' && !$('#fServer').checked) return false;
  if (e.source === 'chat' && !$('#fChat').checked) return false;
  if (['panel', 'installer', 'watch'].includes(e.source) && !$('#fPanel').checked) return false;
  const f = $('#consoleFilter').value.toLowerCase();
  return !f || (e.k ? t(e.k, e.p || {}) : e.line).toLowerCase().includes(f);
}
function renderConsole() {
  const el = $('#console');
  const lines = state.consoleLines.filter(consoleVisible).slice(-800);
  el.innerHTML = lines.length ? lines.map(lineHtml).join('') : `<div class="ln src-panel">${esc(t('con.empty'))}</div>`;
  if ($('#fAuto').checked) el.scrollTop = el.scrollHeight;
}
function renderMini() {
  wzPromo();
  const el = $('#miniConsole');
  const lines = state.consoleLines.filter(e => e.source !== 'installer').slice(-40);
  el.innerHTML = lines.length ? lines.map(lineHtml).join('') : `<div class="ln src-panel">${esc(t('con.emptyShort'))}</div>`;
  el.scrollTop = el.scrollHeight;
}
function pushConsole(e) {
  state.consoleLines.push(e);
  if (state.consoleLines.length > 2000) state.consoleLines.shift();
  if (state.view === 'console' && consoleVisible(e)) {
    const el = $('#console');
    if (el.querySelector('.src-panel:only-child')) el.innerHTML = '';
    el.insertAdjacentHTML('beforeend', lineHtml(e));
    if ($('#fAuto').checked) el.scrollTop = el.scrollHeight;
  }
  if (state.view === 'dashboard' && e.source !== 'installer') renderMini();
}
['#fServer', '#fChat', '#fPanel'].forEach(s => $(s).onchange = renderConsole);
$('#consoleFilter').oninput = renderConsole;

const cmdHistory = []; let hIdx = -1;
$('#rconForm').onsubmit = async (e) => {
  e.preventDefault();
  const cmd = $('#rconInput').value.trim(); if (!cmd) return;
  cmdHistory.unshift(cmd); hIdx = -1;
  $('#rconInput').value = '';
  await act(() => api('/rcon', { body: { command: cmd } }));
};
$('#rconInput').onkeydown = (e) => {
  if (e.key === 'ArrowUp' && cmdHistory[hIdx + 1] !== undefined) { hIdx++; e.target.value = cmdHistory[hIdx]; e.preventDefault(); }
  if (e.key === 'ArrowDown') { hIdx = Math.max(-1, hIdx - 1); e.target.value = cmdHistory[hIdx] || ''; e.preventDefault(); }
};

// ======================================================================
// Jugadores
// ======================================================================
const emptyRow = (cols, title, text) => `<tr class="empty"><td colspan="${cols}"><b>${esc(title)}</b>${esc(text || '')}</td></tr>`;

async function loadPlayers() {
  const tb = $('#playersTbl tbody');
  try {
    const list = await api('/players');
    await loadModSummary();
    $('#playersCount').textContent = list.length || '';
    tb.innerHTML = list.length ? list.map(p => `
      <tr>
        <td class="who"><b>${esc(p.DisplayName)}</b>${modBadges(p.SteamID)}</td>
        <td><code>${esc(p.SteamID)}</code></td>
        <td class="num">${p.Ping} ms</td>
        <td class="num">${fmtDur(p.ConnectedSeconds)}</td>
        <td class="num">${Math.round(p.Health || 0)}</td>
        <td>
          <button class="btn btn-sm btn-quiet btn-icon" data-locate="${esc(p.SteamID)}" title="${esc(t('map.locate'))}" aria-label="${esc(t('map.locate'))}">${ic('locate')}</button>
          ${can('watch.review') ? `<button class="btn btn-sm btn-quiet" data-hist="${esc(p.SteamID)}">${ic('note')}${esc(t('mod.file'))}</button>` : ''}
          ${can('inventory.view') ? `<button class="btn btn-sm btn-quiet" data-inv="${esc(p.SteamID)}" data-name="${esc(p.DisplayName)}">${ic('backpack')}${esc(t('inv.button'))}</button>` : ''}
          ${can('players.kick') ? `<button class="btn btn-sm" data-quick="kick" data-id="${esc(p.SteamID)}" data-name="${esc(p.DisplayName)}">${esc(t('pl.kick'))}</button>` : ''}
          ${can('players.ban') ? `<button class="btn btn-sm btn-danger-outline" data-quick="ban" data-id="${esc(p.SteamID)}" data-name="${esc(p.DisplayName)}">${esc(t('pl.ban'))}</button>` : ''}
          ${can('players.admin') || can('players.give') ? `<button class="btn btn-sm btn-quiet" data-fill="${esc(p.SteamID)}" data-name="${esc(p.DisplayName)}">${esc(t('pl.manageBtn'))}</button>` : ''}
        </td>
      </tr>`).join('')
      : emptyRow(6, t('pl.empty'), '');
  } catch (e) {
    $('#playersCount').textContent = '';
    tb.innerHTML = emptyRow(6, t('pl.listError'), e.message);
  }
  loadBans();
  loadTeams();
}
async function loadBans() {
  const tb = $('#bansTbl tbody');
  try {
    const list = await api('/bans');
    $('#bansCount').textContent = list.length || '';
    tb.innerHTML = list.length ? list.map(b => b.raw ? `<tr><td colspan="3"><code>${esc(b.raw)}</code></td></tr>` : `
      <tr><td class="who"><b>${esc(b.name || t('pl.noName'))}</b><span class="sub">${esc(b.steamid)}</span></td>
      <td class="text-2">${esc(b.reason)}</td>
      <td>${can('players.ban') ? `<button class="btn btn-sm" data-quick="unban" data-id="${esc(b.steamid)}" data-name="${esc(b.name)}">${esc(t('pl.unban'))}</button>` : ''}</td></tr>`).join('')
      : emptyRow(3, t('pl.noBans'), '');
  } catch (e) { $('#bansCount').textContent = ''; tb.innerHTML = emptyRow(3, t('common.unavailable'), e.message); }
}
$('#refreshPlayers').onclick = loadPlayers;
$('#refreshBans').onclick = loadBans;

async function playerAction(action, steamid, extra = {}) {
  const who = extra.name || steamid;
  const r = await act(() => api('/players/action', { body: { action, steamid, ...extra } }), t('pl.done.' + action, { who }));
  if (r && state.view === 'players') loadPlayers();
}
document.addEventListener('click', async (e) => {
  const fill = e.target.closest('[data-fill]');
  if (fill) { $('#paId').value = fill.dataset.fill; $('#paName').value = fill.dataset.name; $('#paReason').focus(); return; }
  const q = e.target.closest('[data-quick]');
  if (!q) return;
  const a = q.dataset.quick, name = q.dataset.name || q.dataset.id;
  if (a === 'unban') {
    if (await confirmDialog({ title: t('pl.unban'), body: esc(t('pl.unbanBody', { who: name })), confirm: t('pl.unban') })) playerAction(a, q.dataset.id, { name });
    return;
  }
  const reason = await promptDialog({
    title: t(a === 'ban' ? 'pl.banTitle' : 'pl.kickTitle', { who: name }),
    label: t('pl.reasonLabel'), placeholder: t(a === 'ban' ? 'pl.banPh' : 'pl.kickPh'),
    confirm: t(a === 'ban' ? 'pl.ban' : 'pl.kick'), danger: a === 'ban',
  });
  if (reason === null) return;
  playerAction(a, q.dataset.id, { reason, name: q.dataset.name || '' });
});
$$('[data-pa]').forEach(b => b.onclick = async () => {
  const a = b.dataset.pa, id = $('#paId').value.trim();
  if (!/^\d{17}$/.test(id)) { toast(t('err.bad_steamid'), true); $('#paId').focus(); return; }
  if (a === 'ban' && !await confirmDialog({ title: t('pl.banTitle', { who: $('#paName').value || id }), body: esc(t('pl.banBody')), confirm: t('pl.ban'), danger: true })) return;
  if (a === 'owner' && !await confirmDialog({ title: t('pl.owner'), body: esc(t('pl.ownerBody')), confirm: t('pl.owner') })) return;
  playerAction(a, id, { name: $('#paName').value, reason: $('#paReason').value, item: $('#paItem').value.trim(), amount: $('#paAmount').value });
});

// ======================================================================
// Plugins
// ======================================================================
function setPluginTab(tab) {
  $$('#pluginTabs .tab').forEach(x => x.setAttribute('aria-selected', String(x.dataset.ptab === tab)));
  $$('[data-ptab-panel]').forEach(p => p.hidden = p.dataset.ptabPanel !== tab);
  if (tab === 'browse' && !$('#umodResults').children.length) searchUmod(1);
}
$$('#pluginTabs .tab').forEach(x => x.onclick = () => setPluginTab(x.dataset.ptab));

// ---------- Analizador de plugins ----------
const PSC_ORDER = ['high', 'medium', 'low', 'ok'];
$('#pscRun').onclick = async (e) => {
  const btn = e.currentTarget; btn.disabled = true;
  $('#pscList').innerHTML = `<p class="muted">${esc(t('psc.running'))}</p>`;
  let r; try { r = await api('/plugins/scan', { body: {} }); } catch (err) { toast(err.message, true); $('#pscList').innerHTML = ''; btn.disabled = false; return; }
  btn.disabled = false;
  const c = r.counts || {};
  $('#pscSummary').textContent = t('psc.summary', { n: r.plugins.length, h: c.high || 0, m: c.medium || 0 });
  $('#pscSummary').className = 'tag' + (c.high ? ' tag--err' : c.medium ? ' tag--busy' : ' tag--ok');
  if (!r.plugins.length) { $('#pscList').innerHTML = `<p class="muted">${esc(t('psc.none'))}</p>`; return; }
  $('#pscList').innerHTML = r.plugins.map(p => {
    const head = `<div class="psc-head"><span class="psc-risk psc-${p.risk}">${esc(t('psc.r.' + p.risk))}</span><b>${esc(p.name)}</b><small>${esc([p.version, p.author].filter(Boolean).join(' · '))}${p.enabled ? '' : ' · ' + esc(t('psc.disabled'))}${p.trusted ? ' · ' + esc(t('psc.trusted')) : ''}</small></div>`;
    if (!p.findings.length) return `<div class="psc-item">${head}</div>`;
    const rows = p.findings.map(f => `<li class="psc-f psc-${f.sev}"><b>${esc(t('psc.c.' + f.code))}</b>${f.line ? ` <small>${esc(t('psc.line', { n: f.line }))}</small>` : ''}<div class="field-hint">${esc(t('psc.d.' + f.code))}</div>${f.snippet ? `<code>${esc(f.snippet)}</code>` : ''}</li>`).join('');
    return `<details class="psc-item"${p.risk === 'high' ? ' open' : ''}><summary>${head}</summary><ul class="psc-findings">${rows}</ul>${p.risk === 'high' ? `<p class="psc-advice">${esc(t('psc.advice'))}</p>` : ''}</details>`;
  }).join('');
};


async function loadPlugins() {
  const noFw = !['oxide', 'carbon'].includes(state.status.framework);
  $('#pluginsNoFw').hidden = !noFw;
  const tb = $('#pluginsTbl tbody');
  if (noFw) { tb.innerHTML = emptyRow(5, t('plg.noFwTitle'), t('plg.noFwText')); return; }
  try {
    state.plugins = await api('/plugins');
    const active = state.plugins.filter(p => p.enabled).length;
    $('#pluginCount').textContent = state.plugins.length ? `${active}/${state.plugins.length}` : '';
    tb.innerHTML = state.plugins.length ? state.plugins.map(p => {
      const u = state.updates[p.name];
      const n = esc(p.name);
      return `<tr>
        <td><b>${esc(p.title || p.name)}</b><span class="sub">${esc(p.description || p.name + '.cs')}</span></td>
        <td>${esc(p.version || '?')}${u?.update ? `<span class="ver-up">${esc(t('plg.available', { v: u.latest }))}</span>` : ''}</td>
        <td class="text-2">${esc(p.author || '')}</td>
        <td><span class="state ${p.enabled ? 'state--on' : ''}">${esc(t(p.enabled ? 'plg.active' : 'plg.disabled'))}</span></td>
        <td>${!can('plugins') ? '' : `
          ${u?.update ? `<button class="btn btn-sm btn-primary" data-pl="update" data-n="${n}">${esc(t('plg.update'))}</button>` : ''}
          ${p.hasConfig ? `<button class="btn btn-sm btn-quiet" data-pl="config" data-n="${n}">${esc(t('plg.configure'))}</button>` : ''}
          ${p.enabled ? `<button class="btn btn-sm btn-quiet" data-pl="reload" data-n="${n}">${esc(t('plg.reload'))}</button>` : ''}
          <button class="btn btn-sm" data-pl="${p.enabled ? 'disable' : 'enable'}" data-n="${n}">${esc(t(p.enabled ? 'plg.disable' : 'plg.enable'))}</button>
          <button class="btn btn-sm btn-quiet btn-icon" data-pl="delete" data-n="${n}" aria-label="${esc(t('common.delete'))} ${n}" title="${esc(t('common.delete'))}">${ic('trash')}</button>`}
        </td></tr>`;
    }).join('') : emptyRow(5, t('plg.emptyTitle'), t('plg.emptyText'));
    const nu = Object.values(state.updates).filter(u => u.update).length;
    $('#navUpdates').textContent = nu || '';
    $('#navUpdates').classList.toggle('nav-count--alert', nu > 0);
  } catch (e) { tb.innerHTML = emptyRow(5, t('common.loadError'), e.message); }
}

document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-pl]'); if (!b) return;
  const n = b.dataset.n, a = b.dataset.pl;
  if (a === 'reload') return act(() => api(`/plugins/${n}/reload`, { body: {} }), t('plg.reloaded', { name: n }));
  if (a === 'enable' || a === 'disable') { await act(() => api(`/plugins/${n}/${a}`, { body: {} }), t(a === 'enable' ? 'plg.enabledMsg' : 'plg.disabledMsg', { name: n })); return loadPlugins(); }
  if (a === 'delete') {
    const r = await openDialog({
      title: t('plg.deleteTitle', { name: n }),
      body: `<p>${esc(t('plg.deleteBody'))}</p>
        <label class="switch"><input type="checkbox" id="dlgPurge"><span class="switch-ui"></span><span>${esc(t('plg.purge'))}</span></label>`,
      actions: [cancelAct(), { label: t('plg.deleteBtn'), cls: 'btn-danger', get: () => ({ purge: $('#dlgPurge').checked }) }],
    });
    if (!r) return;
    await act(() => api(`/plugins/${n}?purge=${r.purge ? 1 : 0}`, { method: 'DELETE' }), t('plg.deleted', { name: n }));
    return loadPlugins();
  }
  if (a === 'update' || a === 'install') {
    b.disabled = true; b.textContent = t('plg.installing');
    const ok = await act(() => api('/plugins/install', { body: { name: n, downloadUrl: b.dataset.url } }), t(a === 'update' ? 'plg.updated' : 'plg.installed', { name: n }));
    if (ok) {
      delete state.updates[n];
      if (a === 'install') b.outerHTML = `<span class="installed">${ic('check')}${esc(t('plg.installedTag'))}</span>`;
    } else { b.disabled = false; b.textContent = t(a === 'update' ? 'plg.update' : 'plg.install'); }
    return loadPlugins();
  }
  if (a === 'config') {
    const r = await act(() => api(`/plugins/${n}/config`)); if (!r || r === true) return;
    const text = await openDialog({
      title: t('plg.configTitle', { name: n }), wide: true,
      body: `<textarea id="cfgText" spellcheck="false">${esc(r.text)}</textarea><p class="small">${esc(t('plg.configNote', { name: n }))}</p>`,
      actions: [cancelAct(), {
        label: t('plg.configSave'), cls: 'btn-primary', get: () => $('#cfgText').value,
        validate: () => { try { JSON.parse($('#cfgText').value); } catch (err) { return t('err.bad_json', { error: err.message }); } },
      }],
    });
    if (text !== null) act(() => api(`/plugins/${n}/config`, { method: 'PUT', body: { text } }), t('plg.configSaved', { name: n }));
  }
});

$('#reloadAll').onclick = () => act(() => api('/plugins/*/reload', { body: {} }), t('plg.reloadedAll'));
$('#checkUpdates').onclick = async () => {
  const b = $('#checkUpdates'), label = b.querySelector('span');
  b.disabled = true; label.textContent = t('plg.checking');
  const r = await act(() => api('/plugins/updates'));
  b.disabled = false; label.textContent = t('plg.checkUpdates');
  if (!r || r === true) return;
  state.updates = Object.fromEntries(r.map(u => [u.name, u]));
  const n = r.filter(u => u.update).length;
  toast(n ? tn('plg.updatesFound', n) : t('plg.upToDate'));
  loadPlugins();
};

async function searchUmod(page = 1) {
  const box = $('#umodResults');
  box.innerHTML = `<li class="msg">${esc(t('plg.searching'))}</li>`;
  $('#umodPager').innerHTML = '';
  try {
    const r = await api(`/plugins/search?q=${encodeURIComponent($('#umodQ').value)}&page=${page}&sort=${$('#umodSort').value}`);
    const installed = new Set(state.plugins.map(p => p.name.toLowerCase()));
    box.innerHTML = r.results.map(p => `
      <li>
        <div>
          <h4>${esc(p.title)} <span>${esc(t('plg.byline', { v: p.version, author: p.author }))}</span></h4>
          <p>${esc(p.description)}</p>
        </div>
        <div class="side">
          ${installed.has(p.name.toLowerCase()) ? `<span class="installed">${ic('check')}${esc(t('plg.installedTag'))}</span>`
            : !can('plugins') ? '' : `<button class="btn btn-sm btn-primary" data-pl="install" data-n="${esc(p.name)}" data-url="${esc(p.downloadUrl)}">${esc(t('plg.install'))}</button>`}
          <span class="dl">${esc(t('plg.downloads', { n: typeof p.downloads === 'number' ? fmtNum(p.downloads) : p.downloads }))}</span>
          <a class="ext" href="${esc(p.url)}" target="_blank" rel="noopener">${esc(t('plg.viewUmod'))} ${ic('external')}</a>
        </div>
      </li>`).join('') || `<li class="msg">${esc(t('plg.noResults'))}</li>`;
    if (r.lastPage > 1) {
      $('#umodPager').innerHTML = `
        <button class="btn btn-sm" ${page <= 1 ? 'disabled' : ''} data-upage="${page - 1}">${esc(t('common.prev'))}</button>
        <span>${esc(t('common.page', { p: r.page, n: r.lastPage }))}</span>
        <button class="btn btn-sm" ${page >= r.lastPage ? 'disabled' : ''} data-upage="${page + 1}">${esc(t('common.next'))}</button>`;
    }
  } catch (e) { box.innerHTML = `<li class="msg">${esc(t('plg.umodError', { error: e.message }))}</li>`; }
}
$('#umodForm').onsubmit = (e) => { e.preventDefault(); searchUmod(1); };
$('#umodSort').onchange = () => searchUmod(1);
document.addEventListener('click', (e) => { const p = e.target.closest('[data-upage]'); if (p) searchUmod(+p.dataset.upage); });

async function uploadFiles(files) {
  for (const f of files) {
    if (!f.name.endsWith('.cs')) { toast(t('plg.notCs', { name: f.name }), true); continue; }
    const source = await f.text();
    await act(() => api('/plugins/upload', { body: { filename: f.name, source } }), t('plg.uploaded', { name: f.name }));
  }
  $('#pluginFile').value = '';
  await loadPlugins();
  setPluginTab('installed');
}
const drop = $('#drop');
$('#pluginFile').onchange = (e) => uploadFiles(e.target.files);
drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
drop.ondragleave = () => drop.classList.remove('over');
drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); uploadFiles(e.dataTransfer.files); };

// ======================================================================
// Permisos
// ======================================================================
$$('[data-pm]').forEach(b => b.onclick = async () => {
  const a = b.dataset.pm;
  let body;
  if (a === 'grant' || a === 'revoke') body = { action: a, type: $('#pmType').value, target: $('#pmTarget').value.trim(), perm: $('#pmPerm').value.trim() };
  else if (a === 'addgroup' || a === 'removegroup') body = { action: a, target: $('#pgName').value.trim() };
  else body = { action: a, target: $('#pgUser').value.trim(), perm: $('#pgName').value.trim() };
  const r = await act(() => api('/perms', { body }), t('perm.done.' + a));
  if (r?.output) $('#permsOut').textContent = r.output;
});
$('#psBtn').onclick = async () => {
  const r = await act(() => api('/perms', { body: { action: 'show', type: $('#psType').value, target: $('#psTarget').value.trim() } }));
  if (r) $('#permsOut').textContent = r.output || t('perm.noResults');
};

// ======================================================================
// Ajustes del servidor y programador
// ======================================================================
async function loadConfig() {
  state.config = await api('/config');
  const f = $('#cfgForm'), s = state.config.server;
  for (const el of f.elements) {
    if (!el.name || !(el.name in s)) continue;
    if (el.type === 'checkbox') el.checked = !!s[el.name]; else el.value = s[el.name];
  }
  renderSchedule();
  renderStatus();
  toggleNewEngine();
}
// Rama new-engine (motor nuevo de Rust): aviso de que Oxide, Carbon y el complemento aún no funcionan
function toggleNewEngine() { $('#branchNewEngine').hidden = $('#cfgForm').elements.branch.value !== 'new-engine'; }
$('#cfgForm').elements.branch.addEventListener('change', toggleNewEngine);
$('#randSeed').onclick = () => { $('#cfgForm').elements.seed.value = Math.floor(Math.random() * 2147483647); };
$('#cfgForm').onsubmit = async (e) => {
  e.preventDefault();
  const body = {};
  for (const el of e.target.elements) if (el.name) body[el.name] = el.type === 'checkbox' ? el.checked : el.value;
  const r = await act(() => api('/config/server', { method: 'PUT', body }), t('cfg.saved'));
  if (r && r !== true) { state.config.server = r; renderStatus(); }
};

function renderSchedule() {
  const sc = state.config.schedule, f = $('#schedForm');
  for (const k of ['restartWarningMinutes', 'keepBackups']) f.elements[k].value = sc[k];
  for (const k of ['autoBackupOnRestart', 'autoUpdateOnRestart']) f.elements[k].checked = sc[k];
  $('#restartList').innerHTML = sc.restarts.length
    ? sc.restarts.map((x, i) => `<span class="time">${esc(x)}<button type="button" data-rmrestart="${i}" aria-label="${esc(t('common.remove'))} ${esc(x)}">${ic('x')}</button></span>`).join('')
    : `<span class="none">${esc(t('sch.none'))}</span>`;
  $('#annList').innerHTML = sc.announcements.map((a, i) => `
    <div class="ann">
      <input data-ann-msg="${i}" value="${esc(a.message)}" placeholder="${esc(t('sch.annPh'))}" aria-label="${esc(t('sch.annMsg'))}">
      <label class="every"><input data-ann-int="${i}" type="number" min="1" value="${a.intervalMinutes}" aria-label="${esc(t('sch.annEvery'))}"><span>min</span></label>
      <button type="button" class="btn btn-quiet btn-icon" data-rmann="${i}" aria-label="${esc(t('common.remove'))}">${ic('trash')}</button>
    </div>`).join('') || `<p class="text-2">${esc(t('sch.noAnn'))}</p>`;
  const next = state.status.nextRestart;
  $('#schedNext').textContent = next ? t('sch.next', { d: fmtDate(next) }) : '';
}
function readAnnouncements() {
  return state.config.schedule.announcements.map((_, i) => ({ message: $(`[data-ann-msg="${i}"]`).value, intervalMinutes: +$(`[data-ann-int="${i}"]`).value }));
}
$('#addRestart').onclick = () => {
  const v = $('#newRestart').value; if (!v) { $('#newRestart').focus(); return; }
  const sc = state.config.schedule;
  if (!sc.restarts.includes(v)) sc.restarts.push(v);
  sc.restarts.sort(); renderSchedule();
};
$('#addAnn').onclick = () => { state.config.schedule.announcements = readAnnouncements(); state.config.schedule.announcements.push({ message: '', intervalMinutes: 30 }); renderSchedule(); $(`[data-ann-msg="${state.config.schedule.announcements.length - 1}"]`).focus(); };
document.addEventListener('click', (e) => {
  const r = e.target.closest('[data-rmrestart]');
  if (r) { state.config.schedule.restarts.splice(+r.dataset.rmrestart, 1); renderSchedule(); }
  const a = e.target.closest('[data-rmann]');
  if (a) { state.config.schedule.announcements = readAnnouncements(); state.config.schedule.announcements.splice(+a.dataset.rmann, 1); renderSchedule(); }
});
$('#schedForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const body = {
    restarts: state.config.schedule.restarts, announcements: readAnnouncements(),
    restartWarningMinutes: f.restartWarningMinutes.value, keepBackups: f.keepBackups.value,
    autoBackupOnRestart: f.autoBackupOnRestart.checked, autoUpdateOnRestart: f.autoUpdateOnRestart.checked,
  };
  const r = await act(() => api('/config/schedule', { method: 'PUT', body }), t('sch.saved'));
  if (r && r !== true) { state.config.schedule = r; await refreshStatus(); renderSchedule(); }
};

// ======================================================================
// Copias y wipe
// ======================================================================
async function loadBackups() {
  const tb = $('#backupsTbl tbody');
  try {
    const list = await api('/backups');
    $('#backupsCount').textContent = list.length || '';
    tb.innerHTML = list.length ? list.map(b => {
      const kind = /pre-bpwipe/.test(b.name) ? 'bk.kFull' : /pre-wipe/.test(b.name) ? 'bk.kWipe' : /_auto/.test(b.name) ? 'bk.kAuto' : 'bk.kManual';
      const n = esc(b.name), en = encodeURIComponent(b.name);
      return `<tr><td><b>${esc(t(kind))}</b><span class="sub">${n}</span></td><td class="num">${fmtSize(b.size)}</td><td class="text-2 nowrap">${fmtDate(b.created)}</td>
      <td>${!can('backups') ? '' : `<a class="btn btn-sm btn-quiet btn-icon" href="/api/backups/${en}/download" title="${esc(t('common.download'))}" aria-label="${esc(t('common.download'))}">${ic('download')}</a>`}
      ${can('backups') ? `<button class="btn btn-sm" data-bk="restore" data-n="${n}">${esc(t('bk.restore'))}</button>
      <button class="btn btn-sm btn-quiet btn-icon" data-bk="delete" data-n="${n}" title="${esc(t('common.delete'))}" aria-label="${esc(t('common.delete'))}">${ic('trash')}</button>` : ''}</td></tr>`;
    }).join('') : emptyRow(4, t('bk.emptyTitle'), t('bk.emptyText'));
  } catch (e) { tb.innerHTML = emptyRow(4, t('common.loadError'), e.message); }
}
$('#mkBackup').onclick = async () => {
  const b = $('#mkBackup'); b.disabled = true;
  await act(() => api('/backups', { body: {} }), t('bk.created'));
  b.disabled = false; loadBackups();
};
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-bk]'); if (!b) return;
  const n = b.dataset.n;
  if (b.dataset.bk === 'delete' && await confirmDialog({ title: t('bk.deleteTitle'), body: t('bk.deleteBody', { name: `<code>${esc(n)}</code>` }), confirm: t('bk.deleteTitle'), danger: true })) {
    await act(() => api(`/backups/${encodeURIComponent(n)}`, { method: 'DELETE' }), t('bk.deleted')); loadBackups();
  }
  if (b.dataset.bk === 'restore' && await confirmDialog({ title: t('bk.restoreTitle'), body: esc(t('bk.restoreBody')), confirm: t('bk.restore'), danger: true })) {
    await act(() => api(`/backups/${encodeURIComponent(n)}/restore`, { body: {} }), t('bk.restored'));
  }
});
$('#wipeBtn').onclick = async () => {
  const bp = $('#wBp').checked;
  const ok = await confirmDialog({
    title: t(bp ? 'bk.wipeFullTitle' : 'bk.wipeMapTitle'), body: esc(t(bp ? 'bk.wipeFullBody' : 'bk.wipeMapBody')),
    confirm: t(bp ? 'bk.wipeFullTitle' : 'bk.wipe'), danger: true,
  });
  if (!ok) return;
  const r = await act(() => api('/wipe', { body: { blueprints: bp, newSeed: $('#wSeed').checked, backup: $('#wBackup').checked } }));
  if (r && r !== true) { toast(t('bk.wiped', { n: r.removed.length, seed: r.seed })); loadBackups(); if (state.config) state.config.server.seed = r.seed; }
};

// ======================================================================
// Instalación
// ======================================================================
function firewallCommands(platform, s) {
  const port = location.port || 80;
  if (platform === 'windows') {
    return [
      t('ins.fwWinComment'),
      `New-NetFirewallRule -DisplayName "Rust game" -Direction Inbound -Protocol UDP -LocalPort ${s.port} -Action Allow`,
      `New-NetFirewallRule -DisplayName "Rust query" -Direction Inbound -Protocol UDP -LocalPort ${s.queryPort} -Action Allow`,
      `New-NetFirewallRule -DisplayName "Rust+ app" -Direction Inbound -Protocol TCP -LocalPort ${s.appPort} -Action Allow`,
      `New-NetFirewallRule -DisplayName "Scrapwarden" -Direction Inbound -Protocol TCP -LocalPort ${port} -Action Allow`,
      '',
      t('ins.fwRouter'),
    ].join('\n');
  }
  return [t('ins.fwLinuxComment'), `sudo ufw allow ${s.port}/udp`, `sudo ufw allow ${s.queryPort}/udp`, `sudo ufw allow ${s.appPort}/tcp`, `sudo ufw allow ${port}/tcp`].join('\n');
}

function renderInstallState() {
  const s = state.status;
  const busy = !!s.installer?.busy;
  const running = s.status !== 'stopped';
  const plat = s.platform, host = s.hostPlatform;

  const mayInstall = can('install');
  $$('input[name=plat]').forEach(r => { r.checked = r.value === plat; r.disabled = busy || running || !mayInstall; });
  $('#platHint').textContent = t('ins.hostIs', { os: osName(host) }) + (s.platformSetting === 'auto' ? ' ' + t('ins.auto') : '');
  const mismatch = plat && host && plat !== host;
  $('#platWarn').hidden = !mismatch;
  if (mismatch) $('#platWarnText').innerHTML = t('ins.mismatch', { files: osName(plat), host: osName(host) });

  $('#instServer').textContent = s.installed ? t('ins.installedFor', { os: osName(plat) }) : t('ins.notInstalled');
  $('#instServer').classList.toggle('ok', !!s.installed);
  $('#stepServer').classList.toggle('is-done', !!s.installed);
  $('#instFw').textContent = s.framework === 'none' ? t('ins.noFw') : t('ins.fwInstalled', { fw: FW_LABEL[s.framework] });
  $('#instFw').classList.toggle('ok', s.framework !== 'none');
  $('#stepFw').classList.toggle('is-done', s.framework !== 'none');
  $('#stepStart').classList.toggle('is-done', s.status === 'running');
  $('#instServerBtn').disabled = busy || running || !mayInstall;
  $('#instValidate').disabled = !mayInstall;
  $('#instServerBtn').textContent = t(s.installed ? 'ins.update' : 'ins.install');
  $$('[data-fw]').forEach(b => b.disabled = busy || running || !s.installed || b.dataset.fw === s.framework || !mayInstall);
  $('#instBusy').textContent = busy ? t('task.' + s.installer.busy) : t('ins.idle');
  $('#instBusy').className = 'tag' + (busy ? ' tag--busy' : '');

  if (state.config) {
    const c = state.config.server;
    $('#fwTitle').textContent = t('ins.fwTitle', { os: osName(plat) });
    $('#fwCmds').textContent = firewallCommands(plat, c);
    $('#portsInfo').innerHTML = [[t('ins.pGame'), `${c.port} UDP`], [t('ins.pQuery'), `${c.queryPort} UDP`], ['Rust+', `${c.appPort} TCP`]]
      .map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('');
  }
}
async function loadInstall() {
  if (!state.config) state.config = await api('/config');
  if (!state.insMode) state.insMode = state.status.mode === 'remote' ? 'remote' : 'new';
  renderInsMode();
  renderInstallState();
  renderProgress();
  const logs = state.consoleLines.filter(e => e.source === 'installer').slice(-300);
  $('#instLog').innerHTML = logs.length ? logs.map(lineHtml).join('') : `<div class="ln src-panel">${esc(t('ins.logEmpty'))}</div>`;
  $('#instLog').scrollTop = 1e9;
}
$$('input[name=plat]').forEach(r => r.onchange = async () => {
  const res = await act(() => api('/platform', { method: 'PUT', body: { platform: r.value } }), t('ins.platformSet', { os: osName(r.value) }));
  if (res) await refreshStatus();
  renderInstallState();
});
$('#copyFw').onclick = async () => {
  try { await navigator.clipboard.writeText($('#fwCmds').textContent); toast(t('ins.copied')); } catch { toast(t('common.copyFailed'), true); }
};
$('#instServerBtn').onclick = async () => {
  if (await act(() => api('/install/server', { body: { validate: $('#instValidate').checked } }), t('ins.started'))) refreshStatus();
};
$$('[data-fw]').forEach(b => b.onclick = async () => {
  const fw = b.dataset.fw;
  if (fw === 'none' && !await confirmDialog({ title: t('ins.vanilla'), body: esc(t('ins.vanillaBody')), confirm: t('ins.vanilla') })) return;
  if (fw !== 'none' && state.status.framework !== 'none' && !await confirmDialog({ title: t('ins.switchTitle', { fw: FW_LABEL[fw] }), body: esc(t('ins.switchBody', { cur: FW_LABEL[state.status.framework], fw: FW_LABEL[fw] })), confirm: t('ins.switchConfirm', { fw: FW_LABEL[fw] }) })) return;
  if (await act(() => api('/install/framework', { body: { framework: fw } }), t('ins.started'))) refreshStatus();
});

// ======================================================================
// Cuenta
// ======================================================================
async function loadAccount() {
  renderTfa();
  loadUpdate();
  const sel = $('#notifyLang');
  sel.innerHTML = LANGS.map(l => `<option value="${esc(l.code)}">${esc(l.name)}</option>`).join('');
  try { const p = await api('/panel'); sel.value = p.notifyLang; state.itemIcons = p.itemIcons; $('#iconUrl').value = p.itemIcons; } catch {}
}
const ICONS_DEFAULT = 'https://files.facepunch.com/rust/item/{shortname}_512.png';
const ICONS_FALLBACK = 'https://rustlabs.com/img/items180/{shortname}.png'; // segunda fuente si la primera no tiene el icono
const iconFrom = (tpl, shortname) => tpl && /^[\w.-]+$/.test(shortname || '') ? tpl.replace('{shortname}', encodeURIComponent(shortname)) : '';
const iconUrl = (shortname) => iconFrom(state.itemIcons, shortname);
const iconAlt = (shortname) => state.itemIcons && state.itemIcons !== ICONS_FALLBACK ? iconFrom(ICONS_FALLBACK, shortname) : '';
async function saveIcons(url) {
  const r = await act(() => api('/panel/icons', { method: 'PUT', body: { itemIcons: url } }), t('acc.iconsSaved'));
  if (r) { state.itemIcons = r.itemIcons; $('#iconUrl').value = r.itemIcons; }
}
$('#iconForm').onsubmit = (e) => { e.preventDefault(); saveIcons($('#iconUrl').value.trim()); };
$('#iconReset').onclick = () => saveIcons(ICONS_DEFAULT);
$('#notifyLang').onchange = (e) => act(() => api('/panel', { method: 'PUT', body: { notifyLang: e.target.value } }), t('acc.notifySaved'));
$('#pwForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  if (await act(() => api('/password', { body: { current: f.current.value, password: f.password.value } }), t('acc.changed'))) e.target.reset();
};

// ======================================================================
// Vigilancia
// ======================================================================
let invHistId = null;
const alertTitle = (a) => a.code ? t(`alert.${a.code}.title`, a.params || {}) : (a.title || '');
const alertDetail = (a) => a.code ? t(`alert.${a.code}.detail`, a.params || {}) : (a.detail || '');

function setAlertBadge(n) {
  state.unreadAlerts = Math.max(0, n || 0);
  $('#navAlerts').textContent = state.unreadAlerts || '';
}
function onAlert(a) {
  setAlertBadge(state.unreadAlerts + 1);
  if (a.severity === 'high') toast(t('watch.highToast', { title: alertTitle(a), name: a.name || '—' }), true);
  if (state.view === 'watch') { loadAlerts(); loadSuspects(); }
}
function timeAgo(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return t('time.now');
  if (s < 3600) return t('time.agoM', { n: Math.floor(s / 60) });
  if (s < 86400) return t('time.agoH', { n: Math.floor(s / 3600) });
  return fmtDate(ts);
}

async function loadWatch() {
  try {
    const w = await api('/watch');
    state.watch = w;
    setAlertBadge(w.unread);
    const cb = $('#bridgeCallout');
    let msg = '', canInstall = false, info = false;
    if (!['oxide', 'carbon'].includes(w.framework)) msg = t('watch.basic');
    else if (!w.installed) { msg = t('watch.missing'); canInstall = true; }
    else if (!w.loaded) { msg = t(state.status.rcon ? 'watch.notResponding' : 'watch.waiting'); info = true; }
    cb.hidden = !msg;
    cb.classList.toggle('callout--info', info);
    $('#bridgeText').innerHTML = msg;
    $('#bridgeInstall').hidden = !canInstall;
    const f = $('#watchForm'), st = w.settings;
    for (const el of f.elements) {
      if (!el.name || !(el.name in st)) continue;
      if (el.type === 'checkbox') el.checked = !!st[el.name];
      else el.value = el.name === 'headshotRatio' ? Math.round(st[el.name] * 100) : st[el.name];
    }
  } catch (e) { toast(e.message, true); }
  loadAlerts(); loadSuspects(); loadSteamSettings();
}

async function loadAlerts() {
  const f = state.alertFilter;
  const q = f === 'high' ? 'status=all&severity=high' : f === 'new' ? 'status=new' : 'status=all';
  const box = $('#alertsList');
  try {
    const list = await api('/watch/alerts?' + q);
    $('#alertsCount').textContent = list.length || '';
    box.innerHTML = list.length ? list.map(a => {
      const sid = esc(a.steamid || ''), nm = esc(a.name || '');
      return `
      <li class="alert ${a.status !== 'new' ? 'is-done' : ''}" data-sev="${a.severity}">
        <div class="alert-top">
          <span class="sev sev--${a.severity}">${esc(t('sev.' + a.severity))}</span>
          <span class="alert-title">${esc(alertTitle(a))}</span>
          <span class="alert-time" title="${esc(fmtDate(a.t))}">${esc(timeAgo(a.t))}</span>
        </div>
        <div class="alert-who">${a.steamid ? `${nm || esc(t('pl.player'))}<code>${sid}</code>` : esc(t('kind.' + a.kind))}</div>
        <p class="alert-detail">${esc(alertDetail(a))}</p>
        <div class="alert-actions">
          ${a.steamid ? `
            ${can('inventory.view') ? `<button class="btn btn-sm" data-inv="${sid}" data-name="${nm}">${ic('backpack')}${esc(t('inv.button'))}</button>` : ''}
            ${can('watch.review') ? `<button class="btn btn-sm btn-quiet" data-hist="${sid}">${ic('eye')}${esc(t('watch.history'))}</button>` : ''}
            <button class="btn btn-sm btn-quiet btn-icon" data-locate="${sid}" title="${esc(t('map.locate'))}" aria-label="${esc(t('map.locate'))}">${ic('locate')}</button>
            ${can('players.kick') ? `<button class="btn btn-sm btn-quiet" data-quick="kick" data-id="${sid}" data-name="${nm}">${esc(t('pl.kick'))}</button>` : ''}
            ${can('players.ban') ? `<button class="btn btn-sm btn-danger-outline" data-quick="ban" data-id="${sid}" data-name="${nm}">${esc(t('pl.ban'))}</button>` : ''}` : ''}
          <span style="flex:1"></span>
          ${!can('watch.review') ? '' : a.status === 'new'
            ? `<button class="btn btn-sm btn-quiet" data-alert="${a.id}" data-to="dismissed">${esc(t('watch.dismiss'))}</button><button class="btn btn-sm" data-alert="${a.id}" data-to="reviewed">${ic('check')}${esc(t('watch.reviewed'))}</button>`
            : `<button class="btn btn-sm btn-quiet" data-alert="${a.id}" data-to="new">${esc(t('watch.reopen'))}</button>`}
        </div>
      </li>`;
    }).join('')
      : `<li class="msg"><b>${esc(t(f === 'new' ? 'watch.emptyNew' : 'watch.emptyAll'))}</b>${esc(t('watch.emptyText'))}</li>`;
  } catch (e) { box.innerHTML = `<li class="msg"><b>${esc(t('common.loadError'))}</b>${esc(e.message)}</li>`; }
}

async function loadSuspects() {
  const tb = $('#suspectsTbl tbody');
  try {
    const list = await api('/watch/suspects');
    const th = state.watch?.settings || {};
    tb.innerHTML = list.length ? list.map(p => {
      const hsCls = p.headshotPct === null ? '' : p.headshotPct >= th.headshotRatio * 100 ? 'hot' : p.headshotPct >= th.headshotRatio * 75 ? 'warm' : '';
      const sid = esc(p.steamid);
      return `<tr>
        <td class="who"><b>${esc(p.name)}</b>${p.banned ? ` <span class="sev sev--high">${esc(t('watch.bannedTag'))}</span>` : ''}<span class="sub">${sid}</span></td>
        <td class="num ${hsCls}" title="${esc(t('watch.hitsTip', { n: p.hits }))}">${p.headshotPct === null ? '—' : p.headshotPct + ' %'}</td>
        <td class="num">${p.longest ? p.longest + ' m' : '—'}</td>
        <td class="num ${p.violations10m >= (th.violationsBurst || 5) ? 'hot' : ''}">${p.violations10m || '—'}</td>
        <td class="num">${p.reports || '—'}</td>
        <td>${can('watch.review') ? `<button class="btn btn-sm btn-quiet btn-icon" data-hist="${sid}" aria-label="${esc(t('watch.history'))}" title="${esc(t('watch.history'))}">${ic('eye')}</button>` : ''}${can('inventory.view') ? `<button class="btn btn-sm btn-quiet btn-icon" data-inv="${sid}" data-name="${esc(p.name)}" aria-label="${esc(t('inv.button'))}" title="${esc(t('inv.button'))}">${ic('backpack')}</button>` : ''}</td>
      </tr>`;
    }).join('') : emptyRow(6, t('watch.noSuspects'), t('watch.noSuspectsText'));
  } catch (e) { tb.innerHTML = emptyRow(6, t('common.unavailable'), e.message); }
}

$$('input[name=afilter]').forEach(r => r.onchange = () => { state.alertFilter = r.value; loadAlerts(); });
$('#suspectsRefresh').onclick = loadSuspects;
$('#alertsReadAll').onclick = async () => { if (await act(() => api('/watch/alerts-read', { body: {} }), t('watch.allRead'))) { setAlertBadge(0); loadAlerts(); } };
$('#bridgeInstall').onclick = async () => { if (isRemoteMode()) return bridgeManualDialog(); if (await act(() => api('/watch/bridge', { body: {} }), t('watch.bridgeInstalled'))) setTimeout(loadWatch, 6000); };
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-alert]'); if (!b) return;
  const r = await act(() => api('/watch/alerts/' + b.dataset.alert, { body: { status: b.dataset.to } }));
  if (r) { const w = await api('/watch').catch(() => null); if (w) setAlertBadge(w.unread); loadAlerts(); loadSuspects(); }
});
$('#watchForm').onsubmit = async (e) => {
  e.preventDefault();
  const body = {};
  for (const el of e.target.elements) if (el.name) body[el.name] = el.type === 'checkbox' ? el.checked : el.value;
  body.headshotRatio = Number(body.headshotRatio) / 100;
  const r = await act(() => api('/watch/settings', { method: 'PUT', body }), t('watch.saved'));
  if (r && r !== true && state.watch) state.watch.settings = r;
};
$('#testDiscord').onclick = () => act(() => api('/watch/test-discord', { body: { webhook: $('#watchForm').elements.discordWebhook.value } }), t('watch.testSent'));

// Historial de un jugador
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-hist]'); if (!b) return;
  const p = await act(() => api('/watch/player/' + b.dataset.hist)); if (!p || p === true) return;
  invHistId = b.dataset.hist;
  if (!p.steam) p.steam = null;
  const x = p.totals || {};
  const row = (k, v) => `<dt>${esc(t(k))}</dt><dd>${v}</dd>`;
  openDialog({
    title: p.names?.at(-1) || p.steamid, wide: true,
    body: `
      <dl class="facts facts--inline">
        ${row('hist.steamid', `<a class="link" href="https://steamcommunity.com/profiles/${esc(p.steamid)}" target="_blank" rel="noopener">${esc(p.steamid)}</a>`)}
        ${row('hist.names', esc((p.names || []).join(', ') || '—'))}
        ${row('hist.ips', esc((p.ips || []).join(', ') || '—'))}
        ${row('hist.first', p.firstSeen ? esc(fmtDate(p.firstSeen)) : '—')}
        ${row('hist.last', p.lastSeen ? esc(fmtDate(p.lastSeen)) : '—')}
        ${row('hist.state', esc(t(p.banned ? 'hist.banned' : 'hist.notBanned')))}
        ${row('hist.hits', esc(t('hist.hitsVal', { n: x.hits || 0, pct: x.hits ? Math.round(x.headshots / x.hits * 100) : 0 })))}
        ${row('hist.kills', fmtNum(x.kills))}
        ${row('hist.longest', x.longest ? Math.round(x.longest) + ' m' : '—')}
        ${row('hist.violations', fmtNum(x.violations))}
        ${row('hist.reports', fmtNum(x.reports))}
      </dl>
      <div class="steam-box" id="steamBox">${steamBlock(p.steam)}</div>
      ${can('players.moderate') ? `<div class="mod-box" id="modBox" data-sid="${esc(p.steamid)}" data-name="${esc(p.names?.at(-1) || '')}"><p class="small">${esc(t('common.loading'))}</p></div>` : ''}
      <h4 style="margin:8px 0 0;color:var(--text)">${esc(t('watch.alerts'))}</h4>
      <ul class="alerts" style="border:1px solid var(--line-soft);border-radius:6px">${(p.alerts || []).map(a => `
        <li class="alert ${a.status !== 'new' ? 'is-done' : ''}" data-sev="${a.severity}"><div class="alert-top"><span class="sev sev--${a.severity}">${esc(t('sev.' + a.severity))}</span><span class="alert-title">${esc(alertTitle(a))}</span><span class="alert-time">${esc(fmtDate(a.t))}</span></div><p class="alert-detail">${esc(alertDetail(a))}</p></li>`).join('') || `<li class="msg">${esc(t('hist.noAlerts'))}</li>`}</ul>`,
    actions: [{ label: t('common.close'), cls: 'btn-quiet', value: null }],
  });
  if (can('players.moderate')) loadModBox();
});

function steamBlock(sp) {
  const btn = can('watch.review') ? `<button class="btn btn-sm" data-steamcheck="${esc(sp?.steamid || '')}">${ic('steam')}${esc(t(sp ? 'steam.recheck' : 'steam.check'))}</button>` : '';
  if (!sp) return `<div class="steam-head"><b>Steam</b>${btn}</div><p class="small">${esc(t('steam.notChecked'))}</p>`;
  const age = sp.created ? Math.floor((Date.now() - sp.created) / 86400000) : null;
  const flag = (bad, text) => `<span class="sflag ${bad ? 'bad' : ''}">${esc(text)}</span>`;
  return `<div class="steam-head"><b>Steam</b><a class="link small" href="${esc(sp.url)}" target="_blank" rel="noopener">${esc(sp.name || sp.steamid)}</a>${btn}</div>
    <div class="sflags">
      ${flag(sp.vacBans || sp.gameBans, sp.vacBans || sp.gameBans ? t('steam.fBans', { vac: sp.vacBans, game: sp.gameBans, days: sp.daysSinceBan }) : t('steam.fNoBans'))}
      ${sp.communityBanned ? flag(true, t('steam.fCommunity')) : ''}
      ${flag(age !== null && age < (state.steamSettings?.newDays || 30), age === null ? t('steam.fAgeUnknown') : t('steam.fAge', { days: age }))}
      ${flag(!sp.public, t(sp.public ? 'steam.fPublic' : 'steam.fPrivate'))}
      ${sp.rustHours !== null ? flag(sp.rustHours < (state.steamSettings?.minHours || 10), t('steam.fHours', { h: sp.rustHours })) : ''}
    </div>
    <p class="small">${esc(t('steam.checkedAt', { d: fmtDate(sp.checkedAt) }))}</p>`;
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-steamcheck]'); if (!b) return;
  const id = b.dataset.steamcheck || $('#dialogBody [data-steamcheck]')?.closest('.dialog')?.dataset.sid;
  b.disabled = true;
  const r = await act(() => api('/steam/check/' + (id || invHistId), { body: {} }));
  b.disabled = false;
  if (r && r !== true) { $('#steamBox').innerHTML = steamBlock(r.profile); toast(r.findings.length ? t('steam.findings', { n: r.findings.length }) : t('steam.clean')); }
});

// ======================================================================
// Inventario
// ======================================================================
const INV_GROUPS = [['main', 'inv.main'], ['wear', 'inv.wear'], ['belt', 'inv.belt']];
let invState = null;

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-inv]'); if (!b) return;
  openInventory(b.dataset.inv, b.dataset.name);
});

function openInventory(steamid, name) {
  invState = { steamid, name, data: null, sel: null };
  openDialog({
    title: t('inv.title', { name: name || steamid }), wide: true,
    body: `<div id="invBody"><p class="inv-note">${esc(t('inv.loading'))}</p></div>`,
    actions: [{ label: t('common.close'), cls: 'btn-quiet', value: null }],
  }).then(() => { invState = null; });
  loadInventory();
}

async function loadInventory() {
  if (!invState) return;
  const box = $('#invBody');
  try {
    const d = await api(`/players/${invState.steamid}/inventory`);
    if (!invState) return;
    invState.data = d; invState.sel = null;
    const where = t(d.dead ? 'inv.dead' : d.online ? (d.sleeping ? 'inv.sleeping' : 'inv.online') : 'inv.offline');
    const total = ['wear', 'belt', 'main'].reduce((n, k) => n + d[k].items.length, 0);
    box.innerHTML = `
      <div class="inv-head">
        <dl class="facts"><dt>${esc(t('inv.state'))}</dt><dd>${esc(where)}</dd><dt>${esc(t('pl.health'))}</dt><dd>${d.health}</dd><dt>${esc(t('inv.position'))}</dt><dd>${esc(d.position)}</dd><dt>${esc(t('inv.items'))}</dt><dd>${total}</dd></dl>
        <span style="flex:1"></span>
        <button class="btn btn-sm btn-quiet" id="invRefresh">${ic('refresh')}${esc(t('common.refresh'))}</button>
      </div>
      <div class="inv-grid">${INV_GROUPS.map(([k, label]) => {
        const c = d[k], bySlot = Object.fromEntries(c.items.map(i => [i.slot, i]));
        const cells = Array.from({ length: c.capacity }, (_, slot) => {
          const it = bySlot[slot];
          if (!it) return '<div class="slot slot--empty" aria-hidden="true"></div>';
          const cond = it.condition >= 0 ? `<span class="slot-cond ${it.condition < .25 ? 'low' : it.condition < .5 ? 'mid' : ''}" style="width:${Math.round(it.condition * 100)}%"></span>` : '';
          const src = iconUrl(it.shortname);
          return `<button class="slot ${src ? 'has-img' : ''}" data-slot="${k}:${slot}" aria-pressed="false" title="${esc(it.name)}" aria-label="${esc(it.name)}">
            ${src ? `<img class="slot-img" src="${esc(src)}" data-alt="${esc(iconAlt(it.shortname))}" alt="" loading="lazy" decoding="async">` : ''}<span class="slot-name">${esc(it.name)}</span>${it.skin && it.skin !== '0' ? `<span class="slot-skin" title="${esc(t('inv.skinned'))}"></span>` : ''}
            ${it.amount > 1 ? `<span class="slot-amt">×${fmtNum(it.amount)}</span>` : ''}${cond}</button>`;
        }).join('');
        return `<div class="inv-group inv-group--${k}"><h4>${esc(t(label))}<span>${c.items.length}/${c.capacity}</span></h4><div class="slots ${k === 'wear' ? 'slots--wear' : ''}">${cells}</div></div>`;
      }).join('')}</div>
      <div class="inv-detail" id="invDetail"><span class="grow">${esc(t('inv.select'))}</span>${can('inventory.edit') ? `<button class="btn btn-sm btn-danger-outline" id="invClear">${ic('trash')}<span>${esc(t('inv.clear'))}</span></button>` : ''}</div>
      <p class="inv-note">${esc(t('inv.note'))}</p>`;
    $('#invRefresh').onclick = loadInventory;
    if ($('#invClear')) $('#invClear').onclick = clearInventory;
    $$('#invBody .slot[data-slot]').forEach(el => el.onclick = () => selectSlot(el));
    // Si una imagen no existe en el servidor de iconos, se vuelve a mostrar el nombre
    $$('#invBody .slot-img').forEach(img => { img.onerror = () => {
      if (img.dataset.alt) { img.src = img.dataset.alt; img.dataset.alt = ''; return; } // prueba la segunda fuente
      img.closest('.slot')?.classList.remove('has-img'); img.remove();
    }; });
  } catch (e) {
    if (!invState) return;
    const missing = /ScrapwardenBridge/.test(e.message);
    box.innerHTML = `<div class="callout"><svg class="i"><use href="#i-alert"/></svg><div class="callout-body">${esc(e.message)}${missing ? ` <button class="link" data-goto="watch">${esc(t('inv.goWatch'))}</button>` : ''}</div></div>`;
  }
}

function selectSlot(el) {
  $$('#invBody .slot[aria-pressed="true"]').forEach(x => x.setAttribute('aria-pressed', 'false'));
  el.setAttribute('aria-pressed', 'true');
  const [k, slot] = el.dataset.slot.split(':');
  const it = invState.data[k].items.find(i => i.slot === +slot);
  invState.sel = { k, slot: +slot, it };
  const bits = [`<b>${esc(it.name)}</b>`, `<code>${esc(it.shortname)}</code>`, esc(t('inv.amount', { n: it.amount }))];
  if (it.condition >= 0) bits.push(esc(t('inv.condition', { n: Math.round(it.condition * 100) })));
  if (it.ammo >= 0) bits.push(esc(t('inv.ammo', { n: it.ammo })));
  if (it.mods?.length) bits.push(esc(t('inv.mods', { list: it.mods.join(', ') })));
  if (it.skin && it.skin !== '0') bits.push(esc(t('inv.skin', { id: String(it.skin) })));
  const big = el.querySelector('.slot-img')?.currentSrc || el.querySelector('.slot-img')?.src || '';
  $('#invDetail').innerHTML = `${big ? `<img class="inv-detail-img" src="${esc(big)}" alt="">` : ''}<span class="grow">${bits.join('<span style="color:var(--line)"> | </span>')}</span>
    ${can('inventory.edit') ? `<button class="btn btn-sm btn-danger-outline" id="invRemove">${ic('trash')}${esc(t('inv.remove'))}</button>` : ''}`;
  if ($('#invRemove')) $('#invRemove').onclick = removeSelected;
}

async function removeSelected() {
  const s = invState?.sel; if (!s) return;
  const r = await act(() => api(`/players/${invState.steamid}/inventory/remove`, { body: { container: s.k, slot: s.slot } }), t('inv.removed', { name: s.it.name }));
  if (r) loadInventory();
}
async function clearInventory() {
  const btn = $('#invClear'), label = btn.querySelector('span');
  if (btn.dataset.confirm !== '1') {
    btn.dataset.confirm = '1'; label.textContent = t('inv.clearConfirm');
    setTimeout(() => { if (btn.isConnected) { btn.dataset.confirm = ''; label.textContent = t('inv.clear'); } }, 4000);
    return;
  }
  if (await act(() => api(`/players/${invState.steamid}/inventory/clear`, { body: {} }), t('inv.cleared'))) loadInventory();
}

// ======================================================================
// Estadísticas (gráficas en SVG propias, sin dependencias)
// ======================================================================
const C1 = '#2FA98F', C2 = '#C98418'; // paleta validada para fondo oscuro (daltonismo y contraste)
const st = { range: '7d', data: null, timer: null };
const svgEl = (tag, attrs = {}) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
function niceMax(v) { if (v <= 0) return 1; const p = Math.pow(10, Math.floor(Math.log10(v))); for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p; return 10 * p; }
const fmtShort = (n) => n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + ' M' : n >= 1e4 ? Math.round(n / 1e3) + ' k' : fmtNum(n);
function chartTip(host) {
  let tip = host.querySelector('.ch-tip');
  if (!tip) { tip = document.createElement('div'); tip.className = 'ch-tip'; tip.hidden = true; host.append(tip); }
  return tip;
}
function emptyChart(el, msg) { el.innerHTML = `<div class="chart-empty">${esc(msg)}</div>`; }

// Línea con área, cruz y tooltip. points: [{t, v, tip}]
function lineChart(el, points, { color = C1, fmtY = fmtShort, xFmt, gapMs = 20 * 60000, label = '' } = {}) {
  if (points.length < 2) return emptyChart(el, t('st.noData'));
  el.innerHTML = '';
  const W = el.clientWidth || 600, H = el.clientHeight || 240, m = { l: 44, r: 14, t: 12, b: 26 };
  const x0 = points[0].t, x1 = points[points.length - 1].t, max = niceMax(Math.max(...points.map(p => p.v)) * 1.05);
  const X = (tt) => m.l + (tt - x0) / Math.max(1, x1 - x0) * (W - m.l - m.r), Y = (v) => H - m.b - v / max * (H - m.t - m.b);
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': label });
  const g = svgEl('g', { class: 'grid' }), ax = svgEl('g', { class: 'axis' });
  for (let i = 0; i <= 4; i++) {
    const v = max * i / 4, y = Y(v);
    g.append(svgEl('line', { x1: m.l, x2: W - m.r, y1: y, y2: y }));
    const tx = svgEl('text', { x: m.l - 8, y: y + 4, 'text-anchor': 'end' }); tx.textContent = fmtY(v); ax.append(tx);
  }
  const ticks = Math.min(6, Math.floor((W - m.l - m.r) / 90));
  for (let i = 0; i <= ticks; i++) {
    const tt = x0 + (x1 - x0) * i / ticks;
    const tx = svgEl('text', { x: X(tt), y: H - 6, 'text-anchor': i === 0 ? 'start' : i === ticks ? 'end' : 'middle' }); tx.textContent = xFmt(tt); ax.append(tx);
  }
  svg.append(g, ax);
  // Tramos: se corta la línea cuando el servidor estuvo apagado
  const segs = []; let cur = [];
  points.forEach((p, i) => { if (i && p.t - points[i - 1].t > gapMs) { segs.push(cur); cur = []; } cur.push(p); });
  segs.push(cur);
  for (const s of segs) {
    if (!s.length) continue;
    const d = s.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)} ${Y(p.v).toFixed(1)}`).join(' ');
    svg.append(svgEl('path', { d: `${d} L${X(s[s.length - 1].t).toFixed(1)} ${Y(0)} L${X(s[0].t).toFixed(1)} ${Y(0)} Z`, fill: color, 'fill-opacity': '.14' }));
    svg.append(svgEl('path', { d, fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  }
  const xh = svgEl('line', { class: 'xhair', y1: m.t, y2: H - m.b, visibility: 'hidden' });
  const dot = svgEl('circle', { r: 4.5, fill: color, stroke: 'var(--steel-800)', 'stroke-width': 2, visibility: 'hidden' });
  const hit = svgEl('rect', { x: m.l, y: 0, width: W - m.l - m.r, height: H, fill: 'transparent' });
  svg.append(xh, dot, hit);
  el.append(svg);
  const tip = chartTip(el);
  const move = (ev) => {
    const r = svg.getBoundingClientRect(), px = (ev.clientX - r.left) * W / r.width;
    const tt = x0 + (px - m.l) / (W - m.l - m.r) * (x1 - x0);
    let best = 0; for (let i = 1; i < points.length; i++) if (Math.abs(points[i].t - tt) < Math.abs(points[best].t - tt)) best = i;
    const p = points[best], cx = X(p.t), cy = Y(p.v);
    xh.setAttribute('x1', cx); xh.setAttribute('x2', cx); xh.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', cx); dot.setAttribute('cy', cy); dot.setAttribute('visibility', 'visible');
    tip.innerHTML = p.tip; tip.hidden = false;
    tip.style.left = `${Math.min(Math.max(cx / W * r.width, 70), r.width - 70)}px`; tip.style.top = `${cy / H * r.height}px`;
  };
  hit.addEventListener('pointermove', move);
  hit.addEventListener('pointerleave', () => { tip.hidden = true; xh.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); });
}

// Barras agrupadas (2 px de separación, extremos redondeados apoyados en la base)
function barChart(el, labels, series, { tipTitle } = {}) {
  if (!labels.length) return emptyChart(el, t('st.noData'));
  el.innerHTML = `<div class="ch-legend">${series.map(s => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join('')}</div>`;
  const box = document.createElement('div'); box.style.cssText = 'position:relative;height:calc(100% - 30px)'; el.append(box);
  const W = box.clientWidth || 500, H = box.clientHeight || 170, m = { l: 36, r: 6, t: 8, b: 22 };
  const max = niceMax(Math.max(1, ...series.flatMap(s => s.vals)));
  const Y = (v) => H - m.b - v / max * (H - m.t - m.b);
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img' });
  const g = svgEl('g', { class: 'grid' }), ax = svgEl('g', { class: 'axis' });
  for (let i = 0; i <= 4; i++) { const v = max * i / 4, y = Y(v); g.append(svgEl('line', { x1: m.l, x2: W - m.r, y1: y, y2: y })); const tx = svgEl('text', { x: m.l - 6, y: y + 4, 'text-anchor': 'end' }); tx.textContent = fmtShort(Math.round(v)); ax.append(tx); }
  svg.append(g, ax);
  const gw = (W - m.l - m.r) / labels.length, bw = Math.max(2, Math.min(18, (gw * 0.7 - 2 * (series.length - 1)) / series.length));
  const every = Math.ceil(labels.length / Math.floor((W - m.l) / 46));
  const tip = chartTip(box);
  labels.forEach((lb, i) => {
    const gx = m.l + gw * i + (gw - (bw * series.length + 2 * (series.length - 1))) / 2;
    series.forEach((s, k) => {
      const v = s.vals[i] || 0, x = gx + k * (bw + 2), y = Y(v), h = Y(0) - y, r = Math.min(4, bw / 2, h);
      if (v > 0) svg.append(svgEl('path', { d: `M${x} ${Y(0)} V${y + r} Q${x} ${y} ${x + r} ${y} H${x + bw - r} Q${x + bw} ${y} ${x + bw} ${y + r} V${Y(0)} Z`, fill: s.color }));
    });
    if (i % every === 0) { const tx = svgEl('text', { x: m.l + gw * i + gw / 2, y: H - 6, 'text-anchor': 'middle' }); tx.textContent = lb.short; ax.append(tx); }
    const hit = svgEl('rect', { x: m.l + gw * i, y: m.t, width: gw, height: H - m.t - m.b, fill: 'transparent' });
    hit.addEventListener('pointerenter', () => {
      tip.innerHTML = `<b>${esc(lb.long)}</b>` + series.map(s => `<div class="row"><span class="sw" style="background:${s.color}"></span>${esc(s.name)}: ${fmtNum(s.vals[i] || 0)}</div>`).join('') + (tipTitle ? tipTitle(i) : '');
      tip.hidden = false; const r = svg.getBoundingClientRect();
      tip.style.left = `${Math.min(Math.max((m.l + gw * i + gw / 2) / W * r.width, 80), r.width - 80)}px`; tip.style.top = `${Y(Math.max(...series.map(s => s.vals[i] || 0))) / H * r.height}px`;
    });
    hit.addEventListener('pointerleave', () => { tip.hidden = true; });
    svg.append(hit);
  });
  box.append(svg);
}

// Mapa de calor: una sola tonalidad, de oscuro (pocos) a claro (muchos) sobre fondo oscuro
function heatColor(f) {
  const a = [30, 46, 44], b = [143, 224, 204];
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * f)).join(',')})`;
}
function renderHeat(hm) {
  const el = $('#stHeat'), max = Math.max(0, ...hm.flat().filter(v => v != null));
  if (!max) return emptyChart(el, t('st.noData'));
  const days = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i).toLocaleDateString(locale(), { weekday: 'short' }));
  let h = '<div class="heat" role="table"><span></span>';
  for (let i = 0; i < 24; i++) h += `<span class="hh">${i % 3 === 0 ? i : ''}</span>`;
  hm.forEach((row, d) => {
    h += `<span class="hl">${esc(days[d])}</span>`;
    row.forEach((v, hr) => {
      const lab = t('st.heatTip', { d: days[d], h: `${String(hr).padStart(2, '0')}:00`, n: v == null ? '—' : String(v).replace('.', ',') });
      h += `<span class="hc" style="background:${v == null ? 'var(--steel-900)' : heatColor(v / max)}" data-tip="${esc(lab)}" aria-label="${esc(lab)}"></span>`;
    });
  });
  h += `</div><div class="heat-scale">${esc(t('st.heatLow'))}<i style="background:linear-gradient(90deg,${heatColor(0)},${heatColor(1)})"></i>${esc(t('st.heatHigh', { n: String(max).replace('.', ',') }))}</div>`;
  el.innerHTML = h;
  el.style.position = 'relative';
  const tip = chartTip(el);
  el.querySelector('.heat').addEventListener('pointerover', (e) => {
    const c = e.target.closest('.hc'); if (!c) return;
    tip.textContent = c.dataset.tip; tip.hidden = false;
    const r = el.getBoundingClientRect(), cr = c.getBoundingClientRect();
    tip.style.left = `${cr.left - r.left + cr.width / 2}px`; tip.style.top = `${cr.top - r.top}px`;
  });
  el.querySelector('.heat').addEventListener('pointerleave', () => { tip.hidden = true; });
}

async function loadStats() {
  $$('#stRange button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.range === st.range)));
  try { st.data = await api('/stats?range=' + st.range); } catch (e) { toast(e.message, true); return; }
  renderStats();
  clearInterval(st.timer);
  st.timer = setInterval(() => { if (state.view !== 'stats') return clearInterval(st.timer); api('/stats?range=' + st.range).then(d => { st.data = d; renderStats(); }).catch(() => {}); }, 60000);
}
function renderStats() {
  const d = st.data, s = d.summary;
  const dt = (tt, o) => new Date(tt).toLocaleString(locale(), o);
  $('#stNote').textContent = d.range === 'wipe' && d.wipeStart ? t('st.sinceWipe', { d: dt(d.wipeStart, { day: 'numeric', month: 'long' }) }) : (d.samples ? '' : t('st.collecting'));
  const tile = (label, val, sub = '') => `<div class="kpi-tile"><small>${esc(label)}</small><b>${val}</b>${sub ? `<span>${esc(sub)}</span>` : ''}</div>`;
  $('#stKpis').innerHTML = [
    tile(t('st.k.online'), fmtNum(d.online)),
    tile(t('st.k.peak'), fmtNum(s.peak.n), s.peak.t ? dt(s.peak.t, { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''),
    tile(t('st.k.avg'), String(s.avg).replace('.', ',')),
    tile(t('st.k.uniques'), fmtNum(s.uniques), t('st.k.returning', { n: s.returning })),
    tile(t('st.k.new'), fmtNum(s.newcomers)),
    tile(t('st.k.hours'), fmtNum(Math.round(s.hours))),
    tile(t('st.k.fps'), s.fpsAvg ? fmtNum(s.fpsAvg) : '—', s.fpsMin ? t('st.k.fpsMin', { n: s.fpsMin }) : ''),
    tile(t('st.k.kills'), fmtNum(s.kills)),
  ].join('');
  const short = d.range === '24h';
  const xFmt = (tt) => dt(tt, short ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short' });
  const when = (tt) => dt(tt, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  $('#stPlayersSub').textContent = t('st.playersSub');
  const gap = Math.max(20 * 60000, (d.now - d.from) / 240 * 3);
  lineChart($('#chPlayers'), d.series.map(r => ({ t: r[0], v: r[1], tip: `<b>${esc(when(r[0]))}</b><div class="row"><span class="sw" style="background:${C1}"></span>${esc(t('st.tipAvg', { n: String(r[1]).replace('.', ',') }))}</div><div>${esc(t('st.tipPeak', { n: r[2] }))}${r[6] ? ' · ' + esc(t('st.tipQueue', { n: r[6] })) : ''}</div>` })), { xFmt, gapMs: gap, label: t('st.playersTitle') });
  lineChart($('#chFps'), d.series.map(r => ({ t: r[0], v: r[3], tip: `<b>${esc(when(r[0]))}</b>${esc(t('st.tipFps', { n: r[3] }))}` })), { xFmt, gapMs: gap, label: t('st.fpsTitle') });
  lineChart($('#chEnt'), d.series.map(r => ({ t: r[0], v: r[4], tip: `<b>${esc(when(r[0]))}</b>${esc(t('st.tipEnt', { n: fmtNum(r[4]) }))}` })), { xFmt, gapMs: gap, label: t('st.entTitle') });
  renderHeat(d.heatmap);
  const labels = d.daily.map(x => { const [y, mo, da] = x.d.split('-').map(Number); const dd = new Date(y, mo - 1, da); return { short: dd.toLocaleDateString(locale(), { day: 'numeric', month: 'numeric' }), long: dd.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' }) }; });
  barChart($('#chDaily'), labels, [
    { name: t('st.uniques'), color: C1, vals: d.daily.map(x => x.u) },
    { name: t('st.newcomers'), color: C2, vals: d.daily.map(x => x.n) },
  ], { tipTitle: (i) => `<div>${esc(t('st.tipHours', { n: String(d.daily[i].h).replace('.', ',') }))}</div>` });
  const nameCell = (p) => `<td><button class="link" data-hist="${esc(p.id)}">${esc(p.name)}</button>${p.online ? `<span class="dot-on" title="${esc(t('st.onlineNow'))}"></span>` : ''}</td>`;
  $('#stTopPlay tbody').innerHTML = d.topPlay.length ? d.topPlay.map((p, i) => `<tr><td class="rank-n">${i + 1}</td>${nameCell(p)}<td class="num">${String(p.hours).replace('.', ',')}</td><td class="num">${fmtNum(p.sessions)}</td><td>${p.first ? esc(dt(p.first, { day: 'numeric', month: 'short', year: 'numeric' })) : '—'}</td></tr>`).join('') : `<tr><td colspan="5" class="empty">${esc(t('st.noData'))}</td></tr>`;
  $('#stTopKills tbody').innerHTML = d.topKills.length ? d.topKills.map((p, i) => `<tr><td class="rank-n">${i + 1}</td>${nameCell(p)}<td class="num">${fmtNum(p.kills)}</td><td class="num">${fmtNum(p.deaths)}</td><td class="num">${String(p.kd).replace('.', ',')}</td><td class="num">${p.hs} %</td></tr>`).join('') : `<tr><td colspan="6" class="empty">${esc(t('st.noKills'))}</td></tr>`;
}
$$('#stRange button').forEach(b => b.onclick = () => { st.range = b.dataset.range; loadStats(); });
let stResize;
addEventListener('resize', () => { clearTimeout(stResize); stResize = setTimeout(() => { if (state.view === 'stats' && st.data) renderStats(); }, 200); });

// ======================================================================
// Rendimiento: diagnóstico del arranque y alertas
// ======================================================================
const PHASE_COLOR = { update: '#5F9EA0', updatecheck: '#5F9EA0', process: '#4E86D0', assets: '#C98418', world: '#2FA98F', mapupload: '#C2553F', plugins: '#A070D0' }; // validada para fondo oscuro
const pf = { data: null, timer: null };
const fmtSecs = (ms) => { const s = Math.round(ms / 1000), m = Math.floor(s / 60); return m ? `${m}:${String(s % 60).padStart(2, '0')}` : t('pf.sec', { n: s }); };
async function loadPerf() {
  try { pf.data = await api('/perf'); } catch (e) { toast(e.message, true); return; }
  $('#navPerf').textContent = '';
  renderPerf();
  loadLowspec();
  clearInterval(pf.timer);
  pf.timer = setInterval(async () => {
    if (state.view !== 'perf') return clearInterval(pf.timer);
    if (pf.data?.current && !pf.data.current.done) { try { pf.data = await api('/perf'); renderPerf(); } catch {} }
  }, 3000);
}
function renderPerf() {
  const d = pf.data, b = d.current && !d.current.done ? d.current : (d.boots[0] || d.current);
  const dt = (tt) => new Date(tt).toLocaleString(locale(), { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const live = b && !b.done;
  $('#pfBootWhen').textContent = b ? dt(b.t) : '';
  $('#pfTotal').textContent = b ? fmtSecs(b.total) : '—';
  const v = $('#pfVerdict');
  v.className = live ? 'is-live' : '';
  v.textContent = !b ? t('pf.noBoot') : live ? t('pf.booting') : !b.ok ? t('pf.bootStopped') : b.total < 180000 ? t('pf.fast') : b.total < 480000 ? t('pf.normal') : t('pf.slow');
  $('#pfFacts').innerHTML = !b ? '' : [
    `<span class="pf-fact">${esc(t(b.generated ? 'pf.mapGenerated' : 'pf.mapLoaded', { size: b.worldsize }))}</span>`,
    b.framework !== 'none' ? `<span class="pf-fact">${esc(t('pf.pluginsN', { n: b.plugins }))}${b.pluginErrors ? ` · <b>${esc(t('pf.errorsN', { n: b.pluginErrors }))}</b>` : ''}</span>` : '',
    `<span class="pf-fact">${esc(t(b.mapUploadFailed ? 'pf.uploadFail' : b.mapUploaded ? 'pf.uploadOk' : 'pf.uploadNone', { n: b.mapUploadFailed }))}</span>`,
    b.update ? `<span class="pf-fact">${esc(t(b.update.skipped ? 'pf.updSkipped' : 'pf.updDone', { t: fmtSecs(b.update.ms) }))}</span>` : '',
    b.fastBoot ? `<span class="pf-fact">${esc(t('pf.fastOn'))}</span>` : '',
    b.freeRamMB ? `<span class="pf-fact">${esc(t('pf.freeRam', { gb: (b.freeRamMB / 1024).toFixed(1).replace('.', ',') }))}</span>` : '',
  ].join('');
  const phases = b?.phases || [], total = phases.reduce((a, p) => a + p.ms, 0) || 1;
  $('#pfBar').innerHTML = phases.map((p, i) => `<i class="${live && i === phases.length - 1 ? 'is-live' : ''}" style="flex:${p.ms / total};background:${PHASE_COLOR[p.name] || '#7E8A95'}" title="${esc(t('pf.ph.' + p.name))}: ${esc(fmtSecs(p.ms))}"></i>`).join('');
  $('#pfBar').setAttribute('aria-label', phases.map(p => `${t('pf.ph.' + p.name)} ${fmtSecs(p.ms)}`).join(', '));
  $('#pfPhases').innerHTML = phases.length ? phases.map(p => `<li><i style="background:${PHASE_COLOR[p.name] || '#7E8A95'}"></i>${esc(t('pf.ph.' + p.name))} <b>${esc(fmtSecs(p.ms))}</b></li>`).join('') : `<li>${esc(t('pf.noPhases'))}</li>`;
  const slow = b?.slowPlugins || [];
  $('#pfSlowWrap').hidden = !slow.length;
  $('#pfSlow').innerHTML = slow.map(x => `<li>${esc(x.name)} <b>${esc(fmtSecs(x.ms))}</b></li>`).join('');
  const tips = b?.advice || [];
  const icon = { high: 'alert', medium: 'alert', low: 'check' };
  $('#pfTips').innerHTML = tips.length ? tips.map(a => `<li class="sev-${a.sev}">${ic(icon[a.sev])}<div><b>${esc(t('pf.tip.' + a.code + '.title', a.p))}</b><p>${t('pf.tip.' + a.code + '.body', Object.fromEntries(Object.entries(a.p).map(([k, x]) => [k, esc(String(x))])))}</p></div></li>`).join('')
    : `<li><span></span><p class="empty">${esc(t(b ? 'pf.noTips' : 'pf.noBoot'))}</p></li>`;
  $('#pfPriority').checked = d.highPriority;
  $('#pfFastBoot').checked = d.fastBoot;
  const s = d.sys;
  $('#pfSys').innerHTML = [
    [t('pf.sysRam'), t('pf.sysRamVal', { free: String(s.freeRamGB).replace('.', ','), total: String(s.totalRamGB).replace('.', ',') })],
    [t('pf.sysCpu'), `${s.cpu} (${s.cpus})`],
    [t('pf.sysOs'), s.platform === 'win32' ? 'Windows' : s.platform === 'linux' ? 'Linux' : s.platform],
    [t('pf.sysMap'), String(d.server.worldsize)],
  ].map(([k, x]) => `<dt>${esc(k)}</dt><dd>${esc(x)}</dd>`).join('');
  $('#pfHist tbody').innerHTML = d.boots.length ? d.boots.map(x => `<tr><td>${esc(dt(x.t))}</td><td class="num">${x.fastBoot ? `<span class="tag" title="${esc(t('pf.fastOn'))}">⚡</span> ` : ''}${esc(fmtSecs(x.total))}</td><td>${esc(t(x.generated ? 'pf.h.generated' : 'pf.h.loaded'))}</td><td class="num">${x.framework === 'none' ? '—' : fmtNum(x.plugins)}</td><td class="num">${x.advice.filter(a => a.code !== 'priority').length}</td><td>${x.ok ? `<span class="tag tag--ok">${esc(t('pf.h.ok'))}</span>` : `<span class="tag">${esc(t('pf.h.stopped'))}</span>`}</td></tr>`).join('') : `<tr><td colspan="6" class="empty">${esc(t('pf.noBoot'))}</td></tr>`;
  const f = $('#perfForm').elements, st = d.settings;
  for (const k of ['fpsMin', 'fpsMinutes', 'ramPct', 'hangMinutes']) f[k].value = st[k];
  for (const k of ['enabled', 'autoRestartHang', 'autoRestartFps', 'discord']) f[k].checked = !!st[k];
  $('#pfEvents').innerHTML = d.events.length ? d.events.map(e => `<li class="sev-${e.sev}"><time>${esc(dt(e.t))}</time><div><b>${esc(t('pf.ev.' + e.code + '.title', e.p))}</b><small>${esc(t('pf.ev.' + e.code + '.detail', e.p))}</small></div></li>`).join('') : `<li><span></span><span class="empty" style="color:var(--muted)">${esc(t('pf.noEvents'))}</span></li>`;
  applyPerms($('[data-section="perf"]'));
}
// ---------- Selector de objetos con imágenes (kits, recompensas, tienda, botín, pilas) ----------
// Mejora cualquier <textarea data-itempick> de líneas «objeto cantidad [extra]»: se ve como una lista con
// imagen, nombre y cantidad, y el texto sigue siendo lo que se guarda (se puede editar a mano con «Ver como texto»).
const ipk = { items: null, by: new Map(), source: '', cat: '', field: null, loading: null };
const ipkName = (s) => ipk.by.get(s)?.n || s;
async function ipkCatalog() {
  if (ipk.items) return ipk.items;
  if (!ipk.loading) ipk.loading = api('/items').then(r => { ipk.items = r.items || []; ipk.source = r.source; ipk.by = new Map(ipk.items.map(i => [i.s, i])); return ipk.items; }).catch(() => { ipk.loading = null; return []; });
  return ipk.loading;
}
const TA_VALUE = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
function enhanceItemFields(root = document) {
  $$('textarea[data-itempick]', root).forEach(ta => {
    if (ta._ipk) return;
    const mode = ta.dataset.itempick;   // items: objeto cantidad [skin] · price: objeto cantidad precio · stack: objeto pila · ladder: lista ordenada sin cantidad
    const box = document.createElement('div');
    box.className = 'ipk';
    // data-i18n: los cuadros que ya están en la página se crean antes de cargar los idiomas
    box.innerHTML = `<div class="ipk-list"></div><div class="ipk-bar"><button type="button" class="btn btn-sm" data-ipk-add>${ic('plus')}<span data-i18n="ipk.add">${esc(t('ipk.add'))}</span></button><button type="button" class="btn btn-sm btn-quiet" data-ipk-text><span data-i18n="ipk.asText">${esc(t('ipk.asText'))}</span></button></div>`;
    ta.after(box); ta.classList.add('ipk-ta'); ta.hidden = true;
    const list = box.querySelector('.ipk-list');
    const rows = () => parseLines(TA_VALUE.get.call(ta));
    const write = (r) => { TA_VALUE.set.call(ta, r.map(x => x.filter(v => v !== undefined && v !== '').join(' ')).join('\n')); ta.dispatchEvent(new Event('input', { bubbles: true })); };
    const render = () => {
      const r = rows();
      list.innerHTML = r.length ? r.map(([sn, a, extra], i) => `<div class="ipk-row" data-i="${i}">
          ${mode === 'ladder' ? `<span class="ipk-pos">${i + 1}</span>` : ''}<img src="${esc(iconUrl(sn))}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">
          <div class="ipk-name"><b>${esc(ipkName(sn))}</b><small>${esc(sn)}${ipk.items && ipk.items.length && !ipk.by.has(sn) ? ' · ' + esc(t('ipk.unknown')) : ''}</small></div>
          ${mode === 'ladder' ? `<button type="button" class="btn btn-quiet btn-icon btn-sm" data-ipk-up ${i ? '' : 'disabled'} aria-label="${esc(t('ipk.up'))}">▲</button><button type="button" class="btn btn-quiet btn-icon btn-sm" data-ipk-down ${i < r.length - 1 ? '' : 'disabled'} aria-label="${esc(t('ipk.down'))}">▼</button>`
            : `<label class="ipk-num"><span>${esc(t(mode === 'stack' ? 'ipk.stack' : 'ipk.amount'))}</span><input type="number" min="1" data-k="a" value="${esc(a || 1)}"></label>`}
          ${mode === 'price' ? `<label class="ipk-num"><span>${esc(t('ipk.price'))}</span><input type="number" min="0" data-k="p" value="${esc(extra || 0)}"></label>` : ''}
          <button type="button" class="btn btn-quiet btn-icon btn-sm" data-ipk-del aria-label="${esc(t('common.delete'))}">${ic('trash')}</button></div>`).join('')
        : `<p class="muted ipk-empty">${esc(t('ipk.empty'))}</p>`;
    };
    ta._ipk = { render, rows, write, mode, add(sn) {
      const r = rows(), have = r.findIndex(x => x[0] === sn);
      if (mode === 'ladder') r.push([sn]);
      else if (have >= 0) { r[have][1] = String((+r[have][1] || 1) + (mode === 'stack' ? 0 : 1)); }
      else { const st = ipk.by.get(sn)?.st || 1; r.push(mode === 'stack' ? [sn, String(Math.max(st * 2, 100))] : mode === 'price' ? [sn, '1', '100'] : [sn, String(st > 1 ? Math.min(st, 100) : 1)]); }
      write(r); render();
    } };
    // Cuando el código pone el texto (al cargar la sección), la lista se redibuja sola
    Object.defineProperty(ta, 'value', { configurable: true, get() { return TA_VALUE.get.call(this); }, set(v) { TA_VALUE.set.call(this, v); render(); } });
    list.addEventListener('change', (e) => {
      const row = e.target.closest('.ipk-row'); if (!row) return;
      const r = rows(), x = r[+row.dataset.i]; if (!x) return;
      if (e.target.dataset.k === 'a') x[1] = String(Math.max(1, Math.round(+e.target.value || 1)));
      if (e.target.dataset.k === 'p') x[2] = String(Math.max(0, Math.round(+e.target.value || 0)));
      write(r);
    });
    box.addEventListener('click', (e) => {
      if (e.target.closest('[data-ipk-del]')) { const r = rows(); r.splice(+e.target.closest('.ipk-row').dataset.i, 1); write(r); render(); }
      else if (e.target.closest('[data-ipk-up], [data-ipk-down]')) {
        const r = rows(), i = +e.target.closest('.ipk-row').dataset.i, j = i + (e.target.closest('[data-ipk-up]') ? -1 : 1);
        if (j < 0 || j >= r.length) return;
        [r[i], r[j]] = [r[j], r[i]]; write(r); render();
      }
      else if (e.target.closest('[data-ipk-add]')) ipkOpen(ta);
      else if (e.target.closest('[data-ipk-text]')) {
        ta.hidden = !ta.hidden; list.hidden = !ta.hidden;
        const lbl = e.target.closest('[data-ipk-text]').querySelector('span'); lbl.dataset.i18n = ta.hidden ? 'ipk.asText' : 'ipk.asList'; lbl.textContent = t(lbl.dataset.i18n);
        if (ta.hidden) render(); else ta.focus();
      }
    });
    render();
    ipkCatalog().then(render);
  });
}
async function ipkOpen(ta) {
  ipk.field = ta;
  $('#ipkModal').hidden = false; $('#ipkSearch').value = ''; ipk.cat = '';
  $('#ipkGrid').innerHTML = `<p class="muted">${esc(t('common.loading'))}</p>`;
  await ipkCatalog();
  const cats = [...new Set(ipk.items.map(i => i.c))];
  $('#ipkCats').innerHTML = [['', t('ipk.all')], ...cats.map(c => [c, t('ipk.c.' + c) === 'ipk.c.' + c ? c : t('ipk.c.' + c)])].map(([c, n]) => `<button type="button" class="chip${c === ipk.cat ? ' is-on' : ''}" data-cat="${esc(c)}">${esc(n)}</button>`).join('');
  ipkGrid();
  setTimeout(() => $('#ipkSearch').focus(), 30);
}
function ipkGrid() {
  const q = $('#ipkSearch').value.trim().toLowerCase(), have = new Set(ipk.field?._ipk.rows().map(r => r[0]) || []);
  if (!ipk.items.length) {
    $('#ipkGrid').innerHTML = `<p class="muted">${esc(t('ipk.noCatalog'))}</p>`;
    $('#ipkCount').textContent = ''; return;
  }
  const list = ipk.items.filter(i => (!ipk.cat || i.c === ipk.cat) && (!q || i.n.toLowerCase().includes(q) || i.s.includes(q)));
  const shown = list.slice(0, 240);
  $('#ipkGrid').innerHTML = shown.map(i => `<button type="button" class="ipk-tile${have.has(i.s) ? ' is-on' : ''}" data-s="${esc(i.s)}" title="${esc(i.s)}"><img src="${esc(iconUrl(i.s))}" alt="" loading="lazy" onerror="this.style.visibility='hidden'"><span>${esc(i.n)}</span></button>`).join('')
    || `<p class="muted">${esc(t('ipk.none'))}${/^[a-z0-9][a-z0-9._-]+$/.test(q) ? ` <button type="button" class="btn btn-sm" data-s="${esc(q)}">${esc(t('ipk.addRaw', { s: q }))}</button>` : ''}</p>`;
  $('#ipkCount').textContent = t('ipk.count', { n: list.length, sel: have.size }) + (list.length > shown.length ? ' · ' + t('ipk.more') : '');
}
$('#ipkSearch').addEventListener('input', ipkGrid);
$('#ipkSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#ipkGrid [data-s]')?.click(); } });
$('#ipkCats').addEventListener('click', (e) => { const b = e.target.closest('[data-cat]'); if (!b) return; ipk.cat = b.dataset.cat; $$('#ipkCats .chip').forEach(c => c.classList.toggle('is-on', c === b)); ipkGrid(); });
$('#ipkGrid').addEventListener('click', (e) => { const b = e.target.closest('[data-s]'); if (!b || !ipk.field) return; ipk.field._ipk.add(b.dataset.s); ipkGrid(); });
const ipkClose = () => { $('#ipkModal').hidden = true; ipk.field = null; };
$('#ipkDone').onclick = ipkClose; $('#ipkClose').onclick = ipkClose;
$('#ipkModal').addEventListener('click', (e) => { if (e.target.id === 'ipkModal') ipkClose(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#ipkModal').hidden) ipkClose(); });
setTimeout(() => enhanceItemFields(document), 0);   // cuando ya está cargado todo el script (parseLines va más abajo)

// ---------- Minijuegos: Gun Game ----------
const gg = { data: null };
async function loadGunGame() {
  try { gg.data = await api('/gungame'); } catch (e) { toast(e.message, true); return; }
  renderGunGame();
}
function renderGunGame() {
  const d = gg.data, s = d.settings, f = $('#ggForm').elements, st = d.status;
  enhanceItemFields($('#ggForm'));
  f.enabled.checked = !!s.enabled; f.meleeDemote.checked = !!s.meleeDemote;
  f.radius.value = s.radius; f.mags.value = s.mags;
  f.arena.value = s.arena;
  const mons = d.monuments.length ? d.monuments : (s.monument ? [s.monument] : []);
  f.monument.innerHTML = `<option value="">${esc(t('gg.pickMonument'))}</option>` + mons.map(m => `<option ${m === s.monument ? 'selected' : ''}>${esc(m)}</option>`).join('');
  f.weapons.value = (s.weapons || []).join('\n');
  f.attire.value = (s.attire || []).map(it => `${it.s} ${it.a}`).join('\n');
  f.reward.value = (s.reward || []).map(it => `${it.s} ${it.a}`).join('\n');
  ggArena();
  $('#ggPveWarn').hidden = !(d.pve && s.enabled);
  $('#ggState').textContent = t(st?.on ? 'gg.st.on' : s.enabled ? (st && !st.hasCenter ? 'gg.st.noArena' : 'gg.st.waiting') : 'gg.st.off');
  $('#ggState').className = 'tag ' + (st?.on ? 'tag--ok' : s.enabled ? 'tag--busy' : '');
  // En directo: jugadores por nivel y campeones
  if (!st) { $('#ggLive').innerHTML = `<p class="muted">${esc(t(d.bridge ? 'gg.noStatus' : 'pve.needBridge'))}</p>`; return; }
  const players = [...(st.players || [])].sort((a, b) => b.level - a.level || b.kills - a.kills);
  $('#ggLive').innerHTML = `<p class="field-hint">${esc(st.where ? t('gg.where', { w: st.where }) : t('gg.st.noArena'))} · ${esc(t('gg.rounds', { n: st.rounds || 0 }))}</p>`
    + `<h4 class="pve-sub">${esc(t('gg.players'))}</h4>` + (players.length ? `<ol class="gg-list">${players.map(p => `<li><span>${esc(p.name)}</span><b>${esc(t('gg.lvl', { n: p.level, max: st.weapons }))}</b><small>${esc(t('gg.kills', { n: p.kills }))}</small></li>`).join('')}</ol>` : `<p class="muted">${esc(t('gg.nobody'))}</p>`)
    + `<h4 class="pve-sub">${esc(t('gg.top'))}</h4>` + ((st.top || []).length ? `<ol class="gg-list">${st.top.map(p => `<li><span>${esc(p.name)}</span><b>${esc(t('gg.wins', { n: p.wins }))}</b></li>`).join('')}</ol>` : `<p class="muted">${esc(t('gg.noWins'))}</p>`)
    + ((st.unknown || []).length ? `<p class="callout callout--warn">${esc(t('gg.unknownItems', { list: st.unknown.join(', ') }))}</p>` : '');
}
function ggArena() {
  const f = $('#ggForm').elements, s = gg.data?.settings || {};
  const point = f.arena.value === 'point';
  $('#ggMonWrap').hidden = point;
  $('#ggPoint').hidden = !point;
  $('#ggPoint').textContent = point ? (s.x || s.z ? t('gg.pointSet', { x: Math.round(s.x), z: Math.round(s.z) }) : t('gg.pointNone')) : '';
}
$('#ggForm').addEventListener('change', (e) => { if (e.target.name === 'arena') ggArena(); });
$('#ggForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget.elements;
  const lines = (v) => parseLines(v).map(([s, a]) => ({ s, a: +a || 1 }));
  const body = { enabled: f.enabled.checked, arena: f.arena.value, monument: f.monument.value, radius: +f.radius.value, mags: +f.mags.value, meleeDemote: f.meleeDemote.checked,
    weapons: parseLines(f.weapons.value).map(([s]) => s), attire: lines(f.attire.value), reward: lines(f.reward.value) };
  const r = await act(() => api('/gungame', { method: 'PUT', body }), t('gg.saved'));
  if (r) { gg.data = r; renderGunGame(); }
});
$('#ggReset').onclick = async () => { const r = await act(() => api('/gungame/reset', { body: {} }), t('gg.resetDone')); if (r) { gg.data = r; renderGunGame(); } };
$('#ggResetWins').onclick = async () => {
  if (!await confirmDialog({ title: t('gg.resetWins'), body: t('gg.resetWinsBody'), confirm: t('gg.resetWins'), danger: true })) return;
  const r = await act(() => api('/gungame/resetwins', { body: {} }), t('gg.resetWinsDone')); if (r) { gg.data = r; renderGunGame(); }
};

// ---------- Servidores guardados (uno encendido cada vez) ----------
const srv = { data: null };
async function loadServers() {
  try { srv.data = await api('/servers'); } catch (e) { toast(e.message, true); return; }
  renderServers();
}
function renderServers() {
  const d = srv.data, running = d.status !== 'stopped';
  $('#srvList').innerHTML = d.list.map(s => `<article class="srv-card${s.active ? ' is-active' : ''}" data-id="${esc(s.id)}">
      <div class="srv-main">
        <div class="srv-name"><b>${esc(s.name)}</b>${s.active ? `<span class="tag tag--ok">${esc(t('srv.active'))}</span>` : ''}${s.remote ? `<span class="tag">${esc(t('srv.remote'))}</span>` : ''}</div>
        <div class="srv-meta">${[s.hostname && s.hostname !== s.name ? s.hostname : '', s.worldsize ? t('srv.map', { n: fmtNum(s.worldsize) }) : '', s.maxplayers ? t('srv.players', { n: s.maxplayers }) : '',
          s.framework && s.framework !== 'none' ? s.framework[0].toUpperCase() + s.framework.slice(1) : '', s.template ? t('wz.t.' + s.template) : ''].filter(Boolean).map(esc).join(' · ')}</div>
        <div class="srv-folder"><code>${esc(s.folder)}</code> · ${esc(t(s.remote ? 'srv.remoteHint' : s.installed ? 'srv.installed' : 'srv.notInstalled'))}</div>
      </div>
      <div class="srv-actions">
        ${s.active ? '' : `<button type="button" class="btn btn-primary btn-sm" data-use data-perm="server.control" ${running ? `disabled title="${esc(t('srv.stopFirst'))}"` : ''}>${ic('play')}<span>${esc(t('srv.use'))}</span></button>`}
        <button type="button" class="btn btn-sm" data-rename data-perm="server.config">${esc(t('srv.rename'))}</button>
        ${s.active ? '' : `<button type="button" class="btn btn-quiet btn-sm" data-del data-perm="server.config">${ic('trash')}<span>${esc(t('common.delete'))}</span></button>`}
      </div></article>`).join('')
    + (running ? `<p class="callout callout--warn srv-running">${esc(t('srv.runningHint'))}</p>` : '');
  applyPerms($('#srvList'));
}
$('#srvForm').addEventListener('change', (e) => { if (e.target.name === 'mode') $('#srvFolderWrap').hidden = e.target.value !== 'existing'; });
$('#srvForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget.elements, mode = f.mode.value;
  const r = await act(() => api('/servers', { body: { name: f.name.value.trim(), mode, folder: f.folder.value.trim() } }), t(mode === 'existing' ? 'srv.addedExisting' : 'srv.added'));
  if (r) { srv.data = r; renderServers(); e.currentTarget.reset(); $('#srvFolderWrap').hidden = true; }
});
$('#srvList').addEventListener('click', async (e) => {
  const card = e.target.closest('.srv-card'); if (!card) return;
  const s = srv.data.list.find(x => x.id === card.dataset.id); if (!s) return;
  if (e.target.closest('[data-use]')) {
    if (!await confirmDialog({ title: t('srv.useTitle', { name: s.name }), body: t('srv.useBody'), confirm: t('srv.use') })) return;
    const r = await act(() => api(`/servers/${encodeURIComponent(s.id)}/use`, { body: {} }));
    if (!r) return;
    toast(t('srv.switching', { name: s.name }));
    document.body.classList.add('is-switching');
    // El panel se reinicia: se recarga en cuanto vuelve a responder
    const wait = async () => { try { await fetch('/api/servers', { cache: 'no-store' }); location.reload(); } catch { setTimeout(wait, 1500); } };
    setTimeout(wait, 4000);
  } else if (e.target.closest('[data-rename]')) {
    const name = await promptDialog({ title: t('srv.rename'), label: t('srv.renamePrompt'), value: s.name, confirm: t('common.save') });
    if (!name || name.trim() === s.name) return;
    const r = await act(() => api(`/servers/${encodeURIComponent(s.id)}`, { method: 'PUT', body: { name: name.trim() } }), t('srv.renamed'));
    if (r) { srv.data = r; renderServers(); }
  } else if (e.target.closest('[data-del]')) {
    const files = s.folder && (s.installed || s.folder.includes('servers'));
    const ok = await confirmDialog({ title: t('srv.delTitle', { name: s.name }), body: t(files ? 'srv.delBodyFiles' : 'srv.delBody', { dir: s.folder }), confirm: t(files ? 'srv.delFiles' : 'srv.delOnly'), danger: true });
    if (!ok) return;
    const r = await act(() => api(`/servers/${encodeURIComponent(s.id)}${files ? '?files=1' : ''}`, { method: 'DELETE' }), t(files ? 'srv.deletedFiles' : 'srv.deleted'));
    if (r) { srv.data = r; renderServers(); }
  }
});

// ---------- Asistente «Crear mi partida» ----------
const wz = { data: null, step: 1, tpl: null, size: 'auto', result: null, promoChecked: false };
const WZ_ICON = { vanilla: 'rock', friends: 'campfire', pve: 'hazmatsuit', creative: 'building.planner' };
const gbTxt = (n) => String(n).replace('.', LANG === 'en' ? '.' : ',');
async function wzPromo() {
  if (wz.promoChecked || !can('server.config')) return;
  wz.promoChecked = true;
  try { const d = await api('/wizard'); $('#wzPromo').hidden = d.done || d.remote; } catch {}
}
async function loadWizard() {
  try { wz.data = await api('/wizard' + ($('#wzPlay').checked ? '?play=1' : '')); } catch (e) { toast(e.message, true); return; }
  if (!wz.tpl) wz.tpl = wz.data.last || wz.data.recommended || 'friends';
  if (!$('#wzName').value) $('#wzName').value = wz.data.hostname || '';
  renderWizard();
}
function renderWizard() {
  const d = wz.data;
  $('#wzNote').hidden = !d.remote; $('#wzNoteText').textContent = d.remote ? t('wz.remote') : '';
  $$('#wzSteps li').forEach(li => { const n = +li.dataset.step; li.classList.toggle('is-on', n === wz.step); li.classList.toggle('is-done', n < wz.step || wz.step === 4); });
  $$('.wz-page').forEach(p => p.hidden = +p.dataset.page !== wz.step);
  $('#wzNav').hidden = wz.step === 4;
  $('#wzBack').hidden = wz.step === 1;
  $('#wzNext').textContent = t(wz.step === 3 ? 'wz.create' : 'wz.next');
  $('#wzNext').disabled = d.remote || !can('server.config');
  // Paso 1: plantillas
  $('#wzCards').innerHTML = d.templates.map(tp => `<button type="button" class="wz-card${tp.id === wz.tpl ? ' is-on' : ''}" role="radio" aria-checked="${tp.id === wz.tpl}" data-tpl="${tp.id}">
      <img src="${esc(iconUrl(WZ_ICON[tp.id]))}" alt="" onerror="this.style.visibility='hidden'">
      <b>${esc(t('wz.t.' + tp.id))}</b>${d.recommended === tp.id ? `<span class="tag tag--ok">${esc(t('wz.recommended'))}</span>` : ''}
      <p>${esc(t('wz.t.' + tp.id + '.desc'))}</p>
      <ul>${[t('wz.f.rates', { x: tp.rates }), t('wz.f.players', { n: tp.players }), tp.protection ? t('wz.f.protection') : t('wz.f.pvp'),
        tp.boss || tp.zombies ? t('wz.f.events') : '', tp.skills ? t('wz.f.skills') : '', tp.quests ? t('wz.f.quests') : '', tp.kits.length ? t('wz.f.kits', { k: tp.kits.join(', ') }) : ''].filter(Boolean).map(x => `<li>${esc(x)}</li>`).join('')}</ul></button>`).join('');
  // Paso 2: tamaños con la memoria estimada
  const sizes = [['auto', d.autoSize], ...Object.entries(d.sizes)];
  $('#wzSizes').innerHTML = sizes.map(([k, ws]) => `<label class="wz-opt"><input type="radio" name="wzSize" value="${k}" ${k === wz.size ? 'checked' : ''}><span><b>${esc(t('wz.sz.' + k, { n: fmtNum(ws) }))}</b><small>${esc(t('wz.szHint', { gb: gbTxt(Math.round((2 + Math.pow(ws / 1000, 2) * 0.5) * 10) / 10) }))}${k !== 'auto' && ws > d.autoSize ? ' · ' + esc(t('wz.szTooBig')) : ''}</small></span></label>`).join('');
  const lowTips = d.lowspec.tips.filter(x => x.fixable && !['worldsize', 'maxplayers'].includes(x.id));
  $('#wzLowWrap').hidden = d.lowspec.tier === 'high' || !lowTips.length;
  $('#wzLowHint').textContent = lowTips.map(x => t('ls.t.' + x.id + '.title')).join(' · ');
  // Paso 3: resumen
  if (wz.step === 3) {
    const tp = d.templates.find(x => x.id === wz.tpl), who = $('input[name="wzWho"]:checked').value;
    const ws = wz.size === 'auto' ? d.autoSize : d.sizes[wz.size];
    $('#wzReview').innerHTML = [
      [t('wz.r.template'), t('wz.t.' + tp.id)], [t('wz.r.name'), $('#wzName').value.trim() || d.hostname],
      [t('wz.r.map'), t('wz.r.mapVal', { n: fmtNum(ws) })], [t('wz.r.who'), t(who === 'friends' ? 'wz.whoFriends' : 'wz.whoPublic') + (who === 'friends' && !d.friendsCount ? ' · ' + t('wz.r.noFriends') : '')],
      [t('wz.r.rates'), t('wz.f.rates', { x: tp.rates })], [t('wz.r.extras'), [tp.protection ? t('wz.f.protection') : t('wz.f.pvp'), tp.boss || tp.zombies ? t('wz.f.events') : '', tp.skills ? t('wz.f.skills') : '', tp.quests ? t('wz.f.quests') : ''].filter(Boolean).join(' · ')],
      ...(!$('#wzLowWrap').hidden && $('#wzLow').checked ? [[t('wz.r.low'), $('#wzLowHint').textContent]] : []),
    ].map(([k, v]) => `<li><span>${esc(k)}</span><b>${esc(v)}</b></li>`).join('') + `<li class="wz-warn">${ic('alert')}<span>${esc(t('wz.r.overwrite'))}</span></li>`;
  }
  // Paso 4: hecho
  if (wz.step === 4 && wz.result) {
    const r = wz.result;
    $('#wzDoneText').textContent = t('wz.doneText', { t: t('wz.t.' + r.template), n: fmtNum(r.size), p: r.players });
    $('#wzNotes').innerHTML = r.notes.map(n => `<li class="${n === 'lowspec' ? 'wz-ok' : 'wz-warn'}">${ic(n === 'lowspec' ? 'check' : 'alert')}<span>${esc(t('wz.n.' + n))}</span></li>`).join('');
    const st = wz.data.status, acts = [];
    if (r.notes.includes('install')) acts.push(`<button type="button" class="btn btn-primary" data-goto="install">${esc(t('wz.a.install'))}</button>`);
    else if (st === 'stopped') acts.push(`<button type="button" class="btn btn-primary" id="wzStart">${ic('play')}<span>${esc(t('wz.a.start'))}</span></button>`);
    else if (r.notes.includes('restart') || r.notes.includes('mapWipe')) acts.push(`<button type="button" class="btn btn-primary" data-goto="${r.notes.includes('mapWipe') ? 'wipes' : 'dashboard'}">${esc(t(r.notes.includes('mapWipe') ? 'wz.a.wipe' : 'wz.a.dashboard'))}</button>`);
    acts.push(`<button type="button" class="btn" data-goto="friends">${esc(t('wz.a.friends'))}</button>`);
    if (r.notes.includes('needOxide')) acts.push(`<button type="button" class="btn" data-goto="install">${esc(t('wz.a.oxide'))}</button>`);
    acts.push(`<button type="button" class="btn btn-quiet" id="wzAgain">${esc(t('wz.a.again'))}</button>`);
    $('#wzDoneActions').innerHTML = acts.join('');
  }
}
$('#wzCards').addEventListener('click', (e) => { const c = e.target.closest('[data-tpl]'); if (!c) return; wz.tpl = c.dataset.tpl; renderWizard(); });
$('#wzSizes').addEventListener('change', (e) => { wz.size = e.target.value; });
$('#wzPlay').onchange = loadWizard;
$('#wzBack').onclick = () => { wz.step = Math.max(1, wz.step - 1); renderWizard(); };
$('#wzNext').onclick = async () => {
  if (wz.step < 3) { wz.step++; renderWizard(); return; }
  const body = { template: wz.tpl, hostname: $('#wzName').value.trim(), who: $('input[name="wzWho"]:checked').value, size: wz.size, play: $('#wzPlay').checked, lowspec: !$('#wzLowWrap').hidden && $('#wzLow').checked };
  $('#wzNext').disabled = true;
  const r = await act(() => api('/wizard', { body }));
  $('#wzNext').disabled = false;
  if (!r) return;
  wz.result = r; wz.data = r.view; wz.step = 4; $('#wzPromo').hidden = true;
  renderWizard();
};
$('#wzDoneActions').addEventListener('click', async (e) => {
  if (e.target.closest('#wzAgain')) { wz.step = 1; wz.result = null; renderWizard(); return; }
  if (e.target.closest('#wzStart')) { if (await act(() => api('/server/start', { body: {} }), t('wz.started'))) go('dashboard'); }
});

// ---------- Equipo modesto: consejos de bajo consumo ----------
const ls = { data: null };
async function loadLowspec() {
  try { ls.data = await api('/lowspec' + ($('#lsPlay').checked ? '?play=1' : '')); } catch (e) { toast(e.message, true); return; }
  renderLowspec();
}
function renderLowspec() {
  const d = ls.data, gb = (n) => String(n).replace('.', LANG === 'en' ? '.' : ',');
  $('#lsTier').textContent = t('ls.tier.' + d.tier);
  $('#lsTier').className = 'tag ' + (d.tier === 'high' ? 'tag--ok' : d.tier === 'low' ? 'tag--err' : 'tag--busy');
  const pct = d.budget > 0 ? Math.min(100, Math.round(d.need / d.budget * 100)) : 100;
  $('#lsNeedBar').style.width = pct + '%';
  $('#lsNeedBar').className = d.fits ? (pct > 80 ? 'is-warn' : '') : 'is-bad';
  $('#lsMeterText').textContent = d.remote ? t('ls.remote') : t(d.customMap ? 'ls.meterCustom' : 'ls.meter', { need: gb(d.need), size: d.worldsize, budget: gb(d.budget), total: gb(d.totalGB), cpus: d.cpus, disk: d.diskGB === null ? '?' : gb(d.diskGB) });
  const fmtV = (tp, v) => tp.id === 'priority' ? t(v ? 'common.yes' : 'common.no') : tp.id === 'worldsize' ? fmtNum(v) : String(v);
  $('#lsTips').innerHTML = d.tips.length ? d.tips.map(tp => `<li class="sev-${tp.sev}">
      ${tp.fixable ? `<label class="check"><input type="checkbox" data-ls="${tp.id}" checked></label>` : ic('alert')}
      <div><b>${esc(t('ls.t.' + tp.id + '.title', tp.p))}</b>${tp.fixable ? ` <span class="ls-change">${esc(fmtV(tp, tp.current))} → <b>${esc(fmtV(tp, tp.suggested))}</b></span>` : ''}
      <p>${esc(t('ls.t.' + tp.id + '.body', Object.fromEntries(Object.entries(tp.p).map(([k, v]) => [k, typeof v === 'number' ? gb(v) : v]))))}</p></div></li>`).join('')
    : `<li><span></span><p class="empty">${esc(t(d.remote ? 'ls.remoteTips' : 'ls.allGood'))}</p></li>`;
  $('#lsApply').hidden = !d.tips.some(tp => tp.fixable);
  applyPerms($('#lsPanel'));
}
$('#lsPlay').onchange = loadLowspec;
$('#lsApply').onclick = async () => {
  const ids = $$('#lsTips [data-ls]:checked').map(i => i.dataset.ls);
  if (!ids.length) return toast(t('ls.nothing'), true);
  const r = await act(() => api('/lowspec', { body: { ids, play: $('#lsPlay').checked } }));
  if (!r) return;
  ls.data = r; renderLowspec();
  toast(t(r.restart ? 'ls.appliedRestart' : 'ls.applied', { n: r.applied.length }));
};
$('#pfPriority').onchange = async (e) => {
  const r = await act(() => api('/perf', { method: 'PUT', body: { highPriority: e.target.checked } }), t(e.target.checked ? 'pf.priorityOn' : 'pf.priorityOff'));
  if (r) { pf.data = r; renderPerf(); } else e.target.checked = !e.target.checked;
};
$('#pfFastBoot').onchange = async (e) => {
  const r = await act(() => api('/perf', { method: 'PUT', body: { fastBoot: e.target.checked } }), t(e.target.checked ? 'pf.fastBootOn' : 'pf.fastBootOff'));
  if (r) { pf.data = r; renderPerf(); } else e.target.checked = !e.target.checked;
};
$('#perfForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements, body = {};
  for (const k of ['fpsMin', 'fpsMinutes', 'ramPct', 'hangMinutes']) body[k] = +f[k].value;
  for (const k of ['enabled', 'autoRestartHang', 'autoRestartFps', 'discord']) body[k] = f[k].checked;
  const r = await act(() => api('/perf', { method: 'PUT', body }), t('pf.saved'));
  if (r) { pf.data = r; renderPerf(); }
};
function onPerf(ev) {
  toast(t('pf.ev.' + ev.code + '.title', ev.p), ev.sev !== 'low');
  if (state.view === 'perf') loadPerf();
  else if (ev.sev !== 'low') $('#navPerf').textContent = '!';
}

// ======================================================================
// Bot de Discord
// ======================================================================
const dcS = { data: null, timer: null };
async function loadDiscord() {
  try { dcS.data = await api('/discord'); } catch (e) { toast(e.message, true); return; }
  renderDiscord();
  clearInterval(dcS.timer);
  dcS.timer = setInterval(async () => {
    if (state.view !== 'discord') return clearInterval(dcS.timer);
    try { dcS.data = await api('/discord'); renderDiscordStatus(); } catch {}
  }, 4000);
}
function renderDiscordStatus() {
  const d = dcS.data, st = d.state;
  const box = $('#dcStatus');
  const status = !d.settings.enabled ? 'off' : st.status;
  box.dataset.st = status;
  $('#dcState').textContent = t('dc.st.' + status, { name: st.user || '' });
  $('#dcDetail').textContent = status === 'error' ? (st.error || '') : status === 'ready' ? t(st.guildId ? 'dc.readyGuild' : 'dc.readyGlobal') : status === 'off' ? t('dc.offHint') : '';
  $('#dcInvite').hidden = !d.invite;
  if (d.invite) $('#dcInvite').href = d.invite;
}
function renderDiscord() {
  const s = dcS.data.settings, f = $('#dcForm').elements;
  for (const k of ['enabled', 'relayToDiscord', 'relayToGame', 'commands', 'presence']) f[k].checked = !!s[k];
  f.chatChannelId.value = s.chatChannelId || '';
  f.token.value = '';
  f.token.placeholder = s.hasToken ? s.tokenHint : '';
  $('#dcTokenHint').textContent = t(s.hasToken ? 'dc.tokenSaved' : 'dc.tokenHint');
  $('#dcClear').hidden = !s.hasToken;
  renderDiscordStatus();
  applyPerms($('[data-section="discord"]'));
}
$('#dcForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements, body = { chatChannelId: f.chatChannelId.value.trim() };
  for (const k of ['enabled', 'relayToDiscord', 'relayToGame', 'commands', 'presence']) body[k] = f[k].checked;
  if (f.token.value.trim()) body.token = f.token.value.trim();
  const r = await act(() => api('/discord', { method: 'PUT', body }), t('dc.saved'));
  if (r) { dcS.data = r; renderDiscord(); setTimeout(loadDiscord, 3000); }
};
$('#dcClear').onclick = async () => {
  if (!await confirmDialog({ title: t('dc.clearToken'), body: esc(t('dc.clearBody')), confirm: t('dc.clearToken'), danger: true })) return;
  const r = await act(() => api('/discord', { method: 'PUT', body: { clearToken: true, enabled: false } }), t('dc.saved'));
  if (r) { dcS.data = r; renderDiscord(); }
};

// ======================================================================
// Tickets de reportes F7
// ======================================================================
const tk = { status: 'active', data: null };
const tkKind = (k) => (STR['tk.kind.' + k] || BASE['tk.kind.' + k] ? t('tk.kind.' + k) : k);
function setTicketBadge(c) {
  if (!c) return;
  const n = (c.open || 0);
  $('#navTickets').textContent = n || '';
  $('#navTickets').title = t('tk.badge', { o: c.open || 0, p: c.progress || 0 });
}
async function loadTickets() {
  $$('#tkFilter button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.st === tk.status)));
  try { tk.data = await api('/tickets?status=' + tk.status); } catch (e) { toast(e.message, true); return; }
  setTicketBadge(tk.data.counts);
  const c = tk.data.counts;
  $('#tkKpis').innerHTML = [
    ['open', c.open, 'tk.k.open'], ['progress', c.progress, 'tk.k.progress'],
    ['multi', tk.data.items.filter(x => x.status !== 'closed' && x.reporters > 1).length, 'tk.k.multi'],
  ].map(([k, v, l]) => `<div class="tk-kpi tk-kpi--${k}"><b>${fmtNum(v)}</b><span>${esc(t(l))}</span></div>`).join('');
  const tb = $('#tkTable tbody');
  tb.innerHTML = tk.data.items.length ? tk.data.items.map(x => `
    <tr class="tk-row" data-ticket="${x.id}" tabindex="0">
      <td class="num"><b>${x.id}</b></td>
      <td class="who"><b>${esc(x.target.name)}</b><small><code>${esc(x.target.id)}</code></small></td>
      <td><span class="tk-rep${x.reporters > 1 ? ' tk-rep--multi' : ''}">${esc(tn('tk.repN', x.reports) + ' · ' + tn('tk.repBy', x.reporters))}</span></td>
      <td class="tk-reason">${esc(x.lastSubject || '—')}${x.kinds.length ? `<small>${x.kinds.map(k => esc(tkKind(k))).join(' · ')}</small>` : ''}</td>
      <td>${x.assignee ? esc(x.assignee) : `<span class="muted">${esc(t('tk.unassigned'))}</span>`}</td>
      <td><span title="${esc(fmtDate(x.updated))}">${esc(t('tk.ago', { d: fmtDur((Date.now() - (x.closed?.t || x.updated)) / 1000) }))}</span></td>
      <td><span class="tag tk-st tk-st--${x.status}">${esc(x.status === 'closed' ? t('tk.res.' + x.closed.resolution) : t('tk.st.' + x.status))}</span></td>
    </tr>`).join('') : `<tr class="empty"><td colspan="7"><b>${esc(t(tk.status === 'closed' ? 'tk.emptyClosed' : 'tk.empty'))}</b>${esc(t('tk.emptySub'))}</td></tr>`;
}
$$('#tkFilter button').forEach(b => b.onclick = () => { tk.status = b.dataset.st; loadTickets(); });
document.addEventListener('click', (e) => { const r = e.target.closest('[data-ticket]'); if (r && !e.target.closest('a,button')) openTicket(r.dataset.ticket); });
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches?.('[data-ticket]')) openTicket(e.target.dataset.ticket); });

function ticketBody(d) {
  const mod = d.mod || {}, pl = d.player || {};
  const reps = d.reports.slice().reverse().map(r => `
    <li><div class="tk-rh"><b>${esc(r.reporterName || r.reporter)}</b>${r.kind ? `<span class="tag">${esc(tkKind(r.kind))}</span>` : ''}<small>${esc(fmtDate(r.t))}</small></div>
    ${r.subject ? `<p class="tk-subj">${esc(r.subject)}</p>` : ''}${r.message ? `<p class="tk-msg">${esc(r.message)}</p>` : ''}</li>`).join('');
  const coms = d.comments.map(c => `<li class="${c.system ? 'tk-sys' : ''}"><div class="tk-rh"><b>${esc(c.by)}</b><small>${esc(fmtDate(c.t))}</small></div><p>${esc(c.system ? t('tk.sys.' + c.system) : c.text)}</p></li>`).join('');
  const facts = [
    [t('tk.f.reportsTotal'), fmtNum(pl.totals?.reports || d.reports.length)],
    [t('tk.f.warnings'), fmtNum((mod.warnings || []).length)],
    [t('tk.f.alerts'), fmtNum((pl.alerts || []).length)],
    [t('tk.f.state'), pl.banned ? t('tk.banned') : mod.tempban ? t('tk.tempbanned') : mod.mute ? t('tk.muted') : t('tk.clean')],
  ].map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
  const closed = d.status === 'closed';
  const canClose = can('players.moderate');
  return `
    <div class="tk-detail">
      <div class="tk-top">
        <div><span class="tag tk-st tk-st--${d.status}">${esc(closed ? t('tk.res.' + d.closed.resolution) : t('tk.st.' + d.status))}</span>
        <span class="muted">${esc(t('tk.openedAt', { d: fmtDate(d.created) }))}${d.assignee ? ' · ' + esc(t('tk.assignedTo', { u: d.assignee })) : ''}</span></div>
        <button type="button" class="btn btn-sm" data-hist="${esc(d.target.id)}"><svg class="i"><use href="#i-eye"/></svg>${esc(t('tk.history'))}</button>
      </div>
      <dl class="facts facts--inline">${facts}</dl>
      ${closed ? `<p class="tk-closedline">${esc(t('tk.closedBy', { u: d.closed.by, d: fmtDate(d.closed.t) }))}${d.closed.note ? ' — ' + esc(d.closed.note) : ''}</p>` : ''}
      <div class="tk-cols">
        <div><h4>${esc(t('tk.reportsTitle', { n: d.reports.length }))}</h4><ul class="tk-feed">${reps}</ul></div>
        <div><h4>${esc(t('tk.commentsTitle'))}</h4><ul class="tk-feed">${coms || `<li class="tk-sys"><p>${esc(t('tk.noComments'))}</p></li>`}</ul>
          ${canClose ? `<div class="tk-comment"><textarea id="tkCom" rows="2" maxlength="2000" placeholder="${esc(t('tk.commentPh'))}"></textarea><button type="button" class="btn btn-sm" id="tkComBtn">${esc(t('tk.comment'))}</button></div>` : ''}
        </div>
      </div>
      ${!closed && canClose ? `
      <div class="tk-close">
        <h4>${esc(t('tk.closeTitle'))}</h4>
        <div class="grid-fields">
          <label class="field"><span>${esc(t('tk.resolution'))}</span><select id="tkRes">${['none', 'warn', 'mute', 'kick', 'tempban', 'ban'].map(r => `<option value="${r}"${(['kick'].includes(r) && !can('players.kick')) || (['tempban', 'ban'].includes(r) && !can('players.ban')) ? ' disabled' : ''}>${esc(t('tk.res.' + r))}</option>`).join('')}</select></label>
          <label class="field" id="tkMinWrap" hidden><span>${esc(t('tk.minutes'))}</span><input id="tkMin" type="number" min="1" value="1440"></label>
        </div>
        <label class="field"><span>${esc(t('tk.closeNote'))}</span><input id="tkNote" maxlength="120" placeholder="${esc(t('tk.closeNotePh'))}"></label>
        <label class="switch"><input type="checkbox" id="tkNotify" checked><span class="switch-ui"></span><span>${esc(t('tk.notify'))}</span></label>
      </div>` : ''}
    </div>`;
}
async function openTicket(id) {
  let d = await act(() => api('/tickets/' + id)); if (!d || d === true) return;
  const actions = [];
  const closed = d.status === 'closed';
  if (can('players.moderate')) {
    if (closed) actions.push({ label: t('tk.reopen'), cls: 'btn-quiet', value: 'reopen' });
    else {
      actions.push(d.assignee === state.me.username ? { label: t('tk.unassign'), cls: 'btn-quiet', value: 'unassign' } : { label: t('tk.assignMe'), cls: 'btn-quiet', value: 'assign' });
      actions.push({ label: t('tk.closeBtn'), cls: 'btn-primary', get: () => ({ act: 'close', resolution: $('#tkRes').value, minutes: Number($('#tkMin').value), note: $('#tkNote').value, notify: $('#tkNotify').checked }) });
    }
  }
  actions.unshift({ label: t('common.close'), cls: 'btn-quiet', value: null });
  const p = openDialog({ title: t('tk.dlgTitle', { n: d.id, name: d.target.name }), body: ticketBody(d), wide: true, actions });
  const res = $('#tkRes');
  if (res) res.onchange = () => { $('#tkMinWrap').hidden = !['mute', 'tempban'].includes(res.value); $('#tkMin').value = res.value === 'mute' ? 30 : 1440; };
  const cb = $('#tkComBtn');
  if (cb) cb.onclick = async () => {
    const r = await act(() => api(`/tickets/${id}/comment`, { body: { text: $('#tkCom').value } }));
    if (r && r !== true) { closeDialog(null); openTicket(id); }
  };
  const v = await p;
  if (!v) return;
  if (v === 'assign' || v === 'unassign' || v === 'reopen') {
    await act(() => api(`/tickets/${id}/${v}`, { body: {} }), t('tk.ok.' + v));
  } else if (v.act === 'close') {
    if (v.resolution === 'ban' && !await confirmDialog({ title: t('tk.res.ban'), body: esc(t('tk.banConfirm', { name: d.target.name })), confirm: t('tk.res.ban'), danger: true })) return openTicket(id);
    const r = await act(() => api(`/tickets/${id}/close`, { body: v }));
    if (r && r !== true) toast(t(r.notified ? 'tk.ok.closedNotified' : 'tk.ok.closed', { n: r.notified }));
  }
  if (state.view === 'tickets') loadTickets();
}

// ======================================================================
// VIP con caducidad
// ======================================================================
const vp = { data: null, timer: null };
async function loadVip() {
  try { vp.data = await api('/vip'); } catch (e) { toast(e.message, true); return; }
  renderVip();
  api('/players').then(l => { $('#vipPlayers').innerHTML = (l || []).map(p => `<option value="${esc(p.SteamID)}">${esc(p.DisplayName)}</option>`).join(''); }).catch(() => {});
  clearInterval(vp.timer);
  vp.timer = setInterval(() => { if (state.view !== 'vip') return clearInterval(vp.timer); renderVipTable(); }, 30000);
}
function renderVipTable() {
  const g = vp.data.grants, tb = $('#vipTable tbody');
  $('#vipCount').textContent = t('vip.count', { n: g.length });
  $('#navVip').textContent = g.length || '';
  tb.innerHTML = g.length ? g.map(x => {
    const left = x.until ? (x.until - Date.now()) / 1000 : null;
    const ends = x.until ? `<b>${esc(left > 0 ? fmtDur(left) : t('vip.expiringNow'))}</b><small>${esc(fmtDate(x.until))}</small>` : `<b>${esc(t('vip.permanent'))}</b>`;
    const flags = x.pendingRemove ? `<span class="tag tag--busy">${esc(t('vip.pendingRemove'))}</span>` : !x.synced ? `<span class="tag tag--busy" title="${esc(t('vip.unsyncedHint'))}">${esc(t('vip.unsynced'))}</span>` : '';
    return `<tr class="${x.expiring ? 'vip-soon' : ''}">
      <td class="who"><b>${esc(x.name)}</b><small><code>${esc(x.steamid)}</code></small></td>
      <td><span class="tag vip-group">${esc(x.group)}</span> ${flags}</td>
      <td class="vip-ends">${ends}</td>
      <td><span title="${esc(fmtDate(x.since))}">${esc(x.by)}</span>${x.note ? `<small>${esc(x.note)}</small>` : ''}</td>
      <td class="row-actions" data-perm="perms">
        <button class="btn btn-sm" data-vip-ext="${esc(x.steamid)}" data-group="${esc(x.group)}" data-name="${esc(x.name)}"><svg class="i"><use href="#i-plus"/></svg>${esc(t('vip.extend'))}</button>
        <button class="btn btn-sm btn-quiet btn-icon" data-vip-del="${esc(x.steamid)}" data-group="${esc(x.group)}" data-name="${esc(x.name)}" title="${esc(t('vip.remove'))}" aria-label="${esc(t('vip.remove'))}"><svg class="i"><use href="#i-trash"/></svg></button>
      </td></tr>`;
  }).join('') : `<tr class="empty"><td colspan="5"><b>${esc(t('vip.empty'))}</b>${esc(t('vip.emptySub'))}</td></tr>`;
  applyPerms($('#vipTable'));
}
function renderVip() {
  const s = vp.data.settings;
  $('#vipGroupSel').innerHTML = s.groups.map(g => `<option${g === s.defaultGroup ? ' selected' : ''}>${esc(g)}</option>`).join('');
  const gf = $('#vipGrant').elements;
  if (!gf.days.value) gf.days.value = s.defaultDays;
  const f = $('#vipSettings').elements;
  f.groups.value = s.groups.join(', '); f.defaultDays.value = s.defaultDays; f.warnHours.value = s.warnHours; f.notify.checked = !!s.notify; f.skipQueue.checked = !!s.skipQueue;
  $('#vipVanilla').hidden = state.status.framework !== 'none';
  renderVipTable();
  const h = vp.data.history;
  $('#vipHist').innerHTML = h.length ? h.slice(0, 30).map(x => `<li><div class="wp-date"><b>${esc(x.name)} · ${esc(x.group)}</b><small>${esc(fmtDate(x.ended))} · ${esc(t('vip.reason.' + (x.reason === 'expired' ? 'expired' : 'removed'), { u: x.by }))}</small></div></li>`).join('') : `<li class="wp-empty">${esc(t('vip.noHistory'))}</li>`;
  applyPerms($('[data-section="vip"]'));
}
$$('#vipPresets [data-days]').forEach(b => b.onclick = () => { $('#vipGrant').elements.days.value = b.dataset.days; });
$('#vipGrant').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const raw = f.player.value.trim();
  const opt = [...$('#vipPlayers').options].find(o => o.value === raw || o.textContent.toLowerCase() === raw.toLowerCase());
  const steamid = opt ? opt.value : raw;
  if (!/^\d{17}$/.test(steamid)) return toast(t('err.bad_steamid'), true);
  const days = Number(f.days.value);
  const r = await act(() => api('/vip', { body: { steamid, name: opt?.textContent, group: f.group.value, days, note: f.note.value } }), t(days === 0 ? 'vip.okPerm' : 'vip.ok', { n: days }));
  if (r && r !== true) { vp.data = r; f.player.value = ''; f.note.value = ''; renderVip(); }
};
$('#vipSettings').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const groups = f.groups.value.split(/[,\s]+/).map(x => x.trim()).filter(Boolean);
  const r = await act(() => api('/vip', { method: 'PUT', body: { groups, defaultGroup: groups[0], defaultDays: Number(f.defaultDays.value), warnHours: Number(f.warnHours.value), notify: f.notify.checked, skipQueue: f.skipQueue.checked } }), t('vip.saved'));
  if (r && r !== true) { vp.data = r; renderVip(); }
};
document.addEventListener('click', async (e) => {
  const ext = e.target.closest('[data-vip-ext]'), del = e.target.closest('[data-vip-del]');
  if (ext) {
    const v = await promptDialog({ title: t('vip.extendTitle', { name: ext.dataset.name }), label: t('vip.extendLabel'), value: String(vp.data.settings.defaultDays), confirm: t('vip.extend') });
    if (v === null) return;
    const r = await act(() => api('/vip', { body: { steamid: ext.dataset.vipExt, group: ext.dataset.group, name: ext.dataset.name, days: Number(v) } }), t('vip.extended'));
    if (r && r !== true) { vp.data = r; renderVip(); }
  }
  if (del) {
    if (!await confirmDialog({ title: t('vip.remove'), body: esc(t('vip.removeBody', { name: del.dataset.name, group: del.dataset.group })), confirm: t('vip.remove'), danger: true })) return;
    const r = await act(() => api(`/vip/${del.dataset.vipDel}/${encodeURIComponent(del.dataset.group)}`, { method: 'DELETE' }), t('vip.removed'));
    if (r && r !== true) { vp.data = r; renderVip(); }
  }
});

// ======================================================================
// Staff en el juego (/staff)
// ======================================================================
const sf = { data: null };
async function loadStaff() {
  try { sf.data = await api('/staff'); } catch (e) { toast(e.message, true); return; }
  renderStaff();
  api('/players').then(l => { $('#stfPlayers').innerHTML = (l || []).map(p => `<option value="${esc(p.SteamID)}">${esc(p.DisplayName)}</option>`).join(''); }).catch(() => {});
}
function renderStaff() {
  const d = sf.data, tb = $('#stfTable tbody');
  const w = $('#stfWarn');
  w.hidden = d.bridge;
  if (!d.bridge) w.innerHTML = t(d.rcon ? 'stf.noBridge' : 'stf.offline');
  tb.innerHTML = d.members.length ? d.members.map(m => `<tr>
      <td class="who"><b>${esc(m.name)}</b><small><code>${esc(m.steamid)}</code></small></td>
      <td><span class="tag stf-lvl stf-lvl--${m.level}">${esc(t('stf.lvl.' + m.level))}</span>${m.rust ? ` <span class="tag tag--ok" title="${esc(t('stf.rustTagHint'))}">${esc(t(m.level === 'admin' ? 'stf.rustOwner' : 'stf.rustMod'))}</span>` : ''}${m.synced ? '' : ` <span class="tag tag--busy" title="${esc(t('vip.unsyncedHint'))}">${esc(t('vip.unsynced'))}</span>`}</td>
      <td><span title="${esc(fmtDate(m.since))}">${esc(m.by)}</span><small>${esc(new Date(m.since).toLocaleDateString(locale()))}</small></td>
      <td class="row-actions" data-perm="perms">
        <button class="btn btn-sm" data-stf-level="${esc(m.steamid)}" data-to="${m.level === 'admin' ? 'mod' : 'admin'}" data-name="${esc(m.name)}">${esc(t(m.level === 'admin' ? 'stf.toMod' : 'stf.toAdmin'))}</button>
        <button class="btn btn-sm btn-quiet" data-stf-rust="${esc(m.steamid)}" data-level="${m.level}" data-on="${m.rust ? '0' : '1'}" data-name="${esc(m.name)}">${esc(t(m.rust ? 'stf.rustOff' : 'stf.rustOn'))}</button>
        <button class="btn btn-sm btn-quiet btn-icon" data-stf-del="${esc(m.steamid)}" data-name="${esc(m.name)}" title="${esc(t('stf.remove'))}" aria-label="${esc(t('stf.remove'))}"><svg class="i"><use href="#i-trash"/></svg></button>
      </td></tr>`).join('') : `<tr class="empty"><td colspan="4"><b>${esc(t('stf.empty'))}</b>${esc(t('stf.emptySub'))}</td></tr>`;
  applyPerms($('[data-section="staff"]'));
}
$('#stfForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const raw = f.player.value.trim();
  const opt = [...$('#stfPlayers').options].find(o => o.value === raw || o.textContent.toLowerCase() === raw.toLowerCase());
  const steamid = opt ? opt.value : raw;
  if (!/^\d{17}$/.test(steamid)) return toast(t('err.bad_steamid'), true);
  const r = await act(() => api('/staff', { body: { steamid, name: opt?.textContent, level: f.level.value, rust: f.rust.checked } }), f.rust.checked ? t('stf.addedRust') : t('stf.added'));
  if (r && r !== true) { sf.data = r; f.player.value = ''; renderStaff(); }
};
$('#stfSync').onclick = async () => { const r = await act(() => api('/staff/sync', { body: {} }), t('stf.synced')); if (r && r !== true) { sf.data = r; renderStaff(); } };
document.addEventListener('click', async (e) => {
  const lv = e.target.closest('[data-stf-level]'), del = e.target.closest('[data-stf-del]');
  const ru = e.target.closest('[data-stf-rust]');
  if (ru) {
    const on = ru.dataset.on === '1';
    const r = await act(() => api('/staff', { body: { steamid: ru.dataset.stfRust, name: ru.dataset.name, level: ru.dataset.level, rust: on } }), t(on ? 'stf.rustDone' : 'stf.rustRemoved'));
    if (r && r !== true) { sf.data = r; renderStaff(); }
  }
  if (lv) {
    const r = await act(() => api('/staff', { body: { steamid: lv.dataset.stfLevel, name: lv.dataset.name, level: lv.dataset.to } }), t('stf.changed'));
    if (r && r !== true) { sf.data = r; renderStaff(); }
  }
  if (del) {
    if (!await confirmDialog({ title: t('stf.remove'), body: esc(t('stf.removeBody', { name: del.dataset.name })), confirm: t('stf.remove'), danger: true })) return;
    const r = await act(() => api('/staff/' + del.dataset.stfDel, { method: 'DELETE' }), t('stf.removed'));
    if (r && r !== true) { sf.data = r; renderStaff(); }
  }
});

// ======================================================================
// Tienda (Tebex)
// ======================================================================
const sh = { data: null, timer: null };
const SH_EXAMPLES = [
  ['sh.ex.vip', 'scrapwarden.vip {id} vip 30'],
  ['sh.ex.group', 'oxide.usergroup add {id} vip'],
  ['sh.ex.perm', 'oxide.grant user {id} kits.vip'],
  ['sh.ex.item', 'inventory.giveto {id} rifle.ak 1'],
  ['sh.ex.say', 'say "{username} ❤"'],
];
async function loadStore() {
  try { sh.data = await api('/store'); } catch (e) { toast(e.message, true); return; }
  renderStore();
  clearInterval(sh.timer);
  sh.timer = setInterval(async () => {
    if (state.view !== 'store') return clearInterval(sh.timer);
    try { sh.data = await api('/store'); renderStoreStatus(); renderStoreTable(); } catch {}
  }, 10000);
}
function renderStoreStatus() {
  const d = sh.data, st = d.state, s = d.settings;
  const status = !s.enabled || !s.hasSecret ? 'off' : st.status;
  $('#shStatus').dataset.st = status === 'waiting' ? 'connecting' : status;
  $('#shState').textContent = t('sh.st.' + status, { name: st.account?.name || '' });
  const bits = [];
  if (status === 'error') bits.push(msgText(st.error));
  if (status === 'waiting') bits.push(t('sh.waitRcon'));
  if (st.lastCheck) bits.push(t('sh.lastCheck', { d: fmtTime(st.lastCheck) }));
  if (st.nextCheck && status !== 'off') bits.push(t('sh.nextCheck', { d: fmtTime(st.nextCheck) }));
  if (st.pending) bits.push(t('sh.pending', { n: st.pending }));
  if (status === 'off') bits.push(t('sh.offHint'));
  $('#shDetail').textContent = bits.join(' · ');
  $('#shCheck').hidden = status === 'off' || !can('server.config');
}
function renderStoreTable() {
  const d = sh.data;
  $('#shTotals').textContent = t('sh.totals', { n: d.totals.payments, c: d.totals.commands });
  const tb = $('#shTable tbody');
  tb.innerHTML = d.purchases.length ? d.purchases.map(p => `
    <tr>
      <td>${esc(fmtDate(p.t))}</td>
      <td class="who"><b>${esc(p.name || '—')}</b>${p.steamid ? `<small><code>${esc(p.steamid)}</code></small>` : ''}</td>
      <td>${p.payment != null ? `<code>#${esc(p.payment)}</code>` : '—'}</td>
      <td class="sh-lines">${p.commands.map(c => `<code class="${c.ok ? '' : 'is-bad'}" title="${esc(c.ok ? '' : msgText(c.error))}">${esc(c.line)}</code>`).join('')}</td>
      <td><span class="tag ${p.ok ? 'tag--ok' : p.retry ? 'tag--busy' : 'tag--err'}">${esc(t(p.ok ? 'sh.ok' : p.retry ? 'sh.retry' : 'sh.failed'))}</span></td>
    </tr>`).join('') : `<tr class="empty"><td colspan="5"><b>${esc(t('sh.empty'))}</b>${esc(t('sh.emptySub'))}</td></tr>`;
}
function renderStore() {
  const s = sh.data.settings, f = $('#shForm').elements;
  for (const k of ['enabled', 'announce', 'discord']) f[k].checked = !!s[k];
  $('#shVanilla').hidden = state.status.framework !== 'none';
  f.secret.value = '';
  f.secret.placeholder = s.hasSecret ? s.secretHint : '';
  $('#shSecretHint').textContent = t(s.hasSecret ? 'sh.secretSaved' : 'sh.secretHint');
  $('#shClear').hidden = !s.hasSecret;
  $('#shCmds').innerHTML = SH_EXAMPLES.map(([k, c]) => `<div class="sh-cmd"><span>${esc(t(k))}</span><code>${esc(c)}</code><button type="button" class="btn btn-sm btn-quiet btn-icon" data-copy="${esc(c)}" title="${esc(t('sh.copy'))}" aria-label="${esc(t('sh.copy'))}" data-perm-free>${ic('copy')}</button></div>`).join('');
  renderStoreStatus();
  renderStoreTable();
  applyPerms($('[data-section="store"]'));
}
$('#shForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements, body = {};
  for (const k of ['enabled', 'announce', 'discord']) body[k] = f[k].checked;
  if (f.secret.value.trim()) body.secret = f.secret.value.trim();
  if (body.enabled && !body.secret && !sh.data.settings.hasSecret) return toast(t('err.store_no_secret'), true);
  const r = await act(() => api('/store', { method: 'PUT', body }), t('sh.saved'));
  if (r && r !== true) { sh.data = r; renderStore(); setTimeout(loadStore, 3000); }
};
$('#shTest').onclick = async () => {
  const r = await act(() => api('/store/test', { body: { secret: $('#shForm').elements.secret.value.trim() } }));
  if (r && r !== true) toast(t('sh.testOk', { name: r.account.name || r.account.domain || '?', server: r.server || '—' }));
};
$('#shCheck').onclick = async () => {
  const r = await act(() => api('/store/check', { body: {} }), t('sh.checked'));
  if (r && r !== true) { sh.data = r; renderStoreStatus(); renderStoreTable(); }
};
$('#shClear').onclick = async () => {
  if (!await confirmDialog({ title: t('sh.clear'), body: esc(t('sh.clearBody')), confirm: t('sh.clear'), danger: true })) return;
  const r = await act(() => api('/store', { method: 'PUT', body: { clearSecret: true } }), t('sh.saved'));
  if (r && r !== true) { sh.data = r; renderStore(); }
};
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-copy]'); if (!b) return;
  try { await navigator.clipboard.writeText(b.dataset.copy); toast(t('sh.copied')); } catch { toast(b.dataset.copy); }
});

// ======================================================================
// Versión y aviso de actualizaciones
// ======================================================================
function renderUpdate(u) {
  if (!u) return;
  state.update = u;
  $('#railVer').textContent = 'v' + u.current; $('#railVer').title = 'Scrapwarden v' + u.current;
  $('#betaTag').hidden = !u.beta;
  $('#updBeta').hidden = !u.beta;
  $('#updPill').hidden = !u.available;
  if (u.available) { $('#updPill').href = u.url; $('#updPillText').textContent = t('upd.pill', { v: u.latest }); $('#updPill').title = t('upd.pillTitle', { v: u.latest, c: u.current }); }
  if (!$('#updState')) return;
  $('#updOn').checked = !!u.enabled;
  $('#usageOn').checked = !!u.usage;
  $('#updState').textContent = !u.enabled ? t('upd.off', { c: u.current })
    : u.available ? t('upd.availableLong', { v: u.latest, c: u.current })
    : u.error ? t('upd.error', { c: u.current })
    : t('upd.upToDate', { c: u.current });
  $('#updGet').hidden = !u.available;
  if (u.available) $('#updGet').href = u.url;
  renderSelfUpdate();
}
async function loadUpdate() { try { renderUpdate(await api('/update')); } catch {} }
// ---------- Actualizar con un botón ----------
let selfUpd = null;
async function loadSelfUpdate() { try { selfUpd = await api('/update/self'); renderSelfUpdate(); } catch {} }
function renderSelfUpdate() {
  const u = state.update, s = selfUpd;
  if (!u || !$('#updApply')) return;
  const note = $('#updSelf');
  $('#updApply').hidden = !u.available || !s || !!s.blocked || s.running;
  note.hidden = true;
  if (!s) return;
  if (s.running) { note.hidden = false; note.textContent = t('upd.self.' + (s.step || 'download'), { v: s.target }); }
  else if (s.error) { note.hidden = false; note.textContent = t('upd.self.failed'); }
  else if (u.available && s.blocked) { note.hidden = false; note.innerHTML = t('upd.self.blocked_' + s.blocked); }
}
$('#updApply').onclick = async () => {
  const u = state.update;
  const ok = await confirmDialog({ title: t('upd.self.title', { v: u.latest }), body: t('upd.self.body', { v: u.latest }), confirm: t('upd.apply') });
  if (!ok) return;
  selfUpd = { ...(selfUpd || {}), running: true, step: 'download', target: u.latest, error: null };
  renderSelfUpdate();
  const r = await act(() => api('/update/apply', { body: {} }));
  if (r && r !== true) { selfUpd = r; renderSelfUpdate(); waitForRestart(u.current); }
  else loadSelfUpdate();
};
// El panel se reinicia: se espera a que vuelva con la versión nueva y se recarga la página
function waitForRestart(from) {
  const started = Date.now();
  const tick = async () => {
    try {
      const u = await api('/update');
      if (u.current !== from) return location.reload();
    } catch {}
    if (Date.now() - started < 5 * 60 * 1000) setTimeout(tick, 2000);
    else { $('#updSelf').hidden = false; $('#updSelf').textContent = t('upd.self.slow'); }
  };
  setTimeout(tick, 4000);
}
$('#updCheck').onclick = async () => { const r = await act(() => api('/update/check', { body: {} })); if (r && r !== true) { renderUpdate(r); if (!r.available && !r.error) toast(t('upd.upToDateToast')); } };
$('#updOn').onchange = async (e) => { const r = await act(() => api('/update', { method: 'PUT', body: { enabled: e.target.checked } })); if (r && r !== true) renderUpdate(r); };
$('#usageOn').onchange = async (e) => { const r = await act(() => api('/update/usage', { method: 'PUT', body: { enabled: e.target.checked } })); if (r && r !== true) renderUpdate(r); };

// ======================================================================
// Reportar un fallo (abre GitHub con los datos técnicos rellenados)
// ======================================================================
const BUG_URL = 'https://github.com/jvlsile/scrapwarden/issues/new';
function diagText(d) {
  const ua = navigator.userAgent.match(/(Firefox|Edg|OPR|Chrome|Safari)\/[\d.]+/)?.[0] || 'browser';
  return [
    `Scrapwarden: ${d.version}`,
    `Panel OS: ${d.os} ${d.osRelease} · Node ${d.node}`,
    `Rust server files: ${d.serverPlatform} · branch ${d.branch} · map ${d.worldSize}`,
    `Framework: ${d.framework} · ScrapwardenBridge: ${d.bridge}`,
    `Server: ${d.status} · RCON ${d.rcon ? 'connected' : 'disconnected'}`,
    `Panel language: ${LANG} · Browser: ${ua}`,
    `Section: ${state.view}`,
    d.bridgeError ? `Bridge error: ${d.bridgeError}` : '',
  ].filter(Boolean).join('\n');
}
$('#bugBtn').onclick = async () => {
  let d;
  try { d = await api('/diag'); } catch (e) { d = { version: state.update?.current || '?', os: '?', osRelease: '', node: '?', serverPlatform: '?', branch: '?', worldSize: '?', framework: '?', bridge: '?', status: '?', rcon: false }; }
  const text = diagText(d);
  const fw = { none: 'Vanilla', oxide: 'Oxide', carbon: 'Carbon' }[d.framework];
  const q = new URLSearchParams({ template: 'bug_report.yml', version: d.version, logs: text });
  if (d.os === 'Windows' || d.os === 'Linux') q.set('os', d.os);
  if (fw) q.set('framework', fw);
  const url = `${BUG_URL}?${q}`;
  const v = await openDialog({
    title: t('bug.title'), wide: true,
    body: `<p>${t('bug.intro')}</p><ol class="bug-steps">${t('bug.steps')}</ol>
      <p class="bug-label">${esc(t('bug.dataLabel'))}</p><pre class="bug-diag">${esc(text)}</pre>
      <p class="field-hint">${t('bug.privacy')}</p>`,
    actions: [cancelAct(), { label: t('bug.copy'), cls: 'btn-quiet', value: 'copy' }, { label: t('bug.open'), cls: 'btn-primary', value: 'open' }],
  });
  if (v === 'copy') { try { await navigator.clipboard.writeText(text); toast(t('bug.copied')); } catch { toast(t('common.copyFailed'), true); } }
  if (v === 'open') window.open(url, '_blank', 'noopener');
};

// ======================================================================
// Modo del servidor: nuevo, importar uno existente o remoto por RCON
// ======================================================================
const isRemoteMode = () => state.status?.mode === 'remote';
function renderInsMode() {
  const m = state.insMode || 'new';
  $$('.mode-card').forEach(b => { const on = b.dataset.mode === m; b.setAttribute('aria-selected', String(on)); b.classList.toggle('is-on', on); });
  $('#insNew').hidden = m !== 'new';
  $('#insImport').hidden = m !== 'import';
  $('#insRemote').hidden = m !== 'remote';
  if (m === 'remote') loadRemote();
}
$$('.mode-card').forEach(b => b.onclick = () => { state.insMode = b.dataset.mode; renderInsMode(); });

// --- Importar ---
async function impBrowse(dir) {
  const r = await act(() => api('/import/browse' + (dir ? '?dir=' + encodeURIComponent(dir) : ''))); if (!r || r === true) return;
  state.impCur = r;
  $('#impBrowser').hidden = false;
  $('#impCur').textContent = r.dir || t('imp.drives');
  $('#impUp').disabled = r.parent === null;
  $('#impPick').hidden = !r.isServer;
  $('#impDirs').innerHTML = r.dirs.length ? r.dirs.map(d => `<li><button type="button" data-impdir="${esc(d.path)}">${ic('archive')}${esc(d.name)}</button></li>`).join('') : `<li class="empty">${esc(t('imp.noDirs'))}</li>`;
  if (r.isServer) $('#impDir').value = r.dir;
}
$('#impBrowse').onclick = () => impBrowse($('#impDir').value.trim() || '');
$('#impUp').onclick = () => { const p = state.impCur?.parent; if (p !== null && p !== undefined) impBrowse(p); };
$('#impPick').onclick = () => { $('#impDir').value = state.impCur.dir; $('#impBrowser').hidden = true; impScan(); };
document.addEventListener('click', (e) => { const b = e.target.closest('[data-impdir]'); if (b) impBrowse(b.dataset.impdir); });
async function impScan() {
  const dir = $('#impDir').value.trim();
  if (!dir) return toast(t('err.import_no_dir'), true);
  const box = $('#impResult');
  box.hidden = false; box.innerHTML = `<p class="muted-p">${esc(t('imp.scanning'))}</p>`;
  let r;
  try { r = await api('/import/scan', { body: { dir } }); } catch (e) { box.innerHTML = `<div class="callout callout--warn"><svg class="i"><use href="#i-alert"/></svg><div class="callout-body">${esc(e.message)}</div></div>`; return; }
  state.impFound = r;
  const s = r.settings;
  const rows = [
    [t('imp.r.dir'), `<code>${esc(r.dir)}</code>`],
    [t('imp.r.system'), esc(osName(r.platform))],
    [t('imp.r.framework'), esc(FW_LABEL[r.framework] || r.framework)],
    [t('imp.r.script'), r.script ? `<code>${esc(r.script.name)}</code>` : `<span class="muted">${esc(t('imp.r.none'))}</span>`],
    [t('cfg.hostname'), esc(s.hostname || '—')],
    [t('imp.r.ports'), esc(`${s.port || 28015} / RCON ${s.rconPort || 28016}`)],
    [t('imp.r.map'), esc([s.level || 'Procedural Map', s.worldsize, s.seed ? '#' + s.seed : ''].filter(Boolean).join(' · '))],
    [t('imp.r.state'), r.running ? `<span class="tag tag--ok">${esc(t('imp.r.running', { n: r.running.players ?? 0 }))}</span>` : esc(t('imp.r.stopped'))],
  ];
  const warn = (r.warnings || []).map(w => `<li>${t('imp.w.' + w)}</li>`).join('');
  const ids = r.identities.length > 1 ? `<label class="field"><span>${esc(t('imp.identity'))}</span><select id="impId">${r.identities.map(i => `<option${i === r.identity ? ' selected' : ''}>${esc(i)}</option>`).join('')}</select></label>` : '';
  box.innerHTML = `
    <div class="imp-found">
      <h4>${esc(t('imp.found'))}</h4>
      <dl class="facts">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>
      ${warn ? `<ul class="imp-warn">${warn}</ul>` : ''}
      ${ids}
      ${!r.hasRconPassword ? `<label class="field"><span>${esc(t('imp.rconPass'))}</span><input id="impPass" type="password" autocomplete="off"><small class="field-hint">${esc(t('imp.rconPassHint'))}</small></label>` : ''}
      ${r.extraArgs ? `<label class="check"><input type="checkbox" id="impExtra" checked> <span>${esc(t('imp.keepExtra'))}</span> <code>${esc(r.extraArgs.slice(0, 120))}</code></label>` : ''}
      <div class="savebar savebar--inline"><button type="button" class="btn btn-primary" id="impApply">${esc(t('imp.apply'))}</button></div>
      <p class="field-hint">${esc(t('imp.safe'))}</p>
    </div>`;
  $('#impApply').onclick = impApply;
}
$('#impScan').onclick = impScan;
$('#impDir').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); impScan(); } };
async function impApply() {
  const r = state.impFound; if (!r) return;
  if (!await confirmDialog({ title: t('imp.apply'), body: esc(t('imp.confirm', { dir: r.dir })), confirm: t('imp.apply') })) return;
  const body = { dir: r.dir, identity: $('#impId')?.value, rconPassword: $('#impPass')?.value, keepExtra: $('#impExtra') ? $('#impExtra').checked : true };
  const res = await act(() => api('/import/apply', { body }), t('imp.done'));
  if (res && res !== true) {
    state.config = await api('/config');
    await refreshStatus();
    toast(t(res.running ? 'imp.doneRunning' : 'imp.doneStopped'));
    state.insMode = 'new'; renderInsMode(); renderInstallState();
  }
}


// ======================================================================
// Baneos compartidos (Centralized Banning de Rust)
// ======================================================================
const bl = { data: null };
async function loadBans() {
  try { bl.data = await api('/banlist'); } catch (e) { toast(e.message, true); return; }
  renderBans();
  api('/players').then(l => { $('#blPlayers').innerHTML = (l || []).map(p => `<option value="${esc(p.SteamID)}">${esc(p.DisplayName)}</option>`).join(''); }).catch(() => {});
}
function renderBans() {
  const d = bl.data;
  const f = $('#blForm').elements;
  f.enabled.checked = d.enabled; f.applyLocal.checked = d.applyLocal; f.shareMutes.checked = d.shareMutes;
  f.failureMode.value = String(d.failureMode); f.publicUrl.value = d.publicUrl || '';
  const st = !d.enabled ? [t('bl.st.off'), ''] : d.applied.ok ? [t('bl.st.on'), ' tag--ok'] : d.applyLocal ? [t('bl.st.pending'), ' tag--busy'] : [t('bl.st.shared'), ' tag--ok'];
  $('#blState').textContent = st[0]; $('#blState').className = 'tag' + st[1];
  const err = d.enabled && d.applyLocal && d.applied.error;
  $('#blApplyErr').hidden = !err;
  if (err) $('#blApplyErr').innerHTML = `<svg class="i"><use href="#i-alert"/></svg><div>${esc(t('err.' + d.applied.error))}</div>`;
  renderBanTable();
  // Claves: una por servidor o por amigo que use la lista
  $('#blKeys').innerHTML = d.keys.map(k => `<li>
    <div class="bl-key-main"><b>${esc(k.local ? t('bl.keyLocal') : k.name)}</b><small><code>${esc(k.hint)}</code> · ${esc(k.lastUsed ? t('bl.keyUsed', { when: fmtDate(k.lastUsed), n: fmtNum(k.hits) }) : t('bl.keyNever'))}</small></div>
    <button class="btn btn-sm" data-bl-copy="${esc(k.id)}"><svg class="i"><use href="#i-copy"/></svg>${esc(t('bl.keyCopy'))}</button>
    <button class="btn btn-sm btn-quiet" data-bl-rotate="${esc(k.id)}" title="${esc(t('bl.keyRotateHint'))}"><svg class="i"><use href="#i-rotate"/></svg>${esc(t('bl.keyRotate'))}</button>
    ${k.local ? '' : `<button class="btn btn-sm btn-quiet btn-icon" data-bl-revoke="${esc(k.id)}" data-name="${esc(k.name)}" title="${esc(t('bl.keyRevoke'))}" aria-label="${esc(t('bl.keyRevoke'))}"><svg class="i"><use href="#i-trash"/></svg></button>`}
  </li>`).join('');
  bl.sources = d.sources.map(x => ({ ...x }));
  renderSources();
  applyPerms($('[data-section="bans"]'));
}
function renderBanTable() {
  const q = ($('#blSearch').value || '').trim().toLowerCase();
  const all = bl.data.entries;
  const list = q ? all.filter(e => (e.steamId + ' ' + (e.name || '') + ' ' + (e.reason || '')).toLowerCase().includes(q)) : all;
  $('#blCount').textContent = fmtNum(all.length);
  $('#blTable tbody').innerHTML = list.length ? list.map(e => {
    const left = e.expiry ? (e.expiry - Date.now()) / 1000 : null;
    const ends = e.expiry ? `<b>${esc(fmtDur(left))}</b><small>${esc(fmtDate(e.expiry))}</small>` : `<b>${esc(t('bl.permanent'))}</b>`;
    const type = e.isMute ? `<span class="tag">${esc(t('bl.typeMute'))}</span> ` : '';
    return `<tr><td class="who"><b>${esc(e.name || e.steamId)}</b><small><code>${esc(e.steamId)}</code></small></td>
      <td>${type}${esc(e.reason || '—')}</td>
      <td>${esc(t('bl.src.' + e.source))}${e.by ? `<small>${esc(e.by)}</small>` : ''}</td>
      <td>${ends}</td>
      <td class="row-actions" data-perm="players.ban">${e.source === 'mute' ? '' : `<button class="btn btn-sm btn-quiet btn-icon" data-bl-del="${esc(e.steamId)}" data-name="${esc(e.name || e.steamId)}" data-source="${esc(e.source)}" title="${esc(t('bl.remove'))}" aria-label="${esc(t('bl.remove'))}"><svg class="i"><use href="#i-trash"/></svg></button>`}</td></tr>`;
  }).join('') : `<tr class="empty"><td colspan="5"><b>${esc(t('bl.empty'))}</b>${esc(t('bl.emptySub'))}</td></tr>`;
  applyPerms($('#blTable'));
}
$('#blSearch').oninput = () => renderBanTable();
function renderSources() {
  $('#blSrcRows').innerHTML = bl.sources.length ? bl.sources.map((x, i) => `<div class="bl-src" data-i="${i}">
    <input name="name" maxlength="40" value="${esc(x.name || '')}" placeholder="${esc(t('bl.srcName'))}" aria-label="${esc(t('bl.srcName'))}">
    <input name="url" spellcheck="false" value="${esc(x.url || '')}" placeholder="https://…/rustbans/" aria-label="URL">
    <select name="mode" aria-label="${esc(t('bl.srcMode'))}"><option value="alert"${x.mode !== 'block' ? ' selected' : ''}>${esc(t('bl.srcAlert'))}</option><option value="block"${x.mode === 'block' ? ' selected' : ''}>${esc(t('bl.srcBlock'))}</option></select>
    <label class="switch"><input type="checkbox" name="enabled"${x.enabled !== false ? ' checked' : ''}><span class="switch-ui"></span><span>${esc(t('bl.srcOn'))}</span></label>
    <button type="button" class="btn btn-sm" data-bl-test="${i}">${esc(t('bl.srcTest'))}</button>
    <button type="button" class="btn btn-sm btn-quiet btn-icon" data-bl-src-del="${i}" aria-label="${esc(t('bl.remove'))}"><svg class="i"><use href="#i-trash"/></svg></button>
  </div>`).join('') : `<p class="muted-p">${esc(t('bl.srcEmpty'))}</p>`;
}
function readSources() {
  return [...$('#blSrcRows').querySelectorAll('.bl-src')].map(r => ({
    id: bl.sources[+r.dataset.i]?.id, name: r.querySelector('[name=name]').value.trim(), url: r.querySelector('[name=url]').value.trim(),
    mode: r.querySelector('[name=mode]').value, enabled: r.querySelector('[name=enabled]').checked,
  }));
}
$('#blSrcAdd').onclick = () => { bl.sources = [...readSources(), { name: '', url: '', mode: 'alert', enabled: true }]; renderSources(); };
$('#blSrcRows').onclick = async (e) => {
  const del = e.target.closest('[data-bl-src-del]'), test = e.target.closest('[data-bl-test]');
  if (del) { const l = readSources(); l.splice(+del.dataset.blSrcDel, 1); bl.sources = l; renderSources(); }
  if (test) {
    const url = readSources()[+test.dataset.blTest].url;
    test.disabled = true;
    const r = await act(() => api('/banlist/sources/test', { body: { url } }));
    test.disabled = false;
    if (r && r !== true) toast(t('bl.srcTestOk', { ms: r.ms }));
  }
};
$('#blSources').onsubmit = async (e) => {
  e.preventDefault();
  const r = await act(() => api('/banlist/sources', { method: 'PUT', body: { sources: readSources() } }), t('bl.saved'));
  if (r && r !== true) loadBans();
};
$('#blForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const r = await act(() => api('/banlist', { method: 'PUT', body: { enabled: f.enabled.checked, applyLocal: f.applyLocal.checked, shareMutes: f.shareMutes.checked, failureMode: f.failureMode.value, publicUrl: f.publicUrl.value.trim() } }), t('bl.saved'));
  if (r && r !== true) loadBans();
};
$('#blAdd').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const body = { steamId: f.steamId.value.trim(), name: f.name.value.trim(), reason: f.reason.value.trim(), minutes: f.minutes.value, isMute: !!f.isMute.value };
  const r = await act(() => api('/banlist/bans', { body }), t('bl.added'));
  if (r && r !== true) { e.target.reset(); f.minutes.value = '0'; loadBans(); }
};
$('#blCheck').onsubmit = async (e) => {
  e.preventDefault();
  const id = e.target.elements.steamId.value.trim(), box = $('#blCheckOut');
  const r = await act(() => api('/banlist/check/' + encodeURIComponent(id)));
  if (!r || r === true) return;
  const lines = [];
  if (r.local) lines.push(`<b>${esc(r.local.isMute ? t('bl.chkMuted') : t('bl.chkBanned'))}</b> ${esc(t('bl.src.' + r.local.source))}: ${esc(r.local.reason || '—')}`);
  for (const x of r.external) lines.push(`<b>${esc(x.source)}</b> (${esc(x.mode === 'block' ? t('bl.srcBlock') : t('bl.srcAlert'))}): ${esc(x.reason || '—')}`);
  const bad = lines.length > 0;
  box.className = 'callout ' + (bad ? 'callout--warn' : 'callout--ok');
  box.innerHTML = `<svg class="i"><use href="#i-${bad ? 'alert' : 'check'}"/></svg><div>${bad ? lines.join('<br>') : esc(t('bl.chkClean'))}</div>`;
  box.hidden = false;
};
$('#blTable').onclick = async (e) => {
  const b = e.target.closest('[data-bl-del]'); if (!b) return;
  const body = b.dataset.source === 'server' ? t('bl.removeServerBody', { name: b.dataset.name }) : t('bl.removeBody', { name: b.dataset.name });
  if (!await confirmDialog({ title: t('bl.remove'), body: esc(body), confirm: t('bl.remove'), danger: true })) return;
  const r = await act(() => api('/banlist/bans/' + b.dataset.blDel, { method: 'DELETE' }), t('bl.removed'));
  if (r) loadBans();
};
async function showKey(r) {
  const cmd = r.command;
  try { await navigator.clipboard.writeText(cmd); } catch {}
  await openDialog({
    title: t('bl.keyDlgTitle'),
    body: `<p>${esc(r.needsPublicUrl ? t('bl.keyDlgNeedUrl') : t('bl.keyDlgBody'))}</p><pre class="bl-cmd">${esc(cmd)}</pre><p class="field-hint">${esc(t('bl.keyDlgSecret'))}</p>`,
    actions: [{ label: t('common.close'), value: true, cls: 'btn-primary' }],
  });
}
$('#blKeys').onclick = async (e) => {
  const c = e.target.closest('[data-bl-copy]'), rot = e.target.closest('[data-bl-rotate]'), rev = e.target.closest('[data-bl-revoke]');
  if (c) { const r = await act(() => api(`/banlist/keys/${c.dataset.blCopy}/reveal`, { body: {} })); if (r && r !== true) showKey(r); }
  if (rot) {
    if (!await confirmDialog({ title: t('bl.keyRotate'), body: esc(t('bl.keyRotateBody')), confirm: t('bl.keyRotate'), danger: true })) return;
    const r = await act(() => api(`/banlist/keys/${rot.dataset.blRotate}/rotate`, { body: {} })); if (r && r !== true) { showKey(r); loadBans(); }
  }
  if (rev) {
    if (!await confirmDialog({ title: t('bl.keyRevoke'), body: esc(t('bl.keyRevokeBody', { name: rev.dataset.name })), confirm: t('bl.keyRevoke'), danger: true })) return;
    if (await act(() => api(`/banlist/keys/${rev.dataset.blRevoke}`, { method: 'DELETE' }), t('bl.keyRevoked'))) loadBans();
  }
};
$('#blKeyAdd').onsubmit = async (e) => {
  e.preventDefault();
  const r = await act(() => api('/banlist/keys', { body: { name: e.target.elements.name.value.trim() } }));
  if (r && r !== true) { e.target.reset(); await loadBans(); const k = await act(() => api(`/banlist/keys/${r.id}/reveal`, { body: {} })); if (k && k !== true) showKey(k); }
};

// --- Modo remoto ---
async function loadRemote() {
  let r; try { r = await api('/remote'); } catch { return; }
  state.remote = r;
  const f = $('#remoteForm').elements;
  f.host.value = r.host || ''; f.rconPort.value = r.rconPort || 28016; f.rconPassword.value = '';
  f.rconPassword.placeholder = r.hasPassword ? '••••••••' : '';
  $('#remPassHint').textContent = t(r.hasPassword ? 'rem.passSaved' : 'rem.passHint');
  $('#remState').textContent = t(r.enabled ? (state.status.rcon ? 'rem.st.on' : 'rem.st.waiting') : 'rem.st.off');
  $('#remState').className = 'tag' + (r.enabled && state.status.rcon ? ' tag--ok' : r.enabled ? ' tag--busy' : '');
  $('#remOff').hidden = !r.enabled;
  applyPerms($('#insRemote'));
  loadFiles();
}
const remBody = () => { const f = $('#remoteForm').elements; return { host: f.host.value.trim(), rconPort: f.rconPort.value, rconPassword: f.rconPassword.value }; };
$('#remTest').onclick = async () => {
  const r = await act(() => api('/remote/test', { body: remBody() }));
  if (r && r !== true) toast(t('rem.testOk', { name: r.hostname || '?', n: r.players ?? 0, max: r.maxPlayers ?? '?' }));
};
$('#remoteForm').onsubmit = async (e) => {
  e.preventDefault();
  const b = remBody();
  if (!state.remote?.enabled && !await confirmDialog({ title: t('rem.connect'), body: esc(t('rem.confirm', { host: b.host })), confirm: t('rem.connect') })) return;
  const r = await act(() => api('/remote', { method: 'PUT', body: b }), t('rem.saved'));
  if (r && r !== true) { state.config = await api('/config'); setTimeout(async () => { await refreshStatus(); loadRemote(); }, 2500); loadRemote(); }
};
$('#remOff').onclick = async () => {
  if (!await confirmDialog({ title: t('rem.disable'), body: esc(t('rem.disableBody')), confirm: t('rem.disable') })) return;
  const r = await act(() => api('/remote/disable', { body: {} }), t('rem.disabled'));
  if (r && r !== true) { state.config = await api('/config'); await refreshStatus(); state.insMode = 'new'; renderInsMode(); }
};

// --- Acceso a archivos por FTP/SFTP en modo remoto ---
async function loadFiles() {
  let v; try { v = await api('/remote/files'); } catch { return; }
  const f = $('#filesForm').elements;
  f.protocol.value = v.protocol || 'off'; f.host.value = v.host || ''; f.port.value = v.port || '';
  f.user.value = v.user || ''; f.root.value = v.root || '/'; f.password.value = '';
  f.password.placeholder = v.hasPassword ? '••••••••' : '';
  f.host.placeholder = state.remote?.host || '';
  $('#rfPassHint').textContent = v.hasPassword ? t('rem.passSaved') : '';
  const on = v.protocol && v.protocol !== 'off';
  $('#rfState').textContent = t(on ? 'rf.st.on' : 'rf.st.off');
  $('#rfState').className = 'tag' + (on ? ' tag--ok' : '');
  renderFilesProto();
  applyPerms($('#filesForm'));
}
function renderFilesProto() { $('#filesForm .rf-fields').hidden = $('#filesForm').elements.protocol.value === 'off'; $('#rfTest').hidden = $('#filesForm').elements.protocol.value === 'off'; }
$('#filesForm').elements.protocol.onchange = () => { renderFilesProto(); $('#rfResult').hidden = true; };
const filesBody = () => { const f = $('#filesForm').elements; return { protocol: f.protocol.value, host: f.host.value.trim(), port: f.port.value, user: f.user.value.trim(), password: f.password.value, root: f.root.value.trim() || '/' }; };
$('#rfTest').onclick = async () => {
  const box = $('#rfResult');
  const r = await act(() => api('/remote/files/test', { body: filesBody() }));
  if (!r || r === true) return;
  const fd = r.found || {};
  const bits = [fd.exe && t('rf.f.exe'), fd.server && t('rf.f.server'), fd.oxide && 'Oxide', fd.carbon && 'Carbon'].filter(Boolean);
  const good = fd.exe || fd.server;
  box.className = 'callout ' + (good ? 'callout--ok' : 'callout--warn');
  box.innerHTML = `<svg class="i"><use href="#i-${good ? 'check' : 'alert'}"/></svg><div>${esc(good ? t('rf.testOk') : t('rf.testOdd'))}${bits.length ? ' <b>' + esc(bits.join(' · ')) + '</b>' : ''}<br><small class="muted">${esc(r.entries.map(e => e.name + (e.dir ? '/' : '')).join('  '))}</small></div>`;
  box.hidden = false;
};
$('#filesForm').onsubmit = async (e) => {
  e.preventDefault();
  const r = await act(() => api('/remote/files', { method: 'PUT', body: filesBody() }), t('rf.saved'));
  if (r && r !== true) { await refreshStatus(); loadFiles(); }
};

// --- Lo que cambia en el resto del panel según el modo ---
const REMOTE_NOTES = { plugins: 'block', backups: 'block', wipes: 'note', schedule: 'note', config: 'note', perf: 'note' };
function applyMode() {
  const s = state.status || {};
  const remote = s.mode === 'remote';
  for (const [sec, kind] of Object.entries(REMOTE_NOTES)) {
    const el = $(`[data-section="${sec}"]`); if (!el) continue;
    let note = el.querySelector(':scope > .remote-note');
    if (!note) {
      note = document.createElement('div');
      note.className = 'callout callout--info remote-note';
      note.innerHTML = `<svg class="i"><use href="#i-globe"/></svg><div class="callout-body"></div>`;
      el.prepend(note);
    }
    // Con FTP/SFTP configurado los complementos sí se gestionan desde aquí
    const viaFiles = sec === 'plugins' && s.remoteFiles;
    note.hidden = !remote;
    note.querySelector('.callout-body').innerHTML = t(viaFiles ? 'rem.note.pluginsFiles' : 'rem.note.' + sec);
    el.classList.toggle('is-remote-blocked', remote && kind === 'block' && !viaFiles);
  }
  const wf = $('#wipeForm'); if (wf) wf.classList.toggle('is-remote-off', remote);
  $('[data-act=start]').hidden = remote;
  $('.op--danger').hidden = remote || (s.status !== 'stopped' && !s.managed);
}
// Complemento en modo remoto: no se puede instalar desde aquí, se descarga y se sube por FTP
function bridgeManualDialog() {
  return openDialog({
    title: t('rem.bridgeTitle'), body: `<p>${t('rem.bridgeText')}</p><ol class="bug-steps">${t('rem.bridgeSteps')}</ol>`,
    actions: [cancelAct(), { label: t('rem.bridgeDl'), cls: 'btn-primary', value: 'dl' }],
  }).then(v => { if (v === 'dl') location.href = '/api/bridge/file'; });
}

// ======================================================================
// Web pública (ajustes y vista previa)
// ======================================================================
const pb = { data: null };
const pubUrl = () => `${location.origin}/server`;
async function loadPublic() {
  try { pb.data = await api('/public'); } catch (e) { toast(e.message, true); return; }
  renderPublic();
}
function renderPublic() {
  const s = pb.data, f = $('#pubForm').elements;
  f.enabled.checked = s.enabled; f.address.value = s.address; f.lang.value = s.lang;
  f.tagline.value = s.tagline; f.description.value = s.description; f.rules.value = (s.rules || []).join('\n');
  for (const k of ['discord', 'store', 'website', 'steam']) f[k].value = s.links[k] || '';
  for (const k of ['showMap', 'showChart', 'showRankings', 'showPlayers']) f[k].checked = !!s[k];
  f.accent.value = s.accent || '#5BB5A2';
  $('#pbState').textContent = t(s.enabled ? 'pb.on' : 'pb.off');
  $('#pbState').className = 'tag' + (s.enabled ? ' tag--ok' : '');
  $('#pbUrl').hidden = !s.enabled;
  $('#pbUrlText').textContent = pubUrl();
  $('#pbOpen').href = pubUrl();
  $('#pbOff').hidden = s.enabled;
  const fr = $('#pbFrame');
  if (s.enabled) fr.src = pubUrl() + '?preview=' + Date.now(); else fr.removeAttribute('src');
  applyPerms($('[data-section="public"]'));
}
$('#pubForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const body = {
    enabled: f.enabled.checked, address: f.address.value.trim(), lang: f.lang.value, tagline: f.tagline.value, description: f.description.value,
    rules: f.rules.value, accent: f.accent.value,
    links: { discord: f.discord.value.trim(), store: f.store.value.trim(), website: f.website.value.trim(), steam: f.steam.value.trim() },
  };
  for (const k of ['showMap', 'showChart', 'showRankings', 'showPlayers']) body[k] = f[k].checked;
  const r = await act(() => api('/public', { method: 'PUT', body }), t('pb.saved'));
  if (r) { pb.data = r; renderPublic(); }
};
$('#pbCopy').onclick = async () => { try { await navigator.clipboard.writeText(pubUrl()); toast(t('pb.copied')); } catch { toast(pubUrl()); } };

// ======================================================================
// Planificador de wipes
// ======================================================================
const wp = { data: null, timer: null };
async function loadWipes() {
  const sel = $('#wpWeekday');
  if (!sel.options.length) sel.innerHTML = [1, 2, 3, 4, 5, 6, 0].map(d => `<option value="${d}">${esc(new Date(2024, 0, 7 + d).toLocaleDateString(locale(), { weekday: 'long' }))}</option>`).join('');
  try { wp.data = await api('/wipes'); } catch (e) { toast(e.message, true); return; }
  renderWipes();
  clearInterval(wp.timer);
  wp.timer = setInterval(() => { if (state.view !== 'wipes') return clearInterval(wp.timer); renderCountdown(); }, 1000);
}
const wDate = (tt) => new Date(tt).toLocaleString(locale(), { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
function heroTarget() {
  const d = wp.data;
  if (d.settings.enabled && d.upcoming[0]) return { ...d.upcoming[0], planned: true };
  return d.forced[0] ? { at: d.forced[0], forced: true, planned: false } : null;
}
function renderCountdown() {
  const w = heroTarget(), el = $('#wpCount');
  if (!w) { el.innerHTML = ''; return; }
  let s = Math.max(0, Math.floor((w.at - Date.now()) / 1000));
  const parts = [[Math.floor(s / 86400), t('wp.u.d')], [Math.floor(s % 86400 / 3600), t('wp.u.h')], [Math.floor(s % 3600 / 60), t('wp.u.m')], [s % 60, t('wp.u.s')]];
  el.innerHTML = parts.map(([n, u]) => `<div><b>${String(n).padStart(2, '0')}</b><small>${esc(u)}</small></div>`).join('');
  el.setAttribute('aria-label', t('wp.countLabel', { d: fmtDur(s) }));
}
function renderWipes() {
  const d = wp.data, s = d.settings, w = heroTarget();
  $('#wpHero').classList.toggle('is-off', !s.enabled);
  $('#wpKicker').textContent = !s.enabled ? t('wp.offKicker') : w?.forced ? t('wp.kForced') : t('wp.kCustom');
  $('#wpWhen').textContent = w ? wDate(w.at) : '—';
  $('#wpTags').innerHTML = !w ? '' : !s.enabled
    ? `<span class="wp-tag">${esc(t('wp.offTag'))}</span>`
    : [w.forced ? `<span class="wp-tag wp-tag--forced">${esc(t('wp.tagForced'))}</span>` : '', `<span class="wp-tag">${esc(t('wp.tagMap'))}</span>`, w.bp ? `<span class="wp-tag wp-tag--bp">${esc(t('wp.tagBp'))}</span>` : '', s.update && w.forced ? `<span class="wp-tag">${esc(t('wp.tagUpdate'))}</span>` : ''].join('');
  renderCountdown();
  const f = $('#wipeForm').elements;
  f.enabled.checked = s.enabled;
  for (const r of f.schedule) r.checked = r.value === s.schedule;
  f.weekday.value = String(s.weekday); f.time.value = s.time; f.bp.value = s.bp; f.forcedDelay.value = s.forcedDelay;
  for (const k of ['newSeed', 'backup', 'update', 'announce', 'discord']) f[k].checked = !!s[k];
  $('#wpDayTime').hidden = s.schedule === 'forced';
  $('#wpTz').textContent = t('wp.tz', { tz: d.tz });
  const list = s.enabled ? d.upcoming : d.forced.map(at => ({ at, forced: true, bp: s.bp !== 'never', key: null }));
  $('#wpList').innerHTML = list.length ? list.map(x => `<li>
      <div class="wp-date"><b>${esc(wDate(x.at))}</b><small>${esc(t(x.forced ? 'wp.kForced' : 'wp.kCustom'))} · ${esc(t('wp.inX', { d: fmtDur((x.at - Date.now()) / 1000) }))}</small></div>
      ${x.bp ? `<span class="wp-tag wp-tag--bp">${esc(t('wp.tagBp'))}</span>` : ''}
      ${x.key && can('wipe') ? `<button type="button" class="btn btn-sm btn-quiet" data-skip="${esc(x.key)}">${esc(t('wp.skip'))}</button>` : ''}
    </li>`).join('') : `<li class="wp-empty">${esc(t('wp.none'))}</li>`;
  $('#wpHist tbody').innerHTML = d.history.length ? d.history.map(h => `<tr>
      <td>${esc(new Date(h.t).toLocaleString(locale(), { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }))}</td>
      <td>${esc(t(h.manual ? 'wp.h.manual' : h.forced ? 'wp.kForced' : 'wp.kCustom'))}</td>
      <td>${esc(t(h.bp ? 'common.yes' : 'common.no'))}</td>
      <td><code>${esc(h.seed ?? '—')}</code></td>
      <td>${h.ok ? `<span class="tag tag--ok">${esc(t('wp.h.ok'))}</span>` : `<span class="tag tag--err" title="${esc(h.error || '')}">${esc(t('wp.h.fail'))}</span>`}</td></tr>`).join('') : `<tr><td colspan="5" class="empty">${esc(t('wp.h.none'))}</td></tr>`;
  applyPerms($('[data-section="wipes"]'));
}
$('#wipeForm').addEventListener('change', (e) => { if (e.target.name === 'schedule') $('#wpDayTime').hidden = e.target.value === 'forced'; });
$('#wipeForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements, body = { enabled: f.enabled.checked, schedule: [...f.schedule].find(r => r.checked)?.value, weekday: +f.weekday.value, time: f.time.value, bp: f.bp.value, forcedDelay: +f.forcedDelay.value };
  for (const k of ['newSeed', 'backup', 'update', 'announce', 'discord']) body[k] = f[k].checked;
  const r = await act(() => api('/wipes', { method: 'PUT', body }), t('wp.saved'));
  if (r) { wp.data = r; renderWipes(); refreshStatus(); }
};
$('#wpList').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-skip]'); if (!b) return;
  if (!await confirmDialog({ title: t('wp.skipTitle'), body: esc(t('wp.skipBody')), confirm: t('wp.skip') })) return;
  const r = await act(() => api('/wipes/skip', { body: { key: b.dataset.skip } }), t('wp.skipped'));
  if (r) { wp.data = r; renderWipes(); refreshStatus(); }
});

// ======================================================================
// Rates, modo PvP/PvE y mundo (hora, clima, eventos)
// ======================================================================
const RATE_KEYS = ['gather', 'pickup', 'quarry', 'craft'];
// ---------- PvE: protección, zonas PvP, bases abandonadas y pack de plugins ----------
const pv = { data: null, zones: [], pack: [] };
const PVE_RULES = ['players', 'buildings', 'sleepers', 'traps', 'heliBases', 'warn'];

async function loadPve() {
  try { pv.data = await api('/pve'); } catch (e) { toast(e.message, true); return; }
  pv.zones = (pv.data.settings.zones || []).map(z => ({ ...z }));
  renderPve();
  api('/pve/pack').then(p => { pv.pack = p; renderPack(); }).catch(() => {});
}

function renderPve() {
  const d = pv.data, c = d.settings, f = $('#pveForm').elements;
  f.enabled.checked = !!c.enabled;
  for (const k of PVE_RULES) f[k].checked = !!c[k];
  $('#pveState').textContent = t(c.enabled ? 'pve.stOn' : 'pve.stOff');
  $('#pveState').className = 'tag' + (c.enabled ? ' tag--ok' : '');
  let note = '';
  if (d.framework === 'none') note = `${esc(t('rt.needFw'))} <button type="button" class="link" data-goto="install">${esc(t('rt.goInstall'))}</button>`;
  else if (d.bridgeInfo?.error) note = `${esc(t('rt.bridgeErr'))}<code class="bridge-err">${esc(d.bridgeInfo.error.line)}</code>`;
  else if (!d.bridge) note = esc(t(d.online ? 'pve.needBridge' : 'pve.offline'));
  else if (d.bridgeInfo?.outdated) note = esc(t('rt.bridgeOutdated', { v: d.bridgeInfo.version, b: d.bridgeInfo.bundled }));
  else if (d.truepve && c.enabled) note = esc(t('pve.truepve'));
  else if (d.serverPve && c.enabled) note = esc(t('pve.serverPve'));
  $('#pveNote').hidden = !note;
  $('#pveNoteText').innerHTML = note;
  const mons = [...d.monuments].sort((a, b) => a.name.localeCompare(b.name));
  $('#pveMon').innerHTML = mons.length
    ? mons.map((m, i) => `<option value="${i}">${esc(m.name)} (${fmtNum(m.x)}, ${fmtNum(m.z)})</option>`).join('')
    : `<option value="">${esc(t('pve.noMonuments'))}</option>`;
  pv.mons = mons;
  renderZones();
  const a = $('#pveAuto').elements;
  a.auto.checked = !!c.bases.auto; a.days.value = c.bases.days;
  renderBases();
  renderExtras();
  renderEvents();
  applyPerms($('[data-section="pve"]'));
}

function renderZones() {
  $('#pveZones').innerHTML = pv.zones.length ? pv.zones.map((z, i) => `<li><span>${esc(z.name || t('pve.zone'))}</span><small>${fmtNum(z.x)}, ${fmtNum(z.z)} · ${fmtNum(z.r)} m</small><button type="button" class="btn btn-sm btn-quiet" data-zdel="${i}" data-i18n-aria="common.delete" aria-label="${esc(t('common.delete'))}"><svg class="i"><use href="#i-trash"/></svg></button></li>`).join('')
    : `<li class="muted">${esc(t('pve.noZones'))}</li>`;
}
$('#pveZones').onclick = (e) => {
  const b = e.target.closest('[data-zdel]'); if (!b) return;
  pv.zones.splice(+b.dataset.zdel, 1); renderZones();
};
$('#pveAddZone').onclick = () => {
  const m = pv.mons?.[+$('#pveMon').value]; if (!m) return;
  const r = Math.max(20, Math.min(1500, +$('#pveRadius').value || 150));
  if (pv.zones.some(z => z.x === m.x && z.z === m.z)) return;
  pv.zones.push({ name: m.name, x: m.x, z: m.z, r }); renderZones();
};
$('#pveForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements, body = { enabled: f.enabled.checked, zones: pv.zones };
  for (const k of PVE_RULES) body[k] = f[k].checked;
  const r = await act(() => api('/pve', { method: 'PUT', body }));
  if (!r) return;
  pv.data = r; pv.zones = r.settings.zones.map(z => ({ ...z }));
  toast(t(r.applied ? 'pve.savedLive' : 'pve.savedLater'));
  renderPve();
};

$('#pveAuto').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  if (f.auto.checked && !pv.data.settings.bases.auto && !await confirmDialog({ title: t('pve.autoTitle'), body: t('pve.autoBody', { d: +f.days.value }), confirm: t('pve.autoOn'), danger: true })) { f.auto.checked = false; return; }
  const r = await act(() => api('/pve', { method: 'PUT', body: { bases: { auto: f.auto.checked, days: +f.days.value } } }), t('pve.saved'));
  if (r) { pv.data = r; renderPve(); }
};

function renderBases() {
  const sc = pv.data.lastScan, tb = $('#pveBases tbody');
  if (!sc) { tb.innerHTML = `<tr><td colspan="5" class="muted">${esc(t('pve.notScanned'))}</td></tr>`; $('#pveBasesCount').textContent = ''; return; }
  const ab = sc.bases.filter(b => b.abandoned).length;
  $('#pveBasesCount').textContent = t('pve.count', { n: fmtNum(sc.bases.length), a: fmtNum(ab) });
  if (!sc.bases.length) { tb.innerHTML = `<tr><td colspan="5" class="muted">${esc(t('pve.noBases'))}</td></tr>`; return; }
  const canDel = can('wipe');
  tb.innerHTML = sc.bases.map(b => {
    const who = b.players.length ? b.players.map(p => esc(p.name)).join(', ') + (b.count > b.players.length ? ` +${b.count - b.players.length}` : '') : `<span class="muted">${esc(t('pve.nobody'))}</span>`;
    const idle = b.online ? `<span class="tag tag--ok">${esc(t('pve.online'))}</span>`
      : b.noData ? `<span class="tag" title="${esc(t('pve.noDataHint'))}">${esc(t('pve.noData'))}</span>`
      : `<span class="tag${b.abandoned ? ' tag--busy' : ''}">${esc(t('pve.idleDays', { n: b.idleDays }))}</span>`;
    const prot = b.protected ? ` <span class="tag" title="${esc(t('pve.protectedHint'))}">🛡</span>` : '';
    const acts = canDel ? `<button type="button" class="btn btn-sm btn-quiet" data-bprot="${b.id}" data-on="${b.protected ? 0 : 1}">${esc(t(b.protected ? 'pve.unprotect' : 'pve.protect'))}</button><button type="button" class="btn btn-sm btn-danger" data-bdel="${b.id}"><svg class="i"><use href="#i-trash"/></svg></button>` : '';
    return `<tr${b.abandoned ? ' class="row-warn"' : ''}><td>${who}</td><td>${idle}${prot}</td><td class="num">${fmtNum(b.blocks)} / ${fmtNum(b.entities)}</td><td><code>${fmtNum(b.x)}, ${fmtNum(b.z)}</code></td><td class="row-actions">${acts}</td></tr>`;
  }).join('');
}
$('#pveScan').onclick = async (e) => {
  e.currentTarget.disabled = true;
  const r = await act(() => api('/pve/bases/scan', { body: {} }));
  e.currentTarget.disabled = false;
  if (r) { pv.data.lastScan = r; renderBases(); }
};
$('#pveBases').onclick = async (e) => {
  const del = e.target.closest('[data-bdel]'), pr = e.target.closest('[data-bprot]');
  if (pr) {
    const on = pr.dataset.on === '1';
    if (await act(() => api(`/pve/bases/${pr.dataset.bprot}/protect`, { body: { on } }))) {
      const b = pv.data.lastScan.bases.find(x => x.id === pr.dataset.bprot);
      if (b) { b.protected = on; if (on) b.abandoned = false; }
      renderBases();
    }
    return;
  }
  if (!del) return;
  const b = pv.data.lastScan.bases.find(x => x.id === del.dataset.bdel);
  if (!await confirmDialog({ title: t('pve.delTitle'), body: t('pve.delBody', { who: b?.players.map(p => p.name).join(', ') || t('pve.nobody'), n: fmtNum(b?.entities || 0), x: fmtNum(b?.x), z: fmtNum(b?.z) }), confirm: t('pve.delBtn'), danger: true })) return;
  const r = await act(() => api(`/pve/bases/${del.dataset.bdel}/remove`, { body: {} }));
  if (r) { toast(t('pve.deleted', { n: fmtNum(r.removed) })); pv.data.lastScan.bases = pv.data.lastScan.bases.filter(x => x.id !== del.dataset.bdel); renderBases(); }
};

function renderPack() {
  $('#pvePackList').innerHTML = pv.pack.map(p => `<li><label class="check"><input type="checkbox" value="${esc(p.name)}" ${p.installed ? 'disabled checked' : 'checked'}><span><b>${esc(p.name)}</b> <small>${esc(t('pve.p.' + p.name))}</small></span></label>${p.installed ? `<span class="tag tag--ok">${esc(t('pve.installed'))}</span>` : ''}</li>`).join('');
  $('#pvePackBtn').disabled = !pv.pack.some(p => !p.installed);
  renderBp();
}
// Mochilas: tamaño para todos y para VIP, botón, recolección, conservar al morir
const BP_SIZES = [6, 12, 18, 24, 30, 36, 42, 48, 96, 144];
function renderBp() {
  if (!pv.data) return;
  const b = pv.data.settings.backpacks, f = $('#pveBp').elements;
  const opts = BP_SIZES.map(n => `<option value="${n}">${esc(t(n > 48 ? 'bp.slotsPages' : 'bp.slots', { n, p: n / 48 }))}</option>`).join('');
  f.size.innerHTML = opts; f.vipSize.innerHTML = opts;
  f.size.value = String(b.size); f.vipSize.value = String(b.vipSize);
  for (const k of ['manage', 'gui', 'gather', 'keepOnDeath', 'noSpoil']) f[k].checked = !!b[k];
  const installed = !!pv.pack?.find(p => p.name === 'Backpacks')?.installed;
  $('#bpMissing').hidden = installed;
  bpToggle();
}
function bpToggle() { const f = $('#pveBp').elements; $$('#pveBp select, #pveBp input:not([name="manage"])').forEach(el => { el.disabled = !f.manage.checked; }); }
$('#pveBp').elements.manage.addEventListener('change', bpToggle);
$('#pveBp').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget.elements;
  const backpacks = { manage: f.manage.checked, size: +f.size.value, vipSize: +f.vipSize.value, gui: f.gui.checked, gather: f.gather.checked, keepOnDeath: f.keepOnDeath.checked, noSpoil: f.noSpoil.checked };
  const r = await act(() => api('/pve', { method: 'PUT', body: { backpacks } }), t('bp.saved'));
  if (r) { pv.data = r; renderBp(); }
});
$('#pvePackBtn').onclick = async (e) => {
  const names = $$('#pvePackList input:checked:not(:disabled)').map(i => i.value);
  if (!names.length) return;
  e.currentTarget.disabled = true;
  const r = await act(() => api('/pve/pack', { body: { names } }));
  if (r) {
    pv.pack = r.pack;
    toast(r.failed.length ? t('pve.packPartial', { ok: r.done.length, bad: r.failed.map(f => f.name).join(', ') }) : t('pve.packDone', { n: r.done.length }), !!r.failed.length);
  }
  renderPack();
};

// ---------- Extras PvE: pilas, puertas, hornos, casas/TP y kits ----------
// «wood 100», «wood x100», «wood: 100»… (la x solo cuenta delante de un número: box.wooden lleva una x)
const parseLines = (txt) => String(txt || '').split('\n').map(l => l.trim()).filter(Boolean).map(l => l.split(/[\s,;:=]+/).filter(w => w && w !== 'x' && w !== '×').map((w, i) => i ? w.replace(/^[x×](?=\d)/, '') : w));
function renderExtras() {
  const x = pv.data.settings.extras, f = $('#pveExtras').elements;
  f.stackMult.value = String(x.stackMult || 1);
  f.stacks.value = Object.entries(x.stacks || {}).map(([k, v]) => `${k} ${v}`).join('\n');
  for (const k of ['doors', 'furnace', 'homes', 'tpr']) f[k].checked = !!x[k];
  f.doorSeconds.value = x.doorSeconds; f.maxHomes.value = x.maxHomes;
  f.homeCooldown.value = Math.round(x.homeCooldown / 60); f.tprCooldown.value = Math.round(x.tprCooldown / 60);
  f.countdown.value = x.countdown; f.combatBlock.value = x.combatBlock;
  pv.kits = (x.kits || []).map(k => ({ ...k, items: k.items.map(i => ({ ...i })) }));
  renderKits();
  const unk = pv.data.unknownItems || [];
  $('#pvxUnknown').hidden = !unk.length;
  $('#pvxUnknownText').innerHTML = esc(t('pvx.unknown', { list: unk.join(', ') }));
}
function renderKits() {
  const groups = pv.data.vipGroups || [];
  $('#pvxKits').innerHTML = pv.kits.length ? pv.kits.map((k, i) => `
    <div class="pvx-kit" data-k="${i}">
      <div class="pvx-kit-row">
        <label class="field"><span data-i18n="pvx.kitName">${esc(t('pvx.kitName'))}</span><input data-f="name" value="${esc(k.name)}" maxlength="20" placeholder="starter"></label>
        <label class="field"><span>${esc(t('pvx.kitCooldown'))}</span><input data-f="cooldown" type="number" min="0" value="${k.cooldown}"></label>
        <label class="field"><span>${esc(t('pvx.kitUses'))}</span><input data-f="uses" type="number" min="0" value="${k.uses}"></label>
        <label class="field"><span>${esc(t('pvx.kitGroup'))}</span><input data-f="group" list="pvxGroups" value="${esc(k.group)}" placeholder="${esc(t('pvx.kitAll'))}"></label>
        <button type="button" class="btn btn-sm btn-quiet" data-kdel="${i}" aria-label="${esc(t('common.delete'))}"><svg class="i"><use href="#i-trash"/></svg></button>
      </div>
      <label class="field"><span>${esc(t('pvx.kitItems'))}</span><textarea data-f="items" data-itempick="items" rows="3" spellcheck="false" placeholder="rifle.ak 1&#10;ammo.rifle 128&#10;bandage 5">${esc(k.items.map(it => `${it.s} ${it.a}${it.skin && it.skin !== '0' ? ' ' + it.skin : ''}`).join('\n'))}</textarea></label>
      <label class="check"><input type="checkbox" data-f="respawn" ${k.respawn ? 'checked' : ''}><span>${esc(t('pvx.kitRespawn'))}</span></label>
    </div>`).join('') + `<datalist id="pvxGroups">${groups.map(g => `<option value="${esc(g)}">`).join('')}</datalist>`
    : `<p class="muted">${esc(t('pvx.noKits'))}</p>`;
  enhanceItemFields($('#pvxKits'));
}
function readKits() {
  return $$('#pvxKits .pvx-kit').map(el => {
    const g = (f) => el.querySelector(`[data-f="${f}"]`);
    return {
      name: g('name').value.trim(), cooldown: +g('cooldown').value || 0, uses: +g('uses').value || 0, group: g('group').value.trim(), respawn: g('respawn').checked,
      items: parseLines(g('items').value).map(([s, a, skin]) => ({ s, a: +a || 1, skin: skin || 0 })),
    };
  });
}
$('#pvxAddKit').onclick = () => {
  pv.kits = readKits();
  pv.kits.push({ name: pv.kits.length ? `kit${pv.kits.length + 1}` : 'starter', cooldown: 60, uses: 0, group: '', respawn: false, items: [] });
  renderKits();
};
$('#pvxKits').onclick = (e) => {
  const b = e.target.closest('[data-kdel]'); if (!b) return;
  pv.kits = readKits(); pv.kits.splice(+b.dataset.kdel, 1); renderKits();
};
$('#pveExtras').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const stacks = {};
  for (const [k, v] of parseLines(f.stacks.value)) stacks[k.toLowerCase()] = +v || 1;
  const extras = {
    stackMult: +f.stackMult.value, stacks,
    doors: f.doors.checked, doorSeconds: +f.doorSeconds.value, furnace: f.furnace.checked,
    homes: f.homes.checked, maxHomes: +f.maxHomes.value, homeCooldown: (+f.homeCooldown.value || 0) * 60,
    tpr: f.tpr.checked, tprCooldown: (+f.tprCooldown.value || 0) * 60, countdown: +f.countdown.value, combatBlock: +f.combatBlock.value,
    kits: readKits(),
  };
  const r = await act(() => api('/pve', { method: 'PUT', body: { extras } }));
  if (!r) return;
  pv.data = r;
  toast(t(r.applied ? 'pve.savedLive' : 'pve.savedLater'));
  renderPve();
};

// ---------- Eventos PvE: jefes y zombis ----------
function renderEvents() {
  const e = pv.data.settings.events, f = $('#pveEvents').elements, b = e.boss, z = e.zombies;
  f.b_enabled.checked = b.enabled; f.b_name.value = b.name || ''; f.b_prefab.value = b.prefab;
  for (const k of ['everyMin', 'durationMin', 'health', 'guards', 'guardHealth', 'reserveMin']) f['b_' + k].value = b[k];
  f.b_damage.value = String(b.damage); f.b_crate.value = b.crate; f.b_marker.checked = b.marker;
  f.b_count.value = b.count ?? 5; for (const k of ['easy', 'normal', 'hard', 'extreme']) f['bt_' + k].checked = b.tiers?.[k] !== false;
  f.b_loot.value = (b.loot || []).map(it => `${it.s} ${it.a}`).join('\n');
  pv.places = (b.places || []).map(x => ({ ...x }));
  $('#pevMon').innerHTML = $('#pveMon').innerHTML;
  renderPlaces();
  const ab = b.abilities, sc = b.scale;
  for (const k of ['rage', 'summon', 'heal', 'shield', 'grenades', 'bleed']) f['a_' + k].checked = !!ab[k];
  for (const k of ['rageBelow', 'rageDamage', 'summonCount', 'healBelow', 'healPct', 'shieldPct', 'grenadeEvery', 'bleedAmount']) f['a_' + k].value = ab[k];
  f.s_enabled.checked = !!sc.enabled;
  f.s_perPlayer.value = Math.round(sc.perPlayer * 100); f.s_perArmor.value = Math.round(sc.perArmor * 100); f.s_damageShare.value = Math.round(sc.damageShare * 100);
  f.s_max.value = sc.max; f.s_range.value = sc.range;
  f.z_enabled.checked = z.enabled; f.z_day.checked = !!z.day; f.z_nearBase.checked = !!z.nearBase;
  for (const k of ['perPlayer', 'max', 'health', 'minDist', 'maxDist']) f['z_' + k].value = z[k];
  f.z_damage.value = String(z.damage);
  renderEvStatus(pv.data.events);
  if (!pv.evTimer) pv.evTimer = setInterval(() => { if (state.view === 'pve' && !document.hidden) api('/pve/events').then(renderEvStatus).catch(() => {}); }, 15000);
}
function renderPlaces() {
  $('#pevPlaces').innerHTML = pv.places.length ? pv.places.map((z, i) => `<li><span>${esc(z.name)}</span><small>${fmtNum(z.x)}, ${fmtNum(z.z)}</small><button type="button" class="btn btn-sm btn-quiet" data-pdel="${i}" aria-label="${esc(t('common.delete'))}"><svg class="i"><use href="#i-trash"/></svg></button></li>`).join('')
    : `<li class="muted">${esc(t('pev.anyPlace'))}</li>`;
}
$('#pevPlaces').onclick = (e) => { const b = e.target.closest('[data-pdel]'); if (!b) return; pv.places.splice(+b.dataset.pdel, 1); renderPlaces(); };
$('#pevAddPlace').onclick = () => {
  const m = pv.mons?.[+$('#pevMon').value]; if (!m || pv.places.some(z => z.x === m.x && z.z === m.z)) return;
  pv.places.push({ name: m.name, x: m.x, z: m.z, r: 100 }); renderPlaces();
};
function renderEvStatus(st) {
  const tags = [];
  if (!st || st.live === false || !st.ok) {
    $('#pevLive').textContent = t('pev.notLive'); $('#pevLive').className = 'tag';
  } else {
    $('#pevLive').textContent = t(st.night ? 'pev.night' : 'pev.day'); $('#pevLive').className = 'tag' + (st.night ? ' tag--busy' : '');
    const bosses = st.bosses || (st.boss ? [st.boss] : []);
    if (bosses.length) {
      tags.push(`<span class="tag tag--err">${esc(t('pev.bossesLive', { n: bosses.length, max: st.count || bosses.length }))}</span>`);
      for (const b of bosses) {
        tags.push(`<span class="tag pev-boss"><i class="tier-dot tier--${esc(b.tier || 'normal')}"></i>${esc(t('pev.bossLive', { name: b.name, where: b.where, hp: fmtNum(b.hp), max: fmtNum(b.max), g: b.guards, left: fmtDur(b.endsIn) }))}${b.fighters ? ' · ' + esc(t('pev.power', { m: (b.mult || 1).toFixed(1), n: b.fighters })) : ''}${b.rage ? ' · ' + esc(t('pev.raging')) : ''}</span>`);
      }
    }
    else if (st.nextBossIn != null) tags.push(`<span class="tag">${esc(t('pev.next', { t: fmtDur(st.nextBossIn) }))}</span>`);
    tags.push(`<span class="tag">${esc(t('pev.zombiesNow', { n: fmtNum(st.zombies || 0) }))}</span>`);
    if (st.zForcedIn > 0) tags.push(`<span class="tag tag--busy">${esc(t('pev.zForced', { t: fmtDur(st.zForcedIn) }))}</span>`);
    // Por qué no hay zombis ahora mismo
    const z = pv.data?.settings?.events?.zombies || {};
    if (!st.zombies) {
      const why = !z.enabled && !st.zForcedIn ? '' : !st.players ? 'pev.zWhy.noPlayers' : !st.night && !z.day && !st.zForcedIn ? 'pev.zWhy.day'
        : st.zEligible === 0 ? 'pev.zWhy.blocked' : st.zFails > 0 ? 'pev.zWhy.ground' : '';
      if (why) tags.push(`<span class="tag tag--warn-soft">${esc(t(why))}</span>`);
    }
  }
  $('#pevStatus').innerHTML = tags.join('');
  const nb = (st?.bosses || []).length;
  $('#pevStart').disabled = !st?.ok || nb >= (st?.count || 1);
  $('#pevStop').disabled = !st?.ok || !nb;
}
$('#pevZombies').onclick = async () => { const r = await act(() => api('/pve/events/zombies/start', { body: {} }), t('pev.zStarted')); if (r) renderEvStatus(r); };
$('#pevStart').onclick = async () => { const r = await act(() => api('/pve/events/boss/start', { body: {} }), t('pev.started')); if (r) renderEvStatus(r); };
$('#pevStop').onclick = async () => {
  if (!await confirmDialog({ title: t('pev.stopTitle'), body: t('pev.stopBody'), confirm: t('pev.stopNow'), danger: true })) return;
  const r = await act(() => api('/pve/events/boss/stop', { body: {} }), t('pev.stopped')); if (r) renderEvStatus(r);
};
$('#pveEvents').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements, n = (k) => +f[k].value;
  const events = {
    boss: { enabled: f.b_enabled.checked, name: f.b_name.value.trim(), prefab: f.b_prefab.value, everyMin: n('b_everyMin'), durationMin: n('b_durationMin'), health: n('b_health'), damage: n('b_damage'),
      guards: n('b_guards'), guardHealth: n('b_guardHealth'), marker: f.b_marker.checked, count: n('b_count'), tiers: Object.fromEntries(['easy', 'normal', 'hard', 'extreme'].map(k => [k, f['bt_' + k].checked])), crate: f.b_crate.value, reserveMin: n('b_reserveMin'),
      loot: parseLines(f.b_loot.value).map(([s, a]) => ({ s, a: +a || 1 })), places: pv.places,
      abilities: { rage: f.a_rage.checked, summon: f.a_summon.checked, heal: f.a_heal.checked, shield: f.a_shield.checked, grenades: f.a_grenades.checked, bleed: f.a_bleed.checked,
        rageBelow: n('a_rageBelow'), rageDamage: n('a_rageDamage'), summonCount: n('a_summonCount'), healBelow: n('a_healBelow'), healPct: n('a_healPct'), shieldPct: n('a_shieldPct'), grenadeEvery: n('a_grenadeEvery'), bleedAmount: n('a_bleedAmount') },
      scale: { enabled: f.s_enabled.checked, perPlayer: n('s_perPlayer') / 100, perArmor: n('s_perArmor') / 100, damageShare: n('s_damageShare') / 100, max: n('s_max'), range: n('s_range') } },
    zombies: { enabled: f.z_enabled.checked, day: f.z_day.checked, nearBase: f.z_nearBase.checked, perPlayer: n('z_perPlayer'), max: n('z_max'), health: n('z_health'), damage: n('z_damage'), minDist: n('z_minDist'), maxDist: n('z_maxDist') },
  };
  const r = await act(() => api('/pve', { method: 'PUT', body: { events } }));
  if (!r) return;
  pv.data = r;
  toast(t(r.applied ? 'pve.savedLive' : 'pve.savedLater'));
  renderPve();
};

// ---------- Jugar con amigos: comprobador de conexión y partida privada ----------
const fr = { data: null };
async function loadFriends() {
  try { fr.data = await api('/friends'); } catch (e) { toast(e.message, true); return; }
  renderFriends();
}
function renderFriends() {
  const d = fr.data;
  $('#frEnabled').checked = d.enabled;
  $('#frEnabled').disabled = !can('server.config');
  $('#frState').textContent = t(d.enabled ? 'fr.stOn' : 'fr.stOff');
  $('#frState').className = 'tag' + (d.enabled ? ' tag--ok' : '');
  const note = !d.bridge ? t(d.online ? 'pve.needBridge' : 'pve.offline') : '';
  $('#frNote').hidden = !note; $('#frNoteText').textContent = note;
  $('#frAddHint').textContent = t(d.hasSteamKey ? 'fr.addHintKey' : 'fr.addHint');
  const canEdit = can('server.config');
  $('#frList').innerHTML = d.list.length ? d.list.map(x => `<li><span>${esc(x.name || t('fr.noName'))}</span><small><a href="https://steamcommunity.com/profiles/${esc(x.steamid)}" target="_blank" rel="noopener">${esc(x.steamid)}</a></small>${canEdit ? `<button type="button" class="btn btn-sm btn-quiet" data-frdel="${esc(x.steamid)}" aria-label="${esc(t('common.delete'))}"><svg class="i"><use href="#i-trash"/></svg></button>` : ''}</li>`).join('')
    : `<li class="muted">${esc(t('fr.empty'))}</li>`;
  $('#frCandWrap').hidden = !d.candidates.length || !canEdit;
  $('#frCands').innerHTML = d.candidates.map(p => `<button type="button" class="btn btn-sm" data-fradd="${esc(p.steamid)}" data-name="${esc(p.name)}"><svg class="i"><use href="#i-plus"/></svg>${esc(p.name)}</button>`).join('');
  applyPerms($('[data-section="friends"]'));
}
$('#frAdd').onsubmit = async (e) => {
  e.preventDefault();
  const r = await act(() => api('/friends', { body: { id: e.target.elements.id.value } }), t('fr.added'));
  if (r) { fr.data = r; e.target.reset(); renderFriends(); }
};
$('#frCands').onclick = async (e) => {
  const b = e.target.closest('[data-fradd]'); if (!b) return;
  const r = await act(() => api('/friends', { body: { id: b.dataset.fradd, name: b.dataset.name } }), t('fr.added'));
  if (r) { fr.data = r; renderFriends(); }
};
$('#frList').onclick = async (e) => {
  const b = e.target.closest('[data-frdel]'); if (!b) return;
  const r = await act(() => api(`/friends/${b.dataset.frdel}`, { method: 'DELETE' }));
  if (r) { fr.data = r; renderFriends(); }
};
$('#frEnabled').onchange = async (e) => {
  const on = e.target.checked;
  if (on && !await confirmDialog({ title: t('fr.onTitle'), body: t('fr.onBody', { n: fr.data.list.length }), confirm: t('fr.onBtn') })) { e.target.checked = false; return; }
  const r = await act(() => api('/friends/enabled', { method: 'PUT', body: { on } }));
  if (!r) { e.target.checked = !on; return; }
  fr.data = r;
  toast(on ? (r.kicked ? t('fr.onKicked', { n: r.kicked }) : t(r.applied ? 'fr.onDone' : 'pve.savedLater')) : t('fr.offDone'));
  renderFriends();
};

function frLine(ok, text, extra = '') {
  const icon = ok === true ? 'ok' : ok === false ? 'bad' : 'warn';
  return `<li class="fr-${icon}"><span class="fr-dot"></span><div>${text}${extra}</div></li>`;
}
$('#frCheck').onclick = async (e) => {
  const btn = e.currentTarget; btn.disabled = true;
  $('#frResults').innerHTML = `<li class="muted">${esc(t('fr.checking'))}</li>`; $('#frHelp').innerHTML = '';
  let r; try { r = await api('/friends/check', { body: {} }); } catch (err) { toast(err.message, true); btn.disabled = false; $('#frResults').innerHTML = ''; return; }
  btn.disabled = false;
  const L = [];
  L.push(frLine(r.running, esc(t(r.running ? 'fr.r.running' : 'fr.r.stopped'))));
  L.push(frLine(r.ip ? true : null, r.ip ? esc(t('fr.r.ip', { ip: r.ip })) : esc(t('fr.r.noIp'))));
  if (r.running) {
    if (r.reachable === true) L.push(frLine(true, esc(t('fr.r.visible'))));
    else if (r.reachable === false) L.push(frLine(false, esc(t(r.startedAgo != null && r.startedAgo < 600000 ? 'fr.r.notYet' : 'fr.r.hidden'))));
    else L.push(frLine(null, esc(t('fr.r.unknown'))));
  }
  if (r.cgnat) L.push(frLine(false, esc(t('fr.r.cgnat'))));
  $('#frResults').innerHTML = L.join('');
  let help = '';
  if (r.connect) help += `<div class="fr-connect"><p><b>${esc(t('fr.howJoin'))}</b></p><p>${esc(t('fr.howJoin1'))}</p><code class="fr-code">client.connect ${esc(r.connect)}</code> <button type="button" class="btn btn-sm" data-copy="client.connect ${esc(r.connect)}">${esc(t('fr.copy'))}</button>${r.lan?.length ? `<p class="field-hint">${esc(t('fr.lanHint', { ip: r.lan[0], port: r.gamePort }))}</p>` : ''}</div>`;
  if (r.running && r.reachable !== true && !r.remote) {
    if (r.cgnat) help += `<div class="callout callout--warn"><svg class="i"><use href="#i-alert"/></svg><div class="callout-body">${t('fr.cgnatHelp')}</div></div>`;
    else {
      help += `<div class="fr-ports"><p><b>${esc(t('fr.portsTitle'))}</b></p><p>${esc(t('fr.portsBody', { g: r.gamePort, q: r.queryPort, lan: r.lan?.[0] || '?' }))}</p>`;
      if (r.upnp?.found && can('server.config')) help += `<button type="button" class="btn btn-primary btn-sm" id="frUpnp"><svg class="i"><use href="#i-plug"/></svg><span>${esc(t('fr.upnpBtn'))}</span></button> <small class="field-hint">${esc(t('fr.upnpHint'))}</small>`;
      else help += `<p class="field-hint">${esc(t('fr.noUpnp'))}</p>`;
      help += `<ol class="fr-steps">${t('fr.manualSteps', { g: r.gamePort, q: r.queryPort, lan: esc(r.lan?.[0] || '?') })}</ol><p class="field-hint">${esc(t('fr.firewall'))}</p></div>`;
    }
  }
  $('#frHelp').innerHTML = help;
};
$('#frHelp').addEventListener('click', async (e) => {
  const c = e.target.closest('[data-copy]');
  if (c) { try { await navigator.clipboard.writeText(c.dataset.copy); toast(t('fr.copied')); } catch { /* sin portapapeles */ } return; }
  const u = e.target.closest('#frUpnp'); if (!u) return;
  u.disabled = true;
  const r = await act(() => api('/friends/upnp', { body: {} }));
  u.disabled = false;
  if (!r) return;
  if (r.ok) toast(t('fr.upnpOk'));
  else toast(r.reason === 'no_router' ? t('fr.upnpNoRouter') : t('fr.upnpFail', { list: r.ports.filter(p => !p.ok).map(p => `${p.proto} ${p.port}`).join(', ') }), true);
  if (r.ok) setTimeout(() => $('#frCheck').click(), 1500);
});

// ---------- Misiones: Quest Houses, generador, misiones propias y tienda de puntos ----------
const qs = { data: null, custom: [] };
const QS_TYPES = ['gather', 'craft', 'kill', 'loot', 'visit', 'deliver'];
async function loadQuests() {
  try { qs.data = await api('/quests'); } catch (e) { toast(e.message, true); return; }
  renderQuests();
}
function qsTarget(q) {
  if (q.type === 'kill') return t('qg.k.' + q.target);
  if (q.type === 'loot') return t('qg.l.' + q.target);
  return q.target;
}
function renderQuests() {
  const d = qs.data, st = d.settings, f = $('#qsForm').elements, g = st.generator;
  f.enabled.checked = st.enabled; f.maxActive.value = st.maxActive; f.claimAtHouse.checked = st.claimAtHouse;
  f.g_enabled.checked = g.enabled; f.g_daily.value = g.daily; f.g_weekly.value = g.weekly; f.g_difficulty.value = g.difficulty; f.g_hour.value = g.hour; f.g_scrap.checked = g.scrap;
  $('#qsTypes').innerHTML = QS_TYPES.map(k => `<label class="check"><input type="checkbox" data-qtype="${k}" ${g.types[k] ? 'checked' : ''}><span>${esc(t('qs.type.' + k))}</span></label>`).join('');
  $('#qsState').textContent = t(st.enabled ? 'pve.stOn' : 'pve.stOff'); $('#qsState').className = 'tag' + (st.enabled ? ' tag--ok' : '');
  let note = '';
  if (d.framework === 'none') note = t('rt.needFw');
  else if (!d.bridge) note = t(d.online ? 'pve.needBridge' : 'pve.offline');
  else if (d.bridgeInfo?.outdated) note = t('rt.bridgeOutdated', { v: d.bridgeInfo.version, b: d.bridgeInfo.bundled });
  else if (d.status?.unknown?.length) note = t('pvx.unknown', { list: d.status.unknown.join(', ') });
  $('#qsNote').hidden = !note; $('#qsNoteText').textContent = note;
  const canEdit = can('server.config');
  $('#qsHouses').innerHTML = st.houses.length ? st.houses.map((h, i) => `<li><span>${esc(h.name)}</span><small>${esc(h.grid || `${Math.round(h.x)}, ${Math.round(h.z)}`)}</small>${canEdit ? `<button type="button" class="btn btn-sm btn-quiet" data-qhdel="${i}" aria-label="${esc(t('common.delete'))}"><svg class="i"><use href="#i-trash"/></svg></button>` : ''}</li>`).join('')
    : `<li class="muted">${esc(t('qs.noHouses'))}</li>`;
  $('#qsHousePlayer').innerHTML = d.players.length ? d.players.map(p => `<option value="${esc(p.steamid)}">${esc(p.name)}</option>`).join('') : `<option value="">${esc(t('qs.noPlayers'))}</option>`;
  $('#qsHouseAdd').disabled = !d.players.length;
  const cur = [...(d.current.daily || []).map(q => ({ ...q, k: 'daily' })), ...(d.current.weekly || []).map(q => ({ ...q, k: 'weekly' }))];
  $('#qsCurrent').innerHTML = cur.length ? cur.map(q => `<li><span class="tag${q.k === 'weekly' ? ' tag--busy' : ''}">${esc(t('qs.' + q.k))}</span> ${esc(q.title)} <small>${fmtNum(q.points)} pts</small></li>`).join('')
    : `<li class="muted">${esc(t('qs.noCurrent'))}</li>`;
  const top = d.status?.top || [];
  $('#qsTop').innerHTML = top.length ? top.map(p => `<li><b>${esc(p.name)}</b> <small>${esc(t('qs.topLine', { p: fmtNum(p.points), d: p.done }))}</small></li>`).join('') : `<li class="muted">${esc(t('qs.noTop'))}</li>`;
  qs.custom = (st.custom || []).map(q => ({ ...q, items: (q.items || []).map(i => ({ ...i })) }));
  renderQsCustom();
  $('#qsShopForm').elements.shop.value = (st.shop || []).map(x => `${x.s} ${x.a} ${x.price}`).join('\n');
  applyPerms($('[data-section="quests"]'));
}
function qsTargetInput(q) {
  if (q.type === 'kill' || q.type === 'loot') {
    const opts = (q.type === 'kill' ? qs.data.options.kill : qs.data.options.loot);
    return `<select data-f="target">${opts.map(o => `<option value="${o}" ${o === q.target ? 'selected' : ''}>${esc(t((q.type === 'kill' ? 'qg.k.' : 'qg.l.') + o))}</option>`).join('')}</select>`;
  }
  const list = q.type === 'visit' ? 'qsMonList' : 'qsItemsHint';
  return `<input data-f="target" list="${list}" value="${esc(q.target || '')}" placeholder="${esc(t(q.type === 'visit' ? 'qs.ph.visit' : 'qs.ph.item'))}">`;
}
function renderQsCustom() {
  const kits = qs.data.kits || [], groups = qs.data.vipGroups || [];
  $('#qsCustom').innerHTML = (qs.custom.length ? qs.custom.map((q, i) => `
    <div class="pvx-kit" data-q="${i}">
      <div class="qs-row">
        <label class="field"><span>${esc(t('qs.f.title'))}</span><input data-f="title" maxlength="60" value="${esc(q.title || '')}"></label>
        <label class="field"><span>${esc(t('qs.f.type'))}</span><select data-f="type">${QS_TYPES.map(k => `<option value="${k}" ${k === q.type ? 'selected' : ''}>${esc(t('qs.type.' + k))}</option>`).join('')}</select></label>
        <label class="field"><span>${esc(t('qs.f.target'))}</span>${qsTargetInput(q)}</label>
        <label class="field"><span>${esc(t('qs.f.amount'))}</span><input data-f="amount" type="number" min="1" value="${q.amount || 1}"></label>
        <label class="check qs-on"><input type="checkbox" data-f="enabled" ${q.enabled !== false ? 'checked' : ''}><span>${esc(t('qs.f.on'))}</span></label>
        <button type="button" class="btn btn-sm btn-quiet" data-qdel="${i}" aria-label="${esc(t('common.delete'))}"><svg class="i"><use href="#i-trash"/></svg></button>
      </div>
      <label class="field"><span>${esc(t('qs.f.desc'))}</span><input data-f="desc" maxlength="140" value="${esc(q.desc || '')}"></label>
      <div class="qs-row">
        <label class="field"><span>${esc(t('qs.f.points'))}</span><input data-f="points" type="number" min="0" value="${q.points || 0}"></label>
        <label class="field"><span>${esc(t('qs.f.period'))}</span><select data-f="period"><option value="once" ${q.period !== 'repeat' ? 'selected' : ''}>${esc(t('qs.p.once'))}</option><option value="repeat" ${q.period === 'repeat' ? 'selected' : ''}>${esc(t('qs.p.repeat'))}</option></select></label>
        <label class="field"><span>${esc(t('qs.f.cooldown'))}</span><input data-f="cooldownH" type="number" min="1" value="${q.cooldownH || 24}"></label>
        <label class="field"><span>${esc(t('qs.f.kit'))}</span><input data-f="kit" list="qsKitList" value="${esc(q.kit || '')}"></label>
        <label class="field"><span>${esc(t('qs.f.group'))}</span><input data-f="group" list="qsGroupList" value="${esc(q.group || '')}"></label>
        <label class="field"><span>${esc(t('qs.f.days'))}</span><input data-f="groupDays" type="number" min="0" value="${q.groupDays || 0}"></label>
      </div>
      <label class="field"><span>${esc(t('qs.f.items'))}</span><textarea data-f="items" data-itempick="items" rows="2" spellcheck="false" placeholder="scrap 200&#10;ammo.rifle 64">${esc((q.items || []).map(it => `${it.s} ${it.a}`).join('\n'))}</textarea></label>
    </div>`).join('') : `<p class="muted">${esc(t('qs.noCustom'))}</p>`)
    + `<datalist id="qsKitList">${kits.map(k => `<option value="${esc(k)}">`).join('')}</datalist><datalist id="qsGroupList">${groups.map(k => `<option value="${esc(k)}">`).join('')}</datalist><datalist id="qsMonList">${(qs.data.monuments || []).map(m => `<option value="${esc(m)}">`).join('')}</datalist>`;
  enhanceItemFields($('#qsCustom'));
}
function readQsCustom() {
  return $$('#qsCustom .pvx-kit').map((el, i) => {
    const g = (k) => el.querySelector(`[data-f="${k}"]`);
    return { id: qs.custom[i]?.id, enabled: g('enabled').checked, title: g('title').value, desc: g('desc').value, type: g('type').value, target: g('target').value, amount: +g('amount').value,
      points: +g('points').value, period: g('period').value, cooldownH: +g('cooldownH').value, kit: g('kit').value, group: g('group').value, groupDays: +g('groupDays').value,
      items: parseLines(g('items').value).map(([s, a]) => ({ s, a: +a || 1 })) };
  });
}
$('#qsCustom').addEventListener('change', (e) => {
  if (e.target.dataset.f !== 'type') return;
  qs.custom = readQsCustom();
  const i = +e.target.closest('[data-q]').dataset.q;
  qs.custom[i].target = qs.custom[i].type === 'kill' ? 'npc' : qs.custom[i].type === 'loot' ? 'crate' : '';
  renderQsCustom();
});
$('#qsCustom').addEventListener('click', (e) => {
  const b = e.target.closest('[data-qdel]'); if (!b) return;
  qs.custom = readQsCustom(); qs.custom.splice(+b.dataset.qdel, 1); renderQsCustom();
});
$('#qsAddQuest').onclick = () => { qs.custom = readQsCustom(); qs.custom.push({ title: '', type: 'gather', target: 'wood', amount: 1000, points: 20, period: 'once', cooldownH: 24, items: [], enabled: true }); renderQsCustom(); };
async function qsSave(body, msg) {
  const r = await act(() => api('/quests', { method: 'PUT', body }));
  if (!r) return;
  qs.data = r; toast(msg || t(r.applied ? 'pve.savedLive' : 'pve.savedLater')); renderQuests();
}
$('#qsForm').onsubmit = (e) => {
  e.preventDefault();
  const f = e.target.elements, types = {};
  $$('#qsTypes [data-qtype]').forEach(c => { types[c.dataset.qtype] = c.checked; });
  qsSave({ enabled: f.enabled.checked, maxActive: +f.maxActive.value, claimAtHouse: f.claimAtHouse.checked,
    generator: { enabled: f.g_enabled.checked, daily: +f.g_daily.value, weekly: +f.g_weekly.value, difficulty: f.g_difficulty.value, hour: +f.g_hour.value, scrap: f.g_scrap.checked, types } });
};
$('#qsCustomForm').onsubmit = (e) => { e.preventDefault(); qsSave({ custom: readQsCustom() }); };
$('#qsShopForm').onsubmit = (e) => { e.preventDefault(); qsSave({ shop: parseLines(e.target.elements.shop.value).map(([s, a, p]) => ({ s, a: +a || 1, price: +p || 10 })) }); };
$('#qsRegen').onclick = async () => {
  if (!await confirmDialog({ title: t('qs.regenTitle'), body: t('qs.regenBody'), confirm: t('qs.regen') })) return;
  const r = await act(() => api('/quests/regenerate', { body: {} }), t('qs.regenDone'));
  if (r) { qs.data = r; renderQuests(); }
};
$('#qsHouseAdd').onclick = async () => {
  const id = $('#qsHousePlayer').value; if (!id) return;
  const r = await act(() => api('/quests/house', { body: { steamid: id, name: $('#qsHouseName').value } }), t('qs.houseAdded'));
  if (r) { qs.data = r; $('#qsHouseName').value = ''; renderQuests(); }
};
$('#qsHouses').onclick = async (e) => {
  const b = e.target.closest('[data-qhdel]'); if (!b) return;
  const houses = qs.data.settings.houses.filter((_, i) => i !== +b.dataset.qhdel);
  qsSave({ houses });
};

// ---------- Habilidades: experiencia, niveles y árboles ----------
const sk = { data: null };
async function loadSkills() {
  try { sk.data = await api('/skills'); } catch (e) { toast(e.message, true); return; }
  renderSkills();
}
function skCurve() {
  const f = $('#skForm').elements, base = +f.baseXp.value || 100, g = +f.growth.value || 1.2, max = +f.maxLevel.value || 50;
  const total = (n) => { let s = 0; for (let i = 0; i < n; i++) s += base * Math.pow(g, i); return Math.round(s); };
  $('#skCurve').textContent = t('sk.curve', { a: fmtNum(Math.round(base)), b: fmtNum(Math.round(base * Math.pow(g, 9))), c: fmtNum(total(10)), d: fmtNum(total(Math.min(max, 30))), m: Math.min(max, 30) });
}
function renderSkills() {
  const d = sk.data, st = d.settings, f = $('#skForm').elements;
  f.enabled.checked = st.enabled; f.resetOnWipe.checked = st.resetOnWipe;
  for (const k of SK_NUMS) f[k].value = st[k];
  $('#skState').textContent = t(st.enabled ? 'pve.stOn' : 'pve.stOff'); $('#skState').className = 'tag' + (st.enabled ? ' tag--ok' : '');
  let note = '';
  if (d.framework === 'none') note = t('rt.needFw');
  else if (!d.bridge) note = t(d.online ? 'pve.needBridge' : 'pve.offline');
  else if (d.bridgeInfo?.outdated) note = t('rt.bridgeOutdated', { v: d.bridgeInfo.version, b: d.bridgeInfo.bundled });
  $('#skNote').hidden = !note; $('#skNoteText').textContent = note;
  $('#skXp').innerHTML = d.xpKeys.map(k => `<label class="field field--inline"><span>${esc(t('sk.x.' + k))}</span><input type="number" min="0" step="0.5" data-xp="${k}" value="${st.xp[k]}"></label>`).join('');
  $('#skNodes tbody').innerHTML = st.nodes.map(n => `<tr data-node="${n.id}"><td class="sk-icon"><img src="${esc(iconUrl(n.icon))}" alt="" loading="lazy" onerror="this.style.visibility='hidden'"><input data-k="icon" value="${esc(n.icon || '')}" list="qsItemsHint" spellcheck="false" aria-label="${esc(t('sk.h.icon'))}"></td><td><b>${esc(t('sk.n.' + n.id))}</b>${n.tier >= 3 ? ` <span class="tag tag--busy">★ ${esc(t('sk.ultimate'))}</span>` : ''}<div class="field-hint">${esc(t('sk.d.' + n.id))}</div></td><td>${esc(t('sk.t.' + n.tree))}</td>
    <td class="num"><input type="number" min="1" max="4" data-k="tier" value="${n.tier}"></td><td class="num"><input type="number" min="1" max="20" data-k="max" value="${n.max}"></td>
    <td class="num"><input type="number" min="0.1" max="100" step="0.1" data-k="per" value="${n.per}"></td><td class="num"><input type="number" min="1" max="10" data-k="cost" value="${n.cost}"></td>
    <td><label class="check"><input type="checkbox" data-k="on" ${n.on ? 'checked' : ''}></label></td></tr>`).join('');
  $('#skCustom tbody').innerHTML = (st.custom || []).map(skCustomRow).join('');
  skCustomEmpty();
  skCurve();
  const top = d.stats?.top || [];
  $('#skTop').innerHTML = top.length ? top.map(p => `<li><b>${esc(p.name)}</b> <small>${esc(t('sk.topLine', { l: p.level, s: p.spent, p: p.points }))}</small></li>`).join('') : `<li class="muted">${esc(t('sk.noTop'))}</li>`;
  $('#skPlayer').innerHTML = d.players.length ? d.players.map(p => `<option value="${esc(p.steamid)}">${esc(p.name)}</option>`).join('') : `<option value="">${esc(t('qs.noPlayers'))}</option>`;
  $('#skGive').disabled = $('#skResetPlayer').disabled = !d.players.length;
  applyPerms($('[data-section="skills"]'));
}
const SK_NUMS = ['maxLevel', 'baseXp', 'growth', 'pointsPerLevel', 'tierPoints', 'resetCost', 'extraScrap', 'reviveCooldown', 'reviveHealth'];
// Mejoras propias: un nombre, un efecto de los de serie, su árbol, escalón y valores
function skCustomRow(n) {
  const d = sk.data, opt = (list, cur, pre) => list.map(v => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(t(pre + v))}</option>`).join('');
  return `<tr data-custom="${esc(n.id || '')}"><td class="sk-icon"><img src="${esc(iconUrl(n.icon))}" alt="" loading="lazy" onerror="this.style.visibility='hidden'"><input data-k="icon" value="${esc(n.icon || '')}" list="qsItemsHint" spellcheck="false" aria-label="${esc(t('sk.h.icon'))}"></td>
    <td class="sk-name"><input data-k="name" maxlength="40" value="${esc(n.name || '')}" placeholder="${esc(t('sk.ph.name'))}" required><input data-k="desc" maxlength="140" value="${esc(n.desc || '')}" placeholder="${esc(t('sk.ph.desc'))}"></td>
    <td><select data-k="effect">${opt(d.effects, n.effect, 'sk.n.')}</select></td><td><select data-k="tree">${opt(d.trees, n.tree, 'sk.t.')}</select></td>
    <td class="num"><input type="number" min="1" max="4" data-k="tier" value="${n.tier}"></td><td class="num"><input type="number" min="1" max="20" data-k="max" value="${n.max}"></td>
    <td class="num"><input type="number" min="0.1" max="100" step="0.1" data-k="per" value="${n.per}"></td><td class="num"><input type="number" min="1" max="10" data-k="cost" value="${n.cost}"></td>
    <td><label class="check"><input type="checkbox" data-k="on" ${n.on !== false ? 'checked' : ''}></label></td>
    <td><button type="button" class="btn btn-quiet btn-sm" data-del title="${esc(t('sk.del'))}" aria-label="${esc(t('sk.del'))}"><svg class="i"><use href="#i-trash"/></svg></button></td></tr>`;
}
function skCustomEmpty() { $('#skCustomEmpty').hidden = !!$('#skCustom tbody').children.length; }
['baseXp', 'growth', 'maxLevel'].forEach(k => $('#skForm').elements[k].addEventListener('input', skCurve));
['#skNodes', '#skCustom'].forEach(sel => $(sel).addEventListener('change', (e) => {
  if (e.target.dataset.k !== 'icon') return;
  const img = e.target.parentElement.querySelector('img');
  img.style.visibility = ''; img.src = iconUrl(e.target.value.trim());
}));
$('#skCustom').addEventListener('change', (e) => {
  // Al elegir otro efecto se proponen sus valores de serie
  if (e.target.dataset.k !== 'effect') return;
  const base = sk.data.settings.nodes.find(n => n.id === e.target.value), tr = e.target.closest('tr');
  if (!base) return;
  for (const k of ['tier', 'max', 'per', 'cost']) tr.querySelector(`[data-k="${k}"]`).value = base[k];
  tr.querySelector('[data-k="tree"]').value = base.tree;
});
$('#skCustom').addEventListener('click', (e) => {
  const b = e.target.closest('[data-del]'); if (!b) return;
  b.closest('tr').remove(); skCustomEmpty();
});
$('#skCustomAdd').onclick = () => {
  if (!sk.data) return;
  const base = sk.data.settings.nodes[0];
  $('#skCustom tbody').insertAdjacentHTML('beforeend', skCustomRow({ effect: base.id, tree: base.tree, tier: base.tier, max: base.max, per: base.per, cost: base.cost, icon: base.icon, on: true }));
  skCustomEmpty();
  $('#skCustom tbody tr:last-child [data-k="name"]').focus();
};
$('#skForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements, xp = {}, nodes = {};
  $$('#skXp [data-xp]').forEach(i => { xp[i.dataset.xp] = +i.value; });
  $$('#skNodes [data-node]').forEach(tr => { const g = (k) => tr.querySelector(`[data-k="${k}"]`); nodes[tr.dataset.node] = { on: g('on').checked, tier: +g('tier').value, max: +g('max').value, per: +g('per').value, cost: +g('cost').value, icon: g('icon').value.trim() }; });
  const custom = $$('#skCustom [data-custom]').map(tr => { const g = (k) => tr.querySelector(`[data-k="${k}"]`); return { id: tr.dataset.custom || undefined, name: g('name').value.trim(), desc: g('desc').value.trim(), effect: g('effect').value, tree: g('tree').value, tier: +g('tier').value, max: +g('max').value, per: +g('per').value, cost: +g('cost').value, icon: g('icon').value.trim(), on: g('on').checked }; });
  const body = { enabled: f.enabled.checked, resetOnWipe: f.resetOnWipe.checked, xp, nodes, custom };
  for (const k of SK_NUMS) body[k] = +f[k].value;
  const r = await act(() => api('/skills', { method: 'PUT', body }));
  if (r) { sk.data = r; toast(t(r.applied ? 'pve.savedLive' : 'pve.savedLater')); renderSkills(); }
};
$('#skGive').onclick = async () => {
  const id = $('#skPlayer').value; if (!id) return;
  const r = await act(() => api('/skills/player', { body: { steamid: id, action: 'xp', amount: +$('#skXpAmount').value } }), t('sk.given'));
  if (r) { sk.data = r; renderSkills(); }
};
$('#skResetPlayer').onclick = async () => {
  const id = $('#skPlayer').value; if (!id) return;
  if (!await confirmDialog({ title: t('sk.resetTitle'), body: t('sk.resetBody', { name: $('#skPlayer').selectedOptions[0]?.textContent || id }), confirm: t('sk.resetPlayer'), danger: true })) return;
  const r = await act(() => api('/skills/player', { body: { steamid: id, action: 'reset' } }), t('sk.resetDone'));
  if (r) { sk.data = r; renderSkills(); }
};

const rt = { data: null, world: null };
const fmtX = (n) => `${String(n).replace('.', LANG === 'en' ? '.' : ',')}x`;

async function loadRates() {
  try { rt.data = await api('/rates'); } catch (e) { toast(e.message, true); return; }
  renderMode(); renderRates();
  loadWorld();
}
function renderMode() {
  const d = rt.data; if (!d) return;
  const mode = d.pve ? 'pve' : 'pvp';
  $('#modeCard').dataset.mode = mode;
  $$('.mode-opt').forEach(b => {
    const on = b.dataset.mode === mode;
    b.setAttribute('aria-checked', String(on));
    b.disabled = !can('server.config');
  });
  $('#modeLive').textContent = d.online ? t('rt.liveOn') : t('rt.liveOff');
}
function renderRates() {
  const d = rt.data, r = d.rates, f = $('#ratesForm').elements;
  for (const k of RATE_KEYS) { f[k].value = r[k]; $('#o_' + k).textContent = fmtX(r[k]); }
  f.decayScale.value = r.decayScale; f.crateSeconds.value = r.crateSeconds;
  for (const k of ['upkeep', 'radiation', 'stability', 'announce']) f[k].checked = !!r[k];
  markPreset();
  const needFw = d.framework === 'none', bi = d.bridgeInfo || {};
  const btn = (key) => can('watch.settings') ? ` <button type="button" class="btn btn-sm btn-primary" id="rtInstallBridge">${esc(t(key))}</button>` : '';
  let msg = '';
  if (needFw) msg = `${esc(t('rt.needFw'))} <button type="button" class="link" data-goto="install">${esc(t('rt.goInstall'))}</button>`;
  else if (bi.error) msg = `${esc(t('rt.bridgeErr'))}<code class="bridge-err">${esc(bi.error.line)}</code>${btn('rt.reinstallBridge')}`;
  else if (!d.bridge && !bi.installed) msg = esc(t('rt.bridgeNotInstalled')) + btn('rt.installBridge');
  else if (!d.bridge && !d.online) msg = esc(t('rt.bridgeOffline'));
  else if (!d.bridge) msg = esc(t('rt.needBridge')) + btn('rt.reinstallBridge');
  else if (bi.outdated) msg = esc(t('rt.bridgeOutdated', { v: bi.version, b: bi.bundled })) + btn('rt.updateBridge');
  $('#rtNeedFw').hidden = !msg;
  $('#rtNeedFw').classList.toggle('callout--info', !!(d.bridge && bi.outdated));
  $('#rtNeedFwText').innerHTML = msg;
  if ($('#rtInstallBridge')) $('#rtInstallBridge').onclick = async (e) => {
    if (isRemoteMode()) return bridgeManualDialog();
    e.currentTarget.disabled = true;
    if (await act(() => api('/watch/bridge', { body: {} }), t('rt.bridgeInstalling'))) {
      setTimeout(loadRates, 8000); setTimeout(loadRates, 17000);
    } else e.currentTarget.disabled = false;
  };
  const b = $('#rtBridge');
  b.textContent = needFw ? t('rt.badgeFw') : d.bridge ? (bi.version ? `${t('rt.badgeOk')} · v${bi.version}` : t('rt.badgeOk')) : t('rt.badgeBridge');
  b.className = 'rt-badge' + (d.bridge ? ' rt-badge--ok' : '');
  $('#ratesState').textContent = d.online ? '' : t('rt.applyLater');
  applyPerms($('[data-section="rates"]'));
}
function markPreset() {
  const f = $('#ratesForm').elements, vals = RATE_KEYS.map(k => +f[k].value);
  $$('.preset').forEach(p => p.setAttribute('aria-pressed', String(vals.every(v => v === +p.dataset.preset))));
}
$('#ratesForm').addEventListener('input', (e) => {
  if (RATE_KEYS.includes(e.target.name)) { $('#o_' + e.target.name).textContent = fmtX(+e.target.value); markPreset(); }
});
$$('.preset').forEach(p => p.onclick = () => {
  const f = $('#ratesForm').elements, n = +p.dataset.preset;
  for (const k of RATE_KEYS) { f[k].value = n; $('#o_' + k).textContent = fmtX(n); }
  markPreset();
});
$('#ratesForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements, body = {};
  for (const k of RATE_KEYS) body[k] = +f[k].value;
  body.decayScale = +f.decayScale.value; body.crateSeconds = +f.crateSeconds.value;
  for (const k of ['upkeep', 'radiation', 'stability', 'announce']) body[k] = f[k].checked;
  const r = await act(() => api('/rates', { method: 'PUT', body }));
  if (!r) return;
  rt.data = r; renderRates();
  const a = r.applied || {};
  toast(!r.online ? t('rt.savedLater') : (a.multipliers || r.framework === 'none' ? t('rt.savedLive') : t('rt.savedNoBridge')));
  refreshStatus();
};
$$('.mode-opt').forEach(b => b.onclick = async () => {
  const pve = b.dataset.mode === 'pve';
  if (!rt.data || rt.data.pve === pve) return;
  if (!await confirmDialog({ title: t(pve ? 'rt.toPve' : 'rt.toPvp'), body: esc(t(pve ? 'rt.toPveBody' : 'rt.toPvpBody')), confirm: t(pve ? 'rt.toPve' : 'rt.toPvp'), danger: !pve })) return;
  b.classList.add('is-busy');
  const r = await act(() => api('/rates/mode', { method: 'PUT', body: { pve } }), t(pve ? 'rt.nowPve' : 'rt.nowPvp'));
  b.classList.remove('is-busy');
  if (r) { rt.data = r; renderMode(); refreshStatus(); }
});

async function loadWorld() {
  try { rt.world = await api('/world'); } catch { rt.world = { online: false }; }
  renderWorld();
}
function renderWorld() {
  const w = rt.world || {}, ok = can('server.control');
  const hh = (h) => `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.round((h % 1) * 60) % 60).padStart(2, '0')}`;
  $('#wdClock').textContent = !w.online ? t('wd.offline') : (w.hour != null ? t(w.frozen ? 'wd.clockFrozen' : 'wd.clock', { h: hh(w.hour) }) : '');
  $$('#worldPanel [data-time], #worldPanel [data-weather]').forEach(b => { b.disabled = !w.online || !ok; });
  $$('#worldPanel [data-event]').forEach(b => { b.disabled = !w.online || !w.bridge || !ok; });
  $('#wdFreeze').disabled = !w.online || !ok;
  $('#wdFreeze').checked = !!w.frozen;
  $('#wdEvHint').textContent = !w.online ? '' : w.bridge ? t('wd.evHint') : t('wd.evNeedBridge');
}
async function worldAct(btn, path, body, okMsg) {
  btn.classList.add('is-busy');
  const r = await act(() => api(path, { body }), okMsg);
  btn.classList.remove('is-busy');
  if (r) { btn.classList.add('is-done'); setTimeout(() => btn.classList.remove('is-done'), 1500); }
  return r;
}
$$('#worldPanel [data-time]').forEach(b => b.onclick = async () => {
  const r = await worldAct(b, '/world/time', { preset: b.dataset.time }, t('wd.timeSet', { t: t('wd.t.' + b.dataset.time) }));
  if (r) { rt.world = r; renderWorld(); }
});
$('#wdFreeze').onchange = async (e) => {
  const r = await act(() => api('/world/time', { body: { freeze: e.target.checked } }), t(e.target.checked ? 'wd.frozenOk' : 'wd.unfrozenOk'));
  if (r) { rt.world = r; renderWorld(); } else e.target.checked = !e.target.checked;
};
$$('#worldPanel [data-weather]').forEach(b => b.onclick = () => worldAct(b, '/world/weather', { preset: b.dataset.weather }, t('wd.weatherSet', { w: t('wd.w.' + b.dataset.weather) })));
$$('#worldPanel [data-event]').forEach(b => b.onclick = () => worldAct(b, '/world/event', { type: b.dataset.event }, t('wd.eventSet', { e: t('wd.e.' + b.dataset.event) })));

// ======================================================================
// Wiki
// ======================================================================
function renderWiki() {
  const q = $('#wikiSearch').value.trim().toLowerCase();
  const strip = (h) => h.replace(/<[^>]+>/g, ' ');
  const secs = WIKI.filter(s => !q || s.title.toLowerCase().includes(q) || strip(s.html).toLowerCase().includes(q));
  $('#wikiToc').innerHTML = secs.map(s => `<a href="#wiki-${esc(s.id)}" data-wiki="${esc(s.id)}">${esc(s.title)}</a>`).join('') || `<p class="small">${esc(t('wiki.noResults'))}</p>`;
  $('#wikiBody').innerHTML = secs.map(s => `
    <section class="wiki-sec" id="wiki-${esc(s.id)}">
      <h2>${esc(s.title)}</h2>
      ${s.html}
      ${s.goto ? `<p class="wiki-go"><button class="btn btn-sm" data-goto="${esc(s.goto)}">${esc(t('wiki.open', { section: t('nav.' + s.goto) }))}${ic('arrow')}</button></p>` : ''}
    </section>`).join('') || `<p class="text-2">${esc(t('wiki.noResultsLong', { q }))}</p>`;
  if (q) {
    const re = new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
    $$('#wikiBody p:not(.wiki-go), #wikiBody li, #wikiBody td').forEach(el => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
      nodes.forEach(n => { if (re.test(n.nodeValue)) { const span = document.createElement('span'); span.innerHTML = esc(n.nodeValue).replace(re, '<mark>$1</mark>'); n.replaceWith(span); } re.lastIndex = 0; });
    });
  }
}
$('#wikiSearch').oninput = renderWiki;
// Enlaces a una sección de la wiki desde cualquier parte del panel: <a data-open-wiki="id">
document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-open-wiki]'); if (!a) return;
  e.preventDefault();
  go('wiki');
  setTimeout(() => $('#wiki-' + a.dataset.openWiki)?.scrollIntoView({ block: 'start' }), 60);
});
$('#wikiToc').addEventListener('click', (e) => {
  const a = e.target.closest('[data-wiki]'); if (!a) return;
  e.preventDefault();
  $('#wiki-' + a.dataset.wiki)?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  $$('#wikiToc a').forEach(x => x.toggleAttribute('aria-current', x === a));
});

// ======================================================================
// Equipos (dentro de Jugadores)
// ======================================================================
async function loadTeams(refresh = false) {
  const box = $('#teamsBody');
  try {
    const d = refresh ? await api('/teams/refresh', { body: {} }) : await api('/teams');
    $('#teamsCount').textContent = d.teams.length || '';
    $('#teamsInfo').textContent = d.limit ? t('team.limitInfo', { n: d.limit }) : t('team.noLimit');
    if (!d.t) { box.innerHTML = `<p class="teams-empty">${esc(t('team.noData'))}</p>`; return; }
    const member = (m) => `<li><span class="dot ${m.online ? 'on' : ''}" title="${esc(t(m.online ? 'team.online' : 'team.offline'))}"></span>${esc(m.name)}${can('inventory.view') ? ` <button class="link small" data-inv="${esc(m.steamid)}" data-name="${esc(m.name)}">${esc(t('inv.button'))}</button>` : ''}</li>`;
    const teams = d.teams.map(tm => `
      <div class="team ${tm.over ? 'team--over' : ''}">
        <div class="team-head"><b>${esc(t('team.team', { n: tm.members.length }))}</b>${tm.over ? `<span class="sev sev--high">${esc(t('team.over', { n: d.limit }))}</span>` : ''}</div>
        <ul>${tm.members.map(member).join('')}</ul>
      </div>`).join('');
    const groups = d.groups.map(g => `
      <div class="team team--group ${g.over ? 'team--over' : ''}">
        <div class="team-head"><b>${esc(t('team.group', { n: g.members.length }))}</b><span class="small">${esc(tn('team.tcs', g.cupboards))}</span>${g.over ? `<span class="sev sev--medium">${esc(t('team.over', { n: d.limit }))}</span>` : ''}</div>
        <ul>${g.members.map(m => member({ ...m, online: false })).join('')}</ul>
      </div>`).join('');
    box.innerHTML = (teams || `<p class="teams-empty">${esc(t('team.none'))}</p>`) +
      (groups ? `<h4 class="teams-sub">${esc(t('team.groupsTitle'))}</h4><p class="small">${esc(t('team.groupsSub'))}</p>${groups}` : '') +
      `<p class="small teams-time">${esc(t('team.updated', { d: timeAgo(d.t) }))}</p>`;
  } catch (e) { box.innerHTML = `<p class="teams-empty">${esc(e.message)}</p>`; }
}
$('#teamsRefresh').onclick = () => loadTeams(true);

// ======================================================================
// VPN, proxy y país (ajustes en Vigilancia)
// ======================================================================
async function loadIpSettings() {
  if (!can('watch.settings')) { $('#ipForm').hidden = true; return; }
  try {
    const st = await api('/ipcheck');
    const f = $('#ipForm');
    $$('.modeSel', f).forEach(sel => { sel.innerHTML = ['off', 'alert', 'kick'].map(m => `<option value="${m}">${esc(t('steam.mode.' + m))}</option>`).join(''); });
    for (const el of f.elements) {
      if (!el.name || !(el.name in st)) continue;
      if (el.type === 'checkbox') el.checked = !!st[el.name];
      else if (el.name === 'whitelist') el.value = (st.whitelist || []).join('\n');
      else if (el.name === 'countries') el.value = (st.countries || []).join(', ');
      else if (el.name !== 'apiKey') el.value = st[el.name];
    }
    f.elements.apiKey.value = '';
    f.elements.apiKey.placeholder = st.hasKey ? st.keyHint : 'xxxxxx-xxxxxx-xxxxxx-xxxxxx';
    $('#ipKeyState').textContent = t(st.hasKey ? 'ipc.keySaved' : 'ipc.keyMissing');
    $('#ipClearKey').hidden = !st.hasKey;
    renderIpProvider();
  } catch (e) { toast(e.message, true); }
}
function renderIpProvider() {
  const p = $('#ipForm').elements.provider.value;
  $('#ipKeyWrap').hidden = $('#ipKeyStateWrap').hidden = p !== 'proxycheck';
  $('#ipProvHint').innerHTML = t('ipc.hint.' + p);
}
$('#ipForm').elements.provider.onchange = renderIpProvider;
$('#ipForm').onsubmit = async (e) => {
  e.preventDefault();
  const body = {};
  for (const el of e.target.elements) if (el.name) body[el.name] = el.type === 'checkbox' ? el.checked : el.value;
  if (!body.apiKey) delete body.apiKey;
  if (await act(() => api('/ipcheck', { method: 'PUT', body }), t('ipc.saved'))) loadIpSettings();
};
$('#ipClearKey').onclick = async () => {
  if (await act(() => api('/ipcheck', { method: 'PUT', body: { clearKey: true } }), t('steam.keyCleared'))) loadIpSettings();
};
$('#ipTest').onclick = async () => {
  const ip = $('#ipTestIp').value.trim();
  if (!ip) return;
  const r = await act(() => api('/ipcheck/test', { body: { ip } })); if (!r || r === true) return;
  const x = r.result, yes = (b) => esc(t(b ? 'common.yes' : 'common.no'));
  const rows = x.private ? `<p>${esc(t('ipc.private'))}</p>` : `<dl class="facts">
    <dt>VPN / Proxy</dt><dd>${yes(x.vpn || x.proxy)}</dd><dt>Tor</dt><dd>${yes(x.tor)}</dd>
    <dt>${esc(t('ipc.datacenter'))}</dt><dd>${yes(x.hosting)}</dd><dt>${esc(t('ipc.country'))}</dt><dd>${esc(x.country || '—')}</dd>
    <dt>${esc(t('ipc.isp'))}</dt><dd>${esc(x.provider || '—')}</dd></dl>`;
  const fl = r.findings.length ? `<ul class="alerts" style="border:1px solid var(--line-soft);border-radius:6px;margin-top:12px">${r.findings.map(f => `<li class="alert" data-sev="${f.severity}"><div class="alert-top"><span class="sev sev--${f.severity}">${esc(t('sev.' + f.severity))}</span><span class="alert-title">${esc(t(`alert.${f.code}.title`, f.params))}</span><span class="alert-time">${esc(t('steam.mode.' + f.mode))}</span></div></li>`).join('')}</ul>` : `<p>${esc(t('ipc.clean'))}</p>`;
  openDialog({ title: ip, body: rows + fl, actions: [{ label: t('common.close'), cls: 'btn-quiet', value: null }] });
};

// ======================================================================
// Perfiles de Steam (ajustes en Vigilancia)
// ======================================================================
async function loadSteamSettings() {
  loadIpSettings();
  if (!can('watch.settings')) { $('#steamForm').hidden = true; return; }
  try {
    const st = await api('/steam/settings');
    state.steamSettings = st;
    const f = $('#steamForm');
    $$('.modeSel', f).forEach(sel => { sel.innerHTML = ['off', 'alert', 'kick'].map(m => `<option value="${m}">${esc(t('steam.mode.' + m))}</option>`).join(''); });
    for (const el of f.elements) {
      if (!el.name || !(el.name in st)) continue;
      if (el.type === 'checkbox') el.checked = !!st[el.name];
      else if (el.name === 'whitelist') el.value = (st.whitelist || []).join('\n');
      else if (el.name !== 'apiKey') el.value = st[el.name];
    }
    f.elements.apiKey.value = '';
    f.elements.apiKey.placeholder = st.hasKey ? st.keyHint : 'XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX';
    $('#steamKeyState').textContent = t(st.hasKey ? 'steam.keySaved' : 'steam.keyMissing');
    $('#steamClearKey').hidden = !st.hasKey;
  } catch (e) { toast(e.message, true); }
}
$('#steamForm').onsubmit = async (e) => {
  e.preventDefault();
  const body = {};
  for (const el of e.target.elements) if (el.name) body[el.name] = el.type === 'checkbox' ? el.checked : el.value;
  if (!body.apiKey) delete body.apiKey;
  if (await act(() => api('/steam/settings', { method: 'PUT', body }), t('steam.saved'))) loadSteamSettings();
};
$('#steamClearKey').onclick = async () => {
  if (!await confirmDialog({ title: t('steam.clearKey'), body: esc(t('steam.clearKeyBody')), confirm: t('steam.clearKey'), danger: true })) return;
  if (await act(() => api('/steam/settings', { method: 'PUT', body: { clearKey: true } }), t('steam.keyCleared'))) loadSteamSettings();
};
$('#steamTest').onclick = async () => {
  const id = $('#steamTestId').value.trim();
  if (!/^\d{17}$/.test(id)) { toast(t('err.bad_steamid'), true); return; }
  const r = await act(() => api('/steam/check/' + id, { body: {} }));
  if (!r || r === true) return;
  invHistId = id;
  openDialog({
    title: r.profile.name || id, wide: true,
    body: `<div class="steam-box" id="steamBox">${steamBlock(r.profile)}</div>
      ${r.findings.length ? `<ul class="alerts" style="border:1px solid var(--line-soft);border-radius:6px">${r.findings.map(f => `<li class="alert" data-sev="${f.severity}"><div class="alert-top"><span class="sev sev--${f.severity}">${esc(t('sev.' + f.severity))}</span><span class="alert-title">${esc(t(`alert.${f.code}.title`, f.params))}</span><span class="alert-time">${esc(t('steam.mode.' + f.mode))}</span></div><p class="alert-detail">${esc(t(`alert.${f.code}.detail`, { ...f.params, action: '' }))}</p></li>`).join('')}</ul>` : `<p>${esc(t('steam.clean'))}</p>`}`,
    actions: [{ label: t('common.close'), cls: 'btn-quiet', value: null }],
  });
};

// ======================================================================
// Administradores y registro de actividad
// ======================================================================
const ROLES = ['owner', 'admin', 'moderator', 'viewer'];
function roleOptions(sel) { return ROLES.map(r => `<option value="${r}" ${r === sel ? 'selected' : ''}>${esc(t('role.' + r))}</option>`).join(''); }

async function loadAdmins() {
  if (can('users')) {
    $$('.roleSel').forEach(s => { s.innerHTML = roleOptions('moderator'); });
    $('#roleHelp').textContent = t('role.help.moderator');
    const tb = $('#usersTbl tbody');
    try {
      const list = await api('/users');
      $('#usersCount').textContent = list.length;
      tb.innerHTML = list.map(u => {
        const self = u.id === state.me.id;
        return `<tr>
          <td class="who"><b>${esc(u.username)}</b>${self ? ` <span class="sev">${esc(t('adm.you'))}</span>` : ''}<span class="sub">${esc(t('adm.since', { d: fmtDate(u.created) }))}</span></td>
          <td>${self ? esc(t('role.' + u.role)) : `<select data-urole="${u.id}" aria-label="${esc(t('adm.role'))}">${roleOptions(u.role)}</select>`}</td>
          <td>${u.twoFactor ? `<span class="state state--on">${esc(t('tfa.onShort'))}</span>` : `<span class="state">${esc(t('tfa.offShort'))}</span>`}</td>
          <td class="text-2">${u.lastLogin ? esc(timeAgo(u.lastLogin)) : '—'}</td>
          <td>${self ? '' : `${u.twoFactor ? `<button class="btn btn-sm btn-quiet" data-u2fa="${u.id}" data-name="${esc(u.username)}">${esc(t('tfa.reset'))}</button>` : ''}<button class="btn btn-sm btn-quiet" data-upw=""${u.id}" data-name="${esc(u.username)}">${esc(t('adm.resetPw'))}</button><button class="btn btn-sm btn-quiet btn-icon" data-udel="${u.id}" data-name="${esc(u.username)}" aria-label="${esc(t('common.delete'))}" title="${esc(t('common.delete'))}">${ic('trash')}</button>`}</td>
        </tr>`;
      }).join('');
    } catch (e) { tb.innerHTML = emptyRow(5, t('common.loadError'), e.message); }
  }
  if (can('audit')) loadAudit();
}
$('#userForm').elements.role.onchange = (e) => { $('#roleHelp').textContent = t('role.help.' + e.target.value); };
$('#userForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const r = await act(() => api('/users', { body: { username: f.username.value.trim(), password: f.password.value, role: f.role.value } }), t('adm.created', { name: f.username.value.trim() }));
  if (r) { e.target.reset(); loadAdmins(); }
};
document.addEventListener('change', async (e) => {
  const sel = e.target.closest('[data-urole]'); if (!sel) return;
  if (await act(() => api('/users/' + sel.dataset.urole, { method: 'PUT', body: { role: sel.value } }), t('adm.roleChanged'))) loadAdmins();
});
document.addEventListener('click', async (e) => {
  const pw = e.target.closest('[data-upw]');
  if (pw) {
    const v = await openDialog({
      title: t('adm.resetPwTitle', { name: pw.dataset.name }),
      body: `<label class="field"><span>${esc(t('acc.new'))}</span><input id="dlgInput" type="password" autocomplete="new-password"></label><p class="small">${esc(t('adm.resetPwNote'))}</p>`,
      actions: [cancelAct(), { label: t('adm.resetPw'), cls: 'btn-primary', get: () => $('#dlgInput').value, validate: () => ($('#dlgInput').value.length < 8 ? t('err.password_short') : null) }],
    });
    if (v) act(() => api('/users/' + pw.dataset.upw, { method: 'PUT', body: { password: v } }), t('adm.pwReset'));
  }
  const r2 = e.target.closest('[data-u2fa]');
  if (r2 && await confirmDialog({ title: t('tfa.resetTitle', { name: r2.dataset.name }), body: esc(t('tfa.resetBody')), confirm: t('tfa.reset'), danger: true })) {
    if (await act(() => api('/users/' + r2.dataset.u2fa, { method: 'PUT', body: { reset2fa: true } }), t('tfa.resetDone'))) loadAdmins();
  }
  const del = e.target.closest('[data-udel]');
  if (del && await confirmDialog({ title: t('adm.deleteTitle', { name: del.dataset.name }), body: esc(t('adm.deleteBody')), confirm: t('common.delete'), danger: true })) {
    if (await act(() => api('/users/' + del.dataset.udel, { method: 'DELETE' }), t('adm.deleted'))) loadAdmins();
  }
});

async function loadAudit() {
  const tb = $('#auditTbl tbody');
  const user = $('#auditUser').value;
  try {
    const list = await api('/audit?limit=300' + (user ? '&user=' + encodeURIComponent(user) : ''));
    if (!user) {
      const names = [...new Set(list.map(x => x.user))].sort();
      $('#auditUser').innerHTML = `<option value="">${esc(t('audit.allUsers'))}</option>` + names.map(n => `<option>${esc(n)}</option>`).join('');
    }
    tb.innerHTML = list.length ? list.map(x => {
      const det = Object.entries(x.details || {}).filter(([k]) => !['steamid'].includes(k)).map(([k, v]) => `${k}: ${v}`).join(' · ');
      const label = STR['audit.a.' + x.action] || BASE['audit.a.' + x.action] ? t('audit.a.' + x.action) : x.action;
      return `<tr>
        <td class="nowrap text-2" title="${esc(fmtDate(x.t))}">${esc(timeAgo(x.t))}</td>
        <td><b>${esc(x.user)}</b></td>
        <td>${esc(label)}${x.target ? ` <code>${esc(x.target)}</code>` : ''}</td>
        <td class="audit-det">${esc(det)}</td>
        <td>${x.denied ? `<span class="sev sev--high">${esc(t('audit.denied'))}</span>` : x.ok ? `<span class="state state--on">${esc(t('audit.ok'))}</span>` : `<span class="sev sev--medium">${esc(t('audit.failed'))}</span>`}</td>
      </tr>`;
    }).join('') : emptyRow(5, t('audit.empty'), '');
  } catch (e) { tb.innerHTML = emptyRow(5, t('common.loadError'), e.message); }
}
$('#auditUser').onchange = loadAudit;
$('#auditRefresh').onclick = loadAudit;

// ======================================================================
// Mapa en vivo
// ======================================================================
const mapS = { meta: null, img: null, zoom: 1, x: 0, y: 0, pos: null, timer: null, sel: null, focus: null, drag: null };
// Geometría de la imagen que genera MapImageRenderer de Rust: el mundo ocupa el centro y alrededor
// hay un margen de océano de N PÍXELES (500 por defecto, no metros). Por eso el área del mundo en la
// imagen mide (ancho - 2·margen) píxeles, y no sirve suponer un margen en metros.
function mapGeom() {
  const m = mapS.meta;
  let mx = m.oceanMargin ?? 500, my = m.oceanMargin ?? 500;
  // Por si la imagen viene sin margen o con otro tamaño: se deduce de la escala por defecto (0,5 px/m)
  if (m.width - 2 * mx <= 0) mx = Math.max(0, (m.width - m.worldSize * (m.scale || 0.5)) / 2);
  if (m.height - 2 * my <= 0) my = Math.max(0, (m.height - m.worldSize * (m.scale || 0.5)) / 2);
  return { mx, my, w: m.width - 2 * mx, h: m.height - 2 * my, half: m.worldSize / 2, ws: m.worldSize };
}
function worldToImg(wx, wz) {
  const g = mapGeom();
  return [g.mx + (wx + g.half) / g.ws * g.w, g.my + (g.half - wz) / g.ws * g.h];
}
function imgToWorld(px, py) {
  const g = mapGeom();
  return [(px - g.mx) / g.w * g.ws - g.half, g.half - (py - g.my) / g.h * g.ws];
}
// Cuadrícula de Rust: celdas de ~146 m, columnas con letras y filas desde 0 arriba
function gridInfo() {
  const ws = mapS.meta.worldSize, cells = Math.floor(ws / 146.3), size = ws / cells;
  return { cells, size };
}
function colName(i) { let s = ''; i++; while (i > 0) { const r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26); } return s; }
function gridRef(wx, wz) {
  const { cells, size } = gridInfo(), half = mapS.meta.worldSize / 2;
  const c = Math.floor((wx + half) / size), r = Math.floor((half - wz) / size);
  if (c < 0 || r < 0 || c >= cells || r >= cells) return '';
  return colName(c) + r;
}
const toScreen = (px, py) => [px * mapS.zoom + mapS.x, py * mapS.zoom + mapS.y];

async function mapStart() {
  $('#mapCard').hidden = true;
  if (!mapS.meta) await mapLoadMeta();
  else { mapApply(); }
  mapPoll();
  clearInterval(mapS.timer);
  mapS.timer = setInterval(mapPoll, 3000);
}
function mapStop() { clearInterval(mapS.timer); mapS.timer = null; }

async function mapLoadMeta(refresh = false) {
  const empty = $('#mapEmpty');
  empty.hidden = false;
  empty.innerHTML = `<p>${esc(t(refresh ? 'map.rendering' : 'map.loading'))}</p>`;
  try {
    const m = refresh ? await api('/map/refresh', { body: {} }) : await api('/map');
    if (!m) throw new Error(t('err.map_not_ready'));
    mapS.meta = m;
    const img = $('#mapImg');
    await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error(t('err.map_not_ready'))); img.src = '/api/map/image?v=' + m.renderedAt; });
    empty.hidden = true;
    mapDrawPaths();
    mapFit();
    $('#mapStatus').textContent = m.stale ? t('map.stale') : '';
  } catch (e) {
    mapS.meta = null;
    empty.innerHTML = `<p><b>${esc(t('map.unavailable'))}</b>${esc(e.message)}</p>${/ScrapwardenBridge/.test(e.message) ? `<button class="btn btn-sm" data-goto="watch">${esc(t('inv.goWatch'))}</button>` : ''}`;
  }
}

function mapFit() {
  if (!mapS.meta) return;
  const st = $('#mapStage').getBoundingClientRect();
  mapS.zoom = Math.min(st.width / mapS.meta.width, st.height / mapS.meta.height);
  mapS.x = (st.width - mapS.meta.width * mapS.zoom) / 2;
  mapS.y = (st.height - mapS.meta.height * mapS.zoom) / 2;
  mapApply();
}

// Rutas del mapa (como en el juego): se dibujan una vez en coordenadas de la imagen dentro de la capa
// que ya se mueve y escala con el mapa; el grosor de línea se mantiene fijo en pantalla.
// PATH_STYLE, MON_SVG, MON_RULES y monIcon están en mapshared.js
function mapDrawPaths() {
  const svg = $('#mapPaths'), m = mapS.meta;
  svg.setAttribute('viewBox', `0 0 ${m.width} ${m.height}`);
  svg.setAttribute('width', m.width); svg.setAttribute('height', m.height);
  const P = m.paths;
  $('#mkPathsHint').hidden = !!P;
  ['#mlRoads', '#mlRails', '#mlRivers', '#mlPower'].forEach(id => { $(id).disabled = !P; $(id).closest('label').title = P ? '' : t('map.key.pathsUpdate'); });
  if (!P) { svg.innerHTML = ''; return; }
  let out = '';
  for (const layer of ['rivers', 'roads', 'rails', 'power']) {
    const d = (P[layer] || []).map(seg => {
      let s = '';
      for (let i = 0; i < seg.length; i += 2) { const [x, y] = worldToImg(seg[i], seg[i + 1]); s += `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`; }
      return s;
    }).join('');
    if (!d) continue;
    out += `<g data-layer="${layer}">` + PATH_STYLE[layer].map(([c, w, dash, o]) => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-opacity="${o}" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`).join('') + '</g>';
  }
  svg.innerHTML = out;
  mapPathsVisibility();
}
function mapPathsVisibility() {
  const on = { roads: $('#mlRoads').checked, rails: $('#mlRails').checked, rivers: $('#mlRivers').checked, power: $('#mlPower').checked };
  $$('#mapPaths g[data-layer]').forEach(g => { g.style.display = on[g.dataset.layer] ? '' : 'none'; });
}

$('#mkMonIcon').innerHTML = `<i class="mon-ic">${monIcon({ name: 'Launch Site' })}</i>`;

function mapApply() {
  if (!mapS.meta) return;
  $('#mapLayer').style.transform = `translate(${mapS.x}px, ${mapS.y}px) scale(${mapS.zoom})`;
  $('#mapLayer').style.width = mapS.meta.width + 'px';
  mapDrawGrid();
  mapDrawMarkers();
  structDrawTarget();
}

function mapDrawGrid() {
  const svg = $('#mapGrid');
  if (!$('#mlGrid').checked || !mapS.meta) { svg.innerHTML = ''; return; }
  const { cells, size } = gridInfo(), half = mapS.meta.worldSize / 2;
  const showLabels = size * mapS.zoom * (mapGeom().w / mapS.meta.worldSize) > 26;
  let out = '';
  for (let i = 0; i <= cells; i++) {
    const [x1, y1] = toScreen(...worldToImg(-half + i * size, half));
    const [x2, y2] = toScreen(...worldToImg(-half + i * size, -half));
    out += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
    const [a1, b1] = toScreen(...worldToImg(-half, half - i * size));
    const [a2, b2] = toScreen(...worldToImg(half, half - i * size));
    out += `<line x1="${a1}" y1="${b1}" x2="${a2}" y2="${b2}"/>`;
  }
  if (showLabels) {
    for (let c = 0; c < cells; c++) for (let r = 0; r < cells; r++) {
      const [x, y] = toScreen(...worldToImg(-half + c * size, half - r * size));
      out += `<text x="${x + 3}" y="${y + 11}">${colName(c)}${r}</text>`;
    }
  }
  svg.innerHTML = out;
}

const teamColor = (id) => {
  if (!id || id === '0') return 'var(--text)';
  let h = 0; for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${h} 70% 62%)`;
};
const EVENT_ICON = { cargo: 'CS', heli: 'HE', bradley: 'BR', chinook: 'CH' };

function mapDrawMarkers() {
  const box = $('#mapMarkers');
  if (!mapS.meta) { box.innerHTML = ''; return; }
  const P = mapS.pos || { players: [], sleepers: [], events: [] };
  const names = $('#mlNames').checked;
  let out = '';
  if ($('#mlMonuments').checked) {
    for (const m of mapS.meta.monuments || []) {
      const [x, y] = toScreen(...worldToImg(m.x, m.z));
      out += `<span class="mk-mon" style="left:${x}px;top:${y}px"><i class="mon-ic">${monIcon(m)}</i><span>${esc(m.name)}</span></span>`;
    }
  }
  if ($('#mlEvents').checked) {
    for (const ev of P.events || []) {
      const [x, y] = toScreen(...worldToImg(ev.x, ev.z));
      out += `<span class="mk-ev mk-ev--${ev.kind}" style="left:${x}px;top:${y}px" title="${esc(t('map.ev.' + ev.kind))}">${EVENT_ICON[ev.kind] || '?'}</span>`;
    }
  }
  const pl = (p, sleeper) => {
    const [x, y] = toScreen(...worldToImg(p.x, p.z));
    const sel = mapS.sel === p.steamid;
    return `<button class="mk-pl ${sleeper ? 'is-sleeper' : ''} ${p.dead ? 'is-dead' : ''} ${sel ? 'is-sel' : ''}" style="left:${x}px;top:${y}px;--c:${sleeper ? 'var(--muted)' : teamColor(p.team)}" data-mpl="${esc(p.steamid)}" aria-label="${esc(p.name)}"><i></i>${names || sel ? `<span>${esc(p.name)}</span>` : ''}</button>`;
  };
  if ($('#mlSleepers').checked) for (const p of P.sleepers || []) out += pl(p, true);
  for (const p of P.players || []) out += pl(p, false);
  box.innerHTML = out;
  renderMapKey(P);
}

// Leyenda: recuentos en vivo y equipos que hay ahora mismo en el mapa
function renderMapKey(P) {
  const players = P.players || [], sleepers = P.sleepers || [], events = P.events || [];
  const alive = players.filter(p => !p.dead);
  const noTeam = alive.filter(p => !p.team || p.team === '0').length;
  $('#mkNoTeam').textContent = noTeam;
  $('#mkTeamed').textContent = alive.length - noTeam;
  $('#mkDead').textContent = players.filter(p => p.dead).length;
  $('#mkSleep').textContent = sleepers.length;
  $('#mkSleepHint').hidden = $('#mlSleepers').checked;
  for (const k of ['cargo', 'heli', 'bradley', 'chinook']) $('#mkEv_' + k).textContent = events.filter(e => e.kind === k).length;
  const teams = {};
  for (const p of players) if (p.team && p.team !== '0') (teams[p.team] ||= []).push(p.name);
  const list = Object.entries(teams).sort((a, b) => b[1].length - a[1].length);
  $('#mkTeams').innerHTML = list.length
    ? `<h5>${esc(t('map.key.teamsNow'))}</h5>` + list.slice(0, 12).map(([id, names]) => `<button type="button" class="mk-team" data-mkteam="${esc(id)}" title="${esc(names.join(', '))}"><i class="kdot" style="--c:${teamColor(id)}"></i><span>${esc(names.slice(0, 2).join(', '))}${names.length > 2 ? ` +${names.length - 2}` : ''}</span><b>${names.length}</b></button>`).join('')
      + (list.length > 12 ? `<p class="mk-hint">${esc(t('map.key.moreTeams', { n: list.length - 12 }))}</p>` : '')
    : `<p class="mk-hint">${esc(t('map.key.noTeams'))}</p>`;
}
// Al pulsar un equipo de la leyenda se centra el mapa en su primer miembro
$('#mkTeams').addEventListener('click', (e) => {
  const b = e.target.closest('[data-mkteam]'); if (!b || !mapS.pos) return;
  const p = (mapS.pos.players || []).find(x => x.team === b.dataset.mkteam);
  if (p) { mapCenterOn(p.steamid); mapS.sel = p.steamid; mapDrawMarkers(); mapShowCard(p.steamid, false); }
});
$('#mlSleepers').addEventListener('change', () => { $('#mkSleepHint').hidden = $('#mlSleepers').checked; });

async function mapPoll() {
  if (state.view !== 'map' || !mapS.meta) return;
  try {
    mapS.pos = await api('/map/positions');
    $('#mapPlayers').innerHTML = [...mapS.pos.players, ...mapS.pos.sleepers].map(p => `<option value="${esc(p.name)}">`).join('');
    if (mapS.focus) { mapCenterOn(mapS.focus); mapS.focus = null; }
    mapDrawMarkers();
    if (mapS.sel) mapShowCard(mapS.sel, false);
  } catch (e) { $('#mapStatus').textContent = e.message; }
}

function mapFind(id) {
  const P = mapS.pos || {};
  const p = (P.players || []).find(x => x.steamid === id);
  if (p) return { p, sleeper: false };
  const s = (P.sleepers || []).find(x => x.steamid === id);
  return s ? { p: s, sleeper: true } : null;
}

function mapCenterOn(id) {
  const f = mapFind(id);
  if (!f) { toast(t('map.notFound'), true); return; }
  if (f.sleeper) $('#mlSleepers').checked = true;
  const st = $('#mapStage').getBoundingClientRect();
  mapS.zoom = Math.max(mapS.zoom, 1.2);
  const [px, py] = worldToImg(f.p.x, f.p.z);
  mapS.x = st.width / 2 - px * mapS.zoom;
  mapS.y = st.height / 2 - py * mapS.zoom;
  mapS.sel = id;
  mapApply();
  mapShowCard(id);
}

function mapShowCard(id, open = true) {
  const f = mapFind(id), card = $('#mapCard');
  if (!f) { card.hidden = true; return; }
  const p = f.p;
  const mates = p.team && p.team !== '0' ? (mapS.pos.players || []).concat(mapS.pos.sleepers || []).filter(x => x.team === p.team && x.steamid !== p.steamid) : [];
  card.innerHTML = `
    <div class="map-card-head"><b>${esc(p.name)}</b><button class="btn btn-quiet btn-icon btn-sm" id="mapCardClose" aria-label="${esc(t('common.close'))}">${ic('x')}</button></div>
    <dl class="facts">
      <dt>${esc(t('inv.state'))}</dt><dd>${esc(t(p.dead ? 'inv.dead' : f.sleeper ? 'inv.sleeping' : 'inv.online'))}</dd>
      <dt>${esc(t('pl.health'))}</dt><dd>${p.health}</dd>
      <dt>${esc(t('map.gridRef'))}</dt><dd>${esc(gridRef(p.x, p.z))}</dd>
      <dt>${esc(t('inv.position'))}</dt><dd>${Math.round(p.x)} ${Math.round(p.z)}</dd>
      <dt>${esc(t('map.team'))}</dt><dd>${mates.length ? esc(mates.map(m => m.name).join(', ')) : esc(t('map.noTeam'))}</dd>
    </dl>
    <div class="btn-group">
      ${can('inventory.view') ? `<button class="btn btn-sm" data-inv="${esc(p.steamid)}" data-name="${esc(p.name)}">${ic('backpack')}${esc(t('inv.button'))}</button>` : ''}
      ${can('watch.review') ? `<button class="btn btn-sm btn-quiet" data-hist="${esc(p.steamid)}">${ic('eye')}${esc(t('watch.history'))}</button>` : ''}
      ${can('players.kick') && !f.sleeper ? `<button class="btn btn-sm btn-quiet" data-quick="kick" data-id="${esc(p.steamid)}" data-name="${esc(p.name)}">${esc(t('pl.kick'))}</button>` : ''}
      ${can('players.ban') ? `<button class="btn btn-sm btn-danger-outline" data-quick="ban" data-id="${esc(p.steamid)}" data-name="${esc(p.name)}">${esc(t('pl.ban'))}</button>` : ''}
    </div>`;
  if (open) card.hidden = false;
  $('#mapCardClose').onclick = () => { card.hidden = true; mapS.sel = null; mapDrawMarkers(); };
}

// Interacción: arrastrar, rueda, clic en jugador, coordenadas al pasar el ratón
(() => {
  const stage = $('#mapStage');
  stage.addEventListener('wheel', (e) => {
    if (!mapS.meta) return;
    e.preventDefault();
    const r = stage.getBoundingClientRect(), cx = e.clientX - r.left, cy = e.clientY - r.top;
    const old = mapS.zoom, min = Math.min(r.width / mapS.meta.width, r.height / mapS.meta.height) * 0.8;
    mapS.zoom = Math.min(8, Math.max(min, old * (e.deltaY < 0 ? 1.18 : 1 / 1.18)));
    mapS.x = cx - (cx - mapS.x) * (mapS.zoom / old);
    mapS.y = cy - (cy - mapS.y) * (mapS.zoom / old);
    mapApply();
  }, { passive: false });
  stage.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.mk-pl, .map-card')) return;
    mapS.drag = { x: e.clientX, y: e.clientY, ox: mapS.x, oy: mapS.y, moved: false };
    stage.setPointerCapture(e.pointerId);
  });
  stage.addEventListener('pointermove', (e) => {
    const r = stage.getBoundingClientRect();
    if (mapS.drag) {
      const dx = e.clientX - mapS.drag.x, dy = e.clientY - mapS.drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) mapS.drag.moved = true;
      mapS.x = mapS.drag.ox + dx; mapS.y = mapS.drag.oy + dy;
      mapApply();
    }
    if (!mapS.meta) return;
    const [wx, wz] = imgToWorld((e.clientX - r.left - mapS.x) / mapS.zoom, (e.clientY - r.top - mapS.y) / mapS.zoom);
    const g = gridRef(wx, wz), hv = $('#mapHover');
    hv.hidden = !g;
    hv.textContent = g ? `${g}  ·  ${Math.round(wx)}, ${Math.round(wz)}` : '';
  });
  stage.addEventListener('pointerup', () => { mapS.dragged = !!mapS.drag?.moved; mapS.drag = null; });
  stage.addEventListener('pointerleave', () => { $('#mapHover').hidden = true; });
  stage.addEventListener('click', (e) => {
    if (stx.picking && !mapS.dragged && mapS.meta && !e.target.closest('.map-card')) {
      const r = stage.getBoundingClientRect();
      const [wx, wz] = imgToWorld((e.clientX - r.left - mapS.x) / mapS.zoom, (e.clientY - r.top - mapS.y) / mapS.zoom);
      return structSetTarget(wx, wz);
    }
    const b = e.target.closest('[data-mpl]'); if (!b) return;
    mapS.sel = b.dataset.mpl; mapDrawMarkers(); mapShowCard(mapS.sel);
  });
  stage.addEventListener('keydown', (e) => {
    const step = 60;
    if (e.key === 'ArrowLeft') mapS.x += step; else if (e.key === 'ArrowRight') mapS.x -= step;
    else if (e.key === 'ArrowUp') mapS.y += step; else if (e.key === 'ArrowDown') mapS.y -= step;
    else if (e.key === '+' || e.key === '-') {
      const r = stage.getBoundingClientRect(), old = mapS.zoom;
      mapS.zoom = Math.min(8, Math.max(0.05, old * (e.key === '+' ? 1.2 : 1 / 1.2)));
      mapS.x = r.width / 2 - (r.width / 2 - mapS.x) * (mapS.zoom / old); mapS.y = r.height / 2 - (r.height / 2 - mapS.y) * (mapS.zoom / old);
    } else return;
    e.preventDefault(); mapApply();
  });
  window.addEventListener('resize', () => { if (state.view === 'map') mapApply(); });
})();
['#mlNames', '#mlSleepers', '#mlEvents', '#mlMonuments', '#mlGrid', '#mlRoads', '#mlRails', '#mlRivers', '#mlPower'].forEach(id => $(id).onchange = () => { store.set('rp_map' + id, $(id).checked ? '1' : '0'); mapPathsVisibility(); mapApply(); });
['#mlNames', '#mlSleepers', '#mlEvents', '#mlMonuments', '#mlGrid', '#mlRoads', '#mlRails', '#mlRivers', '#mlPower'].forEach(id => { const v = store.get('rp_map' + id); if (v !== null) $(id).checked = v === '1'; });
$('#mapFit').onclick = mapFit;
$('#mapRender').onclick = () => mapLoadMeta(true);
$('#mapSearch').addEventListener('change', () => {
  const q = $('#mapSearch').value.trim().toLowerCase(); if (!q || !mapS.pos) return;
  const all = [...mapS.pos.players, ...mapS.pos.sleepers];
  const p = all.find(x => x.name.toLowerCase() === q) || all.find(x => x.name.toLowerCase().includes(q) || x.steamid === q);
  if (p) mapCenterOn(p.steamid); else toast(t('map.notFound'), true);
});
// "Ver en el mapa" desde cualquier lista
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-locate]'); if (!b) return;
  if (!$('#dialog').hidden) closeDialog();
  mapS.focus = b.dataset.locate;
  go('map');
});

// ======================================================================
// Moderación: ficha del jugador, silencios, advertencias, notas, baneos temporales
// ======================================================================
state.modSummary = {};
async function loadModSummary() {
  try { const r = await api('/mod'); state.modSummary = r.summary; state.modActive = r.active; } catch {}
}
function modBadges(id) {
  const m = state.modSummary?.[id]; if (!m) return '';
  let out = '';
  if (m.warnings) out += ` <span class="mbadge mbadge--warn" title="${esc(tn('mod.warnCount', m.warnings))}">${ic('flag')}${m.warnings}</span>`;
  if (m.muted) out += ` <span class="mbadge" title="${esc(t('mod.muted'))}">${ic('mute')}</span>`;
  if (m.notes) out += ` <span class="mbadge" title="${esc(tn('mod.noteCount', m.notes))}">${ic('note')}${m.notes}</span>`;
  return out;
}
const fmtUntil = (u) => (u ? t('mod.until', { d: fmtDate(u), left: fmtDur((u - Date.now()) / 1000) }) : t('mod.indefinite'));

async function loadModBox() {
  const box = $('#modBox'); if (!box) return;
  const id = box.dataset.sid, name = box.dataset.name;
  try {
    const m = await api('/mod/' + id);
    const sanction = [];
    if (m.mute) sanction.push(`<div class="sanction">${ic('mute')}<span><b>${esc(t('mod.muted'))}</b> ${esc(fmtUntil(m.mute.until))}${m.mute.reason ? ` · ${esc(m.mute.reason)}` : ''}<small>${esc(t('mod.by', { by: m.mute.by === 'system' ? t('mod.system') : m.mute.by }))}</small></span><button class="btn btn-sm btn-quiet" data-unmute="${id}">${esc(t('mod.unmute'))}</button></div>`);
    if (m.tempban) sanction.push(`<div class="sanction sanction--ban">${ic('lock')}<span><b>${esc(t('mod.tempbanned'))}</b> ${esc(fmtUntil(m.tempban.until))}${m.tempban.reason ? ` · ${esc(m.tempban.reason)}` : ''}<small>${esc(t('mod.by', { by: m.tempban.by === 'system' ? t('mod.system') : m.tempban.by }))}</small></span>${can('players.ban') ? `<button class="btn btn-sm btn-quiet" data-quick="unban" data-id="${id}" data-name="${esc(name)}">${esc(t('pl.unban'))}</button>` : ''}</div>`);
    box.innerHTML = `
      <div class="mod-head"><b>${esc(t('mod.title'))}</b>
        <div class="btn-group">
          ${!m.mute ? `<button class="btn btn-sm" data-mute="${id}" data-name="${esc(name)}">${ic('mute')}${esc(t('mod.mute'))}</button>` : ''}
          <button class="btn btn-sm" data-warn="${id}" data-name="${esc(name)}">${ic('flag')}${esc(t('mod.warn'))}</button>
          ${can('players.ban') && !m.tempban ? `<button class="btn btn-sm btn-danger-outline" data-tempban="${id}" data-name="${esc(name)}">${ic('lock')}${esc(t('mod.tempban'))}</button>` : ''}
        </div></div>
      ${sanction.join('')}
      <div class="mod-cols">
        <div>
          <h5>${esc(t('mod.warnings'))} <span class="count">${m.activeWarnings}/${m.warnings.length}</span></h5>
          <ul class="mod-list">${m.warnings.map(w => `<li class="${w.active ? '' : 'is-old'}"><span>${esc(w.reason)}<small>${esc(fmtDate(w.t))} · ${esc(w.by === 'system' ? t('mod.system') : w.by)}${w.active ? '' : ' · ' + esc(t('mod.expired'))}</small></span><button class="btn btn-sm btn-quiet btn-icon" data-delwarn="${w.id}" aria-label="${esc(t('common.delete'))}">${ic('trash')}</button></li>`).join('') || `<li class="empty">${esc(t('mod.noWarnings'))}</li>`}</ul>
        </div>
        <div>
          <h5>${esc(t('mod.notes'))}</h5>
          <form class="input-row" id="noteForm"><input id="noteText" maxlength="1000" placeholder="${esc(t('mod.notePh'))}"><button class="btn btn-sm">${esc(t('mod.addNote'))}</button></form>
          <ul class="mod-list">${m.notes.map(n => `<li><span>${esc(n.text)}<small>${esc(fmtDate(n.t))} · ${esc(n.by)}</small></span><button class="btn btn-sm btn-quiet btn-icon" data-delnote="${n.id}" aria-label="${esc(t('common.delete'))}">${ic('trash')}</button></li>`).join('') || `<li class="empty">${esc(t('mod.noNotes'))}</li>`}</ul>
        </div>
      </div>`;
    $('#noteForm').onsubmit = async (e) => {
      e.preventDefault();
      const text = $('#noteText').value.trim(); if (!text) return;
      if (await act(() => api(`/mod/${id}/note`, { body: { text } }), t('mod.noteAdded'))) loadModBox();
    };
  } catch (e) { box.innerHTML = `<p class="small">${esc(e.message)}</p>`; }
}

// Diálogos de sanción reutilizables (ficha, chat, jugadores)
async function askMute(id, name) {
  const r = await openDialog({
    title: t('mod.muteTitle', { name: name || id }),
    body: `<div class="field-row"><label class="field"><span>${esc(t('mod.duration'))}</span><select id="dlgDur">${[5, 15, 60, 360, 1440, 0].map(mn => `<option value="${mn}" ${mn === 15 ? 'selected' : ''}>${esc(mn ? fmtDur(mn * 60) : t('mod.indefinite'))}</option>`).join('')}</select></label>
      <label class="field"><span>${esc(t('pl.reason'))} <em>${esc(t('common.optional'))}</em></span><input id="dlgInput"></label></div>`,
    actions: [cancelAct(), { label: t('mod.mute'), cls: 'btn-primary', get: () => ({ minutes: +$('#dlgDur').value, reason: $('#dlgInput').value }) }],
  });
  if (r) return act(() => api(`/mod/${id}/mute`, { body: { ...r, name } }), t('mod.mutedMsg', { name: name || id }));
}
async function askWarn(id, name) {
  const policy = state.modPolicy || await api('/mod/policy').catch(() => null);
  const reason = await openDialog({
    title: t('mod.warnTitle', { name: name || id }),
    body: `<label class="field"><span>${esc(t('mod.warnReason'))}</span><input id="dlgInput" maxlength="300" placeholder="${esc(t('mod.warnPh'))}"></label>
      ${policy?.steps?.length ? `<p class="small">${esc(t('mod.policyHint', { list: policy.steps.map(st => t('mod.stepShort', { n: st.at, action: { k: 'mod.sa.' + st.action }, d: st.minutes ? fmtDur(st.minutes * 60) : '' })).join('; ') }))}</p>` : ''}`,
    actions: [cancelAct(), { label: t('mod.warn'), cls: 'btn-primary', get: () => $('#dlgInput').value.trim(), validate: () => (!$('#dlgInput').value.trim() ? t('err.empty_reason') : null) }],
  });
  if (!reason) return;
  const r = await act(() => api(`/mod/${id}/warn`, { body: { reason, name } }));
  if (r && r !== true) toast(r.applied ? t('mod.warnedApplied', { n: r.active, action: { k: 'mod.sa.' + r.applied.action } }) : t('mod.warnedMsg', { n: r.active }));
  return r;
}
async function askTempban(id, name) {
  const r = await openDialog({
    title: t('mod.tempbanTitle', { name: name || id }),
    body: `<div class="field-row"><label class="field"><span>${esc(t('mod.duration'))}</span><select id="dlgDur">${[60, 360, 1440, 4320, 10080, 43200].map(mn => `<option value="${mn}" ${mn === 1440 ? 'selected' : ''}>${esc(fmtDur(mn * 60))}</option>`).join('')}</select></label>
      <label class="field"><span>${esc(t('pl.reasonLabel'))}</span><input id="dlgInput"></label></div><p class="small">${esc(t('mod.tempbanNote'))}</p>`,
    actions: [cancelAct(), { label: t('mod.tempban'), cls: 'btn-danger', get: () => ({ minutes: +$('#dlgDur').value, reason: $('#dlgInput').value }) }],
  });
  if (r) return act(() => api(`/mod/${id}/tempban`, { body: { ...r, name } }), t('mod.tempbannedMsg', { name: name || id }));
}
document.addEventListener('click', async (e) => {
  const el = (sel) => e.target.closest(sel);
  let b;
  const after = () => { loadModBox(); loadModSummary().then(() => { if (state.view === 'chat') renderSanctions(); if (state.view === 'players') loadPlayers(); }); };
  if ((b = el('[data-mute]'))) { if (await askMute(b.dataset.mute, b.dataset.name)) after(); }
  else if ((b = el('[data-unmute]'))) { if (await act(() => api(`/mod/${b.dataset.unmute}/unmute`, { body: {} }), t('mod.unmutedMsg'))) after(); }
  else if ((b = el('[data-warn]'))) { if (await askWarn(b.dataset.warn, b.dataset.name)) after(); }
  else if ((b = el('[data-tempban]'))) { if (await askTempban(b.dataset.tempban, b.dataset.name)) after(); }
  else if ((b = el('[data-delwarn]'))) { const id = $('#modBox').dataset.sid; if (await act(() => api(`/mod/${id}/warn/${b.dataset.delwarn}`, { method: 'DELETE' }), t('mod.warnDeleted'))) after(); }
  else if ((b = el('[data-delnote]'))) { const id = $('#modBox').dataset.sid; if (await act(() => api(`/mod/${id}/note/${b.dataset.delnote}`, { method: 'DELETE' }), t('mod.noteDeleted'))) after(); }
});

// ======================================================================
// Chat
// ======================================================================
const chatS = { items: [], player: null, timer: null, target: '' };

async function loadChat() {
  $('#chatInput').placeholder = t('chat.inputPh');
  state.chatOnline = await api('/players').catch(() => []);
  await loadModSummary();
  renderSanctions();
  loadFilterForms();
  await fetchChat();
}
async function fetchChat() {
  const ch = $('input[name=chch]:checked').value;
  const qs = new URLSearchParams({ limit: 300, ch, q: $('#chatSearch').value.trim() });
  if (chatS.player) qs.set('steamid', chatS.player.id);
  try { chatS.items = (await api('/chat?' + qs)).reverse(); renderChat(); } catch (e) { $('#chatFeed').innerHTML = `<p class="chat-empty">${esc(e.message)}</p>`; }
  updateTargets();
}
function highlight(msg, word) {
  const safe = esc(msg);
  if (!word) return safe;
  const base = (x) => x.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const i = base(msg).indexOf(base(word));
  return i < 0 ? safe : esc(msg.slice(0, i)) + `<mark>${esc(msg.slice(i, i + word.length))}</mark>` + esc(msg.slice(i + word.length));
}
function chatLine(m) {
  const chLabel = m.ch === 'pm' ? t('chat.pmTo', { name: m.toName || m.to }) : t(m.ch === 'team' ? 'chat.team' : 'chat.global');
  const who = m.id === 'panel'
    ? `<span class="cm-name cm-panel">${esc(m.name)}</span>`
    : `<span class="cm-who"><button class="cm-name" data-cm="${esc(m.id)}" data-name="${esc(m.name)}">${esc(m.name)}</button>${modBadges(m.id)}</span>`;
  return `<div class="cm ${m.word ? 'is-flagged' : ''} ${m.blocked ? 'is-blocked' : ''} cm--${m.ch}">
    <span class="cm-time" title="${esc(fmtDate(m.t))}">${fmtTime(m.t)}</span>
    <span class="cm-ch">${esc(chLabel)}</span>
    ${who}
    <span class="cm-msg">${highlight(m.msg, m.word)}${m.blocked ? ` <span class="cm-tag">${esc(t('chat.blocked'))}</span>` : ''}</span>
  </div>`;
}
function renderChat() {
  const feed = $('#chatFeed');
  const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 60;
  feed.innerHTML = chatS.items.length ? chatS.items.map(chatLine).join('') : `<p class="chat-empty">${esc(t('chat.empty'))}</p>`;
  if (atBottom || !feed.dataset.init) { feed.scrollTop = feed.scrollHeight; feed.dataset.init = 1; }
}
function onChatMsg(m) {
  if (state.view !== 'chat') return;
  const ch = $('input[name=chch]:checked').value, q = $('#chatSearch').value.trim().toLowerCase();
  if (ch !== 'all' && !(ch === 'flagged' ? m.word : m.ch === ch)) return;
  if (chatS.player && m.id !== chatS.player.id && m.to !== chatS.player.id) return;
  if (q && !m.msg.toLowerCase().includes(q) && !m.name.toLowerCase().includes(q)) return;
  chatS.items.push(m);
  if (chatS.items.length > 600) chatS.items.shift();
  const feed = $('#chatFeed');
  const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 60;
  if (feed.querySelector('.chat-empty')) feed.innerHTML = '';
  feed.insertAdjacentHTML('beforeend', chatLine(m));
  if (atBottom) feed.scrollTop = feed.scrollHeight;
}
function updateTargets() {
  const sel = $('#chatTarget'); if (!sel) return;
  const online = (state.status.info ? state.chatOnline : null) || [];
  const cur = chatS.target;
  sel.innerHTML = `<option value="">${esc(t('chat.toAll'))}</option>` +
    (can('players.moderate') ? online.map(p => `<option value="${esc(p.SteamID)}">${esc(t('chat.toPlayer', { name: p.DisplayName }))}</option>`).join('') : '');
  sel.value = online.some(p => p.SteamID === cur) ? cur : '';
}
$('#chatTarget').onchange = (e) => { chatS.target = e.target.value; };
$('#chatForm').onsubmit = async (e) => {
  e.preventDefault();
  const msg = $('#chatInput').value.trim(); if (!msg) return;
  const to = $('#chatTarget').value;
  const ok = to ? await act(() => api('/chat/pm', { body: { steamid: to, message: msg } })) : await act(() => api('/say', { body: { message: msg } }));
  if (ok) $('#chatInput').value = '';
};
$$('input[name=chch]').forEach(r => r.onchange = fetchChat);
let chatSearchT;
$('#chatSearch').oninput = () => { clearTimeout(chatSearchT); chatSearchT = setTimeout(fetchChat, 250); };
$('#chatPlayerClear').onclick = () => { chatS.player = null; $('#chatPlayerChip').hidden = true; fetchChat(); };

// Menú al hacer clic en un nombre del chat
document.addEventListener('click', (e) => {
  const menu = $('#chatMenu');
  const b = e.target.closest('[data-cm]');
  if (!b) { if (!e.target.closest('#chatMenu')) menu.hidden = true; return; }
  const id = b.dataset.cm, name = b.dataset.name;
  const items = [
    can('players.moderate') && `<button data-cmact="pm">${ic('send')}${esc(t('chat.reply'))}</button>`,
    `<button data-cmact="only">${ic('search')}${esc(t('chat.onlyPlayer'))}</button>`,
    can('players.moderate') && `<button data-mute="${esc(id)}" data-name="${esc(name)}">${ic('mute')}${esc(t('mod.mute'))}</button>`,
    can('players.moderate') && `<button data-warn="${esc(id)}" data-name="${esc(name)}">${ic('flag')}${esc(t('mod.warn'))}</button>`,
    can('watch.review') && `<button data-hist="${esc(id)}">${ic('note')}${esc(t('mod.file'))}</button>`,
    `<button data-locate="${esc(id)}">${ic('locate')}${esc(t('map.locate'))}</button>`,
    can('players.kick') && `<button data-quick="kick" data-id="${esc(id)}" data-name="${esc(name)}">${esc(t('pl.kick'))}</button>`,
  ].filter(Boolean).join('');
  menu.innerHTML = `<div class="chat-menu-head">${esc(name)}</div>${items}`;
  const r = b.getBoundingClientRect();
  menu.style.left = Math.min(window.innerWidth - 230, r.left) + 'px';
  menu.style.top = Math.min(window.innerHeight - 320, r.bottom + 4) + 'px';
  menu.hidden = false;
  menu.dataset.id = id; menu.dataset.name = name;
});
$('#chatMenu').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const menu = $('#chatMenu'); menu.hidden = true;
  if (b.dataset.cmact === 'pm') {
    chatS.target = menu.dataset.id; updateTargets();
    if ($('#chatTarget').value !== menu.dataset.id) toast(t('err.bridge_player_offline'), true);
    $('#chatInput').focus();
  }
  if (b.dataset.cmact === 'only') { chatS.player = { id: menu.dataset.id, name: menu.dataset.name }; $('#chatPlayerName').textContent = menu.dataset.name; $('#chatPlayerChip').hidden = false; fetchChat(); }
});

function renderSanctions() {
  const list = state.modActive || [];
  $('#sanctionsList').innerHTML = list.length ? list.map(a => `
    <li>
      <span><b>${esc(a.name)}</b>
        ${a.mute ? `<small>${ic('mute')}${esc(fmtUntil(a.mute.until))}</small>` : ''}
        ${a.tempban ? `<small>${ic('lock')}${esc(fmtUntil(a.tempban.until))}</small>` : ''}</span>
      ${a.mute && can('players.moderate') ? `<button class="btn btn-sm btn-quiet" data-unmute="${esc(a.steamid)}">${esc(t('mod.unmute'))}</button>` : ''}
      ${a.tempban && !a.mute && can('players.ban') ? `<button class="btn btn-sm btn-quiet" data-quick="unban" data-id="${esc(a.steamid)}" data-name="${esc(a.name)}">${esc(t('pl.unban'))}</button>` : ''}
    </li>`).join('') : `<li class="empty">${esc(t('mod.noActive'))}</li>`;
}

async function loadFilterForms() {
  try {
    const [f, p] = await Promise.all([api('/mod/filter'), api('/mod/policy')]);
    state.modPolicy = p;
    const ff = $('#filterForm').elements;
    ff.words.value = f.words.join('\n'); ff.block.checked = f.block; ff.action.value = f.action; ff.muteMinutes.value = f.muteMinutes;
    $('#policyForm').elements.expireDays.value = p.expireDays;
    renderSteps(p.steps);
    applyPerms($('#chat') || document);
  } catch {}
}
function renderSteps(steps) {
  $('#policySteps').innerHTML = steps.map((st, i) => `
    <div class="step-row" data-step="${i}">
      <label class="unit unit--pre"><span>${esc(t('mod.atWarnings'))}</span><input type="number" min="1" value="${st.at}" data-k="at"></label>
      <select data-k="action">${['kick', 'mute', 'tempban', 'ban'].map(a => `<option value="${a}" ${a === st.action ? 'selected' : ''}>${esc(t('mod.sa.' + a))}</option>`).join('')}</select>
      <label class="unit" ${['mute', 'tempban'].includes(st.action) ? '' : 'hidden'}><input type="number" min="1" value="${st.minutes || 60}" data-k="minutes"><span>min</span></label>
      <button type="button" class="btn btn-sm btn-quiet btn-icon" data-rmstep="${i}" aria-label="${esc(t('common.remove'))}">${ic('trash')}</button>
    </div>`).join('') || `<p class="small">${esc(t('mod.noSteps'))}</p>`;
  applyPerms($('#policyForm').parentElement);
}
function readSteps() {
  return $$('#policySteps .step-row').map(r => ({ at: +$('[data-k=at]', r).value, action: $('[data-k=action]', r).value, minutes: +($('[data-k=minutes]', r)?.value || 0) }));
}
$('#policySteps').addEventListener('change', (e) => { if (e.target.dataset.k === 'action') renderSteps(readSteps()); });
$('#addStep').onclick = () => { const st = readSteps(); st.push({ at: (st.at(-1)?.at || 0) + 1, action: 'mute', minutes: 60 }); renderSteps(st); };
document.addEventListener('click', (e) => { const b = e.target.closest('[data-rmstep]'); if (!b) return; const st = readSteps(); st.splice(+b.dataset.rmstep, 1); renderSteps(st); });
$('#filterForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  await act(() => api('/mod/filter', { method: 'PUT', body: { words: f.words.value, block: f.block.checked, action: f.action.value, muteMinutes: f.muteMinutes.value } }), t('mod.filterSaved'));
};
$('#policyForm').onsubmit = async (e) => {
  e.preventDefault();
  const r = await act(() => api('/mod/policy', { method: 'PUT', body: { expireDays: e.target.elements.expireDays.value, steps: readSteps() } }), t('mod.policySaved'));
  if (r && r !== true) { state.modPolicy = r; renderSteps(r.steps); }
};

// ======================================================================
// Verificación en dos pasos (Cuenta)
// ======================================================================
function renderTfa() {
  const me = state.me; if (!me) return;
  const on = me.twoFactor;
  $('#tfaState').innerHTML = on
    ? `<span class="state state--on">${esc(t('tfa.on'))}</span> <span class="small">${esc(tn('tfa.codesLeft', me.recoveryLeft ?? 0))}</span>`
    : `<span class="state">${esc(t('tfa.off'))}</span>`;
  $('#tfaButtons').innerHTML = on
    ? `<button class="btn" id="tfaRegen">${esc(t('tfa.regen'))}</button><button class="btn btn-danger-outline" id="tfaDisable">${esc(t('tfa.disable'))}</button>`
    : `<button class="btn btn-primary" id="tfaEnable">${ic('lock')}${esc(t('tfa.enable'))}</button>`;
  if (on) { $('#tfaRegen').onclick = tfaRegen; $('#tfaDisable').onclick = tfaDisable; } else $('#tfaEnable').onclick = tfaEnable;
}
function wireRecovery(codes) {
  setTimeout(() => {
    $('#codesCopy').onclick = () => navigator.clipboard.writeText(codes.join('\n')).then(() => toast(t('ins.copied'))).catch(() => toast(t('common.copyFailed'), true));
    $('#codesDl').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([`Scrapwarden - ${state.me.username}\n\n${codes.join('\n')}\n`], { type: 'text/plain' })); a.download = 'scrapwarden-recovery-codes.txt'; a.click(); };
  }, 30);
}
async function tfaEnable() {
  const s = await act(() => api('/2fa/setup', { body: {} })); if (!s || s === true) return;
  const code = await openDialog({
    title: t('tfa.setupTitle'),
    body: `<ol class="tfa-steps"><li>${esc(t('tfa.step1'))}</li><li>${esc(t('tfa.step2'))}</li></ol>
      <div class="qr">${s.qr}</div>
      <p class="small">${esc(t('tfa.manual'))} <code class="secret">${esc(s.secret.replace(/(.{4})/g, '$1 ').trim())}</code></p>
      <label class="field"><span>${esc(t('tfa.step3'))}</span><input id="dlgInput" inputmode="numeric" autocomplete="one-time-code" maxlength="6" class="code-input"></label>`,
    actions: [cancelAct(), { label: t('tfa.activate'), cls: 'btn-primary', get: () => $('#dlgInput').value.trim(), validate: () => (!/^\d{6}$/.test($('#dlgInput').value.trim()) ? t('tfa.sixDigits') : null) }],
  });
  if (!code) return;
  const r = await act(() => api('/2fa/enable', { body: { code } }), t('tfa.enabled'));
  if (!r || r === true) return;
  state.me = await api('/me'); renderTfa();
  const p = openDialog({ title: t('tfa.codesTitle'), body: `<p>${esc(t('tfa.codesBody'))}</p><pre class="codes">${r.recovery.map(esc).join('\n')}</pre><div class="btn-group"><button type="button" class="btn btn-sm" id="codesCopy">${ic('copy')}${esc(t('common.copy'))}</button><button type="button" class="btn btn-sm" id="codesDl">${ic('download')}${esc(t('common.download'))}</button></div>`, actions: [{ label: t('tfa.codesSaved'), cls: 'btn-primary', value: true }] });
  wireRecovery(r.recovery);
  await p;
}
async function askPassword(title, confirm, danger) {
  return openDialog({
    title, body: `<label class="field"><span>${esc(t('acc.current'))}</span><input id="dlgInput" type="password" autocomplete="current-password"></label>`,
    actions: [cancelAct(), { label: confirm, cls: danger ? 'btn-danger' : 'btn-primary', get: () => $('#dlgInput').value }],
  });
}
async function tfaDisable() {
  const pw = await askPassword(t('tfa.disable'), t('tfa.disable'), true); if (!pw) return;
  if (await act(() => api('/2fa/disable', { body: { password: pw } }), t('tfa.disabled'))) { state.me = await api('/me'); renderTfa(); }
}
async function tfaRegen() {
  const pw = await askPassword(t('tfa.regen'), t('tfa.regen')); if (!pw) return;
  const r = await act(() => api('/2fa/recovery', { body: { password: pw } })); if (!r || r === true) return;
  state.me = await api('/me'); renderTfa();
  const p = openDialog({ title: t('tfa.codesTitle'), body: `<p>${esc(t('tfa.codesBody'))}</p><pre class="codes">${r.recovery.map(esc).join('\n')}</pre><div class="btn-group"><button type="button" class="btn btn-sm" id="codesCopy">${ic('copy')}${esc(t('common.copy'))}</button><button type="button" class="btn btn-sm" id="codesDl">${ic('download')}${esc(t('common.download'))}</button></div>`, actions: [{ label: t('tfa.codesSaved'), cls: 'btn-primary', value: true }] });
  wireRecovery(r.recovery);
  await p;
}

// ======================================================================
// Tiempo real
// ======================================================================
let ws;
function connectWs() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onmessage = (m) => {
    const { type, data } = JSON.parse(m.data);
    if (type === 'console') {
      pushConsole(data);
      if (data.source === 'installer' && state.view === 'install') {
        const el = $('#instLog');
        if (el.querySelector('.src-panel:only-child')) el.innerHTML = '';
        el.insertAdjacentHTML('beforeend', lineHtml(data)); el.scrollTop = el.scrollHeight;
      }
    }
    if (type === 'status') { Object.assign(state.status, data); renderStatus(); }
    if (type === 'rcon') { state.status.rcon = data.connected; renderStatus(); }
    if (type === 'alert') onAlert(data);
    if (type === 'chatmsg') onChatMsg(data);
    if (type === 'perf') onPerf(data);
    if (type === 'update') { renderUpdate(data); toast(t('upd.toast', { v: data.latest })); }
    if (type === 'selfupdate') { selfUpd = data; renderSelfUpdate(); }
    if (type === 'structures' && stx.open) structHistory();
    if (type === 'tickets') { setTicketBadge(data); if (state.view === 'tickets' && $('#dialog').hidden) loadTickets(); }
    if (type === 'vip') $('#navVip').textContent = data.active || '';
    if (type === 'banlist' && state.view === 'bans') loadBans();
    if (type === 'store' && data.purchase?.ok && data.purchase.name) toast(t('sh.toast', { name: data.purchase.name }));
    if (type === 'store' && state.view === 'store') loadStore();
    if (type === 'progress') onProgress(data);
    if (type === 'installer' && data.done) { toast(msgText(data.message), data.error); refreshStatus(); }
  };
  ws.onclose = () => setTimeout(connectWs, 3000);
}

// ======================================================================
// Arranque
// ======================================================================
let started = false;
async function boot() {
  if (!LANGS.length) await initLanguages();
  const s = await api('/setup');
  if (!s.setup) return showAuth(true);
  if (!s.authed) return showAuth(false);
  $('#auth').hidden = true;
  $('#app').hidden = false;
  [state.me, state.consoleLines, state.config] = await Promise.all([api('/me'), api('/console'), api('/config')]);
  $('#meName').textContent = state.me.username;
  $('#meRole').textContent = t('role.' + state.me.role);
  applyPerms();
  applyLevel();
  api('/panel').then(p => { state.itemIcons = p.itemIcons; }).catch(() => {});
  loadUpdate(); loadSelfUpdate();
  await refreshStatus();
  api('/watch').then(w => { state.watch = w; setAlertBadge(w.unread); }).catch(() => {});
  if (!started) { started = true; connectWs(); setInterval(refreshStatus, 5000); }
  const want = location.hash.slice(1);
  go(VIEWS.includes(want) ? want : (state.status.installed ? 'dashboard' : 'install'));
  if (!store.get(tourKey())) setTimeout(startTour, 600); // primera vez de este usuario en este navegador
}
// ======================================================================
// Estructuras (CopyPaste): pegar construcciones guardadas en un punto del mapa en vivo
// ======================================================================
const stx = { open: false, view: null, list: [], hist: null, file: null, target: null, picking: false };
const stKey = (a) => `${a.file}@${Math.round(a.x)},${Math.round(a.z)}`;
function structOpen(on) {
  stx.open = on;
  $('#mapStruct').hidden = !on;
  $('#mapKey').hidden = on;
  $('#mapStructBtn').setAttribute('aria-pressed', on ? 'true' : 'false');
  if (!on) { stx.picking = false; $('#mapStage').classList.remove('is-picking'); }
  if (on) structLoad();
  structDrawTarget();
}
$('#mapStructBtn').onclick = () => structOpen(!stx.open);
$('#msClose').onclick = () => structOpen(false);
async function structLoad() {
  try { stx.view = await api('/structures'); } catch (e) { toast(e.message, true); return; }
  stx.list = Array.isArray(stx.view.list) ? stx.view.list : [];
  if (stx.file && !stx.list.some(f => f.name === stx.file)) stx.file = null;
  if (!stx.file && stx.list.length) stx.file = stx.list[0].name;
  if (!$('#msOpts').children.length) {
    $('#msOpts').innerHTML = Object.entries(stx.view.options).map(([k, v]) => `<label class="check"><input type="checkbox" data-opt="${esc(k)}"${v ? ' checked' : ''}> <span>${esc(t('st.opt.' + k))}</span></label>`).join('');
  }
  structRender();
  structHistory();
}
async function structHistory() {
  try { stx.hist = await api('/structures/history'); } catch (e) { stx.hist = { error: e.message }; }
  structRender();
}
function structNotice() {
  const v = stx.view, h = stx.hist;
  if (!v) return '';
  if (v.framework !== 'oxide' && v.framework !== 'carbon') return `<p class="callout-mini">${esc(t('st.noFramework'))}</p>`;
  if (h && h.error) return `<p class="callout-mini">${esc(h.error)}</p>`;
  if (h && !h.copypaste) return `<div class="callout-mini"><p>${t('st.noCopypaste')}</p><button type="button" class="btn btn-sm btn-primary" id="msInstallCP" data-perm="plugins">${esc(t('st.installCP'))}</button></div>`;
  if (v.list && v.list.error === 'structures_no_files') return `<p class="callout-mini">${esc(t('st.noFiles'))}</p>`;
  return '';
}
function structRender() {
  if (!stx.view) return;
  $('#msNotice').innerHTML = structNotice();
  const ib = $('#msInstallCP');
  if (ib) ib.onclick = async () => { if (await act(() => api('/plugins/install', { body: { name: 'CopyPaste' } }), t('st.cpInstalled'))) setTimeout(structHistory, 4000); };
  $('#msFiles').innerHTML = stx.list.length ? stx.list.map(f => `<div class="ms-file${f.name === stx.file ? ' is-sel' : ''}" data-file="${esc(f.name)}">
      <label><input type="radio" name="msFile" value="${esc(f.name)}"${f.name === stx.file ? ' checked' : ''}> <span>${esc(f.name)}</span></label>
      <small>${esc(fmtSize(f.size))}</small>
      <button type="button" class="btn btn-sm btn-quiet btn-icon" data-dl="${esc(f.name)}" aria-label="${esc(t('st.download'))}" title="${esc(t('st.download'))}"><svg class="i"><use href="#i-download"/></svg></button>
      <button type="button" class="btn btn-sm btn-quiet btn-icon" data-perm="plugins" data-del="${esc(f.name)}" aria-label="${esc(t('st.delete'))}" title="${esc(t('st.delete'))}"><svg class="i"><use href="#i-trash"/></svg></button>
    </div>`).join('') : `<p class="small">${t('st.empty')}</p>`;
  const tg = stx.target;
  $('#msWhere').textContent = tg ? t('st.where', { grid: gridRef(tg.x, tg.z) || '—', x: Math.round(tg.x), z: Math.round(tg.z) }) : (stx.picking ? t('st.picking') : '');
  $('#msPick').classList.toggle('btn-primary', stx.picking);
  $('#msPaste').disabled = !stx.file || !tg || !(stx.hist && stx.hist.copypaste);
  const h = stx.hist;
  $('#msHistory').innerHTML = h && Array.isArray(h.items) && h.items.length ? h.items.map(i => `<li>
      <div><b>${esc(i.file)}</b><small>${esc(gridRef(i.x, i.z) || `${Math.round(i.x)}, ${Math.round(i.z)}`)} · ${esc(fmtDate(i.at))} · ${esc(t('st.alive', { alive: i.alive, count: i.count }))}</small></div>
      <button type="button" class="btn btn-sm" data-undo="${i.id}" data-perm="console">${esc(t('st.undo'))}</button></li>`).join('') : `<li class="small">${esc(t('st.noHistory'))}</li>`;
  const auto = stx.view.auto || [];
  $('#msAutoList').innerHTML = auto.length ? auto.map(a => `<li>
      <div><b>${esc(a.file)}</b><small>${esc(gridRef(a.x, a.z) || `${Math.round(a.x)}, ${Math.round(a.z)}`)} · ${a.rot}°</small></div>
      <button type="button" class="btn btn-sm btn-quiet" data-unauto="${esc(stKey(a))}" data-perm="console">${esc(t('st.remove'))}</button></li>`).join('') : `<li class="small">${t('st.noAuto')}</li>`;
  applyPerms?.();
}
function structSetTarget(x, z) {
  stx.target = { x, z }; stx.picking = false;
  $('#mapStage').classList.remove('is-picking');
  structRender(); structDrawTarget();
}
function structDrawTarget() {
  const el = $('#mapTarget');
  if (!el) return;
  if (!stx.open || !stx.target || !mapS.meta) { el.hidden = true; return; }
  const [px, py] = worldToImg(stx.target.x, stx.target.z);
  el.hidden = false;
  el.style.left = (mapS.x + px * mapS.zoom) + 'px';
  el.style.top = (mapS.y + py * mapS.zoom) + 'px';
  el.style.setProperty('--rot', ($('#msRot').value || 0) + 'deg');
}
$('#msFiles').onclick = async (e) => {
  const dl = e.target.closest('[data-dl]'), del = e.target.closest('[data-del]'), row = e.target.closest('[data-file]');
  if (dl) {
    try {
      const r = await api('/structures/file/' + encodeURIComponent(dl.dataset.dl));
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([Uint8Array.from(atob(r.base64), c => c.charCodeAt(0))], { type: 'application/json' }));
      a.download = r.name + '.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (err) { toast(err.message, true); }
    return;
  }
  if (del) {
    if (!await confirmDialog({ title: t('st.deleteTitle', { name: del.dataset.del }), body: t('st.deleteBody'), confirm: t('st.delete'), danger: true })) return;
    const r = await act(() => api('/structures/' + encodeURIComponent(del.dataset.del), { method: 'DELETE' }));
    if (r && r !== true) structLoad();
    return;
  }
  if (row) { stx.file = row.dataset.file; structRender(); }
};
$('#msUpload').onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  if (f.size > 3.5 * 1048576) return toast(t('err.structures_too_big', { mb: 3.5 }), true);
  const buf = new Uint8Array(await f.arrayBuffer());
  let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  const name = f.name.replace(/\.json$/i, '').replace(/[^A-Za-z0-9_.-]+/g, '_').slice(0, 64);
  const r = await act(() => api('/structures/upload', { body: { name, data: btoa(bin) } }), t('st.uploaded', { name }));
  if (r && r !== true) { stx.file = r.name; structLoad(); }
};
$('#msRot').oninput = () => { $('#msRotVal').textContent = $('#msRot').value + '°'; structDrawTarget(); };
$('#msPick').onclick = () => {
  if (!mapS.meta) return toast(t('st.noMap'), true);
  stx.picking = !stx.picking;
  $('#mapStage').classList.toggle('is-picking', stx.picking);
  structRender();
};
function structPayload() {
  const options = {};
  $$('#msOpts [data-opt]').forEach(c => { options[c.dataset.opt] = c.checked; });
  return { file: stx.file, x: stx.target.x, z: stx.target.z, rot: +$('#msRot').value, lift: +$('#msLift').value || 0, options };
}
$('#msPaste').onclick = async () => {
  if (!stx.file || !stx.target) return;
  const p = structPayload();
  const ok = await confirmDialog({ title: t('st.pasteTitle', { name: p.file }), body: t('st.pasteBody', { grid: gridRef(p.x, p.z) || '—' }), confirm: t('st.paste') });
  if (!ok) return;
  const r = await act(() => api('/structures/paste', { body: p }), t('st.pasted'));
  if (!r || r === true) return;
  if ($('#msAuto').checked) { const a = await act(() => api('/structures/auto', { method: 'PUT', body: { ...p, on: true } })); if (a && a !== true) stx.view = { ...stx.view, auto: a.auto }; }
  setTimeout(structHistory, 2500);
};
$('#msHistory').onclick = async (e) => {
  const b = e.target.closest('[data-undo]'); if (!b) return;
  if (!await confirmDialog({ title: t('st.undoTitle'), body: t('st.undoBody'), confirm: t('st.undo'), danger: true })) return;
  const r = await act(() => api('/structures/undo', { body: { id: +b.dataset.undo } }));
  if (r && r !== true) { toast(t('st.undone', { n: r.killed })); structHistory(); }
};
$('#msAutoList').onclick = async (e) => {
  const b = e.target.closest('[data-unauto]'); if (!b) return;
  const a = (stx.view.auto || []).find(x => stKey(x) === b.dataset.unauto); if (!a) return;
  const r = await act(() => api('/structures/auto', { method: 'PUT', body: { ...a, on: false } }));
  if (r && r !== true) { stx.view = { ...stx.view, auto: r.auto }; structRender(); }
};
$('#msRefresh').onclick = () => structLoad();

// ======================================================================
// Nivel de experiencia: Básico / Medio / Profesional. Solo cambia qué secciones se ven en el menú
// (los permisos siguen mandando); se guarda por usuario en este navegador.
// ======================================================================
const LEVELS = {
  basic: ['dashboard', 'wizard', 'servers', 'friends', 'chat', 'map', 'players', 'config', 'rates', 'pve', 'quests', 'skills', 'maps', 'backups', 'install', 'wiki', 'settings'],
  medium: ['dashboard', 'wizard', 'servers', 'minigames', 'friends', 'console', 'chat', 'map', 'stats', 'perf', 'players', 'bans', 'plugins', 'perms', 'config', 'rates', 'pve', 'quests', 'skills', 'schedule', 'discord', 'public', 'wipes', 'maps', 'backups', 'install', 'admins', 'wiki', 'settings'],
};
const levelKey = () => 'sw_level_' + (state.me?.username || '');
const getLevel = () => { const v = store.get(levelKey()); return LEVELS[v] || v === 'pro' ? v : 'pro'; };
function applyLevel() {
  const lvl = getLevel(), allow = LEVELS[lvl];
  $$('#nav a[data-view]').forEach(a => a.classList.toggle('lvl-off', !!allow && !allow.includes(a.dataset.view)));
  // Los títulos de grupo sin ninguna sección visible se ocultan
  let head = null, any = false;
  const close = () => { if (head) head.classList.toggle('lvl-off', !any); };
  for (const el of $('#nav').children) {
    if (el.classList.contains('nav-group')) { close(); head = el; any = false; }
    else if (el.matches('a[data-view]') && !el.classList.contains('lvl-off') && !el.hidden) any = true;
  }
  close();
  $$('#levelSel [data-level]').forEach(b => { const on = b.dataset.level === lvl; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); });
  if (allow && state.view && !allow.includes(state.view)) go('dashboard');
}
$('#levelSel').onclick = (e) => {
  const b = e.target.closest('[data-level]'); if (!b) return;
  store.set(levelKey(), b.dataset.level);
  applyLevel();
  toast(t('lvl.set', { l: t('lvl.' + b.dataset.level) }));
};

// ======================================================================
// Tour de bienvenida: la primera vez que un usuario entra recorre el panel por bloques
// ======================================================================
const tour = { i: 0, steps: [], on: false };
const tourKey = () => 'sw_tour_' + (state.me?.username || '');
function tourGroups() {
  const out = [];
  let cur = null;
  for (const el of $('#nav').children) {
    if (el.classList.contains('nav-group')) { cur = { head: el, key: el.dataset.i18n, links: [] }; out.push(cur); }
    else if (cur && el.matches('a[data-view]') && !el.hidden && el.offsetParent !== null) cur.links.push(el);
  }
  return out.filter(g => g.links.length);
}
function buildTour() {
  const steps = [{ kind: 'welcome' }, { kind: 'el', sel: '.srv', key: 'server' }];
  for (const g of tourGroups()) steps.push({ kind: 'group', g });
  steps.push({ kind: 'el', sel: '.rail-foot', key: 'foot' }, { kind: 'end' });
  return steps;
}
function startTour() {
  if (tour.on) return;
  if (window.innerWidth <= 900) $('#rail').classList.add('open'); // en móvil el menú está plegado
  tour.steps = buildTour(); tour.i = 0; tour.on = true;
  $('#tour').hidden = false;
  showTourStep();
}
function endTour() {
  tour.on = false;
  $('#tour').hidden = true;
  $('#rail').classList.remove('open');
  store.set(tourKey(), '1');
}
function tourRect(step) {
  if (step.kind === 'group') {
    const els = [step.g.head, ...step.g.links];
    const rs = els.map(e => e.getBoundingClientRect());
    const nav = $('#nav').getBoundingClientRect(); // el menú tiene scroll: solo se resalta la parte visible
    return { left: Math.min(...rs.map(r => r.left)), top: Math.max(nav.top, Math.min(...rs.map(r => r.top))), right: Math.max(...rs.map(r => r.right)), bottom: Math.min(nav.bottom, Math.max(...rs.map(r => r.bottom))) };
  }
  if (step.kind === 'el') { const el = $(step.sel); return el ? el.getBoundingClientRect() : null; }
  return null;
}
$('#tourBody').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tlevel]'); if (!b) return;
  store.set(levelKey(), b.dataset.tlevel);
  applyLevel();
  tour.steps = buildTour(); // las secciones del recorrido dependen del nivel
  showTourStep();
});
function showTourStep() {
  const step = tour.steps[tour.i], n = tour.steps.length;
  $('#tourStep').textContent = t('tour.step', { n: tour.i + 1, total: n });
  $('#tourBack').hidden = tour.i === 0;
  $('#tourNext').textContent = tour.i === n - 1 ? t('tour.finish') : tour.i === 0 ? t('tour.start') : t('tour.next');
  $('#tourSkip').hidden = tour.i === n - 1;
  let title, body;
  if (step.kind === 'welcome') {
    title = t('tour.welcomeTitle', { name: state.me?.username || '' });
    const lvl = getLevel();
    body = `<p>${t('tour.welcomeBody')}</p><p class="tour-lvl-q">${esc(t('lvl.question'))}</p><div class="tour-levels">${['basic', 'medium', 'pro'].map(l => `<button type="button" class="btn btn-sm${l === lvl ? ' btn-primary' : ''}" data-tlevel="${l}"><b>${esc(t('lvl.' + l))}</b><small>${esc(t('lvl.' + l + 'Hint'))}</small></button>`).join('')}</div>`;
  }
  else if (step.kind === 'end') { title = t('tour.endTitle'); body = `<p>${t('tour.endBody')}</p>`; }
  else if (step.kind === 'el') { title = t('tour.' + step.key + 'Title'); body = `<p>${t('tour.' + step.key + 'Body')}</p>`; }
  else {
    const g = step.g.key.replace('nav.g.', '');
    title = t('nav.g.' + g);
    body = `<p>${t('tour.g.' + g)}</p><ul class="tour-list">${step.g.links.map(a => `<li><b>${esc(t('nav.' + a.dataset.view))}</b> · ${esc(t('tour.v.' + a.dataset.view))}</li>`).join('')}</ul>`;
    step.g.head.scrollIntoView({ block: 'start' });
  }
  $('#tourTitle').textContent = title;
  $('#tourBody').innerHTML = body;
  placeTour();
  $('#tourNext').focus();
}
function placeTour() {
  if (!tour.on) return;
  const step = tour.steps[tour.i];
  const r = tourRect(step), spot = $('#tourSpot'), card = $('#tourCard');
  card.classList.toggle('tour-card--center', !r);
  if (!r) { spot.hidden = true; card.style.left = card.style.top = ''; return; }
  const pad = 6;
  spot.hidden = false;
  Object.assign(spot.style, { left: r.left - pad + 'px', top: r.top - pad + 'px', width: r.right - r.left + pad * 2 + 'px', height: r.bottom - r.top + pad * 2 + 'px' });
  const W = window.innerWidth, H = window.innerHeight, cw = Math.min(380, W - 24), ch = card.offsetHeight;
  let left, top;
  if (r.right + 16 + cw <= W) { left = r.right + 16; top = Math.min(Math.max(12, r.top), H - ch - 12); }      // a la derecha
  else if (r.bottom + 16 + ch <= H) { left = Math.min(Math.max(12, r.left), W - cw - 12); top = r.bottom + 16; } // debajo
  else { left = (W - cw) / 2; top = Math.max(12, H - ch - 12); }
  Object.assign(card.style, { left: left + 'px', top: top + 'px' });
}
$('#tourNext').onclick = () => { if (tour.i >= tour.steps.length - 1) return endTour(); tour.i++; showTourStep(); };
$('#tourBack').onclick = () => { if (tour.i > 0) { tour.i--; showTourStep(); } };
$('#tourSkip').onclick = endTour;
$('#tourReplay').onclick = () => startTour();
window.addEventListener('resize', () => placeTour());
$('#nav').addEventListener('scroll', () => placeTour());
document.addEventListener('keydown', (e) => {
  if (!tour.on) return;
  if (e.key === 'Escape') endTour();
  else if (e.key === 'ArrowRight') $('#tourNext').click();
  else if (e.key === 'ArrowLeft') $('#tourBack').click();
});

// ======================================================================
// Sonido de arranque: impacto cinematográfico sintetizado con Web Audio (sin archivos)
// ======================================================================
const sfx = {
  on() { return store.get('rp_sound') !== '0'; },
  ctx: null, last: 0,
  // Construye el sonido en cualquier contexto (también OfflineAudioContext)
  build(ac, t0 = 0) {
    const sr = ac.sampleRate;
    const master = ac.createGain(); master.gain.value = 0.55;
    const comp = ac.createDynamicsCompressor();
    comp.threshold.value = -16; comp.ratio.value = 4; comp.attack.value = 0.003; comp.release.value = 0.25;
    comp.connect(master); master.connect(ac.destination);
    // Reverb: respuesta al impulso generada (ruido estéreo que decae)
    const irLen = Math.floor(sr * 2.6);
    const ir = ac.createBuffer(2, irLen, sr);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      for (let i = 0; i < irLen; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / irLen, 3.2);
    }
    const verb = ac.createConvolver(); verb.buffer = ir;
    const wet = ac.createGain(); wet.gain.value = 0.42;
    verb.connect(wet); wet.connect(comp);
    const bus = (g) => { const n = ac.createGain(); n.gain.value = g; n.connect(comp); n.connect(verb); return n; };
    const noise = ac.createBuffer(1, sr * 2, sr);
    { const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
    const env = (g, t, peak, a, dur, curve = 'exp') => {
      g.gain.setValueAtTime(0.0001, t);
      if (curve === 'lin') g.gain.linearRampToValueAtTime(peak, t + a); else g.gain.exponentialRampToValueAtTime(peak, t + a);
      g.gain.exponentialRampToValueAtTime(0.0001, t + a + dur);
    };
    const T = t0 + 0.05, HIT = T + 1.38; // el golpe coincide con «PANEL»

    // 1) Subida: ruido que barre hacia agudos + tono que sube, mientras se dibuja el logo
    {
      const src = ac.createBufferSource(); src.buffer = noise;
      const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 2.2;
      bp.frequency.setValueAtTime(260, T); bp.frequency.exponentialRampToValueAtTime(5200, HIT - 0.02);
      const g = ac.createGain();
      g.gain.setValueAtTime(0.0001, T); g.gain.exponentialRampToValueAtTime(0.5, HIT - 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, HIT + 0.02);
      src.connect(bp); bp.connect(g); g.connect(bus(1)); src.start(T); src.stop(HIT + 0.05);
      [0, 7].forEach((det) => {
        const o = ac.createOscillator(); o.type = 'sawtooth'; o.detune.value = det;
        o.frequency.setValueAtTime(70, T); o.frequency.exponentialRampToValueAtTime(420, HIT - 0.02);
        const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 6;
        lp.frequency.setValueAtTime(200, T); lp.frequency.exponentialRampToValueAtTime(2600, HIT - 0.02);
        const og = ac.createGain();
        og.gain.setValueAtTime(0.0001, T); og.gain.exponentialRampToValueAtTime(0.13, HIT - 0.03);
        og.gain.exponentialRampToValueAtTime(0.0001, HIT + 0.01);
        o.connect(lp); lp.connect(og); og.connect(bus(0.9)); o.start(T); o.stop(HIT + 0.05);
      });
      // pulso que se acelera (tic-tic-tic)
      let t = T + 0.15, step = 0.22;
      while (t < HIT - 0.06) {
        const o = ac.createOscillator(); o.type = 'square'; o.frequency.value = 1800;
        const hp = ac.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1200;
        const g2 = ac.createGain(); env(g2, t, 0.05, 0.002, 0.03);
        o.connect(hp); hp.connect(g2); g2.connect(bus(0.6)); o.start(t); o.stop(t + 0.05);
        t += step; step = Math.max(0.045, step * 0.8);
      }
    }
    // 2) Silencio de 30 ms antes del golpe (lo hace más contundente) y GOLPE
    {
      // subgrave que cae
      const o = ac.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(95, HIT); o.frequency.exponentialRampToValueAtTime(30, HIT + 1.1);
      const g = ac.createGain(); env(g, HIT, 1.0, 0.004, 1.5);
      const ws = ac.createWaveShaper(); const cv = new Float32Array(1024);
      for (let i = 0; i < 1024; i++) { const x = i / 512 - 1; cv[i] = Math.tanh(2.2 * x); } ws.curve = cv;
      o.connect(ws); ws.connect(g); g.connect(comp); o.start(HIT); o.stop(HIT + 1.6);
      // pegada: chasquido de ruido grave
      const src = ac.createBufferSource(); src.buffer = noise;
      const lp = ac.createBiquadFilter(); lp.type = 'lowpass';
      lp.frequency.setValueAtTime(5000, HIT); lp.frequency.exponentialRampToValueAtTime(180, HIT + 0.35);
      const ng = ac.createGain(); env(ng, HIT, 0.9, 0.002, 0.4);
      src.connect(lp); lp.connect(ng); ng.connect(bus(1)); src.start(HIT, 0.3); src.stop(HIT + 0.5);
      // metal: parciales inarmónicos de una placa de acero, con cola larga en la reverb
      [[118, 0.32, 1.9], [326, 0.22, 1.5], [641, 0.14, 1.2], [1057, 0.09, 0.9], [1583, 0.06, 0.7], [2212, 0.04, 0.5]].forEach(([f, a, d]) => {
        const m = ac.createOscillator(); m.type = 'sine'; m.frequency.value = f;
        const mg = ac.createGain(); env(mg, HIT, a, 0.003, d);
        m.connect(mg); mg.connect(bus(1)); m.start(HIT); m.stop(HIT + d + 0.1);
      });
      // acorde oscuro que queda flotando (power chord)
      [55, 82.4, 110].forEach((f, k) => [-6, 6].forEach((det) => {
        const c = ac.createOscillator(); c.type = 'sawtooth'; c.frequency.value = f; c.detune.value = det;
        const lpf = ac.createBiquadFilter(); lpf.type = 'lowpass';
        lpf.frequency.setValueAtTime(1400, HIT); lpf.frequency.exponentialRampToValueAtTime(160, HIT + 2);
        const cg = ac.createGain(); env(cg, HIT, 0.07 / (k + 1), 0.01, 2.1);
        c.connect(lpf); lpf.connect(cg); cg.connect(bus(0.8)); c.start(HIT); c.stop(HIT + 2.2);
      }));
    }
    return 3.6;
  },
  play(force = false) {
    if (!force && !sfx.on()) return false;
    if (Date.now() - sfx.last < 4000) return true;
    try {
      sfx.ctx = sfx.ctx || new (window.AudioContext || window.webkitAudioContext)();
      if (sfx.ctx.state !== 'running') { sfx.ctx.resume().catch(() => {}); if (sfx.ctx.state !== 'running' && !force) return false; }
      sfx.build(sfx.ctx, sfx.ctx.currentTime + 0.02);
      sfx.last = Date.now();
      return true;
    } catch { return false; }
  },
};
// Animación de arranque: dura ~2,6 s; clic o tecla para saltarla
(function splash() {
  const el = $('#splash');
  if (!el) return;
  const done = () => el.remove();
  // Los navegadores no dejan sonar audio hasta que el usuario interactúa:
  // si está bloqueado, suena al iniciar sesión (que sí es una interacción).
  sfx.play();
  const skip = () => { el.classList.add('is-skip'); setTimeout(done, 220); };
  el.addEventListener('animationend', (e) => { if (e.target === el) done(); });
  el.addEventListener('click', skip);
  addEventListener('keydown', skip, { once: true });
  setTimeout(done, 3200); // por si el navegador no lanza animationend
})();
$('#soundOn').checked = sfx.on();
$('#soundOn').onchange = (e) => store.set('rp_sound', e.target.checked ? '1' : '0');
$('#soundTest').onclick = () => { sfx.last = 0; sfx.play(true); };
boot();
