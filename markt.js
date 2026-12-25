/* Runde 383 (Nutzer: Wochenmärkte modular an den echten Marktplätzen, per Option an/aus; Weihnachtsmarkt-Variante, die nachts schön
   aussieht, per Option an den echten Weihnachtsmärkten; Stände gehen spektakulär kaputt, wenn man mit dem Auto dagegen fährt, einige explodieren;
   volle Kisten per Shader mit einfachen Polygonen; Nacht kommt per Shader wie gehabt).
   - Daten: in Deutschland fertige Dateien (daten/maerkte), sonst OSM über Overpass, je Zelle (~4 km), eine Woche gespeichert: amenity=marketplace (mit opening_hours),
     Weihnachtsmärkte (christmas:feature, Name „Weihnachtsmarkt/Christkindl/Adventsmarkt“). Gibt es in der Zelle keinen eingetragenen
     Weihnachtsmarkt, steht er auf dem größten Marktplatz.
   - Aufstellung: Doppelreihen an Gassen, gedreht nach der längsten Kante des Platzes (oder 0/45/90/135°), nur auf freiem, ebenem Boden
     (nicht im Haus, nicht im Wasser, im Umriss des Platzes); die Drehung mit den meisten Ständen gewinnt.
   - Bausteine wie im Blender-Entwurf (werkzeuge/blender/hx_markt.py): Holzstand (Markise: Rand rund/zacken/glatt/wellen/doppelt,
     Form schräg/gewölbt/flach), Verkaufswagen, Weihnachtsbude mit Schnee, Lichterketten, Stern, Tannenbaum. Ein Markt = ein Mesh
     (+ eins für Lichter): wenige Draw Calls. Kisten: Kasten + flacher Haufen, die Früchte malt der Shader (Kreise je Zelle mit Glanz).
   - Nacht: wie überall über HXTR.night - die Lichter (Laternen, Ketten, Sterne) leuchten im Dunkeln auf, am Tag sind sie matt.
   - Zerstörung: Auto über 2,5 m/s gegen einen Stand -> Stand weg (Shader-Flag je Stand), Bretter, Kisten, Obst und Markisenteile fliegen
     (Instanzen mit Schwerkraft und Aufprall); Gasstände (Imbiss, Hähnchen, Kaffee, jeder 5. Stand) explodieren und reißen Nachbarn mit.
     TNT und Explosionen treffen die Stände auch (HXMARKT.blast). */
(() => {
'use strict';
const X = window.HXTR; if (!X) return;
const store = { get: (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } } };
const MK = window.HXMARKT = { on: store.get('hx.markt', true), tage: store.get('hx.marktTage', false), xmas: store.get('hx.weihnacht', (d => (d.getMonth() === 10 && d.getDate() >= 20) || d.getMonth() === 11)(new Date())) /* on by itself in Advent */, sites: [], built: new Map() };
const R = Math.random, rr = (a, b) => a + R() * (b - a), pick = a => a[(R() * a.length) | 0];
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
const col = h => { const c = new THREE.Color(self.HXPAL ? HXPAL.hex(h) : h); return [c.r, c.g, c.b]; };

// ------------------------------------------------------------------ data: OSM, per cell, cached a week
const CLAT = .04, CLON = .06, DATV = 6, cells = new Map(); let busy = false, offUntil = 0;
function cellKey(lat, lon) { return Math.floor(lat / CLAT) + ':' + Math.floor(lon / CLON); }
async function fetchCell(key) {
  const [a, b] = key.split(':').map(Number), s = a * CLAT, w = b * CLON, n = s + CLAT, e = w + CLON, ck = 'hx.mk.' + key;
  const c = store.get(ck, null); if (c && Date.now() - c.t < 7 * 864e5) return c.els;
  const q = '[out:json][timeout:25][bbox:' + [s, w, n, e].map(v => v.toFixed(5)).join(',') + '];(nwr["amenity"="marketplace"];nwr["christmas:feature"];nwr["name"~"Weihnachtsmarkt|Christkindl|Adventsmarkt|Wintermarkt",i];);out tags geom;';
  let data = null;
  for (const u of OVERPASS) { try { const ab = new AbortController(), to = setTimeout(() => ab.abort(), 45000); const r = await fetch(u, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: ab.signal }).finally(() => clearTimeout(to)); if (r.ok) { data = await r.json(); break; } } catch (x) { } }
  if (!data) return null;
  const els = [];
  for (const el of data.elements || []) { const t = el.tags || {}; if (t.highway || t.building && t.amenity !== 'marketplace') continue;
    const xm = !!(t['christmas:feature'] || /weihnacht|christkind|advent|winterm/i.test(t.name || '')); if (!xm && t.amenity !== 'marketplace') continue;
    let lat = el.lat, lon = el.lon, poly = null;
    if (el.geometry && el.geometry.length > 2) { poly = []; const st = Math.max(1, Math.ceil(el.geometry.length / 60)); for (let i = 0; i < el.geometry.length; i += st) poly.push(+el.geometry[i].lat.toFixed(6), +el.geometry[i].lon.toFixed(6)); }
    if (lat === undefined) { const bb = el.bounds || (el.center && { minlat: el.center.lat, maxlat: el.center.lat, minlon: el.center.lon, maxlon: el.center.lon }); if (bb) { lat = (bb.minlat + bb.maxlat) / 2; lon = (bb.minlon + bb.maxlon) / 2; }
      else if (poly) { lat = 0; lon = 0; for (let i = 0; i < poly.length; i += 2) { lat += poly[i]; lon += poly[i + 1]; } lat /= poly.length / 2; lon /= poly.length / 2; } }
    if (lat === undefined) continue;
    els.push({ id: el.type[0] + el.id, xm, lat, lon, poly: el.type === 'way' ? poly : null, oh: t.opening_hours || '', xoh: t['christmas:opening_hours'] || '', name: t.name || '' }); }
  store.set(ck, { t: Date.now(), els }); return els; }
/* opening_hours, the common forms: "Tu,Fr 08:00-13:00", "Mo-Sa 07:00-14:00; PH off", "Apr-Oct: Sa 07:30-13:00" (months ignored) */
const DAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
function openNow(oh, d) { if (!oh || oh === '24/7') return true; let known = false;
  for (let rule of oh.split(/[;,](?=\s*(?:[A-Z][a-z][-,\s]|[A-Z][a-z]{2}-[A-Z][a-z]{2}:))/)) { rule = rule.replace(/^\s*[A-Z][a-z]{2}\s*-\s*[A-Z][a-z]{2}\s*:\s*/, '').trim(); if (/off$/.test(rule)) continue;
    const m = rule.match(/^((?:[A-Z][a-z](?:-[A-Z][a-z])?\s*,?\s*)+)\s+(.*)$/); if (!m) continue; known = true;
    const on = new Set(); for (const part of m[1].split(',')) { const [a, b] = part.trim().split('-'); const i0 = DAYS.indexOf(a); if (i0 < 0) continue; const i1 = b ? DAYS.indexOf(b) : i0; for (let i = i0; ; i = (i + 1) % 7) { on.add(i); if (i === i1) break; } }
    if (!on.has(d.getDay())) continue; const mins = d.getHours() * 60 + d.getMinutes();
    for (const tr of m[2].split(',')) { const t = tr.match(/(\d\d):(\d\d)\s*-\s*(\d\d):(\d\d)/); if (t && mins >= +t[1] * 60 + +t[2] - 60 && mins <= +t[3] * 60 + +t[4]) return true; } }
  return !known; }
function advent(d) { const m = d.getMonth(), day = d.getDate(); return (m === 10 && day >= 20) || (m === 11 && day <= 30); }
function sitesFor(els) { const out = [], d = new Date(), km = (a, b) => Math.hypot(a.lat - b.lat, (a.lon - b.lon) * .62) * 111;
  const size = e => { if (!e.poly) return 0; let ar = 0; const P = e.poly; for (let i = 0, j = P.length - 2; i < P.length; j = i, i += 2) ar += (P[j + 1] * P[i] - P[i + 1] * P[j]); return Math.abs(ar) / 2 * 111e3 * 68e3; };
  for (const e of els) { if (e.sq) continue; /* squares only carry christmas markets (below) */ if (e.xm && !MK.xmas) continue; if (!e.xm && !MK.on) continue; if (MK.tage) { if (e.xm ? !advent(d) : !openNow(e.oh, d)) continue; } out.push(Object.assign({ kind: e.xm ? 'x' : 'w' }, e)); }
  /* Runde 383c: christmas markets come ready from the data (real ones from OSM and Wikidata, one stand-in per town without: werkzeuge/maerkte_bauen.py) */
  return out; }

// ------------------------------------------------------------------ geometry builder (one market = arrays, then one mesh)
function Geo() { this.L = []; this.p = []; this.n = []; this.c = []; this.s = []; this.f = []; this.gp = []; this.gc = []; this.gs = []; }
Geo.prototype.tri = function (a, b, c, k, F, glow) { const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
  if (glow) { for (const v of [a, b, c]) { this.gp.push(v[0], v[1], v[2]); this.gc.push(k[0], k[1], k[2]); this.gs.push(this.si); } return; }
  for (const v of [a, b, c]) { this.p.push(v[0], v[1], v[2]); this.n.push(nx, ny, nz); this.c.push(k[0], k[1], k[2]); this.s.push(this.si); if (F) this.f.push(F[0], F[1], F[2], F[3]); else this.f.push(0, 0, 0, 0); } };
