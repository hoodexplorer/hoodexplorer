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
  for (const e of els) { if (e.sq || window.HX_WELT === 'cyber') continue; /* Runde 699: the invented city has its own stands */ /* squares only carry christmas markets (below) */ if (e.xm && (!MK.xmas || /^(west|cyber|mittel)$/.test(window.HX_WELT))) continue; /* Runde 696: no Christmas huts in the other worlds */ if (!e.xm && !MK.on) continue; if (MK.tage) { if (e.xm ? !advent(d) : !openNow(e.oh, d)) continue; } out.push(Object.assign({ kind: e.xm ? 'x' : 'w' }, e)); }
  /* Runde 383c: christmas markets come ready from the data (real ones from OSM and Wikidata, one stand-in per town without: werkzeuge/maerkte_bauen.py) */
  return out; }

// ------------------------------------------------------------------ geometry builder (one market = arrays, then one mesh)
function Geo() { this.L = []; this.p = []; this.n = []; this.c = []; this.s = []; this.f = []; this.gp = []; this.gc = []; this.gs = []; this.gu = []; }
Geo.prototype.tri = function (a, b, c, k, F, glow) { const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
  if (glow) { for (const v of [a, b, c]) { this.gp.push(v[0], v[1], v[2]); this.gc.push(k[0], k[1], k[2]); this.gs.push(this.si); } if (F) this.gu.push(...F[0], ...F[1], ...F[2]); else this.gu.push(-1, -1, -1, -1, -1, -1); return; }
  const T = F && F[0].length ? F : null; /* one entry per corner: metres on the surface + kind of texture */
  let vi = 0; for (const v of [a, b, c]) { if (T) F = T[vi++]; this.p.push(v[0], v[1], v[2]); this.n.push(nx, ny, nz); this.c.push(k[0], k[1], k[2]); this.s.push(this.si); if (F) this.f.push(F[0], F[1], F[2], F[3]); else this.f.push(0, 0, 0, 0); } };
/* a local frame per piece: origin (x, y, z), angle a; local u = right, v = back (customer side is -v), h = up */
function Frame(G, x, y, z, a) { this.G = G; this.x = x; this.y = y; this.z = z; this.ca = Math.cos(a); this.sa = Math.sin(a); }
Frame.prototype.w = function (u, v, h) { return [this.x + u * this.ca + v * this.sa, this.y + h, this.z - u * this.sa + v * this.ca]; };
Frame.prototype.quad = function (A, B, C, D, k, F, glow) { const a = this.w(...A), b = this.w(...B), c = this.w(...C), d = this.w(...D); const T = F && F[0].length; this.G.tri(a, b, c, k, T ? [F[0], F[1], F[2]] : F, glow); this.G.tri(a, c, d, k, T ? [F[0], F[2], F[3]] : F, glow); };
/* Runde 684: surfaces painted in the shader (matBody): -1 upright boards, -2 shingles, -3 boards lying; corners A B C D = left bottom, right bottom, right top, left top */
Frame.prototype.tex = function (A, B, C, D, k, m) { const d = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]), w = d(A, B), h = d(A, D), s = (this.x * 7.3 + this.z * 3.1) % 9; this.quad(A, B, C, D, k, [[0, 0, s, m], [w, 0, s, m], [w, h, s, m], [0, h, s, m]]); };
Frame.prototype.wall = function (u0, u1, v0, v1, h0, h1, k, m) { this.tex([u0, v0, h0], [u1, v0, h0], [u1, v0, h1], [u0, v0, h1], k, m); this.tex([u1, v0, h0], [u1, v1, h0], [u1, v1, h1], [u1, v0, h1], k, m); this.tex([u1, v1, h0], [u0, v1, h0], [u0, v1, h1], [u1, v1, h1], k, m); this.tex([u0, v1, h0], [u0, v0, h0], [u0, v0, h1], [u0, v1, h1], k, m); };
/* a picture of the sheet (signs, insides) on an upright face looking to the customers */
Frame.prototype.pic = function (u0, u1, v, h0, h1, n) { const [x, y, w, h] = CELL[n], a = x / AW, b = (x + w) / AW, c = 1 - (y + h) / AH, d = 1 - y / AH; this.quad([u0, v, h0], [u1, v, h0], [u1, v, h1], [u0, v, h1], [1, 1, 1], [[b, c], [a, c], [a, d], [b, d]], true); };
Frame.prototype.box = function (u0, u1, v0, v1, h0, h1, k, F, glow) { const q = (A, B, C, D) => this.quad(A, B, C, D, k, F, glow);
  q([u0, v0, h1], [u1, v0, h1], [u1, v1, h1], [u0, v1, h1]); q([u0, v0, h0], [u0, v0, h1], [u0, v1, h1], [u0, v1, h0]); q([u1, v1, h0], [u1, v1, h1], [u1, v0, h1], [u1, v0, h0]);
  q([u0, v0, h0], [u1, v0, h0], [u1, v0, h1], [u0, v0, h1]); q([u1, v1, h0], [u0, v1, h0], [u0, v1, h1], [u1, v1, h1]); };
Frame.prototype.poly = function (P, k, glow) { const W = P.map(p => this.w(...p)); for (let i = 1; i < W.length - 1; i++) this.G.tri(W[0], W[i], W[i + 1], k, null, glow); };
const BOX = (f, cu, cv, h0, w, d, h, k, F, glow) => f.box(cu - w / 2, cu + w / 2, cv - d / 2, cv + d / 2, h0, h0 + h, k, F, glow);

/* Runde 684 (Nutzer: stalls and huts once more): one small sheet drawn at the first market - signs with words, insides of the huts with goods and a seller */
const AW = 256, AH = 512, CELL = {}, SIGNS = { obst: ['OBST', '#3f8a3a'], gemuese: ['GEMÜSE', '#2f7a3a'], gemischt: ['OBST+GEMÜSE', '#c0392b'], brot: ['BROT', '#8a4f22'], kaese: ['KÄSE', '#b07a10'], blumen: ['BLUMEN', '#b03a7a'], fisch: ['FISCH', '#2f5fa8'], imbiss: ['IMBISS', '#c0392b'], haehnchen: ['HÄHNCHEN', '#a8501e'], kaffee: ['KAFFEE', '#5a3a28'],
  gluehwein: ['GLÜHWEIN', '#ffe9b0', '#8a1f1f'], punsch: ['PUNSCH', '#ffe9b0', '#6a2040'], lebkuchen: ['LEBKUCHEN', '#ffe9b0', '#6a3a1a'], mandeln: ['MANDELN', '#ffe9b0', '#8a4a1a'], wurst: ['BRATWURST', '#ffe9b0', '#7a2a1a'], crepes: ['CRÊPES', '#ffe9b0', '#2f4a7a'], kerzen: ['KERZEN', '#ffe9b0', '#4a2f6a'], sterne: ['STERNE', '#ffe9b0', '#1f3a6a'], kugeln: ['KUGELN', '#ffe9b0', '#1f5a3a'], spielzeug: ['SPIELZEUG', '#ffe9b0', '#a03a1a'] };
