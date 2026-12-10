// Demo de Scrapwarden en la web: sustituye la API y el WebSocket del panel por datos grabados
// (demo-data.js, generado por tools/build-demo.js). Nada sale del navegador ni se guarda.
(function () {
  const D = window.SW_DEMO || { get: {}, live: [] };
  const G = D.get;
  const shift = Date.now() - D.builtAt; // las fechas grabadas se mueven a «ahora»
  const realFetch = window.fetch.bind(window);

  // Fechas: cualquier número con pinta de marca de tiempo (ms) dentro de ±1 año se desplaza
  const LO = D.builtAt - 400 * 864e5, HI = D.builtAt + 400 * 864e5;
  function retime(v) {
    if (typeof v === 'number') return v > LO && v < HI ? v + shift : v;
    if (Array.isArray(v)) return v.map(retime);
    if (v && typeof v === 'object') { const o = {}; for (const k in v) o[k] = retime(v[k]); return o; }
    return v;
  }
  const clone = (v) => retime(JSON.parse(JSON.stringify(v)));

  // ---------- Jugadores en movimiento ----------
  const pos = G['/api/map/positions'] ? JSON.parse(JSON.stringify(G['/api/map/positions'])) : null;
  const vel = new Map();
  setInterval(() => {
    if (!pos) return;
    for (const p of pos.players || []) {
      const v = vel.get(p.steamid) || [0, 0];
      v[0] = v[0] * 0.85 + (Math.random() - 0.5) * 9; v[1] = v[1] * 0.85 + (Math.random() - 0.5) * 9;
      p.x += v[0]; p.z += v[1];
      const r = Math.hypot(p.x, p.z); if (r > 1000) { p.x *= 1000 / r; p.z *= 1000 / r; v[0] = -v[0]; v[1] = -v[1]; }
      p.rot = Math.round((Math.atan2(v[0], v[1]) * 180 / Math.PI + 360) % 360);
      vel.set(p.steamid, v);
    }
    for (const e of pos.events || []) { if (e.kind === 'cargo') { e.x -= 4; if (e.x < -1800) e.x = 1800; } if (e.kind === 'heli') { const t = Date.now() / 20000; e.x = Math.cos(t) * 800; e.z = Math.sin(t) * 700; } }
  }, 1000);

  // ---------- Respuestas ----------
  const json = (body, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  let lastNote = 0;
  function note() {
    if (Date.now() - lastNote < 6000) return;
    lastNote = Date.now();
    setTimeout(() => { try { window.toast && window.toast(demoText('saved')); } catch {} }, 50);
  }
  function lookupGet(p) {
    if (p === '/api/map/positions' && pos) return pos;
    if (G[p] !== undefined) return G[p];
    const base = p.split('?')[0];
    if (G[base] !== undefined) return G[base];
    let m;
    if (/^\/api\/players\/[^/]+\/inventory$/.test(base)) return G.inventory;
    if (/^\/api\/watch\/player\//.test(base)) return G.watchPlayer;
    if ((m = base.match(/^\/api\/tickets\/([^/]+)$/))) return (G.tickets || {})[m[1]] || Object.values(G.tickets || {})[0];
    if (/^\/api\/mod\/\d+$/.test(base)) return G.modPlayer;
    if (/^\/api\/plugins\/search/.test(base)) return { items: [], total: 0 };
    return null;
  }
  window.fetch = function (input, init = {}) {
    const url = typeof input === 'string' ? input : input.url;
    const u = new URL(url, location.href);
    const p = u.pathname.replace(/^.*?(\/api\/)/, '/api/') + u.search;
    if (!/^\/api\//.test(p)) return realFetch(input, init);
    const method = (init.method || 'GET').toUpperCase();
    if (p.startsWith('/api/map/image')) return realFetch('demo-map.jpg');
    if (p === '/api/setup') return json({ setup: true, authed: true });
    if (p === '/api/logout') { note(); return json({ ok: true }); }
    if (method === 'GET') {
      const v = lookupGet(p);
      return v == null ? json({ error: demoText('none'), code: 'demo' }, 400) : json(clone(v));
    }
    // Escrituras: no se guardan. Se devuelve el estado actual de esa sección para que la interfaz siga igual.
    note();
    const back = lookupGet(p.split('?')[0]) ?? lookupGet(p.split('?')[0].replace(/\/[^/]+$/, ''));
    return json(back && typeof back === 'object' && !Array.isArray(back) ? clone(back) : { ok: true });
  };

  // La imagen del mapa se pide con <img src="/api/map/image">: se redirige a la imagen de la demo
  const srcDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
  Object.defineProperty(HTMLImageElement.prototype, 'src', {
    get() { return srcDesc.get.call(this); },
    set(v) { srcDesc.set.call(this, /\/api\/map\/image/.test(String(v)) ? 'demo-map.jpg' : v); },
    configurable: true,
  });

  // ---------- Mensajes en directo ----------
  class DemoSocket {
    constructor() {
      this.readyState = 0;
      setTimeout(() => { this.readyState = 1; this.onopen && this.onopen({}); this.loop(); }, 300);
    }
    loop() {
      const live = D.live || [];
      if (!live.length) return;
      const span = live[live.length - 1][0] + 3000;
      const tick = (from) => live.forEach(([t, msg]) => {
        if (msg.type === 'status' || msg.type === 'positions') return; // se piden por la API
        setTimeout(() => { if (this.readyState === 1 && this.onmessage) this.onmessage({ data: JSON.stringify(retime(msg)) }); }, from + t);
      });
      tick(0);
      this.timer = setInterval(() => tick(0), span);
    }
    send() {}
    close() { this.readyState = 3; clearInterval(this.timer); this.onclose && this.onclose({}); }
  }
  window.WebSocket = DemoSocket;

  // ---------- Aviso de demo ----------
  const TXT = {
    en: { bar: 'Live demo with sample data. Nothing you change is saved.', dl: 'Download Scrapwarden', saved: 'Demo: changes aren\'t saved.', none: 'Not available in the demo.' },
    es: { bar: 'Demo con datos de ejemplo. Nada de lo que cambies se guarda.', dl: 'Descargar Scrapwarden', saved: 'Demo: los cambios no se guardan.', none: 'No disponible en la demo.' },
    pt: { bar: 'Demo com dados de exemplo. Nada do que você mudar é salvo.', dl: 'Baixar o Scrapwarden', saved: 'Demo: as mudanças não são salvas.', none: 'Não disponível na demo.' },
    fr: { bar: 'Démo avec des données d\'exemple. Rien de ce que vous modifiez n\'est enregistré.', dl: 'Télécharger Scrapwarden', saved: 'Démo : les modifications ne sont pas enregistrées.', none: 'Indisponible dans la démo.' },
  };
  function demoText(k) {
    const l = (document.documentElement.lang || navigator.language || 'en').slice(0, 2);
    return (TXT[l] || TXT.en)[k];
  }
  // El tour de bienvenida sí se muestra: es justo lo que interesa a quien prueba la demo
  function banner() {
    if (document.getElementById('swDemoBar')) return;
    const b = document.createElement('div');
    b.id = 'swDemoBar';
    b.setAttribute('role', 'note');
    b.style.cssText = 'position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:800;display:flex;gap:12px;align-items:center;flex-wrap:wrap;justify-content:center;max-width:calc(100vw - 24px);padding:9px 14px;border-radius:12px;background:#1b2329;border:1px solid #E0A93B;color:#E6EBEE;font:14px/1.35 Barlow,system-ui,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.45)';
    b.innerHTML = '<span></span><a href="https://github.com/jvlsile/scrapwarden/releases" target="_blank" rel="noopener" style="color:#0D2621;background:#5BB5A2;border-radius:8px;padding:6px 12px;font-weight:600;text-decoration:none;white-space:nowrap"></a>';
    document.body.appendChild(b);
    const upd = () => { b.firstChild.textContent = demoText('bar'); b.lastChild.textContent = demoText('dl'); };
    upd();
    new MutationObserver(upd).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', banner); else banner();
})();