/* a local frame per piece: origin (x, y, z), angle a; local u = right, v = back (customer side is -v), h = up */
function Frame(G, x, y, z, a) { this.G = G; this.x = x; this.y = y; this.z = z; this.ca = Math.cos(a); this.sa = Math.sin(a); }
Frame.prototype.w = function (u, v, h) { return [this.x + u * this.ca + v * this.sa, this.y + h, this.z - u * this.sa + v * this.ca]; };
Frame.prototype.quad = function (A, B, C, D, k, F, glow) { const a = this.w(...A), b = this.w(...B), c = this.w(...C), d = this.w(...D); this.G.tri(a, b, c, k, F, glow); this.G.tri(a, c, d, k, F, glow); };
Frame.prototype.box = function (u0, u1, v0, v1, h0, h1, k, F, glow) { const q = (A, B, C, D) => this.quad(A, B, C, D, k, F, glow);
  q([u0, v0, h1], [u1, v0, h1], [u1, v1, h1], [u0, v1, h1]); q([u0, v0, h0], [u0, v0, h1], [u0, v1, h1], [u0, v1, h0]); q([u1, v1, h0], [u1, v1, h1], [u1, v0, h1], [u1, v0, h0]);
  q([u0, v0, h0], [u1, v0, h0], [u1, v0, h1], [u0, v0, h1]); q([u1, v1, h0], [u0, v1, h0], [u0, v1, h1], [u1, v1, h1]); };
Frame.prototype.poly = function (P, k, glow) { const W = P.map(p => this.w(...p)); for (let i = 1; i < W.length - 1; i++) this.G.tri(W[0], W[i], W[i + 1], k, null, glow); };
const BOX = (f, cu, cv, h0, w, d, h, k, F, glow) => f.box(cu - w / 2, cu + w / 2, cv - d / 2, cv + d / 2, h0, h0 + h, k, F, glow);

const FRUIT = { tomate: '#e0362c', apfel: '#8fd14f', apfelrot: '#c92a2a', orange: '#f39a1e', kartoffel: '#d9b36a', zitrone: '#f6d63a', salat: '#3f9a3a', kohl: '#7ac25a', moehre: '#f07a1e', traube: '#6a2a7a', brot: '#c88a48', kaese: '#f2c84a', blume: '#e04f9a', fisch: '#aab8c4', wurst: '#a6522a', haehnchen: '#c27a32', pflaume: '#5a2a6a', birne: '#c9d45a' };
const SIZE = { salat: 3.2, kohl: 3, brot: 4.2, kaese: 2.6, haehnchen: 3.4, fisch: 5, wurst: 6, blume: 8, kartoffel: 8, traube: 9 };
const WAREN = { gemischt: ['tomate', 'apfel', 'kartoffel', 'moehre', 'salat', 'orange', 'kohl', 'zitrone'], obst: ['apfel', 'apfelrot', 'orange', 'zitrone', 'traube', 'birne', 'pflaume'],
  gemuese: ['tomate', 'kartoffel', 'moehre', 'salat', 'kohl'], brot: ['brot'], kaese: ['kaese'], blumen: ['blume'] };
function crate(f, u, v, h, sorte, rot) { const g = new Frame(f.G, ...f.w(u, v, h), Math.atan2(f.sa, f.ca) + (rot || 0)); const wood = col('#b07a40'), dk = col('#8a5a2a');
  g.box(-.27, .27, -.19, .19, 0, .17, wood); g.box(-.275, .275, -.195, .195, .07, .1, dk);
  const c = col(FRUIT[sorte]), F = [c[0], c[1], c[2], SIZE[sorte] || 7];   /* the heap: a flat frustum, its faces painted by the fruit shader */
  g.quad([-.25, -.17, .17], [.25, -.17, .17], [.2, -.12, .27], [-.2, -.12, .27], c, F); g.quad([.25, .17, .17], [-.25, .17, .17], [-.2, .12, .27], [.2, .12, .27], c, F);
  g.quad([-.25, .17, .17], [-.25, -.17, .17], [-.2, -.12, .27], [-.2, .12, .27], c, F); g.quad([.25, -.17, .17], [.25, .17, .17], [.2, .12, .27], [.2, -.12, .27], c, F);
  g.quad([-.2, -.12, .27], [.2, -.12, .27], [.2, .12, .27], [-.2, .12, .27], c, F); }
const MARKISE = [['#d8382e', '#f6efe0'], ['#2f6fc8', '#f6efe0'], ['#3f9a4a', '#f6efe0'], ['#f0a020', '#f6efe0'], ['#d8382e', '#f6d63a'], ['#8a4fd0', '#f6efe0'], ['#e86a9a', '#f6efe0'], ['#2f8a8a', '#f6d63a']];
const HOLZ = [['#7a4a22', '#a8703a', '#8a5a2a'], ['#5a3a22', '#8a5a34', '#6a4426'], ['#8a6a42', '#c49a62', '#a07a48'], ['#3f5a3a', '#5f8a55', '#4a6a42'], ['#2f4a6a', '#4f7aa0', '#3a5a7a']];
function awning(f, w, d, h, c1, c2, stil, form, streifen) {
  const y0 = -d / 2 - .45, y1 = d / 2, Hh = form === 'flach' ? .2 : .55, K = form === 'gewoelbt' ? 3 : 1, A = col(c1), B = col(c2);
  const prof = t => [y0 + (y1 - y0) * t, h + Hh * (form === 'gewoelbt' ? 1 - (1 - t) * (1 - t) : t)];
  let n = Math.max(4, Math.round(w / (streifen === 'schmal' ? .3 : .45))); n += n % 2;
  for (let i = 0; i < n; i++) { const k = streifen === 'uni' ? B : i % 2 ? B : A, u0 = -w / 2 - .12 + (w + .24) * i / n, u1 = -w / 2 - .12 + (w + .24) * (i + 1) / n;
    for (let s = 0; s < K; s++) { const [ya, za] = prof(s / K), [yb, zb] = prof((s + 1) / K); f.quad([u0, ya, za], [u1, ya, za], [u1, yb, zb], [u0, yb, zb], k); }
    const [yv, zv] = prof(0), kv = streifen === 'uni' ? A : k, cx = (u0 + u1) / 2, r = (u1 - u0) / 2; let P;
    if (stil === 'rund') { P = [[u0, yv, zv], [u1, yv, zv]]; for (let t = 0; t <= 5; t++) P.push([cx + Math.cos(Math.PI * t / 5) * r, yv, zv - .12 - Math.sin(Math.PI * t / 5) * r * .9]); }
    else if (stil === 'zacken') P = [[u0, yv, zv], [u1, yv, zv], [u1, yv, zv - .1], [cx, yv, zv - .36], [u0, yv, zv - .1]];
    else if (stil === 'wellen') { const a0 = Math.PI * (i % 2) / 2; P = [[u0, yv, zv], [u1, yv, zv]]; for (let t = 0; t <= 5; t++) P.push([u1 - (u1 - u0) * t / 5, yv, zv - .12 - .12 * Math.sin(a0 + Math.PI / 2 * (1 - t / 5))]); }
    else if (stil === 'doppelt') { P = [[u0, yv, zv], [u1, yv, zv], [u1, yv, zv - .1]]; for (const half of [1, 0]) { const c = u0 + (u1 - u0) * (half + .5) / 2, q = (u1 - u0) / 4; for (let t = 0; t <= 4; t++) P.push([c + Math.cos(Math.PI * t / 4) * q, yv, zv - .1 - Math.sin(Math.PI * t / 4) * q * .9]); } P.push([u0, yv, zv - .1]); }
    else P = [[u0, yv, zv], [u1, yv, zv], [u1, yv, zv - .26], [u0, yv, zv - .26]];
    f.poly(P, kv); }
  for (const sx of [-w / 2 - .12, w / 2 + .12]) { const P = []; for (let s = 0; s <= K; s++) { const [y, z] = prof(s / K); P.push([sx, y, z]); } P.push([sx, y1, h + Hh - .25], [sx, y0 + .3, h - .2]); f.poly(P, A); } }