const XART = ['gluehwein', 'lebkuchen', 'sterne', 'wurst', 'kugeln', 'mandeln', 'punsch', 'kerzen', 'crepes', 'spielzeug'];
const uAt = { value: null };
{ let i = 0; for (const k in SIGNS) { CELL['s_' + k] = [i % 2 * 128, (i >> 1) * 24, 128, 24]; i++; } i = 0; for (const k of XART) { CELL['i_' + k] = [i % 4 * 64, 256 + (i >> 2) * 28, 64, 28]; i++; } }
const PX = { herz: ['.#.#.', '#####', '#####', '.###.', '..#..'], becher: ['####.', '#####', '#####', '####.'], stern: ['..#..', '.###.', '#####', '.###.', '.#.#.'], kerze: ['.o.', '.#.', '.#.', '.#.', '.#.'], kugel: ['.o..', '####', '####', '.##.'], tuete: ['.oo.', '####', '####', '.##.'], wurst: ['.####.', '######'], teller: ['.oooo.', '######'], puppe: ['.oo.', '.oo.', '####', '####', '#..#'] };
const WAREX = { gluehwein: ['becher', '#d8382e', '#2f5fa8'], punsch: ['becher', '#8a2a5a', '#e0a030'], lebkuchen: ['herz', '#9a4f1e', '#c0392b'], mandeln: ['tuete', '#c0392b', '#e8d8b0'], wurst: ['wurst', '#a6522a', '#c87a3a'], crepes: ['teller', '#f0e0b0', '#e0a850'], kerzen: ['kerze', '#f2e6c8', '#c0392b'], sterne: ['stern', '#fff2a0', '#ff7a4a'], kugeln: ['kugel', '#d8382e', '#e0b040'], spielzeug: ['puppe', '#2f7a4a', '#d8382e'] };
function sheet() { if (uAt.value) return; const cv = document.createElement('canvas'); cv.width = AW; cv.height = AH; const g = cv.getContext('2d', { willReadFrequently: true }), H = h => self.HXPAL ? HXPAL.hex(h) : h;
  const px = (P, x, y, c, o) => P.forEach((r, j) => [...r].forEach((q, i) => { if (q === '.') return; g.fillStyle = H(q === 'o' ? o : c); g.fillRect(x + i, y + j, 1, 1); }));
  g.textAlign = 'center'; g.textBaseline = 'middle'; for (const k in SIGNS) { const [t, c, bg] = SIGNS[k], [x, y, w, h] = CELL['s_' + k], b = H(bg || '#f6efe0'); g.font = '900 ' + (t.length > 9 ? 15 : 18) + 'px "Arial Black", Arial, sans-serif'; g.fillStyle = H(c); g.fillText(t, x + w / 2, y + h / 2 + 1, w - 10);
    const im = g.getImageData(x, y, w, h), d = im.data, hx = s => [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16)), A = hx(new THREE.Color(H(c)).getHexString().replace(/^/, '#')), B = hx('#' + new THREE.Color(b).getHexString()); /* hard letter edges like all the other pixels */
    for (let i = 0; i < d.length; i += 4) { const qx = i / 4 % w, qy = i / 4 / w | 0, rim = qx < 2 || qy < 2 || qx > w - 3 || qy > h - 3, C = d[i + 3] > 120 || rim ? A : B; d[i] = C[0]; d[i + 1] = C[1]; d[i + 2] = C[2]; d[i + 3] = 255; } g.putImageData(im, x, y); }
  XART.forEach((k, n) => { const [x, y, w, h] = CELL['i_' + k], [form, c1, c2] = WAREX[k], P = PX[form], pw = P[0].length + 2; let s = n * 7 + 3; const r = () => (s = s * 16807 % 2147483647) / 2147483647;
    for (let i = 0; i < w; i++) { g.fillStyle = H(i % 8 === 0 ? '#a8641e' : (i >> 3) % 2 ? '#d99a3e' : '#e0a548'); g.fillRect(x + i, y, 1, h); } g.fillStyle = H('#f6c868'); g.fillRect(x + 4, y + 1, w - 8, 2);
    const mx = x + 22 + (r() * 14 | 0); /* the seller stands in the middle, the goods left and right of them */
    for (const sy of [10, 19]) { g.fillStyle = H('#6a3a16'); g.fillRect(x, y + sy, w, 1); for (let i = x + 2; i + pw < x + w; i += pw) if ((i + pw < mx - 1 || i > mx + 13) && r() > .08) px(P, i, y + sy - P.length, r() < .6 ? c1 : c2, '#fff2c0'); }
    if (form === 'herz' || form === 'stern' || form === 'kugel') for (let i = x + 3; i + pw < x + w; i += pw + 3) { if (i + pw > mx && i < mx + 12) continue; px(P, i, y + 21, c2, '#fff2c0'); }
    const skin = ['#e8b48a', '#c98a5a', '#8a5a3a'][n % 3]; g.fillStyle = H(['#2f5a3a', '#8a2a22', '#2f4a7a', '#5a3a6a'][n % 4]); g.fillRect(mx, y + 15, 12, 13); g.fillStyle = H('#f2ece0'); g.fillRect(mx + 3, y + 17, 6, 11); g.fillStyle = H(skin); g.fillRect(mx + 3, y + 8, 6, 7); g.fillStyle = H('#2a1a12'); g.fillRect(mx + 4, y + 11, 1, 1); g.fillRect(mx + 7, y + 11, 1, 1);
    if (n % 2) { g.fillStyle = H('#c8302a'); g.fillRect(mx + 3, y + 5, 6, 2); g.fillRect(mx + 5, y + 4, 5, 1); g.fillStyle = H('#ffffff'); g.fillRect(mx + 2, y + 7, 8, 1); g.fillRect(mx + 10, y + 4, 2, 2); } else { g.fillStyle = H('#4a2a16'); g.fillRect(mx + 2, y + 6, 8, 3); } });
  const t = new THREE.CanvasTexture(cv); t.magFilter = t.minFilter = THREE.NearestFilter; t.generateMipmaps = false; uAt.value = t; }

const BAUM = false;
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
  f.wall(-w / 2, w / 2, -.65, .45, 0, .78, br, -1);
  BOX(f, 0, -.1, .78, w + .1, 1.2, .06, dk); BOX(f, 0, .2, .84, w, .5, .25, dk);
  for (let i = 0; i < 5; i++) { const u = -w / 2 + .32 + i * (w - .64) / 4; crate(f, u, -.45, .84, pick(S), rr(-.06, .06)); crate(f, u, .2, 1.09, pick(S), rr(-.06, .06)); }
  const gx = (R() < .5 ? -1 : 1) * (w / 2 - .25); crate(f, gx, -1.15, 0, pick(S), rr(-.4, .4)); crate(f, gx, -1.13, .18, pick(S), rr(-.3, .3)); crate(f, gx - Math.sign(gx) * .65, -1.2, 0, pick(S), rr(-.4, .4));
  if (R() < .8) { const form = pick(['schraeg', 'schraeg', 'gewoelbt', 'flach']); awning(f, w, 1.5, H, c1, c2, pick(['rund', 'rund', 'zacken', 'glatt', 'wellen', 'doppelt']), form, pick(['breit', 'breit', 'schmal', 'uni'])); }
  else { const k = dk; f.quad([-w / 2 - .25, -1.05, H + .1], [w / 2 + .25, -1.05, H + .1], [w / 2 + .25, -.1, H + .85], [-w / 2 - .25, -.1, H + .85], k); f.quad([w / 2 + .25, .85, H + .1], [-w / 2 - .25, .85, H + .1], [-w / 2 - .25, -.1, H + .85], [w / 2 + .25, -.1, H + .85], k); BOX(f, 0, -1.06, H - .02, w + .5, .05, .2, col(c1)); }
  BOX(f, 0, .7, H + .62, w * .62, .06, .55, col('#5a3a1e')); f.pic(-w * .29, w * .29, .66, H + .73, H + 1.06, 's_' + ware); light(f, 0, .55, H + .9, '#fff2c0', .9, 0); /* the sign is lit at night */
  if (R() < .75) { lantern(f, -w / 2, H + .05, -1); lantern(f, w / 2, H + .05, 1); }
  return { w: 3.3, d: 2.9, boom: R() < .15 }; }
