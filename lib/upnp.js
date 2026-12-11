// Cliente UPnP IGD mínimo para abrir puertos en el router sin que el usuario entre en su configuración.
// Solo funciona en routers con UPnP activado; si no responde, el panel explica cómo abrirlos a mano.
const dgram = require('dgram');
const os = require('os');

const SSDP_ADDR = '239.255.255.250', SSDP_PORT = 1900;
const SERVICES = ['urn:schemas-upnp-org:service:WANIPConnection:2', 'urn:schemas-upnp-org:service:WANIPConnection:1', 'urn:schemas-upnp-org:service:WANPPPConnection:1'];

function discover(timeoutMs = 3000) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const found = new Set();
    const done = () => { try { sock.close(); } catch { /* ya cerrado */ } resolve([...found]); };
    sock.on('message', (msg) => {
      const m = /^location:\s*(\S+)/im.exec(msg.toString());
      if (m && /^https?:\/\//i.test(m[1])) found.add(m[1]);
    });
    sock.on('error', done);
    sock.bind(() => {
      for (const st of ['urn:schemas-upnp-org:device:InternetGatewayDevice:1', 'urn:schemas-upnp-org:service:WANIPConnection:1', 'urn:schemas-upnp-org:service:WANPPPConnection:1']) {
        const q = Buffer.from(`M-SEARCH * HTTP/1.1\r\nHOST: ${SSDP_ADDR}:${SSDP_PORT}\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${st}\r\n\r\n`);
        sock.send(q, SSDP_PORT, SSDP_ADDR);
      }
    });
    setTimeout(done, timeoutMs);
  });
}

async function findControl() {
  for (const loc of await discover()) {
    try {
      const r = await fetch(loc, { signal: AbortSignal.timeout(4000) });
      const xml = await r.text();
      for (const svc of SERVICES) {
        const i = xml.indexOf(`<serviceType>${svc}</serviceType>`);
        if (i < 0) continue;
        const tail = xml.slice(i, i + 1500);
        const ctl = /<controlURL>\s*([^<\s]+)\s*<\/controlURL>/i.exec(tail);
        if (!ctl) continue;
        const url = new URL(ctl[1], loc).toString();
        // IP local con la que llegamos al router (la que debe recibir el tráfico)
        return { url, service: svc, router: new URL(loc).hostname };
      }
    } catch { /* probamos el siguiente */ }
  }
  return null;
}

async function soap(ctl, action, args = {}) {
  const body = `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${ctl.service}">${Object.entries(args).map(([k, v]) => `<${k}>${v}</${k}>`).join('')}</u:${action}></s:Body></s:Envelope>`;
  const r = await fetch(ctl.url, { method: 'POST', body, headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${ctl.service}#${action}"` }, signal: AbortSignal.timeout(5000) });
  const text = await r.text();
  if (!r.ok) { const code = /<errorCode>(\d+)<\/errorCode>/.exec(text)?.[1]; const e = new Error('upnp_' + (code || r.status)); e.upnp = code || String(r.status); throw e; }
  return text;
}

// IP de este equipo en la misma red que el router
function lanIpFor(router) {
  const ips = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal) ips.push(a.address);
  const pre = router ? router.split('.').slice(0, 3).join('.') + '.' : '';
  return ips.find(ip => pre && ip.startsWith(pre)) || ips[0] || null;
}

async function externalIp(ctl) {
  const xml = await soap(ctl, 'GetExternalIPAddress');
  return /<NewExternalIPAddress>([^<]*)<\/NewExternalIPAddress>/.exec(xml)?.[1] || null;
}

async function mapPorts(ports, description = 'Scrapwarden Rust') {
  const ctl = await findControl();
  if (!ctl) return { ok: false, reason: 'no_router' };
  const lan = lanIpFor(ctl.router);
  const out = [];
  for (const { port, proto } of ports) {
    const args = { NewRemoteHost: '', NewExternalPort: port, NewProtocol: proto, NewInternalPort: port, NewInternalClient: lan, NewEnabled: 1, NewPortMappingDescription: description, NewLeaseDuration: 0 };
    try { await soap(ctl, 'AddPortMapping', args); out.push({ port, proto, ok: true }); }
    catch (e) {
      // Algunos routers no aceptan mapeos permanentes: se pide una semana
      try { await soap(ctl, 'AddPortMapping', { ...args, NewLeaseDuration: 604800 }); out.push({ port, proto, ok: true, lease: true }); }
      catch (e2) { out.push({ port, proto, ok: false, error: e2.upnp || e.upnp || 'error' }); }
    }
  }
  let wan = null;
  try { wan = await externalIp(ctl); } catch { /* no todos lo dicen */ }
  return { ok: out.every(x => x.ok), router: ctl.router, lan, wan, ports: out };
}

async function probe() {
  const ctl = await findControl();
  if (!ctl) return { found: false };
  let wan = null;
  try { wan = await externalIp(ctl); } catch { /* opcional */ }
  return { found: true, router: ctl.router, lan: lanIpFor(ctl.router), wan };
}

module.exports = { mapPorts, probe, lanIpFor };