/* a light like the car lights (traffic.js, app.js Runde 70): a halo point (additive, size in m) and a warm pool on the ground, both only at night */
function light(f, u, v, h, c, halo, pool) { const p = f.w(u, v, h); f.G.L.push([p[0], p[1], p[2], col(c), halo, pool, f.G.si]); }
function lantern(f, u, h, side, glow) { f.box(u, u + side * .32, -.79, -.71, h - .02, h + .02, col('#3a2a1e')); BOX(f, u + side * .3, -.75, h - .32, .15, .15, .22, col('#ffd27a'), null, true); light(f, u + side * .3, -.75, h - .21, '#ffd27a', 1.3, 3.2); BOX(f, u + side * .3, -.75, h - .1, .2, .2, .05, col('#2c2a28')); }
function stall(f, rnd, kind) { /* wooden stall, 3 m wide: posts, plank counter, two rows of crates, crates on the ground, awning or board roof, sign, lanterns */
  const w = 3, H = 2.35, [pf, br, dk] = pick(HOLZ).map(col), [c1, c2] = pick(MARKISE), ware = kind || pick(['gemischt', 'gemischt', 'obst', 'gemuese', 'brot', 'kaese', 'blumen']), S = WAREN[ware];
  for (const sx of [-w / 2, w / 2]) { BOX(f, sx, -.75, 0, .12, .12, H + .2, pf); BOX(f, sx, .6, 0, .12, .12, H + .7, pf); }
  BOX(f, 0, -.1, 0, w, 1.1, .78, br); for (let i = 1; i < 7; i++) BOX(f, -w / 2 + i * w / 7, -.66, .02, .03, .02, .72, pf);
  BOX(f, 0, -.1, .78, w + .1, 1.2, .06, dk); BOX(f, 0, .2, .84, w, .5, .25, dk);
  for (let i = 0; i < 5; i++) { const u = -w / 2 + .32 + i * (w - .64) / 4; crate(f, u, -.45, .84, pick(S), rr(-.06, .06)); crate(f, u, .2, 1.09, pick(S), rr(-.06, .06)); }
  const gx = (R() < .5 ? -1 : 1) * (w / 2 - .25); crate(f, gx, -1.15, 0, pick(S), rr(-.4, .4)); crate(f, gx, -1.13, .18, pick(S), rr(-.3, .3)); crate(f, gx - Math.sign(gx) * .65, -1.2, 0, pick(S), rr(-.4, .4));
  if (R() < .8) { const form = pick(['schraeg', 'schraeg', 'gewoelbt', 'flach']); awning(f, w, 1.5, H, c1, c2, pick(['rund', 'rund', 'zacken', 'glatt', 'wellen', 'doppelt']), form, pick(['breit', 'breit', 'schmal', 'uni'])); }
  else { const k = dk; f.quad([-w / 2 - .25, -1.05, H + .1], [w / 2 + .25, -1.05, H + .1], [w / 2 + .25, -.1, H + .85], [-w / 2 - .25, -.1, H + .85], k); f.quad([w / 2 + .25, .85, H + .1], [-w / 2 - .25, .85, H + .1], [-w / 2 - .25, -.1, H + .85], [w / 2 + .25, -.1, H + .85], k); BOX(f, 0, -1.06, H - .02, w + .5, .05, .2, col(c1)); }
  BOX(f, 0, .7, H + .62, w * .62, .06, .55, col('#5a3a1e')); BOX(f, 0, .66, H + .67, w * .58, .04, .45, col('#f6efe0'), null, true); BOX(f, 0, .63, H + .84, w * .4, .02, .1, col(c1), null, true); light(f, 0, .55, H + .9, '#fff2c0', .9, 0); /* the sign is lit at night */ /* sign: board, a line of "text" */
  if (R() < .75) { lantern(f, -w / 2, H + .05, -1); lantern(f, w / 2, H + .05, 1); }
  return { w: 3.3, d: 2.9, boom: R() < .15 }; }
const WAGEN = { fisch: ['#f2f4f6', '#2f6fc8', 'fisch'], imbiss: ['#d8382e', '#f6d63a', 'wurst'], haehnchen: ['#f0a020', '#8a3a1e', 'haehnchen'], kaese: ['#f6e08a', '#8a5a2a', 'kaese'], kaffee: ['#5a3a28', '#e9dfc8', null], obst: ['#5f8a55', '#f6efe0', 'apfel'] };
function wagon(f, art) { const [kc, zc, sorte] = WAGEN[art], K = col(kc), Z = col(zc), L = art === 'kaffee' ? 3.2 : 5.4, H = 2.6, [c1, c2] = pick(MARKISE);
  for (const sx of L > 4 ? [-L / 2 + .9, L / 2 - .9] : [0]) for (const sv of [-1.05, 1.05]) BOX(f, sx, sv, 0, .7, .22, .72, col('#26282c'));
  BOX(f, 0, 0, .5, L, 2.2, .1, col('#3a3c40')); BOX(f, 0, 0, .6, L, 2.2, .7, K); BOX(f, 0, 0, 1.22, L + .02, 2.22, .08, Z);
  BOX(f, 0, .5, 1.3, L, 1.2, H - 1.3, K); BOX(f, 0, 0, H, L, 2.2, .35, K); BOX(f, 0, 0, H + .33, L + .02, 2.22, .06, Z);
  for (const sx of [-L / 2 + .05, L / 2 - .05]) BOX(f, sx, 0, 1.3, .1, 2.2, H - 1.3, K);
  BOX(f, 0, -.05, 1.3, L - .2, .05, H - 1.35, col('#3a3028')); BOX(f, 0, -1.25, 1.25, L - .1, .6, .07, col('#a8703a'));
  const g = new Frame(f.G, ...f.w(0, -1.4, 0), Math.atan2(f.sa, f.ca)); awning(g, L, .6, H - .35, c1, c2, pick(['rund', 'zacken', 'glatt', 'wellen', 'doppelt']), pick(['schraeg', 'gewoelbt']), pick(['breit', 'schmal']));
  BOX(f, 0, .6, H + .45, L * .62, .08, .55, Z); BOX(f, 0, .56, H + .5, L * .58, .05, .45, col('#f6efe0'), null, true); BOX(f, 0, .53, H + .68, L * .4, .02, .1, Z, null, true); light(f, 0, .45, H + .72, '#fff2c0', 1.1, 0);
  lantern(f, -L / 2 + .05, H + .05, -1); lantern(f, L / 2 - .05, H + .05, 1);
  if (sorte) for (let i = 0; i < Math.floor((L - .6) / .6); i++) crate(f, -L / 2 + .6 + i * .6, -1.25, 1.3, sorte, rr(-.05, .05));
  if (art === 'imbiss') { BOX(f, -1.2, .1, 1.3, 1.4, .6, .5, col('#5d636b')); BOX(f, -2.1, .6, H + .35, .2, .2, 1, col('#9aa1a8')); }
  if (art === 'kaffee') { BOX(f, -.6, -.6, 1.32, .6, .45, .65, col('#9aa1a8')); BOX(f, -.6, -.6, 1.97, .25, .25, .2, col('#d8382e')); }
  if (art === 'imbiss' || art === 'kaffee' || art === 'haehnchen') for (const u of [-1, 1]) { BOX(f, u, -3, 0, .08, .08, 1.05, col('#5d636b')); BOX(f, u, -3, 1.05, .7, .7, .05, col('#a8703a')); }
  return { w: L + .4, d: 3.2, boom: art === 'imbiss' || art === 'haehnchen' || art === 'kaffee' }; }