/* a market umbrella over a trestle table with a cloth: lower and lighter than the wooden stall, seen from above a pointed star of eight panels */
function schirm(f) { const [c1, c2] = pick(MARKISE), A = col(c1), B = col(R() < .4 ? c1 : c2), ware = pick(['obst', 'gemuese', 'blumen', 'blumen', 'gemischt', 'brot']), S = WAREN[ware], H = 2.25, T = [0, .15, 3.05], pt = i => { const a = (i + .5) / 8 * 6.283; return [Math.cos(a) * 1.8, Math.sin(a) * 1.65 + .15, H]; };
  BOX(f, 0, .15, 0, .08, .08, 3.1, col('#e8e0d0')); BOX(f, 0, .15, 0, .5, .5, .12, col('#5d636b'));
  for (let i = 0; i < 8; i++) { const p = pt(i), q = pt(i + 1), k = i % 2 ? A : B; f.poly([p, q, T], k); f.poly([p, q, [q[0], q[1], H - .22], [p[0], p[1], H - .22]], k); }
  BOX(f, 0, -.35, .72, 2.9, .95, .06, col('#a8703a')); f.quad([-1.45, -.83, .1], [1.45, -.83, .1], [1.45, -.83, .76], [-1.45, -.83, .76], A); for (const s of [-1.45, 1.45]) f.quad([s, -.83, .1], [s, .12, .1], [s, .12, .76], [s, -.83, .76], A);
  for (let i = 0; i < 4; i++) for (const v of [-.58, -.12]) crate(f, -1.05 + i * .7, v, .78, pick(S), rr(-.08, .08)); for (const u of [-1.2, -.6, 1.15]) crate(f, u, -1.15, 0, pick(S), rr(-.4, .4));
  f.pic(-.8, .8, -.845, .3, .6, 's_' + ware); BOX(f, 0, .15, 2.02, .16, .16, .2, col('#ffd27a'), null, true); light(f, 0, 0, 2.05, '#ffd27a', 1.4, 3.4);
  return { w: 3.3, d: 2.9, boom: false }; }
const WAGEN = { fisch: ['#f2f4f6', '#2f6fc8', 'fisch'], imbiss: ['#d8382e', '#f6d63a', 'wurst'], haehnchen: ['#f0a020', '#8a3a1e', 'haehnchen'], kaese: ['#f6e08a', '#8a5a2a', 'kaese'], kaffee: ['#5a3a28', '#e9dfc8', null], obst: ['#5f8a55', '#f6efe0', 'apfel'] };
function wagon(f, art) { const [kc, zc, sorte] = WAGEN[art], K = col(kc), Z = col(zc), L = art === 'kaffee' ? 3.2 : 5.4, H = 2.6, [c1, c2] = pick(MARKISE);
  for (const sx of L > 4 ? [-L / 2 + .9, L / 2 - .9] : [0]) for (const sv of [-1.05, 1.05]) BOX(f, sx, sv, 0, .7, .22, .72, col('#26282c'));
  BOX(f, 0, 0, .5, L, 2.2, .1, col('#3a3c40')); BOX(f, 0, 0, .6, L, 2.2, .7, K); BOX(f, 0, 0, 1.22, L + .02, 2.22, .08, Z);
  BOX(f, 0, .5, 1.3, L, 1.2, H - 1.3, K); BOX(f, 0, 0, H, L, 2.2, .35, K); BOX(f, 0, 0, H + .33, L + .02, 2.22, .06, Z);
  for (const sx of [-L / 2 + .05, L / 2 - .05]) BOX(f, sx, 0, 1.3, .1, 2.2, H - 1.3, K);
  BOX(f, 0, -.05, 1.3, L - .2, .05, H - 1.35, col('#3a3028')); BOX(f, 0, -1.25, 1.25, L - .1, .6, .07, col('#a8703a'));
  const g = new Frame(f.G, ...f.w(0, -1.4, 0), Math.atan2(f.sa, f.ca)); awning(g, L, .6, H - .35, c1, c2, pick(['rund', 'zacken', 'glatt', 'wellen', 'doppelt']), pick(['schraeg', 'gewoelbt']), pick(['breit', 'schmal']));
  BOX(f, 0, .6, H + .45, L * .62, .08, .55, Z); { const sw = Math.min(L * .29, 1.25); f.pic(-sw, sw, .555, H + .49, H + .96, 's_' + art); } light(f, 0, .45, H + .72, '#fff2c0', 1.1, 0);
  lantern(f, -L / 2 + .05, H + .05, -1); lantern(f, L / 2 - .05, H + .05, 1);
  if (sorte) for (let i = 0; i < Math.floor((L - .6) / .6); i++) crate(f, -L / 2 + .6 + i * .6, -1.25, 1.3, sorte, rr(-.05, .05));
  if (art === 'imbiss') { BOX(f, -1.2, .1, 1.3, 1.4, .6, .5, col('#5d636b')); BOX(f, -2.1, .6, H + .35, .2, .2, 1, col('#9aa1a8')); }
  if (art === 'kaffee') { BOX(f, -.6, -.6, 1.32, .6, .45, .65, col('#9aa1a8')); BOX(f, -.6, -.6, 1.97, .25, .25, .2, col('#d8382e')); }
  if (art === 'imbiss' || art === 'kaffee' || art === 'haehnchen') for (const u of [-1, 1]) { BOX(f, u, -3, 0, .08, .08, 1.05, col('#5d636b')); BOX(f, u, -3, 1.05, .7, .7, .05, col('#a8703a')); }
  return { w: L + .4, d: 3.2, boom: art === 'imbiss' || art === 'haehnchen' || art === 'kaffee' }; }
/* christmas (Runde 684): wooden huts of boards with a shingle roof, in two shapes - eaves or gable to the lane -, inside a picture of goods and a seller,
   a lit sign with a word, a fir garland, a chain of lights along the roof edge */
