#!/usr/bin/env node
// Genera docs/wiki.html (la wiki de la web) a partir de la wiki integrada del panel
// (public/i18n/<idioma>.json → "wiki"). Así la web y el panel cuentan siempre lo mismo.
// Uso: node tools/build-web-wiki.js
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const LANGS = ['en', 'es', 'pt', 'fr'];
const UI = {
  en: { title: 'Scrapwarden wiki', lead: 'The same guide that comes inside the panel, section by section.', search: 'Search the wiki…', none: 'Nothing matches that search.', home: 'Website', download: 'Download', contents: 'Contents', top: 'Back to top' },
  es: { title: 'Wiki de Scrapwarden', lead: 'La misma guía que trae el panel, sección por sección.', search: 'Buscar en la wiki…', none: 'Nada coincide con esa búsqueda.', home: 'Web', download: 'Descargar', contents: 'Índice', top: 'Volver arriba' },
  pt: { title: 'Wiki do Scrapwarden', lead: 'O mesmo guia que vem dentro do painel, seção por seção.', search: 'Buscar na wiki…', none: 'Nada corresponde a essa busca.', home: 'Site', download: 'Baixar', contents: 'Índice', top: 'Voltar ao topo' },
  fr: { title: 'Wiki de Scrapwarden', lead: 'Le même guide que celui du panneau, section par section.', search: 'Chercher dans le wiki…', none: 'Rien ne correspond à cette recherche.', home: 'Site', download: 'Télécharger', contents: 'Sommaire', top: 'Haut de page' },
};