/* christmas: a wooden hut (Bude) with a snowy gable roof, a fir garland, a lit inside, chains of lights along the eaves, a star */
const BUDE = ['#7a4a22', '#5a3a22', '#8a2a22', '#2f5a3a', '#8a6a42'], LICHT = ['#ffd27a', '#ff7a5a', '#fff2c0', '#7ad0ff', '#ffb04a'];
function bude(f, glueh) { const w = 3, H = 2.3, wood = col(pick(BUDE)), dk = col('#3a2416'), snow = col('#f2f6fa'), roof = col(pick(['#a8342a', '#8a2a22', '#2f6a3a', '#6a4a2a', '#3a4a6a', '#b0583a']));
  BOX(f, 0, .35, 0, w, 1.5, H, wood); BOX(f, 0, -.42, 0, w, .1, .95, wood); BOX(f, 0, -.55, .95, w + .1, .4, .07, dk);   /* walls, counter */
  for (const sx of [-w / 2 + .06, w / 2 - .06]) BOX(f, sx, -.45, .95, .12, .12, H - .95, wood);
  BOX(f, 0, -.43, 1.02, w - .25, .02, H - 1.1, col('#ffcf7a'), null, true); BOX(f, 0, -.445, 1.02, w - .25, .01, .12, col('#ff9a4a'), null, true); light(f, 0, -.9, 1.5, '#ffcf7a', 0, 3.4); light(f, 0, -.6, H - .35, '#ffd27a', 1.3, 0); /* lit inside (night): in front of the body's front face at -.40 (Runde 383c: it sat behind it and stayed dark) */
  for (let i = 0; i < 3; i++) BOX(f, -w / 2 + .6 + i * .9, -.47, 1.02 + rr(.25, .55), .35, .02, .22, col(pick(['#8a5a2a', '#c88a48', '#6a3a22'])));   /* goods on shelves, dark against the light */
  f.quad([-w / 2 - .3, -.85, H], [w / 2 + .3, -.85, H], [w / 2 + .3, .35, H + .95], [-w / 2 - .3, .35, H + .95], roof); f.quad([w / 2 + .3, 1.55, H], [-w / 2 - .3, 1.55, H], [-w / 2 - .3, .35, H + .95], [w / 2 + .3, .35, H + .95], roof);
  const sn = R() < .3 ? 0 : .3 + R() * .5; /* Runde 383b: snow only on part of the roof (from the ridge down), some roofs without; the roof colour shows */
  if (sn) for (const sd of [-1, 1]) { const e = sd < 0 ? -.85 : 1.55, vr = .35, ve = vr + (e - vr) * sn, he = H + .95 - .95 * sn;
    f.quad([-w / 2 - .3, ve, he + .06], [w / 2 + .3, ve, he + .06], [w / 2 + .3, vr, H + 1.02], [-w / 2 - .3, vr, H + 1.02], snow);
    for (let k = 0; k < 6; k++) { const u = -w / 2 + R() * w, l = .2 + R() * .35; BOX(f, u, ve + (sd < 0 ? -.04 : .04), he - .02, l, .06, .08, snow); } }   /* ragged lower edge */
  f.poly([[-w / 2, -.85, H], [-w / 2, 1.55, H], [-w / 2, .35, H + .95]], wood); f.poly([[w / 2, 1.55, H], [w / 2, -.85, H], [w / 2, .35, H + .95]], wood);
  for (let i = 0; i < 9; i++) BOX(f, -w / 2 + .15 + i * (w - .3) / 8, -.82, H - .22 - (i % 2) * .05, .24, .16, .2, col(i % 3 ? '#2f6a34' : '#3f7a3a'));     /* fir garland */
  const lc = pick(LICHT); for (let i = 0; i < 13; i++) BOX(f, -w / 2 - .25 + i * (w + .5) / 12, -.9, H - .08 - Math.sin(i / 12 * Math.PI) * .12, .07, .07, .07, col(R() < .3 ? pick(LICHT) : lc), null, true); light(f, 0, -.9, H - .1, lc, 0, 4.2); for (const u of [-w / 2, 0, w / 2]) light(f, u, -.9, H - .15, lc, .7, 0);
  for (let i = 0; i < 9; i++) { const u = -w / 2 - .2 + i * (w + .4) / 8; BOX(f, u, .35, H + 1.06, .09, .09, .09, col(lc), null, true); if (i % 4 === 0) light(f, u, .35, H + 1.12, lc, .5, 0); } /* a second chain along the ridge (seen from above) */ /* chain of lights: one pool, three halos */
  BOX(f, 0, -.86, H + .25, w * .55, .06, .4, dk); BOX(f, 0, -.9, H + .29, w * .5, .03, .32, col(glueh ? '#d8382e' : '#f6efe0'), null, true); BOX(f, 0, -.92, H + .4, w * .34, .02, .08, col(glueh ? '#f6d63a' : '#8a2a22'), null, true); light(f, 0, -1, H + .45, glueh ? '#ff7a5a' : '#fff2c0', 1, 0); /* sign, lit */
  if (R() < .5) { const sc = pick(['#fff2c0', '#ff6a4a', '#ffd27a']); BOX(f, 0, -.75, H - .7, .28, .28, .28, col(sc), null, true); light(f, 0, -.75, H - .56, sc, 1.6, 0); }   /* star (Herrnhuter) */
  for (let i = 0; i < 4; i++) BOX(f, -w / 2 + .4 + i * .7, -.55, 1.02, .14, .14, .16, col(glueh ? '#c8302a' : pick(['#e0b040', '#c88a48', '#d8382e', '#3f9a4a'])));     /* goods / mugs */
  if (glueh) for (const u of [-1, 1]) { BOX(f, u, -2.6, 0, .08, .08, 1.05, col('#5d636b')); BOX(f, u, -2.6, 1.05, .7, .7, .05, wood); }
  return { w: 3.6, d: 2.6 + (glueh ? 1.6 : 0), boom: glueh && R() < .5 }; }
function tree(f, h) { const g = col('#2a6a34'), g2 = col('#3a7a3a'); BOX(f, 0, 0, 0, .4, .4, 1.2, col('#5a3a22'));
  for (let k = 0; k < 6; k++) { const r = (1 - k / 6) * h * .32 + .3, z = 1 + k * h * .14; f.box(-r, r, -r, r, z, z + h * .16, k % 2 ? g : g2); for (let j = 0; j < 8; j++) { const a = j / 8 * 6.283 + k, lc = pick(LICHT); BOX(f, Math.cos(a) * r, Math.sin(a) * r, z + .05, .26, .26, .26, col(lc), null, true); light(f, Math.cos(a) * r, Math.sin(a) * r, z + .18, lc, .75, 0); } }
  BOX(f, 0, 0, 1 + h * .86, .5, .12, .5, col('#ffe27a'), null, true); light(f, 0, 0, 1 + h * .9, '#ffe27a', 2.4, 0); light(f, 0, 0, 3, '#ffd27a', 0, 6); }

// ------------------------------------------------------------------ materials: fruit shader, per-stall "gone" flag, night glow
const U = { uDead: { value: new Array(240).fill(0) }, uNight: { value: 0 } };
const matBody = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
matBody.onBeforeCompile = sh => { sh.uniforms.uDead = U.uDead;
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aS;\nattribute vec4 aF;\nuniform float uDead[240];\nvarying vec4 vF;\nvarying vec3 vWp;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvF = aF; vWp = position;\nif (uDead[int(aS + .5)] > .5) transformed = vec3(0.0, -9999.0, 0.0);');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec4 vF;\nvarying vec3 vWp;')
    .replace('#include <color_fragment>', `#include <color_fragment>
  if (vF.w > 0.0) { /* fruit: round fruits in a grid, each a little different, a highlight, dark gaps between */
    vec2 q = vWp.xz * vF.w + vec2(vWp.y * vF.w * .7, 0.0); vec2 id = floor(q), c = fract(q) - .5; float hh = fract(sin(dot(id, vec2(12.9898, 78.233))) * 43758.5);
    c += (vec2(hh, fract(hh * 7.3)) - .5) * .12; float d = length(c); vec3 fc = vF.rgb * (.82 + .32 * hh);
    diffuseColor.rgb = d < .43 ? fc * (1.08 - d * .7) + (length(c + vec2(.14, .14)) < .1 ? vec3(.22) : vec3(0.0)) : fc * .38; }`); };
const matGlow = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
matGlow.onBeforeCompile = sh => { sh.uniforms.uDead = U.uDead; sh.uniforms.uNight = U.uNight;
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aS;\nuniform float uDead[240];').replace('#include <begin_vertex>', '#include <begin_vertex>\nif (uDead[int(aS + .5)] > .5) transformed = vec3(0.0, -9999.0, 0.0);');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uNight;').replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb = pow(diffuseColor.rgb, mix(vec3(1.0), vec3(1.0, 1.6, 3.0), uNight)) * mix(.62, 1.12, uNight); /* saturated at night: the blue night grading of the post pass would turn pale warm light white (like the windows) */'); };

// ------------------------------------------------------------------ layout on the real square
let SBOX = null; /* Runde 668: the square's surroundings - only roads and trees there are sorted in (half a second for the whole city on a phone) */
const inBox = (ax, az, bx, bz, m) => !SBOX || Math.max(ax, bx) > SBOX[0] - m && Math.min(ax, bx) < SBOX[1] + m && Math.max(az, bz) > SBOX[2] - m && Math.min(az, bz) < SBOX[3] + m;
let TREEG = null, TREEV = -1;   /* trees near the markets in a 4 m grid, rebuilt when tiles change */
function treeNear(x, z, r) { const T = window.HX_TREES; if (!T) return false; if (!TREEG || TREEV !== T.size) { TREEG = new Map(); TREEV = T.size;
    for (const [k, a] of T) { if (!X.tiles.has(k)) continue; for (let i = 0; i < a.length; i += 2) { if (!inBox(a[i], a[i + 1], a[i], a[i + 1], 12)) continue; const g = Math.floor(a[i] / 4) + ':' + Math.floor(a[i + 1] / 4); let l = TREEG.get(g); if (!l) TREEG.set(g, l = []); l.push(a[i], a[i + 1]); } } }
  for (let gx = Math.floor((x - r) / 4); gx <= Math.floor((x + r) / 4); gx++) for (let gz = Math.floor((z - r) / 4); gz <= Math.floor((z + r) / 4); gz++) { const l = TREEG.get(gx + ':' + gz); if (l) for (let i = 0; i < l.length; i += 2) if (Math.hypot(l[i] - x, l[i + 1] - z) < r) return true; }
  return false; }
/* roads for cars and trams (the car graph's lines): no stall on a carriageway, e.g. a square that is a roundabout */
let ROADG = null, ROADV = -1;
function roadNear(x, z) { if (!ROADG || ROADV !== X.tiles.size) { ROADG = new Map(); ROADV = X.tiles.size;
    for (const t of X.tiles.values()) for (const r of t.roads || []) { if (r.k !== 'm' && r.k !== 'r') continue; const p = r.p, hw = (r.w || 6) / 2 + 1.2;
      for (let i = 0; i + 3 < p.length; i += 2) { if (!inBox(p[i], p[i + 1], p[i + 2], p[i + 3], 24)) continue; const L = Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]), n = Math.max(1, Math.ceil(L / 2));
        for (let k = 0; k <= n; k++) { const sx = p[i] + (p[i + 2] - p[i]) * k / n, sz = p[i + 1] + (p[i + 3] - p[i + 1]) * k / n, g = Math.floor(sx / 4) + ':' + Math.floor(sz / 4); let l = ROADG.get(g); if (!l) ROADG.set(g, l = []); l.push(sx, sz, hw); } } } }
  for (let gx = Math.floor(x / 4) - 2; gx <= Math.floor(x / 4) + 2; gx++) for (let gz = Math.floor(z / 4) - 2; gz <= Math.floor(z / 4) + 2; gz++) { const l = ROADG.get(gx + ':' + gz); if (l) for (let i = 0; i < l.length; i += 3) if (Math.hypot(l[i] - x, l[i + 1] - z) < l[i + 2]) return true; }
  return false; }