const BUDE = ['#9a5f2e', '#7a4a22', '#b07a40', '#6a3f20', '#8a3a28'], DACH = ['#6a4a2a', '#5a3a26', '#7a4a34', '#8a3028', '#3f5a40', '#4a4e58'], LICHT = ['#ffd27a', '#ff7a5a', '#fff2c0', '#7ad0ff', '#ffb04a'];
function girlande(f, A, B, lc, n) { const g1 = col('#2f6a34'), g2 = col('#3f8a3f'); /* from A to B: hanging fir twigs, lights between them */
  for (let i = 0; i < n; i++) { const p = t => [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t - Math.sin(t * Math.PI * 3) ** 2 * .1], a = p(i / n), b = p((i + 1) / n), m = p((i + .5) / n); f.poly([[a[0], a[1], a[2] + .05], [b[0], b[1], b[2] + .05], [m[0], m[1], m[2] - .16 - (i * 7 % 3) * .05]], i % 2 ? g1 : g2);
    f.poly([[a[0], a[1] - .02, a[2] + .1], [b[0], b[1] - .02, b[2] + .1], [b[0], b[1] - .02, b[2] - .08], [a[0], a[1] - .02, a[2] - .08]], i % 2 ? g2 : g1); BOX(f, m[0], m[1] - .06, m[2] - .04, .08, .05, .08, col(i % 4 === 3 ? pick(LICHT) : lc), null, true); if (i % 3 === 1) light(f, m[0], m[1] - .08, m[2], lc, .7, 0); } }
function bude(f, art) { const w = 3, H = 2.25, wood = col(pick(BUDE)), dk = col('#4a2c18'), snow = col('#f2f6fa'), roof = col(pick(DACH)), W = w / 2, lc = R() < .75 ? '#ffd27a' : pick(LICHT), trink = art === 'gluehwein' || art === 'punsch', giebel = R() < .5, v0 = -.5, v1 = 1.1;
  f.wall(-W, W, v0, v1, 0, .95, wood, -1); f.tex([W, v0, .95], [W, v1, .95], [W, v1, H], [W, v0, H], wood, -1); f.tex([-W, v1, .95], [-W, v0, .95], [-W, v0, H], [-W, v1, H], wood, -1); f.tex([W, v1, .95], [-W, v1, .95], [-W, v1, H], [W, v1, H], wood, -1);
  BOX(f, 0, -.62, .95, w + .1, .5, .07, dk); for (const s of [-1, 1]) BOX(f, s * (W - .07), v0 + .06, .95, .14, .12, H - .95, dk); f.pic(-W + .14, W - .14, v0 + .1, 1.02, H - .02, 'i_' + art);
  light(f, 0, -.9, 1.5, '#ffcf7a', 0, 3.4); light(f, 0, -.6, H - .3, '#ffd27a', 1.3, 0);
  const u1 = W + .3, sn = R() < .3 ? 0 : .35 + R() * .4;
  if (giebel) { const R0 = H + 1.25, e = -.95, b = v1 + .2, z = u => H - .1 + (R0 - H + .1) * (1 - Math.abs(u) / u1);
    for (const s of [-1, 1]) { f.tex(s < 0 ? [-u1, b, H - .1] : [u1, e, H - .1], s < 0 ? [-u1, e, H - .1] : [u1, b, H - .1], s < 0 ? [0, e, R0] : [0, b, R0], s < 0 ? [0, b, R0] : [0, e, R0], roof, -2);
      if (sn) { const us = s * u1 * sn, zs = z(us) + .05; f.quad([us, e - .01, zs], [us, b + .01, zs], [0, b + .01, R0 + .06], [0, e - .01, R0 + .06], snow); for (let k = 0; k < 4; k++) { const a = e + (k + .1 + R() * .3) * (b - e) / 4, c = a + .25 + R() * .25, un = us + s * (.15 + R() * .25); f.poly([[us, a, zs], [us, c, zs], [un, (a + c) / 2, z(un) + .04]], snow); } }
      f.poly([[s * u1, e, H - .1], [0, e, R0], [0, e, R0 - .2], [s * u1, e, H - .3]], dk); girlande(f, [s * (u1 - .05), e - .02, H - .22], [0, e - .02, R0 - .14], lc, 7); }
    f.quad([-W, v0, H], [W, v0, H], [0, v0, R0 - .12], [0, v0, R0 - .12], wood, [[0, 0, 1, -1], [w, 0, 1, -1], [W, 1.1, 1, -1], [W, 1.1, 1, -1]]); f.poly([[W, v1, H], [-W, v1, H], [0, v1, R0 - .12]], wood);
    f.pic(-.95, .95, v0 - .04, H + .02, H + .38, 's_' + art); light(f, 0, -.7, H + .2, '#fff2c0', 1, 0); if (R() < .6) { star(f, 0, e - .08, R0 + .16, .3); light(f, 0, e - .1, R0 + .16, '#ffe27a', 1.4, 0); } }
  else { const e = -.95, b = v1 + .35, m = (e + b) / 2, R0 = H + .95; f.tex([-u1, e, H], [u1, e, H], [u1, m, R0], [-u1, m, R0], roof, -2); f.tex([u1, b, H], [-u1, b, H], [-u1, m, R0], [u1, m, R0], roof, -2);
    if (sn) for (const s of [e, b]) { const t = v => R0 - .95 * Math.abs(v - m) / (b - m) + .05, vs = m + (s - m) * sn; f.quad([-u1 - .01, vs, t(vs)], [u1 + .01, vs, t(vs)], [u1 + .01, m, R0 + .07], [-u1 - .01, m, R0 + .07], snow); for (let k = 0; k < 6; k++) { const a = -u1 + (k + .1 + R() * .3) * u1 / 3, c = a + .25 + R() * .3, vn = vs + Math.sign(s - m) * (.12 + R() * .25); f.poly([[a, vs, t(vs)], [c, vs, t(vs)], [(a + c) / 2, vn, t(vn)]], snow); } }
    for (const s of [-1, 1]) f.poly([[s * W, v0, H], [s * W, v1, H], [s * W, m, R0 - .1]], wood); f.quad([-u1, e - .01, H - .14], [u1, e - .01, H - .14], [u1, e - .01, H + .04], [-u1, e - .01, H + .04], dk); girlande(f, [-u1, e - .03, H - .1], [u1, e - .03, H - .1], lc, 13);
    BOX(f, 0, e - .02, H + .1, 2.1, .06, .46, dk); f.pic(-.99, .99, e - .06, H + .14, H + .52, 's_' + art); light(f, 0, e - .1, H + .35, '#fff2c0', 1, 0); for (let i = 0; i < 9; i++) BOX(f, -u1 + .1 + i * (u1 * 2 - .2) / 8, m, R0 + .06, .08, .08, .08, col(lc), null, true); }
  light(f, 0, -.95, H - .1, lc, 0, 4.2);
  if (trink) for (const u of [-1.05, 1.05]) { BOX(f, u, -2.6, 0, .09, .09, 1.05, dk); f.poly([0, 1, 2, 3, 4, 5, 6, 7].map(i => [u + Math.cos(i / 8 * 6.283) * .4, -2.6 + Math.sin(i / 8 * 6.283) * .4, 1.08]), wood); BOX(f, u + .12, -2.65, 1.08, .1, .1, .14, col('#c8302a')); BOX(f, u - .15, -2.5, 1.08, .1, .1, .14, col('#2f5fa8')); }
  return { w: 3.6, d: 2.6 + (trink ? 1.6 : 0), boom: trink && R() < .5 }; }