const data = {};
for (const l of LANGS) {
  const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'i18n', `${l}.json`), 'utf8'));
  // Los enlaces internos del panel (data-open-wiki) pasan a anclas de esta página
  data[l] = j.wiki.map(s => ({ id: s.id, title: s.title, html: s.html.replace(/<a href="#" data-open-wiki="([\w-]+)">/g, '<a href="#$1">') }));
}
const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const json = JSON.stringify({ data, ui: UI, version }).replace(/</g, '\\u003c');

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Scrapwarden wiki</title>
<meta name="description" content="Guide to every feature of Scrapwarden, the free web panel for Rust servers: install, moderation, maps, wipes, plugins and more.">
<link rel="icon" href="brand/logo-mark.svg">
<!-- Generado por tools/build-web-wiki.js desde public/i18n/*.json. No editar a mano. -->
<style>
@font-face{font-family:Barlow;font-weight:400;font-display:swap;src:url(assets/fonts/barlow-latin-400-normal.woff2) format("woff2")}
@font-face{font-family:Barlow;font-weight:600;font-display:swap;src:url(assets/fonts/barlow-latin-600-normal.woff2) format("woff2")}
@font-face{font-family:"Barlow Condensed";font-weight:700;font-display:swap;src:url(assets/fonts/barlow-condensed-latin-700-normal.woff2) format("woff2")}
:root{--bg:#0E1316;--s900:#171D22;--s800:#20282F;--line:#2C3640;--text:#E6EBEE;--t2:#B4BFC6;--muted:#8E9AA3;--pat:#5BB5A2;--amb:#E0A93B;--fc:"Barlow Condensed","Barlow",system-ui,sans-serif}
*{box-sizing:border-box;min-width:0}
html{scroll-padding-top:84px}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.6 Barlow,system-ui,sans-serif}
a{color:var(--pat)}
header{position:sticky;top:0;z-index:5;background:rgba(14,19,22,.92);backdrop-filter:blur(8px);border-bottom:1px solid var(--line)}
.bar{max-width:1240px;margin:0 auto;padding:12px max(4vw,16px);display:flex;align-items:center;gap:16px;flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:10px;font:700 22px var(--fc);color:var(--text);text-decoration:none}
.brand img{width:28px;height:28px}
.bar .sp{flex:1}
.bar nav{display:flex;gap:14px;align-items:center}
.bar nav a{color:var(--t2);text-decoration:none;font-weight:600}
.lang{display:flex;border:1px solid var(--line);border-radius:9px;overflow:hidden}
.lang button{font:600 13px Barlow,sans-serif;background:none;color:var(--t2);border:0;padding:0 11px;min-height:36px;cursor:pointer}
.lang button[aria-pressed=true]{background:var(--pat);color:#0D2621}
.layout{max-width:1240px;margin:0 auto;padding:28px max(4vw,16px) 80px;display:grid;grid-template-columns:270px minmax(0,1fr);gap:40px}
aside{position:sticky;top:84px;align-self:start;max-height:calc(100vh - 100px);overflow:auto}
.search{width:100%;font:16px Barlow,sans-serif;color:var(--text);background:var(--s900);border:1px solid var(--line);border-radius:10px;padding:10px 12px;min-height:44px}
.search:focus-visible,button:focus-visible{outline:2px solid var(--amb);outline-offset:2px}
.toc h2{font:600 13px Barlow;color:var(--muted);margin:18px 0 8px}
.toc ol{list-style:none;margin:0;padding:0;display:grid;gap:2px}
.toc a{display:block;padding:5px 8px;border-radius:7px;color:var(--t2);text-decoration:none;font-size:15px}
.toc a:hover,.toc a.on{background:var(--s900);color:var(--text)}
h1{font:700 clamp(34px,5vw,48px)/1.05 var(--fc);margin:0 0 6px}
.lead{color:var(--t2);margin:0 0 28px}
article section{border-top:1px solid var(--line);padding:22px 0 8px}
article h2{font:700 28px/1.15 var(--fc);margin:0 0 10px}
article p,article li{color:var(--t2);max-width:72ch}
article b,article strong{color:var(--text)}
article code{font:14px ui-monospace,Consolas,monospace;background:var(--s800);padding:1px 6px;border-radius:5px;overflow-wrap:anywhere}
article h3{font:600 18px Barlow;margin:18px 0 6px}
article table{border-collapse:collapse;margin:10px 0;font-size:15px}
article td,article th{border-bottom:1px solid var(--line);padding:6px 10px;text-align:left}
.none{color:var(--muted)}
.ver{color:var(--muted);font-size:14px;margin-top:40px}
mark{background:rgba(224,169,59,.3);color:inherit;border-radius:3px}
@media (max-width:860px){.layout{grid-template-columns:minmax(0,1fr)}aside{position:static;max-height:none}.toc ol{max-height:220px;overflow:auto;border:1px solid var(--line);border-radius:10px;padding:6px}}
@media (prefers-reduced-motion:no-preference){html{scroll-behavior:smooth}}
</style>
</head>
<body>
<header><div class="bar">
  <a class="brand" href="./"><img src="brand/logo-mark.svg" alt="">Scrapwarden</a>
  <span class="sp"></span>
  <nav><a href="./" data-u="home">Website</a><a href="https://github.com/jvlsile/scrapwarden/releases" data-u="download">Download</a></nav>
  <div class="lang" role="group" aria-label="Language">${LANGS.map(l => `<button type="button" data-lang="${l}" aria-pressed="${l === 'en'}">${l.toUpperCase()}</button>`).join('')}</div>
</div></header>
<div class="layout">
  <aside>
    <input class="search" id="q" type="search" autocomplete="off">
    <nav class="toc" aria-labelledby="tocT"><h2 id="tocT" data-u="contents">Contents</h2><ol id="toc"></ol></nav>
  </aside>
  <main>
    <h1 data-u="title">Scrapwarden wiki</h1>
    <p class="lead" data-u="lead"></p>
    <article id="art"></article>
    <p class="none" id="none" hidden data-u="none"></p>
    <p class="ver" id="ver"></p>
  </main>
</div>
<script>
{
const W = ${json};
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let lang = 'en';
try { lang = localStorage.getItem('scrapwarden-site-lang') || ''; } catch {}
if (!W.data[lang]) lang = (navigator.language || 'en').slice(0, 2);
if (!W.data[lang]) lang = 'en';
const plain = (h) => h.replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/g, ' ');
function render() {
  const ui = W.ui[lang], q = $('#q').value.trim().toLowerCase();
  document.documentElement.lang = lang;
  document.title = ui.title;
  document.querySelectorAll('[data-u]').forEach(e => { e.textContent = ui[e.dataset.u]; });
  $('#q').placeholder = ui.search;
  document.querySelectorAll('[data-lang]').forEach(b => b.setAttribute('aria-pressed', b.dataset.lang === lang ? 'true' : 'false'));
  const secs = W.data[lang].filter(s => !q || (s.title + ' ' + plain(s.html)).toLowerCase().includes(q));
  $('#toc').innerHTML = secs.map(s => '<li><a href="#' + esc(s.id) + '">' + esc(s.title) + '</a></li>').join('');
  $('#art').innerHTML = secs.map(s => '<section id="' + esc(s.id) + '"><h2>' + esc(s.title) + '</h2>' + s.html + '</section>').join('');
  $('#none').hidden = secs.length > 0;
  $('#ver').textContent = 'Scrapwarden ' + W.version;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-lang]'); if (!b) return;
  lang = b.dataset.lang; try { localStorage.setItem('scrapwarden-site-lang', lang); } catch {}
  render();
});
$('#q').addEventListener('input', render);
render();
if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
}
</script>
</body>
</html>
`;
fs.writeFileSync(path.join(ROOT, 'docs', 'wiki.html'), html);
console.log(`docs/wiki.html: ${LANGS.map(l => `${l} ${data[l].length}`).join(', ')} secciones`);