function freeAt(x, z) { return !X.buildingAt(x, z) && !(X.waterAt && X.waterAt(x, z)) && !roadNear(x, z); }
function inSite(S, x, z) { return S.P ? X.inPoly(x, z, S.P) : Math.hypot(x - S.x, z - S.z) < S.r; }
/* Runde 383b (Nutzer: organischer, nach der Form des Platzes statt nur paralleler Reihen): a focus point on the square, around it
   - stalls along the outline of the square, facing inwards (they follow bends and corners),
   - islands inside: 2-4 stalls in a row or back to back, each island turned its own way (often like a nearby edge),
   - christmas: an arc of huts round the tree at the focus; everything a little turned and shifted, gaps stay as aisles. */
function layout(S) { TREEG = ROADG = null; { let a = S.x - (S.r || 0), b = S.x + (S.r || 0), c = S.z - (S.r || 0), d = S.z + (S.r || 0); if (S.P) for (let i = 0; i < S.P.length; i += 2) { a = Math.min(a, S.P[i]); b = Math.max(b, S.P[i]); c = Math.min(c, S.P[i + 1]); d = Math.max(d, S.P[i + 1]); } SBOX = [a, b, c, d]; } const out = [], RM = S.kind === 'x' ? 26 : 28, aisle = S.kind === 'x' ? 4.8 : 4.2;
  const fits = (x, z, a) => { const ca = Math.cos(a), sa = Math.sin(a); let hmin = 1e9, hmax = -1e9;
    for (const [du, dv] of [[-1.7, -1.6], [1.7, -1.6], [-1.7, 1.6], [1.7, 1.6], [0, 0], [0, -3]]) { const px = x + du * ca + dv * sa, pz = z - du * sa + dv * ca; if (!inSite(S, px, pz) || !freeAt(px, pz)) return false; if (du === 0 && dv === 0 && treeNear(px, pz, 2.8)) return false; const h = X.terrainH(px, pz); hmin = Math.min(hmin, h); hmax = Math.max(hmax, h); }
    return hmax - hmin < .9; };
  const front = (x, z, a, d) => [x - Math.sin(a) * d, z - Math.cos(a) * d];
  const clear = (L, x, z, a, g) => { const [fx, fz] = front(x, z, a, 2.6);
    const fx0 = -Math.sin(a), fz0 = -Math.cos(a);
    for (const o of L) { const d = Math.hypot(o.x - x, o.z - z); if (d < 3.1) return false;
      const b2b = fx0 * -Math.sin(o.a) + fz0 * -Math.cos(o.a) < -.8 && (o.x - x) * fx0 + (o.z - z) * fz0 < -2.5; /* back to back: the other stands behind me */
      if (d < (o.g === g ? 3.4 : 5.6) && !b2b) return false; const [ox, oz] = front(o.x, o.z, o.a, 2.6);
      if (Math.hypot(ox - x, oz - z) < 2.9 || Math.hypot(fx - o.x, fz - o.z) < 2.9) return false; } return true; };
  const face = (x, z, tx, tz) => Math.atan2(-(tx - x), -(tz - z));
  const J = () => (R() - .5) * .14;
  function grow(F) { const L = [], add = (x, z, a, g, u) => { if (Math.hypot(x - F[0], z - F[1]) > RM || !fits(x, z, a) || !clear(L, x, z, a, g)) return false; L.push({ x, z, a, g, row: g, side: 0, u }); return true; };
    if (S.kind === 'x') { const r0 = 9 + R() * 3, n = Math.floor(2 * Math.PI * r0 / 4.1), a0 = R() * 6.28; /* arc round the tree */
      for (let k = 0; k < n; k++) { const t = a0 + k / n * 6.283, x = F[0] + Math.sin(t) * r0, z = F[1] + Math.cos(t) * r0; add(x, z, face(x, z, F[0], F[1]) + J(), 'arc', k * 4.1); } }
    if (S.P) { const P = S.P; let ar = 0; for (let i = 0, j = P.length - 2; i < P.length; j = i, i += 2) ar += P[j] * P[i + 1] - P[i] * P[j + 1]; const sg = ar > 0 ? 1 : -1;
      for (let i = 0, j = P.length - 2; i < P.length; j = i, i += 2) { const dx = P[i] - P[j], dz = P[i + 1] - P[j + 1], l = Math.hypot(dx, dz); if (l < 4) continue;
        const ux = dx / l, uz = dz / l, nx = -uz * sg, nz = ux * sg, a = Math.atan2(-nx, -nz), off = 2.9 + R() * 1.2;   /* inward normal, stall front faces inwards */
        for (let t = 2 + R() * 1.5; t < l - 1.5; t += 3.45 + (R() < .08 ? 3.5 : 0)) { const w = off + (R() - .5) * .2; add(P[j] + ux * t + nx * w, P[j + 1] + uz * t + nz * w, a + J() * .3, 'e' + i, t); }
        /* lanes: one or two double rows (back to back) parallel to this edge, an aisle further in - they bend with the outline */
        for (let k = 1; k <= 2; k++) { const mid = off + 1.6 + k * (aisle + 3.2) + (k - 1) * 3.2 + 1.6;
          for (const sd of [-1, 1]) { const w = mid + sd * 1.6, aa = sd < 0 ? a + Math.PI : a;
            for (let t = 3.5; t < l - 3; t += 3.45) add(P[j] + ux * t + nx * w, P[j + 1] + uz * t + nz * w, aa + J() * .3, 'l' + i + '_' + k + sd, t); } } } }
    else { const r0 = Math.min(S.r * .7, 15), n = Math.floor(2 * Math.PI * r0 / 3.9); for (let k = 0; k < n; k++) { const t = k / n * 6.283, x = S.x + Math.sin(t) * r0, z = S.z + Math.cos(t) * r0; add(x, z, face(x, z, S.x, S.z) + J(), 'ring', k * 3.9); } }
    const dirs = [R() * 3.14]; if (S.P) for (let i = 0, j = S.P.length - 2; i < S.P.length; j = i, i += 2) dirs.push(Math.atan2(S.P[i] - S.P[j], S.P[i + 1] - S.P[j + 1]));
    for (let k = 0; k < 40 && L.length < 30; k++) { const cx = F[0] + (R() - .5) * RM * 1.6, cz = F[1] + (R() - .5) * RM * 1.6, b = pick(dirs) + (R() < .3 ? (R() - .5) * .9 : 0), n = 4 + (R() * 6 | 0), two = R() < .75, g = 'i' + k;
      const ub = Math.cos(b), vb = Math.sin(b); /* row direction (along b) */
      for (let m = 0; m < n; m++) for (const sd of two ? [1, -1] : [1]) { const t = (m - (n - 1) / 2) * 3.45, x = cx + Math.sin(b) * t + Math.cos(b) * sd * 1.75 * (two ? 1 : 0), z = cz + Math.cos(b) * t - Math.sin(b) * sd * 1.75 * (two ? 1 : 0);
        const a = Math.atan2(-Math.cos(b) * sd, Math.sin(b) * sd) + J(); /* back to back: each faces outwards */ add(x, z, two ? a : a + (R() < .5 ? Math.PI : 0), g + sd, t); } }
    return L; }
  /* the focus: the middle of the square or a few random free points on it; the one with the most stalls (plus a little luck) */
  const cand = [[S.x, S.z]]; for (let k = 0; k < 30 && cand.length < 5; k++) { const x = S.x + (R() - .5) * S.r * 1.6, z = S.z + (R() - .5) * S.r * 1.6; if (inSite(S, x, z) && freeAt(x, z)) cand.push([x, z]); }
  let best = [], bs = -1; for (const F of cand) { const L = grow(F); const sc = L.length * (.8 + R() * .4); if (sc > bs) { bs = sc; best = L; best.F = F; } }
  return best; }