function star(f, u, v, h, r) { const c = col('#ffe27a'), c2 = col('#ffc040'); for (let i = 0; i < 5; i++) { const a = Math.PI / 2 + i * 1.2566, p = (t, q) => [u + Math.cos(t) * q, v, h + Math.sin(t) * q]; f.poly([[u, v, h], p(a, r), p(a + .628, r * .42)], c, true); f.poly([[u, v, h], p(a, r), p(a - .628, r * .42)], c2, true); } }
/* Runde 684 (Nutzer: "dieser quadratische Weihnachtsbaum gefällt mir nicht"): a spruce of jagged hanging tiers - every tier a ring of twigs, light and dark by turns, snow on some tips -,
   lights wound round it in a spiral, a five-pointed star seen from all sides */
function tree(f, h) { const G = ['#1f5a30', '#2a6e38', '#38843f', '#4a9a48'].map(col), sn = col('#eef4fa'), N = 9, Rr = h * .29; BOX(f, 0, 0, 0, .5, .5, 1.3, col('#5a3a22')); f.poly([0, 1, 2, 3, 4, 5, 6, 7].map(i => [Math.cos(i / 8 * 6.283) * 1.1, Math.sin(i / 8 * 6.283) * 1.1, .32]), col('#a8322a')); for (let i = 0; i < 8; i++) { const a = i / 8 * 6.283, b = (i + 1) / 8 * 6.283; f.quad([Math.cos(a) * 1.1, Math.sin(a) * 1.1, 0], [Math.cos(b) * 1.1, Math.sin(b) * 1.1, 0], [Math.cos(b) * 1.1, Math.sin(b) * 1.1, .32], [Math.cos(a) * 1.1, Math.sin(a) * 1.1, .32], col(i % 2 ? '#8a2a22' : '#a8322a')); }
  const rad = z => Rr * Math.pow(Math.max(0, 1 - (z - .9) / (h - .9)), .85) + .1;
  for (let k = 0; k < N; k++) { const z = .9 + (h - 1.3) * k / N, top = z + (h - 1.3) / N * 2.1, r = rad(z), n = Math.max(7, 15 - k), a0 = k * .37;
    for (let i = 0; i < n; i++) { const a = a0 + i / n * 6.283, d = 3.1416 / n, q = r * (.86 + .28 * ((i * 7 + k * 5) % 4) / 3), tip = [Math.cos(a) * q, Math.sin(a) * q, z - .16 - .12 * ((i * 5 + k) % 3)], L = [Math.cos(a - d) * r * .66, Math.sin(a - d) * r * .66, z + .22], Rt = [Math.cos(a + d) * r * .66, Math.sin(a + d) * r * .66, z + .22], T = [0, 0, Math.min(h, top)], c = (i + k) % 3;
      f.poly([L, tip, T], G[c]); f.poly([tip, Rt, T], G[c + 1]); if ((i * 3 + k * 2) % 5 === 0) { const m = (p, t, y) => [p[0] * t, p[1] * t, p[2] + (T[2] - p[2]) * (1 - t) + y]; f.poly([m(tip, 1, .02), m(Rt, .86, .05), m(tip, .72, .04), m(L, .86, .05)], sn); } } }
  for (let i = 0; i < 64; i++) { const t = Math.sqrt((i + .5) / 64), z = h - .7 - t * (h - 1.7), a = i * 2.4, r = rad(z) * .93 + .06, lc = i % 4 ? '#ffd27a' : LICHT[(i >> 2) % 5]; BOX(f, Math.cos(a) * r, Math.sin(a) * r, z - .1, .15, .15, .15, col(lc), null, true); if (i % 2) light(f, Math.cos(a) * r, Math.sin(a) * r, z, lc, .75, 0); }
  star(f, 0, 0, h + .3, .55); star(new Frame(f.G, f.x, f.y, f.z, Math.atan2(f.sa, f.ca) + 1.571), 0, 0, h + .3, .55); light(f, 0, 0, h + .3, '#ffe27a', 2.4, 0); light(f, 0, 0, 3, '#ffd27a', 0, 6); }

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
    diffuseColor.rgb = d < .43 ? fc * (1.08 - d * .7) + (length(c + vec2(.14, .14)) < .1 ? vec3(.22) : vec3(0.0)) : fc * .38; }
  else if (vF.w < -.5) { /* boards and shingles in 7 cm pixels, plain from 45 m on (no flicker) */
    float fd = clamp(1.8 - length(cameraPosition - vWp) / 25.0, 0.0, 1.0); vec2 q = floor(vF.xy * 14.0 + .01); if (vF.w > -1.5) { } else if (vF.w < -2.5) q = q.yx;
    float br = vF.w > -1.5 || vF.w < -2.5 ? 3.0 : 4.0, row = floor(q.y / 4.0), cx = vF.w > -1.5 || vF.w < -2.5 ? q.x : q.x + mod(row, 2.0) * 2.0, id = floor(cx / br), gap = mod(cx, br) < .5 ? 1.0 : 0.0;
    float h = fract(sin(dot(vec2(id, vF.w < -1.5 && vF.w > -2.5 ? row : 1.0) + floor(vF.z), vec2(12.9898, 78.233))) * 43758.5); float s = .86 + .26 * h; if (vF.w < -1.5 && vF.w > -2.5) { gap *= .6; if (mod(q.y, 4.0) < .5) gap = 1.0; }
    diffuseColor.rgb *= mix(.93, s * (1.0 - .34 * gap), fd); }`); };
const matGlow = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
matGlow.onBeforeCompile = sh => { sh.uniforms.uDead = U.uDead; sh.uniforms.uNight = U.uNight; sh.uniforms.uAt = uAt;
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aS;\nattribute vec2 aU;\nvarying vec2 vU;\nuniform float uDead[240];').replace('#include <begin_vertex>', '#include <begin_vertex>\nvU = aU;\nif (uDead[int(aS + .5)] > .5) transformed = vec3(0.0, -9999.0, 0.0);');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uNight;\nuniform sampler2D uAt;\nvarying vec2 vU;').replace('#include <color_fragment>', '#include <color_fragment>\nif (vU.x >= 0.0) diffuseColor.rgb = pow(texture2D(uAt, vU).rgb, mix(vec3(1.0), vec3(1.0, 1.25, 1.7), uNight)) * mix(.96, 1.12, uNight); else diffuseColor.rgb = pow(diffuseColor.rgb, mix(vec3(1.0), vec3(1.0, 1.6, 3.0), uNight)) * mix(.9, 1.12, uNight); /* saturated at night: the blue night grading of the post pass would turn pale warm light white (like the windows) */'); };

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
/* Runde 684 (Nutzer: "Märkte bauen sich teilweise einfach im Kreis auf und passen sich nicht an die Plätze an ... Splines über die Plätze legen"):
   three of four weekly markets are only a point in the map data; they got a circle of 26 m with a ring of stalls. Now every market reads the ground:
   1. area(): the free ground round the point (no house, carriageway, water; inside the outline where there is one) on a 1.25 m grid; from a point the
      connected open space is taken, passages narrower than ~6 m do not count.
   2. sweep(): cuts across the square every 1.5 m along its main direction (the direction of its edges, or its long axis) give two edge lines, smoothed;
      the lanes run between them and bend, widen and narrow with the square. Stalls stand on both sides of each lane, with a cross passage every ~24 m.
   3. an L-shaped or branching square: what the first sweep left over gets its own sweep.
   A market smaller than its square is a scaled copy of the square's shape (m), not a disc round its middle. */
const GC = 1.25;
function area(S) { const R0 = S.P ? 75 : 45; let ax = S.x - R0, bx = S.x + R0, az = S.z - R0, bz = S.z + R0; if (S.P) { ax = Math.max(ax, SBOX[0]); bx = Math.min(bx, SBOX[1]); az = Math.max(az, SBOX[2]); bz = Math.min(bz, SBOX[3]); }
  const nx = Math.max(1, Math.ceil((bx - ax) / GC)) + 2, nz = Math.max(1, Math.ceil((bz - az) / GC)) + 2, M = new Uint8Array(nx * nz), D = new Float32Array(nx * nz); ax -= GC; az -= GC;
  for (let j = 1; j < nz - 1; j++) for (let i = 1; i < nx - 1; i++) { const x = ax + (i + .5) * GC, z = az + (j + .5) * GC; if ((S.P ? X.inPoly(x, z, S.P) : Math.hypot(x - S.x, z - S.z) < R0) && freeAt(x, z)) M[j * nx + i] = 1; }
  const A = { nx, nz, ax, az, M, D }; dist(A);
  if (!S.P) { let ok = false; for (const w of [3.2, 2]) { /* the open space the point lies in (or the nearest one) */ let best = -1, bd = 30; for (let k = 0; k < M.length; k++) if (M[k] && D[k] >= w) { const d = Math.hypot(ax + (k % nx + .5) * GC - S.x, az + ((k / nx | 0) + .5) * GC - S.z); if (d < bd) { bd = d; best = k; } }
      if (best < 0) continue; const on = new Uint8Array(M.length); let q = [best]; on[best] = 1; while (q.length) { const k = q.pop(); for (const o of [1, -1, nx, -nx]) if (!on[k + o] && M[k + o] && D[k + o] >= w) { on[k + o] = 1; q.push(k + o); } }
      q = []; for (let k = 0; k < on.length; k++) if (on[k]) q.push(k); for (let r = Math.ceil(w / GC) + 1; r > 0; r--) { const q2 = []; for (const k of q) for (const o of [1, -1, nx, -nx]) if (!on[k + o] && M[k + o]) { on[k + o] = 1; q2.push(k + o); } q = q2; }
      A.M = on; ok = true; break; }
    if (!ok) return null; dist(A); }
  return A; }
function dist(A) { const { nx, nz, M, D } = A, g = GC * 1.414; for (let k = 0; k < M.length; k++) D[k] = M[k] ? 1e3 : 0; /* distance to the edge (two passes) */
  for (let j = 1; j < nz - 1; j++) for (let i = 1; i < nx - 1; i++) { const k = j * nx + i; if (M[k]) D[k] = Math.min(D[k], D[k - 1] + GC, D[k - nx] + GC, D[k - nx - 1] + g, D[k - nx + 1] + g); }
  for (let j = nz - 2; j > 0; j--) for (let i = nx - 2; i > 0; i--) { const k = j * nx + i; if (M[k]) D[k] = Math.min(D[k], D[k + 1] + GC, D[k + nx] + GC, D[k + nx + 1] + g, D[k + nx - 1] + g); } }
/* the directions worth trying: along and across the edges of the square, and its long axis when it is clearly long */
function dirsOf(A) { const { nx, M, D } = A, H = new Float32Array(45); let n = 0, sx = 0, sz = 0, xx = 0, zz = 0, xz = 0;
  for (let k = nx; k < M.length - nx; k++) if (M[k]) { const x = k % nx, z = k / nx | 0; n++; sx += x; sz += z; xx += x * x; zz += z * z; xz += x * z;
    if (D[k] > 1.5 && D[k] < 5) { const gx = D[k + 1] - D[k - 1], gz = D[k + nx] - D[k - nx]; if (Math.hypot(gx, gz) > 1) H[Math.floor((Math.atan2(gx, gz) + 7) % (Math.PI / 2) / (Math.PI / 2) * 45) % 45]++; } }
  let b = 0, bs = -1; for (let i = 0; i < 45; i++) { let s = 0; for (let o = -3; o <= 3; o++) s += H[(i + o + 45) % 45] * (4 - Math.abs(o)); if (s > bs) { bs = s; b = i; } }
  let t = 0, tw = 0; for (let o = -3; o <= 3; o++) { const w = H[(b + o + 45) % 45]; t += w * o; tw += w; } const a = ((b + .5 + (tw ? t / tw : 0)) / 45) * Math.PI / 2 - 7 % (Math.PI / 2), out = [a, a + Math.PI / 2];
  xx = xx / n - (sx / n) ** 2; zz = zz / n - (sz / n) ** 2; xz = xz / n - sx / n * sz / n; const q = Math.hypot((xx - zz) / 2, xz), m = (xx + zz) / 2; if ((m + q) / Math.max(.1, m - q) > 3) out.push(Math.PI / 2 - .5 * Math.atan2(2 * xz, xx - zz));
  return out; }
/* cut lines across direction a, starting at F: the two edges of the square along it, smoothed */
function sweep(A, F, a) { const { nx, nz, ax, az, M } = A, us = Math.sin(a), uc = Math.cos(a), DS = 1.5;
  const at = (s, v) => { const i = Math.floor((F[0] + us * s + uc * v - ax) / GC), j = Math.floor((F[1] + uc * s - us * v - az) / GC); return i >= 0 && j >= 0 && i < nx && j < nz && M[j * nx + i]; };
  const cut = (s, p) => { let l = null, best = null, bo = p ? 5 : -1e9; const end = () => { if (!l) return; const o = p ? Math.min(l[1], p[1]) - Math.max(l[0], p[0]) : -Math.max(l[0], -l[1], 0) * 10 + (l[1] - l[0]) * .1; if (o > bo) { bo = o; best = l; } l = null; };
    for (let v = -100; v <= 100; v += GC) if (at(s, v)) { if (l && v - l[1] <= 6) l[1] = v; else { end(); l = [v, v]; } } end(); return best && best[1] - best[0] >= 5 ? best : null; };
  const c0 = cut(0, null); if (!c0) return null; const L = [c0]; let i0 = 0; for (let p = c0, k = 1; k < 70 && (p = cut(k * DS, p)); k++) L.push(p); for (let p = c0, k = 1; k < 70 && (p = cut(-k * DS, p)); k++) { L.unshift(p); i0++; }
  const sm = e => { const v = L.map(q => q[e]), n = v.length, md = v.map((_, i) => { const w = Math.min(7, i, n - 1 - i), t = v.slice(i - w, i + w + 1).sort((p, q) => p - q); return t[t.length >> 1]; }); return md.map((_, i) => { const w = Math.min(4, i, n - 1 - i); let s = 0; for (let k = i - w; k <= i + w; k++) s += md[k]; return s / (2 * w + 1); }); };
  const lo = sm(0), hi = sm(1), w = hi.map((h, i) => h - lo[i]).sort((p, q) => p - q);
  return { lo, hi, i0, DS, F, us, uc, len: (L.length - 1) * DS, w: w[w.length >> 1], pt: (s, v) => [F[0] + us * s + uc * v, F[1] + uc * s - us * v] }; }
function layout(S) { TREEG = ROADG = null; { let a = S.x - (S.r || 0), b = S.x + (S.r || 0), c = S.z - (S.r || 0), d = S.z + (S.r || 0); if (S.P) for (let i = 0; i < S.P.length; i += 2) { a = Math.min(a, S.P[i]); b = Math.max(b, S.P[i]); c = Math.min(c, S.P[i + 1]); d = Math.max(d, S.P[i + 1]); } else { a = S.x - 45; b = S.x + 45; c = S.z - 45; d = S.z + 45; } SBOX = [a, b, c, d]; }
  const A = area(S); if (!A) return []; const cap = S.kind === 'x' ? 26 : 28, aisle = S.kind === 'x' ? 4.8 : 4.2, MOD = aisle + 6.6, cell = k => [A.ax + (k % A.nx + .5) * GC, A.az + ((k / A.nx | 0) + .5) * GC];
  const inA = (x, z) => { const i = Math.floor((x - A.ax) / GC), j = Math.floor((z - A.az) / GC); return i >= 0 && j >= 0 && i < A.nx && j < A.nz && A.M[j * A.nx + i]; }, M0 = A.M.slice();
  const inM = (x, z) => { const i = Math.floor((x - A.ax) / GC), j = Math.floor((z - A.az) / GC); return i >= 0 && j >= 0 && i < A.nx && j < A.nz && M0[j * A.nx + i]; };
  let T = null; const fits = (x, z, a) => { const ca = Math.cos(a), sa = Math.sin(a); let hmin = 1e9, hmax = -1e9; if (T && Math.hypot(x - T[0], z - T[1]) < 5.4) return false;
    for (const [du, dv] of [[-1.7, -1.6], [1.7, -1.6], [-1.7, 1.6], [1.7, 1.6], [0, 0], [0, -3]]) { const px = x + du * ca + dv * sa, pz = z - du * sa + dv * ca; if (!inM(px, pz) || !freeAt(px, pz)) return false; if (du === 0 && dv === 0 && treeNear(px, pz, 2.8)) return false; const h = X.terrainH(px, pz); hmin = Math.min(hmin, h); hmax = Math.max(hmax, h); }
    return hmax - hmin < .9; };
  const clear = (L, x, z, a, g) => { const fx0 = -Math.sin(a), fz0 = -Math.cos(a), fx = x + fx0 * 2.6, fz = z + fz0 * 2.6;
    for (const o of L) { const d = Math.hypot(o.x - x, o.z - z); if (d < 3.1) return false; if (d > 9) continue;
      const b2b = fx0 * -Math.sin(o.a) + fz0 * -Math.cos(o.a) < -.8 && (o.x - x) * fx0 + (o.z - z) * fz0 < -2.5; /* back to back: the other stands behind me */
      if (d < (o.g === g ? 3.4 : 5.6) && !b2b) return false; const ox = o.x - Math.sin(o.a) * 2.6, oz = o.z - Math.cos(o.a) * 2.6;
      if (Math.hypot(ox - x, oz - z) < 2.9 || Math.hypot(fx - o.x, fz - o.z) < 2.9) return false; } return true; };
  /* the stalls along the lanes of one sweep */
  const rows = (W, old, no) => { const L = old.slice(), n = W.lo.length, at = (A, s) => { const q = Math.max(0, Math.min(n - 1.001, s / W.DS)), i = q | 0; return A[i] + (A[Math.min(n - 1, i + 1)] - A[i]) * (q - i); };
    const N = Math.max(1, Math.floor((W.w - 1.5) / MOD)), one = W.w < aisle + 7.4, s0 = -W.i0 * W.DS, mid = Math.max(Math.min(-s0, W.len - 14), Math.min(14, W.len / 2)); /* the middle of the market: the widest place, not the middle of a long arm */
    for (let j = 0; j < N; j++) for (const sd of one ? [-1] : [-1, 1]) { const g = no + ':' + j + ':' + sd;
      const vAt = s => { const lo = at(W.lo, s), hi = at(W.hi, s); if (one) return lo + 2.3; const p = Math.max(MOD - .2, Math.min(MOD + 2.5, (hi - lo - 1.5) / N)); return (lo + hi) / 2 + (j - (N - 1) / 2) * p + sd * (aisle / 2 + 1.6); };
      let u = 0, next = 1.9 + R() * .6, pv = vAt(0); for (let s = .25; s < W.len; s += .25) { const v = vAt(s); u += Math.hypot(.25, v - pv); pv = v; if (u < next) continue;
        if (!one && Math.abs(((s - mid) % 24 + 36) % 24 - 12) > 10.4 && W.len > 30) continue; /* cross passage through all lanes */
        const dv = (vAt(s + 1) - vAt(s - 1)) / 2, l = Math.hypot(1, dv), k = one ? 1 : -sd; /* the front looks into the lane, square to its line */
        const nx = (W.uc - W.us * dv) / l * k, nz = (-W.us - W.uc * dv) / l * k, [x, z] = W.pt(s0 + s, v), a = Math.atan2(-nx, -nz) + (R() - .5) * .06;
        if (fits(x, z, a) && clear(L, x, z, a, g)) { const lo = at(W.lo, s), hi = at(W.hi, s); L.push({ x, z, a, g, row: g, side: 0, u, m: no + Math.max(Math.abs(s - mid) / (W.len / 2 + 1), Math.abs(v - Math.max(lo + 9, Math.min(hi - 9, 0)) * (hi - lo > 18) - (hi - lo > 18 ? 0 : (lo + hi) / 2)) / ((hi - lo) / 2 + 1)) }); next = u + 3.45 + (R() < .06 ? 1.8 : 0); } } }
    return L; };
  let L = [], F = null; for (let no = 0; no < 3 && L.length < cap; no++) { let b = -1, bs = no ? 4 : 1.5, cnt = 0, cx = 0, cz = 0; for (let k = 0; k < A.M.length; k++) if (A.M[k]) { const c = cell(k); cx += c[0]; cz += c[1]; cnt++; } if (cnt * GC * GC < 90) break; cx /= cnt; cz /= cnt;
    for (let k = 0; k < A.M.length; k++) if (A.D[k] > 1.5) { const c = cell(k), v = Math.min(A.D[k], 30) - Math.hypot(c[0] - cx, c[1] - cz) * .15 + (no ? 6 : 40) - (!no && S.kind === 'x' && treeNear(c[0], c[1], 5) ? 12 : 0); /* where the square is widest; the fir stands clear of other trees */ if (v > bs) { bs = v; b = k; } } if (b < 0) break;
    const f = cell(b); if (!no) { F = f; if (S.kind === 'x' && BAUM) T = f; }
    let best = null, sc = -1; for (const a of dirsOf(A)) { const W = sweep(A, f, a); if (!W) continue; const n = rows(W, L, no), q = Math.min(cap, n.length) + Math.min(4, W.len / Math.max(8, W.w) * 1.5); if (q > sc) { sc = q; best = [W, n]; } }
    if (!best) break; const W = best[0]; L = best[1];
    for (let k = 0; k < A.M.length; k++) if (A.M[k]) { const c = cell(k), dx = c[0] - W.F[0], dz = c[1] - W.F[1], s = dx * W.us + dz * W.uc, v = dx * W.uc - dz * W.us, i = Math.round(s / W.DS) + W.i0; if (i >= 0 && i < W.lo.length && v > W.lo[i] - 2 && v < W.hi[i] + 2) A.M[k] = 0; } dist(A); }
  L.F = F; return L; }

function buildMarket(S, base) { const G = new Geo(), slots = layout(S), items = []; if (slots.length < 3) return null;
  sheet(); const cap = S.kind === 'x' ? 26 : 28, i0 = R() * 10 | 0, ART = XART.map((_, i) => XART[(i + i0) % 10]); let wag = 0;
  /* a market smaller than its square: the inner part of its shape, then in row order (wagons need two neighbours in a row) */
  const used = slots.slice().sort((a, b) => a.m - b.m).slice(0, cap).sort((a, b) => (a.row < b.row ? -1 : a.row > b.row ? 1 : 0) || a.u - b.u);
  for (let i = 0; i < used.length; i++) { let sl = used[i]; G.si = base + items.length; let info, f;
    const nx = used[i + 1], pair = S.kind !== 'x' && wag < 3 && i % 7 === 3 && nx && nx.row === sl.row && nx.side === sl.side && Math.abs(nx.u - sl.u) < 4;
    if (pair) { sl = Object.assign({}, sl, { x: (sl.x + nx.x) / 2, z: (sl.z + nx.z) / 2 }); i++; }   /* a wagon takes two places and stands between them */
    const y = X.terrainH(sl.x, sl.z); f = new Frame(G, sl.x, y, sl.z, sl.a);
    if (S.kind === 'x') info = bude(f, ART[i % ART.length]); else if (pair) { info = wagon(f, pick(Object.keys(WAGEN))); wag++; } else info = R() < .22 ? schirm(f) : stall(f, R);
    items.push(Object.assign({ x: sl.x, z: sl.z, y, a: sl.a, dead: 0, people: [] }, info)); }
  if (S.kind === 'x') { let tx = 1e9, tz = 1e9; if (BAUM) { G.si = base + items.length; tx = slots.F ? slots.F[0] : S.x, tz = slots.F ? slots.F[1] : S.z; if (!freeAt(tx, tz) || used.some(s => Math.hypot(s.x - tx, s.z - tz) < 4.6)) { for (const s of used) { const px = s.x - Math.sin(s.a) * 3.5, pz = s.z - Math.cos(s.a) * 3.5; if (freeAt(px, pz) && !used.some(o => Math.hypot(o.x - px, o.z - pz) < 3.2)) { tx = px; tz = pz; break; } } }
    tree(new Frame(G, tx, X.terrainH(tx, tz), tz, 0), 9); items.push({ x: tx, z: tz, y: X.terrainH(tx, tz), a: 0, w: 4, d: 4, boom: false, dead: 0, people: [], tree: 1 }); }
    const chain = (ax, ay, az, bx, by, bz, c, sag) => { for (let k = 0; k <= 14; k++) { const t = k / 14, x = ax + (bx - ax) * t, z = az + (bz - az) * t, yy = ay + (by - ay) * t - Math.sin(t * Math.PI) * sag;
      for (const [p, q] of [[.06, 0], [0, .06]]) { G.tri([x - p, yy, z - q], [x, yy - .06, z], [x + p, yy, z + q], c, null, true); G.tri([x - p, yy, z - q], [x + p, yy, z + q], [x, yy + .06, z], c, null, true); } } };
    /* chains of lights: across the aisles between huts facing each other, and like a star from the tree top to every third hut */
    used.forEach((a, i) => { const fa = [-Math.sin(a.a), -Math.cos(a.a)]; G.si = base + i;
      const b = used.find(o => { if (o === a) return false; const d = Math.hypot(o.x - a.x, o.z - a.z); return d > 4.5 && d < 11 && fa[0] * -Math.sin(o.a) + fa[1] * -Math.cos(o.a) < -.6 && ((o.x - a.x) * fa[0] + (o.z - a.z) * fa[1]) > 3; });
      if (b && i % 2 === 0) chain(a.x, X.terrainH(a.x, a.z) + 3.4, a.z, b.x, X.terrainH(b.x, b.z) + 3.4, b.z, col(pick(LICHT)), .7);
      if (i % 2 === 0 && Math.hypot(a.x - tx, a.z - tz) < 15) { const ty = X.terrainH(tx, tz); chain(tx, ty + 8, tz, a.x - fa[0] * .9, X.terrainH(a.x, a.z) + 3.2, a.z - fa[1] * .9, col(pick(LICHT)), .4); } }); }
  const mk = (p, n, c, s, f, mat, uv) => { if (!p.length) return null; const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); if (n) g.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3)); g.setAttribute('aS', new THREE.Float32BufferAttribute(s, 1)); if (f) g.setAttribute('aF', new THREE.Float32BufferAttribute(f, 4)); if (uv) g.setAttribute('aU', new THREE.Float32BufferAttribute(uv, 2)); g.computeBoundingSphere();
    const m = new THREE.Mesh(g, mat); m.frustumCulled = true; X.scene.add(m); return m; };
  const body = mk(G.p, G.n, G.c, G.s, G.f, matBody), glow = mk(G.gp, null, G.gc, G.gs, null, matGlow, G.gu);
  const lights = mkLights(G.L);
  const PS = window.HXPASS; if (PS && PS.add) for (const it of items) { if (it.tree) continue; const bx = it.x + Math.sin(it.a) * .75, bz = it.z + Math.cos(it.a) * .75; /* merchant behind, customers in front */
    const m = S.kind === 'x' ? null : PS.add({ x: bx, z: bz, h: it.a + Math.PI, v: 0, stat: true, markt: 1 }); /* the huts have a painted seller */ if (m) it.people.push(m);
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
    const all = [], sq = []; for (const els of cells.values()) { all.push(...sitesFor(els)); for (const e of els) if (e.sq && e.poly) sq.push(e); }
    const squareAt = (la, lo) => sq.find(e => Math.abs(e.lat - la) < .004 && Math.abs(e.lon - lo) < .006 && X.inPoly(la, lo, e.poly)); /* a market mapped as a point on a named square takes its outline */ const seen = new Set();
    MK.sites = all.filter(s => !seen.has(s.id) && seen.add(s.id)).map(s => { const L = HXGO.toLocal(s.lat, s.lon); let P = null, r = 26; if (!s.poly) { const q = squareAt(s.lat, s.lon); if (q) s = Object.assign({}, s, { poly: q.poly }); }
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