function buildMarket(S, base) { const G = new Geo(), slots = layout(S), items = []; if (slots.length < 3) return null;
  const cap = S.kind === 'x' ? 26 : 28; let wag = 0;
  /* a compact market: the slots nearest to the middle of all free slots, then in row order (wagons need two neighbours in a row) */
  let mx = 0, mz = 0; if (slots.F) [mx, mz] = slots.F; else for (const q of slots) { mx += q.x / slots.length; mz += q.z / slots.length; }
  const used = slots.slice().sort((a, b) => Math.hypot(a.x - mx, a.z - mz) - Math.hypot(b.x - mx, b.z - mz)).slice(0, cap).sort((a, b) => (a.row < b.row ? -1 : a.row > b.row ? 1 : 0) || a.u - b.u);
  for (let i = 0; i < used.length; i++) { let sl = used[i]; G.si = base + items.length; let info, f;
    const nx = used[i + 1], pair = S.kind !== 'x' && wag < 3 && i % 7 === 3 && nx && nx.row === sl.row && nx.side === sl.side && Math.abs(nx.u - sl.u) < 4;
    if (pair) { sl = Object.assign({}, sl, { x: (sl.x + nx.x) / 2, z: (sl.z + nx.z) / 2 }); i++; }   /* a wagon takes two places and stands between them */
    const y = X.terrainH(sl.x, sl.z); f = new Frame(G, sl.x, y, sl.z, sl.a);
    if (S.kind === 'x') info = bude(f, i % 5 === 2); else if (pair) { info = wagon(f, pick(Object.keys(WAGEN))); wag++; } else info = stall(f, R);
    items.push(Object.assign({ x: sl.x, z: sl.z, y, a: sl.a, dead: 0, people: [] }, info)); }
  if (S.kind === 'x') { G.si = base + items.length; let tx = slots.F ? slots.F[0] : S.x, tz = slots.F ? slots.F[1] : S.z; if (!freeAt(tx, tz) || used.some(s => Math.hypot(s.x - tx, s.z - tz) < 5.5)) { for (const s of used) { const px = s.x - Math.sin(s.a) * 3.5, pz = s.z - Math.cos(s.a) * 3.5; if (freeAt(px, pz) && !used.some(o => Math.hypot(o.x - px, o.z - pz) < 3.2)) { tx = px; tz = pz; break; } } }
    tree(new Frame(G, tx, X.terrainH(tx, tz), tz, 0), 9); items.push({ x: tx, z: tz, y: X.terrainH(tx, tz), a: 0, w: 4, d: 4, boom: false, dead: 0, people: [], tree: 1 });
    const chain = (ax, ay, az, bx, by, bz, c, sag) => { for (let k = 0; k <= 14; k++) { const t = k / 14, x = ax + (bx - ax) * t, z = az + (bz - az) * t, yy = ay + (by - ay) * t - Math.sin(t * Math.PI) * sag;
      G.tri([x - .06, yy, z], [x + .06, yy, z], [x, yy + .12, z], c, null, true); G.tri([x, yy - .06, z - .06], [x, yy - .06, z + .06], [x, yy + .08, z], c, null, true); } };
    /* chains of lights: across the aisles between huts facing each other, and like a star from the tree top to every third hut */
    used.forEach((a, i) => { const fa = [-Math.sin(a.a), -Math.cos(a.a)]; G.si = base + i;
      const b = used.find(o => { if (o === a) return false; const d = Math.hypot(o.x - a.x, o.z - a.z); return d > 4.5 && d < 11 && fa[0] * -Math.sin(o.a) + fa[1] * -Math.cos(o.a) < -.6 && ((o.x - a.x) * fa[0] + (o.z - a.z) * fa[1]) > 3; });
      if (b && i % 2 === 0) chain(a.x, X.terrainH(a.x, a.z) + 3.4, a.z, b.x, X.terrainH(b.x, b.z) + 3.4, b.z, col(pick(LICHT)), .7);
      if (a.g === 'arc' && i % 3 === 0) { const ty = X.terrainH(tx, tz); chain(tx, ty + 8, tz, a.x - fa[0] * .9, X.terrainH(a.x, a.z) + 3.2, a.z - fa[1] * .9, col(pick(LICHT)), .4); } }); }
  const mk = (p, n, c, s, f, mat) => { if (!p.length) return null; const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); if (n) g.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3)); g.setAttribute('aS', new THREE.Float32BufferAttribute(s, 1)); if (f) g.setAttribute('aF', new THREE.Float32BufferAttribute(f, 4)); g.computeBoundingSphere();
    const m = new THREE.Mesh(g, mat); m.frustumCulled = true; X.scene.add(m); return m; };
  const body = mk(G.p, G.n, G.c, G.s, G.f, matBody), glow = mk(G.gp, null, G.gc, G.gs, null, matGlow);
  const lights = mkLights(G.L);
  const PS = window.HXPASS; if (PS && PS.add) for (const it of items) { if (it.tree) continue; const bx = it.x + Math.sin(it.a) * .75, bz = it.z + Math.cos(it.a) * .75; /* merchant behind, customers in front */
    const m = PS.add({ x: bx, z: bz, h: it.a + Math.PI, v: 0, stat: true, markt: 1 }); if (m) it.people.push(m);
    for (let k = 0; k < (R() < .6 ? 1 : 2); k++) { const cx = it.x - Math.sin(it.a) * rr(1.8, 2.4) + Math.cos(it.a) * rr(-1, 1), cz = it.z - Math.cos(it.a) * rr(1.8, 2.4) - Math.sin(it.a) * rr(-1, 1); const p = PS.add({ x: cx, z: cz, h: it.a, v: 0, stat: true, markt: 1 }); if (p) it.people.push(p); } }
  return { S, base, items, body, glow, lights, tris: (G.p.length + G.gp.length) / 9 }; }
function dropMarket(M) { for (const m of [M.body, M.glow, ...(M.lights || [])]) if (m) { X.scene.remove(m); m.geometry.dispose(); } const PS = window.HXPASS; if (PS && PS.list) for (const it of M.items) for (const p of it.people) { const j = PS.list.indexOf(p); if (j >= 0) PS.list.splice(j, 1); } }

/* halos: Points with the game's glow texture, additive (like traffic.js); pools: flat quads on the ground, additive; brightness = night */
const haloMat = new THREE.PointsMaterial({ map: X.glowTex ? X.glowTex() : null, vertexColors: true, size: 1, sizeAttenuation: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 });
haloMat.onBeforeCompile = sh => { sh.uniforms.uDead = U.uDead; sh.fragmentShader = sh.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb = pow(diffuseColor.rgb, vec3(1.0, 1.6, 3.0));'); sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aS;\nattribute float aZ;\nuniform float uDead[240];')
  .replace('gl_PointSize = size;', 'gl_PointSize = size * aZ;').replace('#include <worldpos_vertex>', 'if (!isPerspectiveMatrix(projectionMatrix)) gl_PointSize = size * aZ * projectionMatrix[1][1] * scale; /* diorama view (orthographic): metres to pixels */\n#include <worldpos_vertex>').replace('#include <begin_vertex>', '#include <begin_vertex>\nif (uDead[int(aS + .5)] > .5) transformed = vec3(0.0, -9999.0, 0.0);'); };
const poolMat = new THREE.MeshBasicMaterial({ map: X.glowTex ? X.glowTex() : null, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0, polygonOffset: true, polygonOffsetFactor: -4 });
poolMat.onBeforeCompile = sh => { sh.uniforms.uDead = U.uDead; sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aS;\nuniform float uDead[240];').replace('#include <begin_vertex>', '#include <begin_vertex>\nif (uDead[int(aS + .5)] > .5) transformed = vec3(0.0, -9999.0, 0.0);'); };
function mkLights(L) { const out = [], hp = [], hc = [], hs = [], hz = [], pp = [], pc = [], ps = [], uv = [];
  for (const [x, y, z, c, halo, pool, si] of L) {
    if (halo) { hp.push(x, y, z); hc.push(...c); hs.push(si); hz.push(halo * 2.4); }
    if (pool) { const g = X.terrainH(x, z) + .06, r = pool * 1.3, k = [c[0] * .95, Math.pow(c[1], 1.6) * .9, Math.pow(c[2], 3) * .9];
      for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]]) { pp.push(x + a * r, g, z + b * r); pc.push(...k); ps.push(si); uv.push((a + 1) / 2, (b + 1) / 2); } } }
  if (hp.length) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(hp, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(hc, 3)); g.setAttribute('aS', new THREE.Float32BufferAttribute(hs, 1)); g.setAttribute('aZ', new THREE.Float32BufferAttribute(hz, 1));
    const m = new THREE.Points(g, haloMat); m.frustumCulled = false; m.renderOrder = 3; X.scene.add(m); out.push(m); }
  if (pp.length) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pp, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(pc, 3)); g.setAttribute('aS', new THREE.Float32BufferAttribute(ps, 1)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    const m = new THREE.Mesh(g, poolMat); m.frustumCulled = false; m.renderOrder = 2; X.scene.add(m); out.push(m); }
  return out; }

// ------------------------------------------------------------------ smashing: debris pieces with gravity, some stalls explode
const DMAX = 900, dGeo = new THREE.BoxGeometry(1, 1, 1), dMat = new THREE.MeshLambertMaterial({ vertexColors: false }), dMesh = new THREE.InstancedMesh(dGeo, dMat, DMAX);
dMesh.count = 0; dMesh.frustumCulled = false; dMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(DMAX * 3), 3); X.scene.add(dMesh);
const D = [], M4 = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(), V3 = new THREE.Vector3(), S3 = new THREE.Vector3(), CC = new THREE.Color();
function piece(x, y, z, vx, vy, vz, sx, sy, sz, c) { if (D.length >= DMAX) D.shift(); D.push({ x, y, z, vx, vy, vz, rx: R() * 6, ry: R() * 6, rz: R() * 6, wx: rr(-9, 9), wy: rr(-9, 9), wz: rr(-9, 9), sx, sy, sz, c, t: 0, rest: 0 }); }
function smash(M, it, vx, vz, power) { if (it.dead) return; it.dead = 1; const i = M.items.indexOf(it); U.uDead.value[M.base + i] = 1;
  const sp = Math.hypot(vx, vz) + 3, dirx = vx / (sp || 1), dirz = vz / (sp || 1), P = power || 1, wood = ['#a8703a', '#7a4a22', '#8a5a2a', '#c49a62'], fr = Object.values(FRUIT), aw = MARKISE[(R() * MARKISE.length) | 0];
  const base = () => [it.x + rr(-1.3, 1.3), it.y + rr(.3, 2.2), it.z + rr(-1, 1)];
  for (let k = 0; k < 26 * P; k++) { const [x, y, z] = base(); piece(x, y, z, dirx * sp * rr(.3, 1) + rr(-3, 3) * P, rr(2, 8) * P, dirz * sp * rr(.3, 1) + rr(-3, 3) * P, rr(.06, .14), rr(.04, .08), rr(.6, 1.6), col(pick(wood))); }   /* planks */
  for (let k = 0; k < 10 * P; k++) { const [x, y, z] = base(); piece(x, y, z, dirx * sp * rr(.4, 1.1) + rr(-3, 3), rr(3, 9) * P, dirz * sp * rr(.4, 1.1) + rr(-3, 3), .5, .17, .36, col('#b07a40')); }                  /* crates */
  for (let k = 0; k < 60 * P; k++) { const [x, y, z] = base(); const s = rr(.1, .16); piece(x, y, z, dirx * sp * rr(.2, 1.3) + rr(-5, 5) * P, rr(2, 11) * P, dirz * sp * rr(.2, 1.3) + rr(-5, 5) * P, s, s, s, col(it.tree ? pick(LICHT) : pick(fr))); } /* fruit */
  for (let k = 0; k < 8 * P; k++) { const [x, y, z] = base(); piece(x, y + 1, z, dirx * sp * rr(.2, .8) + rr(-2, 2), rr(4, 10) * P, dirz * sp * rr(.2, .8) + rr(-2, 2), rr(.4, .8), .02, rr(.4, .8), col(k % 2 ? aw[0] : aw[1])); }       /* awning */
  const PS = window.HXPASS, GR = window.HXGORE; for (const p of it.people) { const j = PS && PS.list ? PS.list.indexOf(p) : -1; if (j < 0) continue;
    if (GR && GR.on && GR.burst && (sp > 8 || P > 1.2)) { GR.burst(p, dirx * sp, dirz * sp, sp + 4); PS.list.splice(j, 1); } else { p.h = Math.atan2(p.x - it.x, p.z - it.z); p.v = 3.4; p.wait = 0; p.sx = p.x; p.sz = p.z; p.stop = 40; p.stat = false; } }
  sndCrash(Math.hypot(it.x - X.P.x, it.z - X.P.z), P);
  if (it.boom) setTimeout(() => boom(M, it), 180 + R() * 500); }
function boom(M, it) { const B = window.HXBOOM; if (B) { B.explode(it.x, it.y, it.z, 1.1); B.knockNear(it.x, it.z, 5, .8); }
  for (let k = 0; k < 40; k++) piece(it.x, it.y + 1, it.z, rr(-12, 12), rr(6, 16), rr(-12, 12), rr(.1, .3), rr(.05, .1), rr(.4, 1.2), col(pick(['#3a2416', '#1a1410', '#a8703a', '#ffb04a'])));
  for (const o of M.items) { if (o === it || o.dead) continue; const d = Math.hypot(o.x - it.x, o.z - it.z); if (d < 6.5) setTimeout(() => smash(M, o, (o.x - it.x) / (d || 1) * 9, (o.z - it.z) / (d || 1) * 9, 1.4), 120 + d * 60); }
  const Z = window.HXZOMBIES; if (Z && Z.list) for (const zb of Z.list.slice()) { const dx = zb.x - it.x, dz = zb.z - it.z, d = Math.hypot(dx, dz); if (d < 7) Z.shot(zb, dx / (d || 1) * 12, dz / (d || 1) * 12); }
  const PS = window.HXPASS, GR = window.HXGORE; if (PS && PS.list && GR && GR.on) for (let i = PS.list.length - 1; i >= 0; i--) { const p = PS.list[i]; if (p.unit) continue; const dx = p.x - it.x, dz = p.z - it.z, d = Math.hypot(dx, dz); if (d < 6) { GR.burst(p, dx / (d || 1) * 13, dz / (d || 1) * 13, 15); PS.list.splice(i, 1); } } }
MK.blast = (x, z, r) => { for (const M of MK.built.values()) for (const it of M.items) { if (it.dead) continue; const d = Math.hypot(it.x - x, it.z - z); if (d < r + 2) smash(M, it, (it.x - x) / (d || 1) * 14, (it.z - z) / (d || 1) * 14, 1.6); } };
function stepDebris(dt) { let n = 0;
  for (let i = D.length - 1; i >= 0; i--) { const p = D[i]; p.t += dt; if (p.t > 40) { D.splice(i, 1); continue; }
    if (!p.rest) { p.vy -= 18 * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; p.rx += p.wx * dt; p.ry += p.wy * dt; p.rz += p.wz * dt;
      const g = X.terrainH(p.x, p.z) + p.sy / 2; if (p.y < g) { p.y = g; if (p.vy < -2) { p.vy *= -.32; p.vx *= .6; p.vz *= .6; p.wx *= .5; p.wy *= .5; p.wz *= .5; } else { p.vy = 0; p.vx *= .5; p.vz *= .5; if (Math.hypot(p.vx, p.vz) < .3) { p.rest = 1; p.rx = Math.round(p.rx / 1.5708) * 1.5708; p.rz = Math.round(p.rz / 1.5708) * 1.5708; } } }
      if (X.buildingAt(p.x, p.z) && p.y < 6) { p.vx *= -.4; p.vz *= -.4; } }
    const sink = p.t > 34 ? (p.t - 34) / 6 * p.sy : 0;
    M4.compose(V3.set(p.x, p.y - sink, p.z), Q.setFromEuler(E.set(p.rx, p.ry, p.rz)), S3.set(p.sx, p.sy, p.sz)); dMesh.setMatrixAt(n, M4); CC.setRGB(p.c[0], p.c[1], p.c[2]); dMesh.setColorAt(n, CC); n++; }
  dMesh.count = n; dMesh.visible = n > 0; dMesh.instanceMatrix.needsUpdate = true; if (dMesh.instanceColor) dMesh.instanceColor.needsUpdate = true; }
/* the car against a stall: in the stall's frame, inside its footprint + the car's half width; faster than a walk */
function carHits() { const V = X.DV, Dr = X.DRV; if (!Dr || !Dr.on) return; const sp = Math.hypot(V.vx, V.vz); if (sp < 2.5) return;
  for (const M of MK.built.values()) for (const it of M.items) { if (it.dead) continue; const dx = V.x - it.x, dz = V.z - it.z; if (dx * dx + dz * dz > 64) continue;
    const ca = Math.cos(it.a), sa = Math.sin(it.a), u = dx * ca - dz * sa, v = dx * sa + dz * ca; if (Math.abs(u) > it.w / 2 + 1 || Math.abs(v) > it.d / 2 + 1) continue;
    smash(M, it, V.vx, V.vz, Math.min(1.6, .7 + sp / 20)); V.vx *= it.tree ? .5 : .82; V.vz *= it.tree ? .5 : .82; V.shake = Math.min(1, (V.shake || 0) + .35); } }

// ------------------------------------------------------------------ sound: splintering wood, crates, fruit
let AC = null; function ac() { try { AC = AC || new (window.AudioContext || window.webkitAudioContext)(); if (AC.state === 'suspended') AC.resume(); } catch (e) { } return AC; }
function sndCrash(d, P) { if (!ac() || d > 120) return; const v = Math.max(.05, 1 - d / 120) * Math.min(1.2, P), out = window.HXSND ? HXSND.node(AC, 'aufprall') : AC.destination, t0 = AC.currentTime + .01, sr = AC.sampleRate;
  const nb = AC.createBuffer(1, sr, sr), dd = nb.getChannelData(0); for (let i = 0; i < dd.length; i++) dd[i] = R() * 2 - 1;
  const burst = (t, dur, type, f0, f1, q, g0) => { const s = AC.createBufferSource(), f = AC.createBiquadFilter(), g = AC.createGain(); s.buffer = nb; f.type = type; f.Q.value = q; f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(g0 * v, t); g.gain.exponentialRampToValueAtTime(.0005, t + dur); s.connect(f); f.connect(g); g.connect(out); s.start(t, R() * .4); s.stop(t + dur + .02); };
  burst(t0, .5, 'lowpass', 2400, 220, .8, .9);                                      /* the crash */
  for (let k = 0; k < 14; k++) burst(t0 + rr(0, .7), rr(.03, .07), 'bandpass', rr(900, 2600), rr(600, 1500), 6, .5);   /* splinters, cracks */
  for (let k = 0; k < 10; k++) { const t = t0 + rr(.15, 1.3), o = AC.createOscillator(), g = AC.createGain(); o.frequency.setValueAtTime(rr(140, 260), t); o.frequency.exponentialRampToValueAtTime(70, t + .08); g.gain.setValueAtTime(.3 * v, t); g.gain.exponentialRampToValueAtTime(.0005, t + .1); o.connect(g); g.connect(out); o.start(t); o.stop(t + .12); } } /* fruit and crates landing */

// ------------------------------------------------------------------ the loop: find cells, build markets close by, drop far ones
async function refresh() { if (busy || Date.now() < offUntil || !(MK.on || MK.xmas) || !window.HXGO || !X.P || !X.P.placed) return; busy = true;
  try { const [lat, lon] = HXGO.toLatLon(X.P.x, X.P.z), keys = new Set(); for (const dl of [-CLAT / 2, 0, CLAT / 2]) for (const dn of [-CLON / 2, 0, CLON / 2]) keys.add(cellKey(lat + dl, lon + dn));
    if (lat > 47.2 && lat < 55.1 && lon > 5.8 && lon < 15.1) { /* Germany: all markets ship with the game (daten/maerkte/<lat>_<lon>.json, one per degree, built from OSM) */
      keys.clear(); for (const dl of [-.05, 0, .05]) for (const dn of [-.08, 0, .08]) keys.add('d' + Math.floor(lat + dl) + '_' + Math.floor(lon + dn));
      for (const k of keys) { if (cells.has(k)) continue; try { const r = await fetch('daten/maerkte/' + k.slice(1) + '.json?v=' + DATV); cells.set(k, r.ok ? await r.json() : []); } catch (e) { offUntil = Date.now() + 30000; break; } } }
    else for (const k of keys) { if (cells.has(k)) continue; const els = await fetchCell(k); if (els === null) { offUntil = Date.now() + 120000; break; } cells.set(k, els); }
    /* Runde 488 (Nutzer: Ruckler beim Fahren; long-animation-frame: this loop 50-85 ms every 8 s): the markets of the whole degree cells were
       worked out anew each time, though nothing had changed - now only when the cells or the map origin change */
    { const o = HXGO.toLocal(51, 10), sig = [...keys].sort().join() + '|' + cells.size + '|' + Math.round(o.x) + ',' + Math.round(o.z) + '|' + MK.on + MK.xmas + (window.HXSAISON || ''); if (sig === MK.sig) return; MK.sig = sig; }
    const all = []; for (const els of cells.values()) all.push(...sitesFor(els)); const seen = new Set();
    MK.sites = all.filter(s => !seen.has(s.id) && seen.add(s.id)).map(s => { const L = HXGO.toLocal(s.lat, s.lon); let P = null, r = 26;
      if (s.poly) { P = []; let mx = 0; for (let i = 0; i < s.poly.length; i += 2) { const q = HXGO.toLocal(s.poly[i], s.poly[i + 1]); P.push(q.x, q.z); mx = Math.max(mx, Math.hypot(q.x - L.x, q.z - L.z)); } r = Math.min(70, mx); }
      if (P) { let ar = 0; for (let i = 0, j = P.length - 2; i < P.length; j = i, i += 2) ar += P[j] * P[i + 1] - P[i] * P[j + 1]; if (Math.abs(ar) / 2 < 250) { P = null; r = 26; } } /* a single stall mapped as a marketplace: only a point */
      return Object.assign({}, s, { x: L.x, z: L.z, P, r }); });
    /* entries close together (stalls, the market and its square mapped separately) become one market: the one with the biggest outline wins */
    MK.sites.sort((a, b) => (b.P ? b.P.length : 0) - (a.P ? a.P.length : 0) || b.r - a.r);
    const keep = []; for (const s of MK.sites.slice().sort((a, b) => (a.kind === 'x' ? 0 : 1) - (b.kind === 'x' ? 0 : 1))) { if (s.kind === 'w' && keep.some(k => k.kind === 'x' && (Math.hypot(k.x - s.x, k.z - s.z) < 90 || k.P && X.inPoly(s.x, s.z, k.P)))) continue; /* no weekly market right next to the christmas market */ if (keep.some(k => k.kind === s.kind && (k.P && X.inPoly(s.x, s.z, k.P) || !s.P && Math.hypot(k.x - s.x, k.z - s.z) < 70 || s.P && k.P && Math.hypot(k.x - s.x, k.z - s.z) < 15))) continue; /* neighbouring squares with their own outline stay apart (one christmas market over several squares) */ keep.push(s); } MK.sites = keep; }
  finally { busy = false; } }
let last = performance.now(), nextRef = 0, nextB = 0;
function loop(now) { requestAnimationFrame(loop); const dt = Math.min(.1, (now - last) / 1000); last = now;
  const nt = X.night || 0; U.uNight.value = nt; haloMat.opacity = Math.min(1, nt * 1.3); poolMat.opacity = Math.min(1, nt * 1.1); haloMat.visible = poolMat.visible = nt > .02;
  if (now > nextRef) { nextRef = now + 8000; refresh(); }
  if (now > nextB && X.P && X.P.placed) { nextB = now + 1200; const px = X.P.x, pz = X.P.z;
    for (const [id, M] of MK.built) { const keep = MK.sites.some(s => s.id === id) && Math.hypot(M.S.x - px, M.S.z - pz) < 700; if (!keep) { dropMarket(M); MK.built.delete(id); } }
    if (MK.built.size < 3) for (const S of MK.sites) { if (MK.built.has(S.id) || MK.built.size >= 3) continue; const d = Math.hypot(S.x - px, S.z - pz); if (d > 380) continue;
      if (!X.tiles || !X.tiles.size || X.terrainH(S.x, S.z) === 0 && d > 150) continue; const taken = new Set([...MK.built.values()].map(m => m.base)), base = [0, 80, 160].find(b => !taken.has(b)); if (base === undefined) continue;
      for (let k = base; k < base + 80; k++) U.uDead.value[k] = 0; const M = buildMarket(S, base); MK.built.set(S.id, M || { S, base, items: [], dummy: 1 }); break; /* Runde 488: one market per pass (each up to 70 ms) */ } }
  carHits(); stepDebris(dt); }
requestAnimationFrame(loop);
MK.rebuild = () => { MK.sig = ''; for (const M of MK.built.values()) if (!M.dummy) dropMarket(M); MK.built.clear(); cells.clear(); nextRef = 0; nextB = 0; MK.sites = []; };
MK.stats = () => [...MK.built.values()].map(M => ({ name: M.S.name, kind: M.S.kind, stands: M.items.length, tris: Math.round(M.tris || 0), dead: M.items.filter(i => i.dead).length }));
// ------------------------------------------------------------------ map layer (Runde 383c): stall with an awning = weekly market, fir = christmas market
function mIcon(g, x, y, r, xm, halo) { g.save(); g.lineWidth = Math.max(1.2, r * .22); g.strokeStyle = '#1a1206';
  if (halo) { g.fillStyle = 'rgba(255,248,224,.95)'; g.beginPath(); g.arc(x, y, r * 1.55, 0, 7); g.fill(); }
  if (xm) { g.fillStyle = '#2f7a3a'; g.beginPath(); g.moveTo(x, y - r * 1.2); g.lineTo(x + r, y + r * .7); g.lineTo(x - r, y + r * .7); g.closePath(); g.fill(); g.stroke();
    g.fillStyle = '#ffd23a'; g.fillRect(x - r * .22, y - r * 1.45, r * .44, r * .44); g.fillStyle = '#5a3a22'; g.fillRect(x - r * .18, y + r * .7, r * .36, r * .4); }
  else { g.fillStyle = '#a8703a'; g.fillRect(x - r * .9, y - r * .1, r * 1.8, r * .9); g.strokeRect(x - r * .9, y - r * .1, r * 1.8, r * .9);
    for (let i = 0; i < 4; i++) { g.fillStyle = i % 2 ? '#f6efe0' : '#d8382e'; g.fillRect(x - r * 1.05 + i * r * .525, y - r * .85, r * .525, r * .75); } g.strokeRect(x - r * 1.05, y - r * .85, r * 2.1, r * .75); }
  g.restore(); }
MK.drawMini = (g, MS) => { const R = window.HXMINIR, out = (x, z) => R && (Math.abs(x - R[0]) > R[2] || Math.abs(z - R[1]) > R[2]); /* Runde 485: only what lies under the little map */ for (const s of MK.sites) if (!out(s.x, s.z)) mIcon(g, s.x * MS, s.z * MS, 11, s.kind === 'x', true); };
MK.drawBig = (g, toScr, d, sc) => { if (sc < .03) return; const k = Math.max(.55, Math.min(1, sc / .2));
  for (const s of MK.sites) { const [x, y] = toScr(s.x, s.z); mIcon(g, x, y, 11 * d * k, s.kind === 'x', true);
    if (sc > .25 && s.name) { g.save(); g.font = 'bold ' + Math.round(13 * d) + 'px sans-serif'; g.textAlign = 'center'; g.lineWidth = 3 * d; g.strokeStyle = 'rgba(255,248,224,.95)'; g.fillStyle = '#3a2416';
      const t = s.kind === 'x' && !/weihnacht|christkind|advent/i.test(s.name) ? 'Weihnachtsmarkt ' + s.name : s.name; g.strokeText(t, x, y + 26 * d * k); g.fillText(t, x, y + 26 * d * k); g.restore(); } } };

// ------------------------------------------------------------------ options
for (const [id, key, prop] of [['tMarkt', 'hx.markt', 'on'], ['tMarktTage', 'hx.marktTage', 'tage'], ['tWeihnacht', 'hx.weihnacht', 'xmas']]) { const el = document.getElementById(id); if (!el) continue; el.checked = MK[prop];
  el.addEventListener('change', () => { MK[prop] = el.checked; store.set(key, el.checked); MK.rebuild(); }); }
})();
