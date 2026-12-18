/* HoodExplorer data worker
 * Loads and turns live data into ready-to-draw geometry, off the main thread:
 *  - OpenFreeMap vector tiles (z14): ground, roads, water, parks, trees, building footprints (collision, fallback buildings)
 *  - basemap.de LoD2 (Germany): real 3D buildings with real roof shapes
 *  - Overpass API (lazy, low priority): building:colour / roof:colour to recolour LoD2 buildings
 * Everything fetched is cached in IndexedDB, so a second start is almost instant.
 */
'use strict';
importScripts((self.HX_HELFER || '') + 'gemeinsam.js?v=1308'); /* Runde 462: shared with the game */
try { importScripts((self.HX_HELFER || '') + 'lib/earcut.min.js?v=2.2.4'); } catch (e) { importScripts('https://cdn.jsdelivr.net/npm/earcut@2.2.4/dist/earcut.min.js'); } // Runde 121: local copy first, CDN as fallback
const HELFER = !!self.HX_HELFER; /* Runde 338: a helper worker only lays ground (drape); started from a small blob that sets HX_HELFER = base address */ if (HELFER) { const f0 = self.fetch.bind(self); self.fetch = (u, o) => f0(typeof u === 'string' && !/^[a-z]+:/i.test(u) ? self.HX_HELFER + u : u, o); } /* Runde 340: relative addresses from the page folder (a helper runs from a blob) */ importScripts((self.HX_HELFER || '') + 'ausfall.js?v=1308'); importScripts((self.HX_HELFER || '') + 'sonderbau.js?v=1308'); // Runde 206: Sonderbau-Baukasten // Runde 120: ?ausfall=... test switch (does nothing without it)

const R = 6378137, WORLD = 2 * Math.PI * R, HALF = WORLD / 2;
let TILEJSON = 'https://tiles.openfreemap.org/planet';
/* Source registry (daten/quellen.json): world-wide base sources plus optional regional upgrades with automatic fallback */
let QUELLEN = null, MATSTAT = null;
async function quellen() {
  if (QUELLEN) return QUELLEN;
  try { QUELLEN = await (await fetch('daten/quellen.json?v=1308')).json(); } catch (e) { QUELLEN = { basis: {}, regionen: [] }; }
  if (QUELLEN.basis && QUELLEN.basis.karte && QUELLEN.basis.karte.url) TILEJSON = QUELLEN.basis.karte.url;
  const mq = QUELLEN.basis && QUELLEN.basis.material;
  if (mq) try { MATSTAT = await (await fetch(mq.pfad)).json(); } catch (e) { MATSTAT = null; }
  return QUELLEN;
}
function quelle(kind, lat, lon) { // first region that has this kind of data for the place, else null (= use the fallback)
  for (const r of (QUELLEN && QUELLEN.regionen) || []) { const b = r.bbox; if (r[kind] && lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3]) return r[kind]; }
  return null;
}
function quellenAlle(kind, lat, lon) { // all regions with this kind of data for the place, in registry order
  return ((QUELLEN && QUELLEN.regionen) || []).filter(r => { const b = r.bbox; return r[kind] && lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3]; }).map(r => r[kind]);
}
/* Runde 161: tile packs. The precomputed tiles (osm, strassen, baeume, zensus) lie in regional packs <dir>pak/<rx>_<ry>.pak
   (16 × 16 tiles, werkzeuge/pakete.py) instead of ~280 000 single files: 'HXPK', n, n × [x%16, y%16, flags, 0, offset, length],
   then the data (deflate-raw when flags & 1; equal tiles stored once). The index comes with one range request (8 KB), then
   exactly the bytes of one tile. A server without range requests sends the whole pack (a few hundred KB) - kept for the region.
   No pack (404): the old single file is fetched as before. Result like fetch: { ok, status, buf } */
const PAKS = new Map();
function pakOpen(dir, rk) {
  const key = dir + rk;
  if (!PAKS.has(key)) PAKS.set(key, (async () => {
    const url = dir + 'pak/' + rk + '.pak?v=' + (/osm\/?$/.test(dir) ? 529 : 1); /* Runde 245/248/499/529: new OSM packs (499: record points inside their building; 529: shelter flag of stops) - never mix an old cached directory with new data */
    let r = await fetch(url, { headers: { Range: 'bytes=0-8191' } });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('HTTP ' + r.status);
    let buf = await r.arrayBuffer(), full = r.status === 200 ? buf : null, dv = new DataView(buf);
    if (buf.byteLength < 8 || dv.getUint32(0, true) !== 0x4b505848) return null; // 'HXPK'
    const n = dv.getUint32(4, true), need = 8 + n * 12;
    if (!full && buf.byteLength < need) { r = await fetch(url, { headers: { Range: 'bytes=0-' + (need - 1) } }); buf = await r.arrayBuffer(); if (r.status === 200) full = buf; dv = new DataView(buf); }
    const idx = new Map();
    for (let i = 0; i < n; i++) { const o = 8 + i * 12; idx.set(dv.getUint8(o) + '_' + dv.getUint8(o + 1), [dv.getUint32(o + 4, true), dv.getUint32(o + 8, true), dv.getUint8(o + 2)]); }
    return { url, idx, full };
  })().catch(e => { PAKS.delete(key); throw e; }));
  return PAKS.get(key);
}
async function inflate(u8) { return new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer(); }
async function tileGet(dir, k, single) { // single: URL of the old single file (fallback)
  const [a, b] = k.split('_').map(Number), rk = Math.floor(a / 16) + '_' + Math.floor(b / 16), lk = (a - Math.floor(a / 16) * 16) + '_' + (b - Math.floor(b / 16) * 16);
  const P = await pakOpen(dir, rk);
  if (!P) { const r = await fetch(single); return { ok: r.ok, status: r.status, buf: r.ok ? await r.arrayBuffer() : null }; }
  const e = P.idx.get(lk); if (!e) return { ok: false, status: 404, buf: null };
  const [off, len, fl] = e; if (!len) return { ok: true, status: 200, buf: new ArrayBuffer(0) };
  let u8;
  if (P.full) u8 = new Uint8Array(P.full, off, len);
  else { const r = await fetch(P.url, { headers: { Range: 'bytes=' + off + '-' + (off + len - 1) } }); if (!r.ok) throw new Error('HTTP ' + r.status);
    const ab = await r.arrayBuffer(); if (r.status === 200) { P.full = ab; u8 = new Uint8Array(ab, off, len); } else u8 = new Uint8Array(ab); }
  return { ok: true, status: 200, buf: fl & 1 ? await inflate(u8) : u8.slice().buffer };
}
const quelleLocal = (kind, x, z) => { const ll = toLatLon(x, z); return quelle(kind, ll[0], ll[1]); };
const quelleMerc = (kind, X, Y) => quelle(kind, Math.atan(Math.sinh(Y / 6378137)) * 180 / Math.PI, X / 6378137 * 180 / Math.PI);
let L2BASE = 'https://sgx.geodatenzentrum.de/gdz_basemapde_3d_gebaeude/';
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
const Z = 14;
let MVT_RADIUS = 750, MVT_DROP = 2600; // drop distance must exceed radius + half a tile diagonal (~1.1 km), otherwise edge tiles load in a loop   // real metres
let L2_RADIUS = 450, L2_DROP = 1000;
/* Runde 426: kind of deck the bridge piece being draped belongs to (1 path, 2 track, 3 carriageway; 0 any) - see bridgeG.elev */
let DRAPE_TAG = 0;

let O = null;                 // origin {X0, Y0, c}
const lx = X => (X - O.X0) * O.c, lz = Y => -(Y - O.Y0) * O.c;
/* Runde 548 (Nutzer: "nach der Fahrt andere Hausfarben als beim frischen Laden am selben Ort"): a cell of about m metres fixed to the earth
   (mercator, not to the start point) - local x/z start at the start point, so cells counted in them moved with every start */
const gcell = (x, z, m) => Math.floor((x / O.c + O.X0) / (m * 1.6)) + ':' + Math.floor((-z / O.c + O.Y0) / (m * 1.6));
const merc = (lat, lon) => ({ X: lon * Math.PI / 180 * R, Y: Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) * R });

/* ------------------------------------------------------------ cache */
let dbP = null;
function db() {
  if (!dbP) dbP = new Promise(res => {
    try {
      const r = indexedDB.open('hoodexplorer', 3);
      r.onupgradeneeded = e => { const d = r.result; if (!d.objectStoreNames.contains('files')) d.createObjectStore('files');
        /* Runde 224: 'meta' holds time of last use and size per entry, so the cache can be kept small without reading the data itself.
           Entries from before (no size known) are dropped once - they are fetched again when needed. */
        if (!d.objectStoreNames.contains('meta')) { d.createObjectStore('meta'); if (e.oldVersion) r.transaction.objectStore('files').clear(); } };
      r.onsuccess = () => { const d = r.result; d.onversionchange = () => { d.close(); dbP = null; }; res(d); }; r.onerror = () => res(null); r.onblocked = () => res(null); // Runde 224: a newer tab may upgrade
    } catch (e) { res(null); }
    setTimeout(() => res(null), 4000); // Runde 77: a cache that never answers must not stop the loading
  });
  return dbP;
}
async function cget(k, ttl) {
  const d = await db(); if (!d) return null;
  return new Promise(res => {
    setTimeout(() => res(null), 3000); // Runde 77: phone with a full or stuck storage - fetch it from the net instead of waiting for ever
    try {
      const q = d.transaction('files').objectStore('files').get(k);
      q.onsuccess = () => { const v = q.result, ok = v && Date.now() - v.t < (ttl || 14 * 864e5); res(ok ? v.d : null); if (ok) touch(k); };
      q.onerror = () => res(null);
    } catch (e) { res(null); }
  });
}
async function cput(k, v) { const d = await db(); if (!d) return; const s = csize(v);
  try { const tx = d.transaction(['files', 'meta'], 'readwrite'); tx.objectStore('files').put({ t: Date.now(), d: v }, k); tx.objectStore('meta').put({ t: Date.now(), s }, k);
    tx.onerror = e => { if (e.target && e.target.error && e.target.error.name === 'QuotaExceededError') tidy(true); };
    CW += s; if (CW > 25e6) tidy(); } catch (e) { tidy(true); } }
/* Runde 224: the browser cache is kept small - at most 5 % of what the browser allows this site, between 40 and 250 MB (a phone with
   little free space gets less). Tidied 20 s after the start and after every 25 MB written (at most every 2 minutes): entries not used
   for 60 days go, then the longest unused ones until it is under three quarters of the limit. Data only - never anything of the user. */
let CW = 0, tidyAt = 0, tidyRun = false;
function csize(v, n = { c: 0 }) { if (v == null) return 8; if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return v.byteLength; if (typeof v === 'string') return v.length * 2; if (typeof v !== 'object') return 8;
  if (++n.c > 200000) return 64; let s = 16; if (Array.isArray(v)) for (const x of v) s += csize(x, n); else for (const k in v) s += k.length * 2 + csize(v[k], n); return s; }
const touched = new Set();
async function touch(k) { if (touched.has(k)) return; touched.add(k); const d = await db(); if (!d) return; // last use, once per session and entry
  try { const st = d.transaction('meta', 'readwrite').objectStore('meta'), q = st.get(k); q.onsuccess = () => { if (q.result) st.put({ t: Date.now(), s: q.result.s }, k); }; } catch (e) { } }
async function tidy(force) {
  if (tidyRun || (!force && Date.now() - tidyAt < 120000)) return; tidyRun = true; tidyAt = Date.now(); CW = 0;
  try { const d = await db(); if (!d) return;
    let quota = 0; try { quota = (await navigator.storage.estimate()).quota || 0; } catch (e) { }
    const LIMIT = Math.max(40e6, Math.min(250e6, quota ? quota * .05 : 100e6)) * (force ? .6 : 1);
    const all = await new Promise(res => { const out = []; try { const c = d.transaction('meta').objectStore('meta').openCursor(); c.onsuccess = () => { const r = c.result; if (!r) return res(out); out.push([r.key, r.value.t, r.value.s || 0]); r.continue(); }; c.onerror = () => res(out); } catch (e) { res(out); } });
    let sum = 0; for (const e of all) sum += e[2]; all.sort((a, b) => a[1] - b[1]);
    const old = Date.now() - 60 * 864e5, del = [], trim = sum > LIMIT; for (const e of all) if (e[1] < old || (trim && sum > LIMIT * .75)) { del.push(e[0]); sum -= e[2]; }
    if (del.length) await new Promise(res => { try { const tx = d.transaction(['files', 'meta'], 'readwrite'), f = tx.objectStore('files'), m = tx.objectStore('meta'); for (const k of del) { f.delete(k); m.delete(k); } tx.oncomplete = tx.onerror = tx.onabort = () => res(); } catch (e) { res(); } });
    post({ type: 'info', msg: 'Cache ' + Math.round(sum / 1e6) + ' MB von ' + Math.round(LIMIT / 1e6) + ' MB, ' + del.length + ' alte Eintraege entfernt' });
  } catch (e) { } finally { tidyRun = false; } }
if (!HELFER) setTimeout(() => tidy(), 20000);
/* Runde 60 (phone: no streets after walking on, "Lade Daten" for ever): a request that never answers held one of the 3 load slots for
   good - every fetch of the worker gives up after 45 s */
{ const _f = self.fetch.bind(self); self.fetch = (url, opt = {}) => { if (opt.signal || typeof AbortController === 'undefined') return _f(url, opt); const ac = new AbortController(), t = setTimeout(() => ac.abort(), 45000);
    return _f(url, Object.assign({}, opt, { signal: ac.signal })).then(r => { clearTimeout(t); return r; }, e => { clearTimeout(t); throw e; }); }; }
const mvtFail = new Map(); // tile key -> { n, until }: failed map tiles are tried again after 5, 10, 20 ... s (at most 6 times)
/* Runde 120 (simulated hanging map server): every data request gets 20 s for its answer (headers), then it fails and is retried later -
   before, a hanging server held its queue slot until the 60 s watchdog */
async function fetchOk(url, opt) { let t = 0; if (!opt || !opt.signal) { const c = new AbortController(); t = setTimeout(() => c.abort(), 20000); opt = Object.assign({}, opt, { signal: c.signal }); }
  try { const r = await fetch(url, opt); if (!r.ok) throw new Error('HTTP ' + r.status); return r; } finally { clearTimeout(t); } }

/* ------------------------------------------------------------ helpers */
function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967296; }
const SMALLW = [0x5e / 255, 0x80 / 255, 0x68 / 255].join(); /* Runde 264: colour of small (not cut) lakes */
function hex(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; }
const NAMED = { white: '#efece4', black: '#2c2c2c', grey: '#8c8a85', gray: '#8c8a85', darkgrey: '#56565a', darkgray: '#56565a', lightgrey: '#c9c7c1', lightgray: '#c9c7c1', silver: '#b9b8b4',
  red: '#a8483c', darkred: '#7a2e26', maroon: '#6c2c26', brown: '#7a5a44', darkbrown: '#5a3e2e', yellow: '#dfc878', beige: '#d9c9a8', cream: '#ece2c6', ivory: '#eee8d6', orange: '#cf8a4c',
  green: '#6f8a5a', darkgreen: '#3f5a3a', blue: '#5a7a9a', darkblue: '#334a6a', lightblue: '#9ab8cc', pink: '#d8a8a0', tan: '#c8b08a', sandstone: '#c9b48a', brick: '#9a4e3c', terracotta: '#b0603f', anthracite: '#3e4046', purple: '#7a5a7a' };
function parseCol(s) {
  if (!s) return null; s = String(s).trim().toLowerCase().replace(/[\s_-]/g, '');
  if (NAMED[s]) return hex(NAMED[s]);
  if (/^#[0-9a-f]{6}$/.test(s)) return hex(s);
  if (/^[0-9a-f]{6}$/.test(s)) return hex('#' + s);
  if (/^#[0-9a-f]{3}$/.test(s)) return hex('#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]);
  return null;
}
const MATERIAL = { brick: '#9a4e3c', clinker: '#8e4636', stone: '#b9ad94', sandstone: '#c9b48a', wood: '#8a6a4a', timber_framing: '#e6dcc6', glass: '#7f9fb4', concrete: '#a9a79f', metal: '#8c9096', plaster: '#e6dfcf', steel: '#8c9096' };
const WALLS = ['#e9e4d8', '#ddd5c4', '#e6d9bf', '#d2cbbd', '#c8c1b2', '#efe9dc', '#e0d4bc', '#d8d2c6', '#a5523f', '#9a4e3c'].map(hex);
const ROOFS = ['#8c3b2e', '#9c4636', '#7a3a2e', '#5b3a32', '#3e4046', '#4a4c52', '#6a3a30', '#544a44'].map(hex);
const FLATROOF = hex('#7a7872');

function inPoly(x, z, p) { // p: Float32Array [x,z,...]
  let ins = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const xi = p[i], zi = p[i + 1], xj = p[j], zj = p[j + 1];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) ins = !ins;
  }
  return ins;
}
/* Runde 118 (phone test, Bielefeld Alter Markt: the lower part of a house wall flickered in jagged dark patches): the map data
   often has a house AND its parts as separate footprints (a 3 m shop part, a 13 m tower part inside a 10 m house). Their walls lie
   in the same plane and fight in the depth buffer. Rule for a footprint lying inside another one (every corner inside or within
   0.3 m of its outline): not higher than the outer one -> it is hidden anyway and left out; higher (or starting above it) -> it
   stays, moved 0.15 m inwards, so its walls stand behind the outer walls and only show above them. Same rule for the OSM
   building parts among each other (there it was a dark 1.8 m base part inside a 7.5 m part, with the very same corners). */
function insetRing(r0, d) { // r: [x,z,...] ring; moves every wall d metres inwards (mitre limited); a repeated end point is kept
  const L = r0.length, cl = L > 4 && r0[0] === r0[L - 2] && r0[1] === r0[L - 1], r = cl ? r0.slice(0, L - 2) : r0;
  const n = r.length / 2, sg = ringArea(r) > 0 ? 1 : -1, o = new Array(r.length);
  for (let i = 0; i < n; i++) { const a = (i + n - 1) % n, c = (i + 1) % n;
    let ux = r[i * 2] - r[a * 2], uz = r[i * 2 + 1] - r[a * 2 + 1], vx = r[c * 2] - r[i * 2], vz = r[c * 2 + 1] - r[i * 2 + 1]; const lu = Math.hypot(ux, uz) || 1, lv = Math.hypot(vx, vz) || 1; ux /= lu; uz /= lu; vx /= lv; vz /= lv;
    let nx = -(uz + vz) * sg, nz = (ux + vx) * sg; const nl = Math.hypot(nx, nz); if (nl < 1e-6) { nx = -uz * sg; nz = ux * sg; } else { nx /= nl; nz /= nl; }
    const cs = Math.max(.35, nx * -uz * sg + nz * ux * sg); o[i * 2] = r[i * 2] + nx * d / cs; o[i * 2 + 1] = r[i * 2 + 1] + nz * d / cs; }
  if (cl) o.push(o[0], o[1]); return o;
}
function nestedParts(items, part) { // part: OSM building parts { ring, h, mh } instead of map footprints { p, poly, h, minH }
  if (part) for (const it of items) if (it.p === undefined) { it.p = it.ring; it.minH = it.mh; Object.assign(it, bbox(it.ring)); }
  const drop = new Set(), byA = items.map(it => [it, Math.abs(ringArea(it.p))]).sort((a, b) => b[1] - a[1]);
  /* Runde 481 (Ladezeit: 0.3 s of a Köln tile - every footprint was compared with every larger one): the larger ones in a 16 m grid by their
     box (as it is after their own turn); a footprint asks only the cell of its centre - a box holding its box holds its centre. Same order */
  const NG = new Map(), NC = 16, nPut = (b, j) => { for (let gx = Math.floor((b.minx - .3) / NC); gx <= Math.floor((b.maxx + .3) / NC); gx++) for (let gz = Math.floor((b.minz - .3) / NC); gz <= Math.floor((b.maxz + .3) / NC); gz++) { const k = gx * 100003 + gz; let l = NG.get(k); if (!l) NG.set(k, l = []); l.push(j); } };
  if (byA.length) nPut(byA[0][0], 0);
  for (let i = 1; i < byA.length; i++) { const [a, aa] = byA[i]; if (aa < 1) { nPut(a, i); continue; }
    const cand = NG.get(Math.floor((a.minx + a.maxx) / 2 / NC) * 100003 + Math.floor((a.minz + a.maxz) / 2 / NC)) || [];
    for (const j of cand) { const [b] = byA[j]; if (drop.has(b) || a.minx < b.minx - .3 || a.maxx > b.maxx + .3 || a.minz < b.minz - .3 || a.maxz > b.maxz + .3) continue;
      let inside = true; for (let k = 0; k < a.p.length && inside; k += 2) inside = inPoly(a.p[k], a.p[k + 1], b.p) || nearRing(a.p[k], a.p[k + 1], b.p, .3);
      if (!inside) continue;
      if (a.h <= b.h + .3 && a.minH >= b.minH - .3) drop.add(a);
      else if (!a.inset) { a.inset = true; const r = insetRing(Array.from(part ? a.ring : a.poly[0]), .15);
        if (part) a.ring = a.p = r; else { a.poly = [r, ...a.poly.slice(1)]; a.p = Float32Array.from(r); } Object.assign(a, bbox(a.p)); }
      break; }
    nPut(a, i); }
  if (part) { for (const it of drop) it.hid = true; return; }
  if (!drop.size) return;
  gRemove(fpgrid, it => drop.has(it)); for (let i = items.length - 1; i >= 0; i--) if (drop.has(items[i])) items.splice(i, 1);
}
function ringArea(p) { let s = 0; for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) s += p[j] * p[i + 1] - p[i] * p[j + 1]; return s / 2; }

/* ------------------------------------------------------------ coordinates, census building age */
function toLatLon(x, z) { const X = x / O.c + O.X0, Y = -z / O.c + O.Y0; return [Math.atan(Math.sinh(Y / R)) * 180 / Math.PI, X / R * 180 / Math.PI]; }
const LAEA = (() => { // EPSG:3035 (ETRS89-LAEA), the grid of the German census
  const a = 6378137, e2 = 0.0066943800229, e = Math.sqrt(e2);
  const q = p => { const s = Math.sin(p); return (1 - e2) * (s / (1 - e2 * s * s) - 1 / (2 * e) * Math.log((1 - e * s) / (1 + e * s))); };
  const p0 = 52 * Math.PI / 180, l0 = 10 * Math.PI / 180, qp = q(Math.PI / 2), b1 = Math.asin(q(p0) / qp), Rq = a * Math.sqrt(qp / 2);
  const D = a * (Math.cos(p0) / Math.sqrt(1 - e2 * Math.sin(p0) ** 2)) / (Rq * Math.cos(b1));
  return (lat, lon) => { const p = lat * Math.PI / 180, l = lon * Math.PI / 180, b = Math.asin(Math.max(-1, Math.min(1, q(p) / qp)));
    const B = Rq * Math.sqrt(2 / (1 + Math.sin(b1) * Math.sin(b) + Math.cos(b1) * Math.cos(b) * Math.cos(l - l0)));
    return [4321000 + B * D * Math.cos(b) * Math.sin(l - l0), 3210000 + (B / D) * (Math.cos(b1) * Math.sin(b) - Math.sin(b1) * Math.cos(b) * Math.cos(l - l0))]; };
})();
const zTiles = new Map(), zReady = new Map();
function zensusTile(k) {
  if (!zTiles.has(k)) zTiles.set(k, (async () => {
    try {
      let buf = await cget('z:' + k, 365 * 864e5);
      if (!buf) { const r = await tileGet(ZPFAD, k, ZPFAD + k + '.bin'); buf = r.ok ? r.buf : new ArrayBuffer(0); if (r.ok || r.status === 404) cput('z:' + k, buf); }
      const b = new Uint8Array(buf), m = new Map();
      for (let i = 0; i + 6 < b.length; i += 7) m.set(b[i] * 100 + b[i + 1], b.subarray(i + 2, i + 7));
      zReady.set(k, m); return m;
    } catch (e) { zReady.set(k, new Map()); return null; }
  })());
  return zTiles.get(k);
}
let ZPFAD = '../hoodexplorer-daten/zensus/';
async function ensureZensus(x0, z0, x1, z1) {
  const q = quelleLocal('baujahr', (x0 + x1) / 2, (z0 + z1) / 2); if (!q) return; ZPFAD = q.pfad || ZPFAD;
  const keys = new Set();
  for (let i = 0; i <= 2; i++) for (let j = 0; j <= 2; j++) {
    const ll = toLatLon(x0 + (x1 - x0) * i / 2, z0 + (z1 - z0) * j / 2), en = LAEA(ll[0], ll[1]);
    keys.add(Math.floor(en[0] / 10000) + '_' + Math.floor(en[1] / 10000));
  }
  await Promise.all([...keys].map(zensusTile));
}
// building age class from the census cell, picked by weight (1 <1919, 2 1919-48, 3 1949-78, 4 1979-2000, 5 2001+), 0 = unknown
function eraAt(x, z, seed) {
  const ll = toLatLon(x, z), en = LAEA(ll[0], ll[1]), tx = Math.floor(en[0] / 10000), ty = Math.floor(en[1] / 10000);
  const m = zReady.get(tx + '_' + ty); if (!m) return 0;
  const c = m.get(Math.floor((en[0] - tx * 10000) / 100) * 100 + Math.floor((en[1] - ty * 10000) / 100)); if (!c) return 0;
  let tot = 0; for (let i = 0; i < 5; i++) tot += c[i]; if (!tot) return 0;
  let r = seed * tot; for (let i = 0; i < 5; i++) { r -= c[i]; if (r < 0) return i + 1; } return 5;
}
/* ------------------------------------------------------------ terrain (switchable, registry 'gelaende', default: Terrarium tiles on AWS, world-wide)
   Heights are relative to the start point. Without a source or with the switch off everything stays flat (fallback). */
const SUN_L = (() => { const v = [-0.55, 0.7, -0.45], l = Math.hypot(...v); return v.map(a => a / l); })(); // light from the upper left of the map, like the sprites
let TERRAIN_ON = false, H0 = null; const TZ = 14, tFiles = new Map(), tReady = new Map(), tBig = new Map(); /* Runde 341: zoom 14 (256 px tiles, ~6 m per pixel) */
/* Runde 341 (terrain from laser data): the source (quellen.json basis.gelaende) gives 512 px tiles one zoom lower (Mapterhorn: DGM1 of the
   German states, Terrarium in WebP) - each is cut into the four 256 px tiles of zoom 14 the game works with. If it fails, the 'ersatz'
   source (AWS Terrain Tiles, 256 px) is taken for that tile. The far view (zoom 11) keeps the old source. */
/* Runde 341: with the laser terrain the embankments, cuttings and quays are in the ground itself - the rules that made up for the blurred
   12 m model (embankment anchors R328, OSM embankment lines R330, bridge ends on the dam top, quay lift R316) are left out */
const LASER = () => { const q = QUELLEN && QUELLEN.basis && QUELLEN.basis.gelaende; return !!(q && q.kachel === 512); };
async function terrDecode(buf, type) { const bmp = await createImageBitmap(new Blob([buf], { type })), w = bmp.width, cv = new OffscreenCanvas(w, bmp.height), g = cv.getContext('2d');
  g.drawImage(bmp, 0, 0); const px = g.getImageData(0, 0, w, bmp.height).data, h = new Float32Array(w * bmp.height);
  for (let i = 0; i < h.length; i++) h[i] = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768; return { h, w }; } // Terrarium encoding
async function terrFetch(url) { let buf = await cget(url); if (!buf) { buf = await (await fetchOk(url)).arrayBuffer(); cput(url, buf); } return buf; }
function terrBig(z, x, y, url) { const k = z + '/' + x + '/' + y; if (!tBig.has(k)) { const p = terrFetch(url.replace('{z}', z).replace('{x}', x).replace('{y}', y)).then(b => terrDecode(b, 'image/webp')); tBig.set(k, p); p.catch(() => tBig.delete(k)); setTimeout(() => tBig.delete(k), 120000); } return tBig.get(k); }
function terrTile(tx, ty, z) {
  z = z || TZ; const k = (z === TZ ? '' : z + ':') + tx + '_' + ty;
  if (!tFiles.has(k)) tFiles.set(k, (async () => {
    const q = QUELLEN && QUELLEN.basis && QUELLEN.basis.gelaende; if (!q || typeof OffscreenCanvas === 'undefined') return null;
    let h = null;
    if (z === TZ && q.kachel === 512) { try { const B = await terrBig(z - 1, tx >> 1, ty >> 1, q.url); if (B.w !== 512) throw new Error('Kachelgroesse ' + B.w); h = new Float32Array(65536); const ox = (tx & 1) * 256, oy = (ty & 1) * 256;
        for (let r = 0; r < 256; r++) h.set(B.h.subarray((oy + r) * 512 + ox, (oy + r) * 512 + ox + 256), r * 256); } catch (e) { h = null; } }
    if (!h) { const u = q.kachel === 512 && q.ersatz ? q.ersatz : q.url; const D = await terrDecode(await terrFetch(u.replace('{z}', z).replace('{x}', tx).replace('{y}', ty)), 'image/png'); h = D.h; }
    tReady.set(k, h);
    post({ type: 'terrain', tx, ty, z, h: h.slice() });
    return h;
  })().catch(e => { tFiles.delete(k); post({ type: 'warn', msg: 'Gelaende ' + k + ': ' + e.message }); return null; }));
  return tFiles.get(k);
}
const tPix = (x, z) => { const X = x / O.c + O.X0, Y = -z / O.c + O.Y0, n = (1 << TZ) * 256; return [(X + HALF) / WORLD * n, (HALF - Y) / WORLD * n]; };
async function ensureTerrain(x0, z0, x1, z1) {
  if (!TERRAIN_ON) return;
  const a = tPix(x0, z0), b = tPix(x1, z1), jobs = [];
  for (let ty = Math.floor(Math.min(a[1], b[1]) / 256); ty <= Math.floor(Math.max(a[1], b[1]) / 256); ty++)
    for (let tx = Math.floor(Math.min(a[0], b[0]) / 256); tx <= Math.floor(Math.max(a[0], b[0]) / 256); tx++) jobs.push(terrTile(tx, ty));
  await Promise.all(jobs);
  if (H0 === null) { const o = tPix(0, 0); await terrTile(Math.floor(o[0] / 256), Math.floor(o[1] / 256)); H0 = rawH(0, 0); if (H0 === null) H0 = 0; post({ type: 'terrainH0', h0: H0 }); }
}
// far view: coarse tiles (zoom 11, ~75 m per pixel, ~20 km per tile) around the player, only sent to the app for the distant hills
let farAt = null;
/* Runde 464 (Nutzer: "grob zuerst", wie HLOD in anderen Engines): the game shows a coarse far terrain (112 m cells, ~4.5 km) wherever no
   tile is built yet - until now plain meadow green. It gets the colours of the land: woods, fields, meadows, water, built-up areas and the
   big roads, painted from the coarse map tiles (zoom 12, ~6 km each, a few of them) into one colour picture of 9.2 km (18 m per pixel). So
   the land around shows its real face at once, and the tiles not yet built are no green holes. */
let farPaintAt = null;
const FARC = { built: '#ada48f', ind: '#a29f97', rail: '#a39e8e', road: '#6f7072', rail2: '#8a857e' };
async function farPaint() {
  if (HELFER || !pos || !O || !tilesUrl || !TERRAIN_ON || WELT !== 'heute' || typeof OffscreenCanvas === 'undefined') return;
  if (farPaintAt && Math.hypot(pos.X - farPaintAt.X, pos.Y - farPaintAt.Y) * O.c < 1500) return; farPaintAt = { X: pos.X, Y: pos.Y };
  const S = 18, N = 512, cx = Math.round(lx(pos.X) / 72) * 72, cz = Math.round(lz(pos.Y) / 72) * 72, x0 = cx - N * S / 2, z0 = cz - N * S / 2, zz = 12, n = 1 << zz;
  const tileOf = (x, z) => [Math.floor(((x / O.c + O.X0) + HALF) / WORLD * n), Math.floor((HALF - (-z / O.c + O.Y0)) / WORLD * n)];
  const [ax, ay] = tileOf(x0, z0), [bx, by] = tileOf(x0 + N * S, z0 + N * S), T = [];
  for (let tx = Math.min(ax, bx); tx <= Math.max(ax, bx); tx++) for (let ty = Math.min(ay, by); ty <= Math.max(ay, by); ty++) {
    const url = tilesUrl.replace('{z}', zz).replace('{x}', tx).replace('{y}', ty);
    try { let buf = await cget(url); if (!buf) { buf = await (await fetchOk(url)).arrayBuffer(); cput(url, buf); } T.push({ tx, ty, layers: decodeMVT(buf) }); } catch (e) { } }
  if (!T.length) return;
  const cv = new OffscreenCanvas(N, N), g = cv.getContext('2d'); g.fillStyle = '#86a060'; g.fillRect(0, 0, N, N);
  const mk = (tx, ty, ext) => (px, py) => { const X = (tx + px / ext) / n * WORLD - HALF, Y = HALF - (ty + py / ext) / n * WORLD; return [lx(X), lz(Y)]; };
  const path = rings => { const P = new Path2D(); for (const r of rings) { for (let i = 0; i < r.length; i += 2) { const u = (r[i] - x0) / S, v = (r[i + 1] - z0) / S; if (i) P.lineTo(u, v); else P.moveTo(u, v); } P.closePath(); } return P; };
  const colOf = (ln, f) => { const c = f.props.class, sc = f.props.subclass;
    if (ln === 'water') return /^(river|canal|stream)$/.test(c) ? '#58808a' : '#4f80a2';
    if (ln === 'landuse' && /^(residential|suburb|neighbourhood|quarter|commercial|retail|garages)$/.test(c)) return FARC.built;
    if (ln === 'landuse' && /^(industrial|construction|brownfield|landfill|quarry|military|parking)$/.test(c)) return FARC.ind;
    const a = AREA[c] || AREA[sc]; return a ? a[0] : null; };
  for (const ln of ['landcover', 'landuse', 'park', 'water']) for (const t of T) { const L = t.layers[ln]; if (!L) continue; const toL = mk(t.tx, t.ty, L.extent || 4096);
    for (const rng of L.feats) { const f = readFeature(L, rng); if (f.type !== 3) continue; const col = colOf(ln, f); if (!col) continue; g.fillStyle = col; g.fill(path(geomLines(f, toL)), 'evenodd'); } }
  g.lineCap = 'round'; g.lineJoin = 'round';
  for (const t of T) { const L = t.layers.transportation; if (!L) continue; const toL = mk(t.tx, t.ty, L.extent || 4096);
    for (const rng of L.feats) { const f = readFeature(L, rng), c = f.props.class; if (f.type !== 2 || f.props.brunnel === 'tunnel') continue;
      const rail = c === 'rail'; if (!rail && !/^(motorway|trunk|primary|secondary|tertiary)$/.test(c)) continue;
      g.strokeStyle = rail ? FARC.rail2 : FARC.road; g.lineWidth = rail ? .8 : Math.max(.9, ((ROAD[c] || [8])[0]) / S * 1.3);
      for (const line of geomLines(f, toL)) { g.beginPath(); for (let i = 0; i < line.length; i += 2) { const u = (line[i] - x0) / S, v = (line[i + 1] - z0) / S; if (i) g.lineTo(u, v); else g.moveTo(u, v); } g.stroke(); } } }
  const img = g.getImageData(0, 0, N, N).data; post({ type: 'farcol', x0, z0, size: N * S, N, data: new Uint8Array(img.buffer) }, [img.buffer]); }
/* Runde 465: the tiles still being built, as rectangles in local metres - the app shows Matrix code there (the coarse land is not the world yet) */
let pendLast = '';
if (!HELFER) setInterval(() => { if (!O || !pos) return; const n = 1 << Z, R = [];
  for (const rec of mvt.values()) if (rec.state === 'loading') { const xa = lx(rec.tx / n * WORLD - HALF), xb = lx((rec.tx + 1) / n * WORLD - HALF), za = lz(HALF - rec.ty / n * WORLD), zb = lz(HALF - (rec.ty + 1) / n * WORLD);
    R.push([Math.min(xa, xb), Math.min(za, zb), Math.max(xa, xb), Math.max(za, zb)].map(v => Math.round(v))); }
  const k = JSON.stringify(R); if (k !== pendLast) { pendLast = k; post({ type: 'pend', r: R }); } }, 400);
function ensureFar() {
  if (!TERRAIN_ON || !pos) return;
  if (farAt && Math.hypot(pos.X - farAt.X, pos.Y - farAt.Y) < 1500) return; farAt = { X: pos.X, Y: pos.Y };
  const n = (1 << 11) * 256, R0 = 4500 / O.c, px = X => (X + HALF) / WORLD * n, py = Y => (HALF - Y) / WORLD * n;
  for (let ty = Math.floor(py(pos.Y + R0) / 256); ty <= Math.floor(py(pos.Y - R0) / 256); ty++)
    for (let tx = Math.floor(px(pos.X - R0) / 256); tx <= Math.floor(px(pos.X + R0) / 256); tx++) terrTile(tx, ty, 11);
}
/* Runde 515 (Ladezeit Handy, Bauzeiten gleichmäßig über alle Schritte verteilt): the terrain height is asked for millions of times per tile
   (water, ground, streets, houses); each ask built a text key four times to find its terrain tile in a Map. The last tile found is kept
   (tiles are only ever added), and when the four pixels lie in one tile they are read from it directly - the same numbers, the same sums */
let RPX = 0, RPY = 0, RPT = null;
function rawTile(tx, ty) { if (RPT !== null && tx === RPX && ty === RPY) return RPT; const t = tReady.get(tx + '_' + ty); if (!t) return null; RPX = tx; RPY = ty; RPT = t; return t; }
function rawPx(px, py) { const t = rawTile(Math.floor(px / 256), Math.floor(py / 256)); if (!t) return null; return t[(Math.floor(py) & 255) * 256 + (Math.floor(px) & 255)]; }
function rawH(x, z) { // bilinear between pixel centres
  const X = x / O.c + O.X0, Y = -z / O.c + O.Y0, nn = (1 << TZ) * 256, px = (X + HALF) / WORLD * nn, py = (HALF - Y) / WORLD * nn;
  const fx = px - 0.5, fy = py - 0.5, ix = Math.floor(fx), iy = Math.floor(fy), u = fx - ix, v = fy - iy, lx = ix & 255, ly = iy & 255;
  if (lx !== 255 && ly !== 255) { const t = rawTile(Math.floor(ix / 256), Math.floor(iy / 256)); if (!t) return null; const o = ly * 256 + lx;
    return (t[o] * (1 - u) + t[o + 1] * u) * (1 - v) + (t[o + 256] * (1 - u) + t[o + 257] * u) * v; }
  const a = rawPx(ix, iy), b = rawPx(ix + 1, iy), c = rawPx(ix, iy + 1), d = rawPx(ix + 1, iy + 1);
  if (a === null || b === null || c === null || d === null) return a !== null ? a : null;
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}
function hAt(x, z) { if (!TERRAIN_ON || H0 === null) return 0; const h = rawH(x, z); return h === null ? 0 : h - H0; }
/* Runde 451: the quay correction raster of Runde 316/322/325/339 (town banks lifted behind the wall the 12 m height model blurred) is gone -
   since the laser terrain (Runde 341) it was never built (buildQuay returned at once), but every LoD2 tile still waited for the map tiles
   and terrain it would have needed */
/* Runde 292/311/312 (the lowest ground within 48 m as the water level - Cologne Rhine bank, Heidelberg Neckar) gave way to the level
   raster of the water field in Runde 454: the level comes from the water itself (flow line, lake, gauge), see waterField. */
/* Runde 454: the water level of a water field (its 8 m level raster, bilinear; the ground outside it) - the same in app.js (lvField) */
function lvField(f, x, z) { const v = hxLv(f, x, z); return v === v ? v : TERRAIN_ON ? hAt(x, z) : 0; } /* Runde 462: gemeinsam.js */
/* Runde 454: mean water levels of the WSV gauges (werkzeuge/pegel.py -> daten/pegel.json: [lat, lon, m above sea level]) */
let PEGEL = null, PEGP = null; function pegLoad() { if (PEGP) return PEGP; PEGP = (async () => { try { const r = await fetch('daten/pegel.json?v=1'); PEGEL = r.ok ? await r.json() : []; } catch (e) { PEGEL = []; } })(); return PEGP; }
/* ------------------------------------------------------------ own OSM tiles (built offline from the Geofabrik extract, see werkzeuge/osm_kacheln.py) */
const LAEA_INV = (() => { // EPSG:3035 -> lat/lon (Snyder)
  const a = 6378137, e2 = 0.0066943800229, e = Math.sqrt(e2), e4 = e2 * e2, e6 = e4 * e2;
  const q = p => { const s = Math.sin(p); return (1 - e2) * (s / (1 - e2 * s * s) - 1 / (2 * e) * Math.log((1 - e * s) / (1 + e * s))); };
  const p0 = 52 * Math.PI / 180, l0 = 10 * Math.PI / 180, qp = q(Math.PI / 2), b1 = Math.asin(q(p0) / qp), Rq = a * Math.sqrt(qp / 2);
  const D = a * (Math.cos(p0) / Math.sqrt(1 - e2 * Math.sin(p0) ** 2)) / (Rq * Math.cos(b1));
  return (E, N) => {
    const x = E - 4321000, y = N - 3210000, rho = Math.hypot(x / D, D * y); if (rho < 1e-9) return [52, 10];
    const ce = 2 * Math.asin(rho / (2 * Rq));
    const b = Math.asin(Math.cos(ce) * Math.sin(b1) + D * y * Math.sin(ce) * Math.cos(b1) / rho);
    const lat = b + (e2 / 3 + 31 * e4 / 180 + 517 * e6 / 5040) * Math.sin(2 * b) + (23 * e4 / 360 + 251 * e6 / 3780) * Math.sin(4 * b) + (761 * e6 / 45360) * Math.sin(6 * b);
    const lon = l0 + Math.atan2(x * Math.sin(ce), D * rho * Math.cos(b1) * Math.cos(ce) - D * D * y * Math.sin(b1) * Math.sin(ce));
    return [lat * 180 / Math.PI, lon * 180 / Math.PI];
  };
})();
// Street View checks (Dresden suburbs): mappers tag light rendered walls as "grey"/#bbb; in reality they read as near-white.
// Pale, unsaturated tagged wall colours are lifted toward white; dark (anthracite) and coloured walls stay as tagged.
function liftWall(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, s = mx - mn;
  if (s < 0.1 && l > 0.55 && l < 0.9) { const k = (0.6 + l * 0.4) / l; return [Math.min(1, r * k), Math.min(1, g * k), Math.min(1, b * k)]; }
  return [r, g, b];
}
const OSMT = 2000, osmFiles = new Map(), osmReady = new Map();
function osmTile(k) {
  if (!osmFiles.has(k)) osmFiles.set(k, (async () => {
    let buf = null;
    try {
      buf = await cget('ob:' + k, 30 * 864e5); /* Runde 532: new prefix - the tiles of Runde 529 (shelters) must replace the cached ones */
      if (!buf) { const r = await tileGet(OPFAD, k, OPFAD + k + '.bin?v=5'); /* ?v: new tile version (castle grounds), never the old file from the browser cache */ buf = r.ok ? r.buf : new ArrayBuffer(0); if (r.ok || r.status === 404) cput('ob:' + k, buf) /* Runde 238/240 (new tiles: ruins, halls, sport): read and write under the same key (wrote o5, read o6 - never hit) */; }
    } catch (e) { buf = new ArrayBuffer(0); }
    const out = { blds: [], pts: [], parts: [], areas: [] };
    if (buf.byteLength >= 8) {
      const dv = new DataView(buf), [tx, ty] = k.split('_').map(Number);
      // map tile metres to local coordinates through the tile corners (a 2 km tile is flat enough for a linear map)
      const P = (E, N) => { const ll = LAEA_INV(E, N), m = merc(ll[0], ll[1]); return [lx(m.X), lz(m.Y)]; };
      const o = P(tx * OSMT, ty * OSMT), ex = P(tx * OSMT + OSMT, ty * OSMT), ny = P(tx * OSMT, ty * OSMT + OSMT);
      const ax = (ex[0] - o[0]) / OSMT, az = (ex[1] - o[1]) / OSMT, bx = (ny[0] - o[0]) / OSMT, bz = (ny[1] - o[1]) / OSMT;
      const loc = (dx, dy) => [o[0] + ax * dx + bx * dy, o[1] + az * dx + bz * dy];
      let p = 4; const nb = dv.getUint32(p, true); p += 4;
      for (let i = 0; i < nb; i++, p += 16) {
        const [x, z] = loc(dv.getUint16(p, true), dv.getUint16(p + 2, true)), fl = dv.getUint8(p + 10);
        out.blds.push({ x, z, wall: fl & 1 ? liftWall(dv.getUint8(p + 4) / 255, dv.getUint8(p + 5) / 255, dv.getUint8(p + 6) / 255) : null,
          roof: fl & 2 ? tameRoof([dv.getUint8(p + 7) / 255, dv.getUint8(p + 8) / 255, dv.getUint8(p + 9) / 255]) : null,
          mat: dv.getUint8(p + 11), shape: dv.getUint8(p + 12), levels: dv.getUint8(p + 13), year: fl & 4 ? dv.getUint16(p + 14, true) : 0, util: !!(fl & 8), btype: (fl >> 4) & 7, landmark: !!(fl & 128) });
      }
      const np = dv.getUint32(p, true); p += 4;
      for (let i = 0; i < np; i++, p += 6) { const [x, z] = loc(dv.getUint16(p + 1, true), dv.getUint16(p + 3, true)); out.pts.push({ t: dv.getUint8(p), x, z, v: dv.getUint8(p + 5) }); }
      // version 2: building parts (Simple 3D Buildings) - towers, spires, domes as mapped in OSM
      if (dv.getUint8(3) >= 2 && p + 4 <= buf.byteLength) {
        const ns = dv.getUint32(p, true); p += 4;
        for (let i = 0; i < ns && p + 17 <= buf.byteLength; i++) {
          const nv = dv.getUint16(p, true), h = dv.getUint16(p + 2, true) / 10, mh = dv.getUint16(p + 4, true) / 10, rh = dv.getUint16(p + 6, true) / 10;
          const shape = dv.getUint8(p + 8), mat = dv.getUint8(p + 9), pf = dv.getUint8(p + 10);
          const wall = pf & 1 ? [dv.getUint8(p + 11) / 255, dv.getUint8(p + 12) / 255, dv.getUint8(p + 13) / 255] : null, roof = pf & 2 ? tameRoof([dv.getUint8(p + 14) / 255, dv.getUint8(p + 15) / 255, dv.getUint8(p + 16) / 255]) : null;
          p += 17; const ring = new Float32Array(nv * 2); let cx = 0, cz = 0;
          for (let k = 0; k < nv; k++, p += 4) { const [x, z] = loc(dv.getInt16(p, true) / 10, dv.getInt16(p + 2, true) / 10); ring[k * 2] = x; ring[k * 2 + 1] = z; cx += x; cz += z; }
          out.parts.push(Object.assign({ ring, h, mh, rh, shape, mat, wall, roof, x: cx / nv, z: cz / nv }, bbox(ring)));
        }
      }
      // version 3: areas (1 = castle / fortress grounds)
      if (dv.getUint8(3) >= 3 && p + 4 <= buf.byteLength) {
        const na = dv.getUint32(p, true); p += 4;
        for (let i = 0; i < na && p + 3 <= buf.byteLength; i++) {
          const kind = dv.getUint8(p), nv = dv.getUint16(p + 1, true); p += 3; const ring = new Float32Array(nv * 2);
          for (let k = 0; k < nv; k++, p += 4) { const [x, z] = loc(dv.getInt16(p, true), dv.getInt16(p + 2, true)); ring[k * 2] = x; ring[k * 2 + 1] = z; }
          out.areas.push(Object.assign({ kind, ring }, bbox(ring)));
        }
      }
    }
    osmReady.set(k, out); return out;
  })());
  return osmFiles.get(k);
}
let OPFAD = '../hoodexplorer-daten/osm/';
/* Runde 44: street cross-sections from OSM (werkzeuge/strassen_kacheln.py): width, lanes, sidewalks, parking per way piece.
   The map tiles have no widths - every street got its class standard (too wide on mountain roads, kerb trees in the lane). */
const strFiles = new Map(); let SPFAD = '../hoodexplorer-daten/strassen/', STR_ON = true;
function strTile(k) {
  if (!strFiles.has(k)) strFiles.set(k, (async () => {
    let buf = null;
    try { buf = await cget('s3:' + k, 30 * 864e5); if (!buf) { const r = await tileGet(SPFAD, k, SPFAD + k + '.bin?v=3'); buf = r.ok ? r.buf : new ArrayBuffer(0); if (r.ok || r.status === 404) cput('s3:' + k, buf); } } catch (e) { buf = new ArrayBuffer(0); }
    const out = []; if (buf.byteLength < 8) return out;
    const dv = new DataView(buf), [tx, ty] = k.split('_').map(Number);
    const P = (E, N) => { const ll = LAEA_INV(E, N), m = merc(ll[0], ll[1]); return [lx(m.X), lz(m.Y)]; };
    const o = P(tx * OSMT, ty * OSMT), ex = P(tx * OSMT + OSMT, ty * OSMT), ny = P(tx * OSMT, ty * OSMT + OSMT);
    const ax = (ex[0] - o[0]) / OSMT, az = (ex[1] - o[1]) / OSMT, bx = (ny[0] - o[0]) / OSMT, bz = (ny[1] - o[1]) / OSMT;
    let p = 4; const n = dv.getUint32(p, true); p += 4;
    for (let i = 0; i < n && p + 9 <= buf.byteLength; i++) {
      const c = dv.getUint8(p), ln = dv.getUint8(p + 1), wd = dv.getUint16(p + 2, true) / 10, sw = dv.getUint8(p + 4), pk = dv.getUint8(p + 5), ow = dv.getUint8(p + 6), np = dv.getUint16(p + 7, true); p += 9;
      const pts = new Float32Array(np * 2);
      for (let j = 0; j < np; j++, p += 4) { const E = dv.getInt16(p, true), N = dv.getInt16(p + 2, true); pts[j * 2] = o[0] + ax * E + bx * N; pts[j * 2 + 1] = o[1] + az * E + bz * N; }
      out.push({ c, ln, wd, sw, pk, ow, pts, ex: ax, ez: az, nx: bx, nz: bz });
    }
    return out;
  })());
  return strFiles.get(k);
}
async function strFor(x0, z0, x1, z1) {
  if (!STR_ON) return [];
  const q = QUELLEN && QUELLEN.basis && QUELLEN.basis.strassen; if (!q) return []; SPFAD = q.pfad || SPFAD;
  const keys = new Set(); for (let i = 0; i <= 3; i++) for (let j = 0; j <= 3; j++) { const ll = toLatLon(x0 + (x1 - x0) * i / 3, z0 + (z1 - z0) * j / 3), en = LAEA(ll[0], ll[1]); keys.add(Math.floor(en[0] / OSMT) + '_' + Math.floor(en[1] / OSMT)); }
  const res = await Promise.all([...keys].map(strTile)), out = [], seen = new Set();
  for (const r of res) for (const s of r) { let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; for (let i = 0; i < s.pts.length; i += 2) { a = Math.min(a, s.pts[i]); b = Math.max(b, s.pts[i]); c = Math.min(c, s.pts[i + 1]); d = Math.max(d, s.pts[i + 1]); }
    if (b < x0 - 30 || a > x1 + 30 || d < z0 - 30 || c > z1 + 30) continue; const key = s.pts[0].toFixed(1) + ',' + s.pts[1].toFixed(1) + ',' + s.pts.length; if (seen.has(key)) continue; seen.add(key); out.push(s); }
  return out;
}
/* Runde 330: railway embankments from OSM (embankment=yes, werkzeuge/daemme_kacheln.py) - the height model blurs them, the map tiles do
   not know them (Bielefeld-Brackwede south: 3 m embankments without an underpass nearby lay flat). Lines in local coordinates. */
const dammFiles = new Map(); let DMPFAD = 'daten/daemme/';
function dammTile(k) { return linTile(dammFiles, DMPFAD, 'dm1:', k); }
/* line tiles in the 2 km EPSG:3035 grid (embankments R330, clearance heights R342): u8 kind/value, u16 points, i16 E/N per point */
function linTile(files, pfad, pre, k) {
  if (!files.has(k)) files.set(k, (async () => {
    let buf = null;
    try { buf = await cget(pre + k, 30 * 864e5); if (!buf) { const r = await tileGet(pfad, k, pfad + k + '.bin?v=1'); buf = r.ok ? r.buf : new ArrayBuffer(0); if (r.ok || r.status === 404) cput(pre + k, buf); } } catch (e) { buf = new ArrayBuffer(0); }
    const out = []; if (buf.byteLength < 8) return out;
    const dv = new DataView(buf), [tx, ty] = k.split('_').map(Number);
    const P = (E, N) => { const ll = LAEA_INV(E, N), m = merc(ll[0], ll[1]); return [lx(m.X), lz(m.Y)]; };
    const o = P(tx * OSMT, ty * OSMT), ex = P(tx * OSMT + OSMT, ty * OSMT), ny = P(tx * OSMT, ty * OSMT + OSMT);
    const ax = (ex[0] - o[0]) / OSMT, az = (ex[1] - o[1]) / OSMT, bx = (ny[0] - o[0]) / OSMT, bz = (ny[1] - o[1]) / OSMT;
    let p = 4; const n = dv.getUint32(p, true); p += 4;
    for (let i = 0; i < n && p + 3 <= buf.byteLength; i++) { const kind = dv.getUint8(p), np = dv.getUint16(p + 1, true); p += 3; const pts = new Float32Array(np * 2);
      for (let j = 0; j < np && p + 4 <= buf.byteLength; j++, p += 4) { const E = dv.getInt16(p, true), N = dv.getInt16(p + 2, true); pts[j * 2] = o[0] + ax * E + bx * N; pts[j * 2 + 1] = o[1] + az * E + bz * N; }
      out.push({ kind, pts }); }
    return out;
  })());
  return files.get(k);
}
/* Runde 331: every embankment line loaded so far in a 24 m grid - for the troughs (detectDips runs synchronously; dipsAround loads the
   lines of the 3 x 3 tiles first) */
const DMG = new Map(), DMSEEN = new Set();
function dmgAdd(list) { for (const d of list) { const P = d.pts, key = P[0].toFixed(1) + ',' + P[1].toFixed(1) + ',' + P.length; if (DMSEEN.has(key)) continue; DMSEEN.add(key);
    for (let i = 0; i + 3 < P.length; i += 2) { const x0 = P[i], z0 = P[i + 1], x1 = P[i + 2], z1 = P[i + 3];
      for (let gx = Math.floor((Math.min(x0, x1) - 8) / 24); gx <= Math.floor((Math.max(x0, x1) + 8) / 24); gx++) for (let gz = Math.floor((Math.min(z0, z1) - 8) / 24); gz <= Math.floor((Math.max(z0, z1) + 8) / 24); gz++) { const k = gx * 100003 + gz; let c = DMG.get(k); if (!c) DMG.set(k, c = []); c.push(x0, z0, x1, z1); } } } }
function embTopG(x, z, ux, uz) { const c = DMG.get(Math.floor(x / 24) * 100003 + Math.floor(z / 24)); if (!c) return null; let on = false;
  for (let i = 0; i < c.length && !on; i += 4) { const ex = c[i + 2] - c[i], ez = c[i + 3] - c[i + 1], L = Math.hypot(ex, ez) || 1; if (Math.abs((ex * ux + ez * uz) / L) < .7) continue; const q = Math.max(0, Math.min(1, ((x - c[i]) * ex + (z - c[i + 1]) * ez) / (L * L))); if (Math.hypot(c[i] + ex * q - x, c[i + 1] + ez * q - z) < 7) on = true; }
  if (!on) return null; const nx = -uz, nz = ux; let sm = 0; for (const d of [25, 35]) sm += hAt(x + nx * d, z + nz * d) + hAt(x - nx * d, z - nz * d); return Math.max(hAt(x, z), sm / 4 + 3); }
/* Runde 342: clearance heights of streets from OSM (maxheight / maxheight:physical, werkzeuge/hoehen_kacheln.py, value in dm) - in a 24 m
   grid; hoeheAt gives the signposted height of a street passing within 6 m of a point (null: none known) */
const hoeFiles = new Map(), HHG = new Map(), HHSEEN = new Set(); let HHPFAD = 'daten/hoehen/';
async function hoehenFor(x0, z0, x1, z1) {
  const q = QUELLEN && QUELLEN.basis && QUELLEN.basis.hoehen; if (!q) return; HHPFAD = q.pfad || HHPFAD;
  const keys = new Set(); for (let i = 0; i <= 3; i++) for (let j = 0; j <= 3; j++) { const ll = toLatLon(x0 + (x1 - x0) * i / 3, z0 + (z1 - z0) * j / 3), en = LAEA(ll[0], ll[1]); keys.add(Math.floor(en[0] / OSMT) + '_' + Math.floor(en[1] / OSMT)); }
  for (const r of await Promise.all([...keys].map(k => linTile(hoeFiles, HHPFAD, 'hh1:', k)))) for (const d of r) { const P = d.pts, key = P[0].toFixed(1) + ',' + P[1].toFixed(1) + ',' + P.length; if (HHSEEN.has(key)) continue; HHSEEN.add(key);
    for (let i = 0; i + 3 < P.length; i += 2) { const ax = P[i], az = P[i + 1], bx = P[i + 2], bz = P[i + 3];
      for (let gx = Math.floor((Math.min(ax, bx) - 6) / 24); gx <= Math.floor((Math.max(ax, bx) + 6) / 24); gx++) for (let gz = Math.floor((Math.min(az, bz) - 6) / 24); gz <= Math.floor((Math.max(az, bz) + 6) / 24); gz++) { const k = gx * 100003 + gz; let c = HHG.get(k); if (!c) HHG.set(k, c = []); c.push(ax, az, bx, bz, d.kind / 10); } } }
}
function hoeheAt(x, z) { const c = HHG.get(Math.floor(x / 24) * 100003 + Math.floor(z / 24)); if (!c) return null; let h = null;
  for (let i = 0; i < c.length; i += 5) { const ex = c[i + 2] - c[i], ez = c[i + 3] - c[i + 1], L2 = ex * ex + ez * ez || 1, q = Math.max(0, Math.min(1, ((x - c[i]) * ex + (z - c[i + 1]) * ez) / L2));
    if (Math.hypot(c[i] + ex * q - x, c[i + 1] + ez * q - z) < 6 && (h === null || c[i + 4] < h)) h = c[i + 4]; } return h; }
/* Runde 554 (Nutzer: Schildescher Viadukt, Koelner Rheinbruecken - "stehen dazu mehr Informationen in den echten OSM-Daten?"): structures the
   map tiles do not carry (bridge:structure, material, mapped piers and pylons, wind turbines, towers, power lines, overhead lines, walls -
   werkzeuge/bauwerke_kacheln.py, 2 km raster like the dams). Items { art, a, b, pts (local x,z pairs), ol (closed outline) } */
const bauFiles = new Map(); let BWPFAD = 'daten/bauwerke/';
function bauTile(k) {
  if (!bauFiles.has(k)) bauFiles.set(k, (async () => {
    let buf = null;
    try { buf = await cget('bw1:' + k, 30 * 864e5); if (!buf) { const r = await tileGet(BWPFAD, k, BWPFAD + k + '.bin?v=1'); buf = r.ok ? r.buf : new ArrayBuffer(0); if (r.ok || r.status === 404) cput('bw1:' + k, buf); } } catch (e) { buf = new ArrayBuffer(0); }
    const out = []; if (buf.byteLength < 8) return out;
    const dv = new DataView(buf), [tx, ty] = k.split('_').map(Number);
    const P = (E, N) => { const ll = LAEA_INV(E, N), m = merc(ll[0], ll[1]); return [lx(m.X), lz(m.Y)]; };
    const o = P(tx * OSMT, ty * OSMT), ex = P(tx * OSMT + OSMT, ty * OSMT), ny = P(tx * OSMT, ty * OSMT + OSMT);
    const ax = (ex[0] - o[0]) / OSMT, az = (ex[1] - o[1]) / OSMT, bx = (ny[0] - o[0]) / OSMT, bz = (ny[1] - o[1]) / OSMT;
    let p = 4; const n = dv.getUint32(p, true); p += 4;
    for (let i = 0; i < n && p + 6 <= buf.byteLength; i++) { const art = dv.getUint8(p), a = dv.getUint8(p + 1), b = dv.getUint16(p + 2, true), np = dv.getUint16(p + 4, true); p += 6; const pts = new Float32Array(np * 2);
      for (let j = 0; j < np && p + 4 <= buf.byteLength; j++, p += 4) { const E = dv.getInt16(p, true), N = dv.getInt16(p + 2, true); pts[j * 2] = o[0] + ax * E + bx * N; pts[j * 2 + 1] = o[1] + az * E + bz * N; }
      out.push({ art, a, b, pts, ol: np >= 4 && pts[0] === pts[np * 2 - 2] && pts[1] === pts[np * 2 - 1] }); }
    return out; })());
  return bauFiles.get(k);
}
async function bauFor(x0, z0, x1, z1) {
  const q = QUELLEN && QUELLEN.basis && QUELLEN.basis.bauwerke; if (!q) return []; BWPFAD = q.pfad || BWPFAD;
  const keys = new Set(); for (let i = 0; i <= 3; i++) for (let j = 0; j <= 3; j++) { const ll = toLatLon(x0 + (x1 - x0) * i / 3, z0 + (z1 - z0) * j / 3), en = LAEA(ll[0], ll[1]); keys.add(Math.floor(en[0] / OSMT) + '_' + Math.floor(en[1] / OSMT)); }
  const res = await Promise.all([...keys].map(bauTile)), out = [], seen = new Set();
  for (const r of res) for (const s of r) { const key = s.art + ':' + s.pts[0].toFixed(1) + ',' + s.pts[1].toFixed(1) + ',' + s.pts.length; if (seen.has(key)) continue; seen.add(key); out.push(s); }
  return out;
}
async function dammFor(x0, z0, x1, z1) {
  const q = QUELLEN && QUELLEN.basis && QUELLEN.basis.daemme; if (!q) return []; DMPFAD = q.pfad || DMPFAD;
  const keys = new Set(); for (let i = 0; i <= 3; i++) for (let j = 0; j <= 3; j++) { const ll = toLatLon(x0 + (x1 - x0) * i / 3, z0 + (z1 - z0) * j / 3), en = LAEA(ll[0], ll[1]); keys.add(Math.floor(en[0] / OSMT) + '_' + Math.floor(en[1] / OSMT)); }
  const res = await Promise.all([...keys].map(dammTile)), out = [], seen = new Set();
  for (const r of res) for (const s of r) { const key = s.pts[0].toFixed(1) + ',' + s.pts[1].toFixed(1) + ',' + s.pts.length; if (seen.has(key)) continue; seen.add(key); out.push(s); }
  dmgAdd(out); return out;
}
/* cross-section of one street line from the OSM pieces along it: carriageway width, sidewalk per side (+1 = side of the ribbon normal
   (-dz, dx), -1 = the other), parking. Samples every 4 m; a piece counts when it lies within 8 m and runs the same way (|cos| > .85). */
const LANEW = [0, 3.5, 3.5, 3.25, 3.25, 3.1, 3, 3, 3, 3, 3];
function crossSection(line, idx, w0) {
  const ests = [], sws = [], n0 = { s: 0, m: 0 }; let swP = 0, swM = 0, swNo = 0, swSep = 0;
  sampleLineDir(line, 4, (x, z, dx, dz) => { n0.s++;
    const l = idx.get(Math.floor(x / 16) * 100003 + Math.floor(z / 16)); if (!l) return; let best = null, bd = 8;
    for (const [s, i] of l) { const P = s.pts, ex = P[i + 2] - P[i], ez = P[i + 3] - P[i + 1], L2 = ex * ex + ez * ez; if (L2 < .01) continue; const L = Math.sqrt(L2);
      if (Math.abs((ex * dx + ez * dz) / L) < .85) continue; const q = Math.max(0, Math.min(1, ((x - P[i]) * ex + (z - P[i + 1]) * ez) / L2)), d = Math.hypot(x - P[i] - ex * q, z - P[i + 1] - ez * q);
      if (d < bd) { bd = d; best = [s, ex / L, ez / L]; } }
    if (!best) return; n0.m++; const [s, ux, uz] = best;
    let e = null; if (s.wd) e = s.wd; else if (s.ln) e = s.ln * (LANEW[s.c] || 3) + 0.5 /* gutters, edge marking */ + ((s.pk & 1) ? 2 : 0) + ((s.pk & 2) ? 2 : 0) + ((s.pk & 8) ? 1.5 : 0) + ((s.pk & 16) ? 1.5 : 0); /* parking strips, painted cycle lanes */
    if (e) { ests.push(e); if (s.wd) n0.wd = (n0.wd || 0) + 1; }
    if (s.sw) { if (s.sw === 1) swNo++; else if (s.sw === 4 || s.sw === 5) { swP++; swM++; } /* separate: the footway is its own OSM way, but the map tiles often drop it - keep ours (Berlin, Munich) */
      else { /* left of the OSM way direction (ux, uz) in local coordinates: +-90 degrees depending on the map's handedness (east -> x, north -> z) */
        const hand = Math.sign(s.ex * s.nz - s.nx * s.ez) || 1, lfx = -uz * hand, lfz = ux * hand, nrx = -dz, nrz = dx, isL = s.sw === 2;
        const side = (lfx * nrx + lfz * nrz) > 0 ? 1 : -1; if ((isL ? side : -side) > 0) swP++; else swM++; } } });
  const res = { w: w0, sideP: null, sideM: null, matched: n0.s ? n0.m / n0.s : 0, src: 0 };
  if (ests.length >= Math.max(2, n0.s * .4)) { ests.sort((a, b) => a - b); res.w = Math.max(3, Math.min(25, ests[ests.length >> 1])); res.src = 1; res.wd = (n0.wd || 0) * 2 >= ests.length; } /* wd: from a mapped width tag (Runde 356), else estimated from lanes and parking */
  const nsw = swP + swM + swNo + swSep; if (nsw >= Math.max(2, n0.s * .4)) { const half = nsw / 2;
    if (swNo + swSep > half) { res.sideP = false; res.sideM = false; } else { res.sideP = swP > nsw * .3; res.sideM = swM > nsw * .3; } }
  return res;
}
async function osmFor(x0, z0, x1, z1) { // all own OSM records inside a local box
  const q = quelleLocal('osm', (x0 + x1) / 2, (z0 + z1) / 2); if (!q) return { blds: [], pts: [], parts: [], areas: [] }; OPFAD = q.pfad || OPFAD;
  const keys = new Set();
  /* Runde 262 (Gadderbaum: a basin reaching into the neighbour map tile was plain water there - boats in it): 'near' = areas within 80 m round the box */
  const M = 80, ax0 = x0 - M, az0 = z0 - M, ax1 = x1 + M, az1 = z1 + M;
  for (let i = 0; i <= 3; i++) for (let j = 0; j <= 3; j++) { const ll = toLatLon(ax0 + (ax1 - ax0) * i / 3, az0 + (az1 - az0) * j / 3), en = LAEA(ll[0], ll[1]); keys.add(Math.floor(en[0] / OSMT) + '_' + Math.floor(en[1] / OSMT)); }
  const res = await Promise.all([...keys].map(osmTile)), out = { blds: [], pts: [], parts: [], areas: [], near: [] };
  for (const r of res) { for (const b of r.blds) if (b.x >= x0 && b.x < x1 && b.z >= z0 && b.z < z1) out.blds.push(b); for (const q of r.pts) if (q.x >= x0 && q.x < x1 && q.z >= z0 && q.z < z1) out.pts.push(q);
    for (const q of r.parts || []) if (q.x >= x0 && q.x < x1 && q.z >= z0 && q.z < z1) out.parts.push(q);
    for (const q of r.areas || []) { if (q.maxx >= x0 && q.minx < x1 && q.maxz >= z0 && q.minz < z1 && !out.areas.includes(q)) out.areas.push(q);
      if (q.maxx >= ax0 && q.minx < ax1 && q.maxz >= az0 && q.minz < az1 && !out.near.includes(q)) out.near.push(q); } }
  return out;
}
/* trees from the tree-cover map (ESA WorldCover 10 m, world-wide); null = not available here -> scatter fallback */
const bFiles = new Map();
function baumTile(k, pfad) {
  if (!bFiles.has(k)) bFiles.set(k, (async () => {
    let buf = await cget('b:' + k, 60 * 864e5);
    if (!buf) { const r = await tileGet(pfad, k, pfad + k + '.bin'); if (!r.ok && r.status !== 404) throw new Error('HTTP ' + r.status); buf = r.ok ? r.buf : new ArrayBuffer(0); cput('b:' + k, buf); }
    if (buf.byteLength < 8) return null; // no trees in this tile
    const b = new Uint8Array(buf), w = b[4] | b[5] << 8, h = b[6] | b[7] << 8, mask = new Uint8Array(w * h);
    let p = 8, i = 0, on = 0;
    while (p < b.length && i < mask.length) { let n = 0, sh = 0, c; do { c = b[p++]; n += (c & 127) * Math.pow(2, sh); sh += 7; } while (c & 128); if (on) mask.fill(1, i, i + n); i += n; on ^= 1; }
    return { w, h, mask };
  })().catch(e => { bFiles.delete(k); throw e; }));
  return bFiles.get(k);
}
async function baumFor(x0, z0, x1, z1, rnd) {
  const q = QUELLEN && QUELLEN.basis && QUELLEN.basis.baeume; if (!q) return null;
  const a = toLatLon(x0, z1), b = toLatLon(x1, z0); // south-west, north-east
  const bb = q.bbox; if (bb && (a[1] < bb[0] || b[1] > bb[2] || a[0] < bb[1] || b[0] > bb[3])) return null;
  const T = q.raster || 0.025, pts = [];
  try {
    for (let iy = Math.floor(a[0] / T); iy <= Math.floor(b[0] / T); iy++) for (let ix = Math.floor(a[1] / T); ix <= Math.floor(b[1] / T); ix++) {
      const t = await baumTile(iy + '_' + ix, q.pfad); if (!t) continue;
      for (let r = 0; r < t.h; r++) {
        const lat = (iy + 1) * T - (r + 0.5) * T / t.h; if (lat < a[0] || lat > b[0]) continue;
        const zz = lz(merc(lat, 0).Y);
        for (let c = 0; c < t.w; c++) {
          if (!t.mask[r * t.w + c] || rnd() < 0.15) continue;
          const lon = ix * T + (c + rnd()) * T / t.w; if (lon < a[1] || lon > b[1]) continue;
          pts.push(lx(lon * Math.PI / 180 * R), zz + (rnd() - 0.5) * 6);
        }
      }
    }
  } catch (e) { return null; } // map not reachable: fall back to scattering trees over green areas
  return pts;
}
function eraFromYear(y) { return !y ? 0 : y < 1919 ? 1 : y < 1949 ? 2 : y < 1979 ? 3 : y < 2001 ? 4 : 5; }
function eraGuess(h, area) { return h > 22 ? 3 : area > 1500 ? 4 : 3; }
const ERA_WALLS = [null,
  // before 1919: cream, sand, pale ochre, soft pink, grey-blue, sage, sandstone
  ['#ecdcb8', '#e2c99a', '#e8d29a', '#e6c3b4', '#c4ccd0', '#c9d0b4', '#d6bf94', '#f0e6d2', '#dcb48c'],
  // 1919-48: brick and clinker, some ochre plaster
  ['#9a4e3c', '#8a4434', '#a8573f', '#b5643f', '#7a3e30', '#d9c08c', '#c9a77a'],
  // 1949-78: mostly white or off-white render, some post-war pastels and clinker
  ['#f3f1ea', '#eeede6', '#f2ece0', '#e9e7e0', '#f0eee8', '#e8e9e6', '#efe6cc', '#e6dcbc', '#dfe4df', '#9a4e3c'],
  // 1979-2000: white render, beige, clinker
  ['#efede6', '#e9e6dc', '#a8573f', '#d8cbb0', '#94503e', '#e6e0d2', '#c9b08a'],
  // 2001+: white, light grey, anthracite, wood
  ['#f2f0ea', '#e2e1dc', '#55585e', '#b9b6ae', '#a77d55', '#eae4d6', '#7d8086']].map(a => a && a.map(hex));
// Street View checks showed: most German facades are rendered (Putz); exposed brick is regional (north-west, coast) and era-bound.
const PLASTER = [null,
  ['#efe9dc', '#e8e6e0', '#dcdcd8', '#f2ece2', '#ecdcb8', '#e2c99a', '#e6c3b4', '#c4ccd0', '#c9d0b4', '#efd88f'],
  ['#e3c88c', '#ecd9a0', '#dccbaa', '#efeae0', '#cfcbc2', '#dcb8a6', '#e9dfc6'],
  ['#f3f1ea', '#eeede6', '#f2ece0', '#e9e7e0', '#f0eee8', '#efe6cc', '#e6dcbc', '#dfe4df', '#ecdfa8'],
  ['#efede6', '#e9e6dc', '#e6e0d2', '#d8cbb0', '#f2efe8', '#dcd8d0'],
  ['#f2f0ea', '#f4f2ee', '#e2e1dc', '#eeece6', '#55585e', '#b9b6ae', '#a77d55', '#eae4d6', '#f0eee8', '#d9d7d0']].map(a => a && a.map(hex));
const MATCOL = [null, null, hex('#e6dfcf'), hex('#c9b48a'), hex('#8a6a4a'), hex('#ece4d2'), hex('#7f9fb4'), hex('#a9a79f'), hex('#8c9096')]; // by material code
const STONE = ['#c9b48a', '#bfae8e', '#b3a68f', '#a8a294', '#c4b9a0', '#9d968a'].map(hex); // natural stone of castles and fortress walls without colour tag
/* Runde 137 (Google 3D, 40 squares: Mainz, Heidelberg, Frankfurt, Freiburg, Karlsruhe - churches drawn grey or white): south-west
   Germany builds its churches, castles and town halls from red Buntsandstein (Pfalz, Rhein-Main, Odenwald, Spessart, Main-Franken,
   Neckar, Black Forest, Breisgau). Churches and towers outside brick country are natural stone, not render. */
const RED_SAND = ['#a8584a', '#9e5446', '#b0645a', '#a35d4d', '#9a5a4c'].map(hex);
function redSandstone(x, z) { if (x === undefined) return false; const ll = toLatLon(x, z); return ll[0] >= 47.8 && ll[0] <= 50.35 && ll[1] >= 7.0 && ll[1] <= 10.3; }
function stoneWall(s, x, z) { const a = redSandstone(x, z) ? RED_SAND : STONE; return jitter(a[Math.floor(s * a.length)], s); }
/* Runde 238 (437 special buildings vs. aerial/oblique views): brick only where brick is the rule (North German plain, coast); Bavaria and
   the south-east mostly rendered churches (white / pale yellow); the red-sandstone belt half red stone, half render; elsewhere light stone.
   Castles and palaces: mostly light render, natural stone otherwise; civic buildings: light render or stone, brick only in brick country. */
const LIGHT_RENDER = ['#ece6d8', '#e8dcc0', '#f0e9d6', '#e3d3b0', '#dfe0dc', '#efe2c4'].map(hex);
function lightRender(s) { return jitter(LIGHT_RENDER[Math.floor(hashStr('lr' + s) * LIGHT_RENDER.length)], s); }
function sacredWall(era, s, x, z) { const ll = toLatLon(x, z), r = hashStr('sw' + s);
  if (brickProb(1, ll[0], ll[1]) >= 0.4) return wallFor(era, s, x, z);
  if (ll[0] < 50.4 && ll[1] > 10.3) return r < 0.8 ? lightRender(s) : stoneWall(s, x, z);
  if (redSandstone(x, z)) return r < 0.5 ? stoneWall(s, x, z) : lightRender(s);
  return r < 0.35 ? lightRender(s) : stoneWall(s, x, z); }
function castleWall(era, s, x, z, area) { const ll = toLatLon(x, z), r = hashStr('cw' + s);
  if (brickProb(1, ll[0], ll[1]) >= 0.4 && r < 0.15) return wallFor(era, s, x, z); /* Runde 241: northern palaces are mostly rendered */
  return (area > 600 ? r < 0.65 : r < 0.4) ? lightRender(s) : stoneWall(s, x, z); }
/* Runde 242: civic buildings in old towns looked like the houses next door - their own, stronger render colours (ochre, Schönbrunn yellow,
   pale rose, cool white, sandstone) */
const CIVIC_RENDER = ['#e2c068', '#e6cf86', '#d9a77a', '#e8c9b8', '#efe6cf', '#d8c49a'].map(hex); /* no cool white - read as grey concrete (Uelzen) */
function civicWall(era, s, x, z) { const ll = toLatLon(x, z), r = hashStr('cv' + s);
  if (era < 4 && brickProb(1, ll[0], ll[1]) < 0.4 && r < 0.7) return jitter(CIVIC_RENDER[Math.floor(hashStr('cr' + s) * CIVIC_RENDER.length)], s);
  if (era >= 4) { const w = wallFor(era, s, x, z); return w.brick && brickProb(1, ll[0], ll[1]) < 0.4 ? lightRender(s) : w; } /* Runde 241: no brick in the south */
  if (brickProb(1, ll[0], ll[1]) >= 0.4 && r < 0.4) return wallFor(era, s, x, z);
  return r < 0.7 ? lightRender(s) : stoneWall(s, x, z); }
const BRICK = ['#9a4e3c', '#8a4434', '#a8573f', '#b5643f', '#7a3e30', '#8e5a48'].map(hex);
const BRICK_ERA = [0, 0.6, 1.2, 0.5, 0.9, 0.3, 0.15];
const HALL = ['#c9ccce', '#aeb3b8', '#d8d8d2', '#8a9096', '#e2e0d8', '#7f8f9f', '#b9c2bf'].map(hex); // metal and panel facades of halls
function brickBase(lat, lon) { // rough regional share of exposed brick
  if (lon < 11 && (lat > 53.0 || (lat > 51.6 && lon < 7.9) || lat > 52.6)) return 0.6;     // north-west: Ostfriesland, Oldenburg, Münsterland, Niederrhein, Bremen/Hamburg
  if (lon < 11 && lat > 52.3) return 0.35;                                                  // rest of Lower Saxony / Schleswig-Holstein
  if (lon >= 11 && lat > 53.8) return 0.25;                                                 // Baltic coast towns
  return 0.12;                                                                              // centre, south and east (Berlin, Saxony …): rendered facades dominate
}
// probability of exposed brick: what OSM mappers recorded around here (by era), blended with the general rule as prior
function brickProb(era, lat, lon) {
  const prior = Math.min(0.9, brickBase(lat, lon) * (BRICK_ERA[era] || 0.5));
  if (!MATSTAT) return prior;
  // fine 0.1° cells where enough houses are tagged; otherwise the 0.5° cell, but capped in weight: it can be dominated by
  // a city 30 km away (Google 3D Monschau: Aachen's brick share made the Eifel half-timbered town red)
  let fc = null;
  if (MATSTAT.zellen_fein) { // own fine cell, else the 3×3 fine cells around it (~30 km), else the coarse cell
    const iy = Math.floor(lat / MATSTAT.fein), ix = Math.floor(lon / MATSTAT.fein);
    fc = MATSTAT.zellen_fein[iy + '_' + ix] || null;
    if (!fc) { const sum = [[0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0]]; let n = 0;
      for (let a = -1; a <= 1; a++) for (let c = -1; c <= 1; c++) { const z = MATSTAT.zellen_fein[(iy + a) + '_' + (ix + c)]; if (z) { n++; for (let e = 0; e < 6; e++) { sum[e][0] += z[e][0]; sum[e][1] += z[e][1]; } } }
      if (n) fc = sum; }
  }
  const cell = fc || (MATSTAT.zellen && MATSTAT.zellen[Math.floor(lat / MATSTAT.raster) + '_' + Math.floor(lon / MATSTAT.raster)]);
  if (!cell) return prior;
  let v = cell[era] || [0, 0]; if (v[0] + v[1] < 15) v = cell[0];
  /* Runde 137 (Google 3D/Street View, 40 squares: Dortmund, Karlsruhe, Kiel, Münster, Görlitz too red): mappers tag a brick facade
     far more often than a plain rendered one, so the tagged share overstates brick. The brick count is weighted down (x0.6). */
  let a = v[0] * 0.6, b = v[1]; if (!fc && a + b > 10) { const k = 10 / (a + b); a *= k; b *= k; }
  return (a + 15 * prior) / (a + b + 15);
}
// rendered wall colours that OSM mappers recorded around here (material.json "farben"), weighted by the square root of their
// count so the generic "white" tag does not drown the rest; only plausible plaster colours (not too dark, not garish)
const locCache = new Map();
function localColour(lat, lon, u) {
  const f = MATSTAT && MATSTAT.farben; if (!f) return null;
  const k = Math.floor(lat / MATSTAT.raster) + '_' + Math.floor(lon / MATSTAT.raster);
  let L = locCache.get(k);
  if (L === undefined) {
    L = null; const list = f[k];
    if (list) {
      const items = []; let tot = 0;
      for (const [q, n] of list) {
        const c = [parseInt(q[0], 16) / 15, parseInt(q[1], 16) / 15, parseInt(q[2], 16) / 15], [, sat, l] = rgb2hsl(c[0], c[1], c[2]);
        if (l < 0.5 || sat > 0.65) continue;
        const w = Math.sqrt(n); items.push([liftWall(c[0], c[1], c[2]), w]); tot += w;
      }
      if (items.length >= 3) L = { items, tot };
    }
    locCache.set(k, L);
  }
  if (!L) return null;
  let r = u * L.tot; for (const [c, w] of L.items) { r -= w; if (r < 0) return c; } return L.items[0][0];
}
function wallFor(era, s, x, z) {
  if (era === 6) { const c = jitter(HALL[Math.floor(s * HALL.length)], s); c.brick = false; return c; }
  // Street View Hamburg/Dresden: houses of one estate share material and often colour (built together). Decide per ~70 m cell
  // and era, with some houses deviating; old town houses (before 1919) stay individually varied.
  const ll = toLatLon(x, z), ck = era + ':' + gcell(x, z, 70), own = hashStr('o' + s) < (era <= 1 ? 0.6 : 0.2);
  const brick = (own ? hashStr('b' + s) : hashStr('bc' + ck)) < brickProb(era, ll[0], ll[1]);
  const a = brick ? BRICK : (PLASTER[era] || PLASTER[3]), pick = own || era <= 2 ? s : hashStr('pc' + ck);
  const loc = !brick && hashStr('lc' + (own || era <= 2 ? s : ck)) < 0.5 && localColour(ll[0], ll[1], pick);
  const c = jitter(loc || a[Math.floor(pick * a.length) % a.length], s); c.brick = brick; return c;
}
function eraWall(era, s) { const a = ERA_WALLS[era] || ERA_WALLS[3]; return jitter(a[Math.floor(s * a.length)], s); }

/* footprints of all buildings (from vector tiles): party walls, shops, collision */
/* Underpasses (phone test Bielefeld, Von-der-Recke-Strasse under Ostwestfalendamm and railway): OSM tags the bridge, the street below
   has no height. Everything lay on the same terrain, so every underpass looked like a level crossing. Rule: a street or path that
   crosses under a short road/rail bridge sinks into a trough - full depth under the bridge(s), straight ramps (10 %, paths 14 %) on
   both sides, retaining walls along the edges. The bridge itself keeps the terrain height. A dip is a straight strip:
   centre x/z, axis ux/uz along the street, half width hw, flat half length F, ramp length R, depth D. Shared by all tiles. */
/* Level-across streets (Runde 34) switched off: in bends and at junctions the corridors of several segments with different cross slopes
   overlap and road, sidewalk and lawn disagree again (phone test, Rheinstrasse). Needs a shared, finer height raster instead. */
/* Shared height raster (Runde 40): one 4 m grid per tile that says how much the ground is moved for level streets.
   Per node: W (0..1, how much of the street rule applies) and T (street axis height there). Height everywhere =
   terrain * (1 - W) + W * T, interpolated on the 4 m cells split along the same diagonal as the terrain grid. Ground, streets,
   sidewalks, objects, sprites, houses, the figure and the cars all read this one function - nothing can stick out of the street. */
let DZF = null, LEVEL_DZ = true, MERGE = true; const DZC = 4, DZB = 4;
function dzI(F, A, x, z) { const fx = x / DZC - F.gx0, fz = z / DZC - F.gz0, i = Math.floor(fx), j = Math.floor(fz); if (i < 0 || j < 0 || i >= F.nx - 1 || j >= F.nz - 1) return 0;
  const u = fx - i, v = fz - j, o = j * F.nx + i;
  if (u + v <= 1) { const a = A(o); return a + (A(o + 1) - a) * u + (A(o + F.nx) - a) * v; }
  const d = A(o + F.nx + 1); return d + (A(o + F.nx) - d) * (1 - u) + (A(o + 1) - d) * (1 - v); }
function dzLift(x, z, h) { const F = DZF; if (!F) return h; const w = dzI(F, o => F.W[o], x, z); if (w <= 0) return h; return h * (1 - w) + dzI(F, o => F.WT[o], x, z); }
function buildDZ(lines, halfW, bx0, bz0, bx1, bz1, ramps, emb, deckOver) { // ramps[li]: { E, Lr } = embankment of a raised bridge approach (Runde 51), else undefined
  const gx0 = Math.floor(bx0 / DZC), gz0 = Math.floor(bz0 / DZC), nx = Math.ceil(bx1 / DZC) - gx0 + 1, nz = Math.ceil(bz1 / DZC) - gz0 + 1;
  const W = new Float32Array(nx * nz), TS = new Float32Array(nx * nz), TN = new Float32Array(nx * nz); let any = false;
  /* Runde 288 (Nutzer, Bielefeld Kreuzstrasse / Detmolder Strasse, Street View: carriageways and the tram between them lie level; in the game
     the two directions stood 1-2 m apart and the tram bed between them was bumpy): every carriageway was levelled to the height of ITS OWN
     axis. Now a parallel carriageway 5-22 m beside it, with no house in between, is its partner: both take the mean height of the two
     axes, the strength comes from the slope across the whole street, and each levels the ground up to the middle between them (tram,
     median) - one flat cross-section. */
  const SG = new Map(), SGC = 16; lines.forEach((l, li) => { for (let i = 0; i + 3 < l.length; i += 2) { const x0 = l[i], z0 = l[i + 1], x1 = l[i + 2], z1 = l[i + 3], L = Math.hypot(x1 - x0, z1 - z0); if (L < .5) continue;
    for (let gx = Math.floor((Math.min(x0, x1) - 2) / SGC); gx <= Math.floor((Math.max(x0, x1) + 2) / SGC); gx++) for (let gz = Math.floor((Math.min(z0, z1) - 2) / SGC); gz <= Math.floor((Math.max(z0, z1) + 2) / SGC); gz++) { const k = gx * 100003 + gz; let c = SG.get(k); if (!c) SG.set(k, c = []); c.push(li, x0, z0, x1, z1); } } });
  const partner = (li, x, z, dx, dz) => { let best = null; const cx = Math.floor(x / SGC), cz = Math.floor(z / SGC);
    for (let u = -2; u <= 2; u++) for (let v = -2; v <= 2; v++) { const c = SG.get((cx + u) * 100003 + cz + v); if (!c) continue;
      for (let q = 0; q < c.length; q += 5) { if (c[q] === li) continue; const x0 = c[q + 1], z0 = c[q + 2], ex = c[q + 3] - x0, ez = c[q + 4] - z0, L = Math.hypot(ex, ez); if (Math.abs((ex * dx + ez * dz) / L) < .9) continue;
        const t = ((x - x0) * ex + (z - z0) * ez) / (L * L); if (t < -.05 || t > 1.05) continue; const px = x0 + ex * t, pz = z0 + ez * t, lat = (px - x) * -dz + (pz - z) * dx, D = Math.abs(lat);
        if (D < 5 || D > 22 || (best && D >= best.D)) continue; best = { D, side: Math.sign(lat), px, pz }; } }
    if (best && typeof fpAt === 'function') { for (const f of [.3, .5, .7]) if (fpAt(x + (best.px - x) * f, z + (best.pz - z) * f)) return null; } /* a house between: two separate streets */
    return best; };
  lines.forEach((l, li) => { const a = halfW[li]; if (!(a > 0) || l.length < 4) return;
    const P = [l[0], l[1]]; for (let i = 0; i + 3 < l.length; i += 2) { const L = Math.hypot(l[i + 2] - l[i], l[i + 3] - l[i + 1]), n = Math.max(1, Math.ceil(L / 2)); for (let k = 1; k <= n; k++) P.push(l[i] + (l[i + 2] - l[i]) * k / n, l[i + 1] + (l[i + 3] - l[i + 1]) * k / n); }
    const m = P.length / 2 - 1, H = new Float32Array(m + 1), s0 = new Float32Array(m), s1 = new Float32Array(m), s = new Float32Array(m), R = 6;
    const PD = new Float32Array(m + 1), PS = new Int8Array(m + 1), PH = new Float32Array(m + 1); /* partner: distance, side (+ = left normal), its axis height */
    for (let k = 0; k <= m; k++) { const k0 = Math.max(0, k - 1), k1 = Math.min(m, k + 1), ex = P[k1 * 2] - P[k0 * 2], ez = P[k1 * 2 + 1] - P[k0 * 2 + 1], L = Math.hypot(ex, ez); if (L < 1e-3) continue;
      const pr = lines.solo && lines.solo.has(li) ? null : partner(li, P[k * 2], P[k * 2 + 1], ex / L, ez / L); if (pr) { /* Runde 414: an underpass piece keeps its own ground - no averaging with a carriageway beside it (Johannistal beside the Ostwestfalendamm in its cutting: 2.9 m too deep) */ PD[k] = pr.D; PS[k] = pr.side; PH[k] = hAt(pr.px, pr.pz); } }
    /* Runde 310 (Nutzer, Heidelberg mountain road: "die Straße ist total wellig"): a street forking off or a lower street beside it was taken
       as the partner carriageway - the road was pulled half-way to its height in patches (dips of 1.5 m). A partner is one only where it runs
       alongside steadily (distance changing less than 2 m within 10 m before and after: a fork moves away) and lies at most 15 % across */
    { const ok = new Uint8Array(m + 1); for (let k = 0; k <= m; k++) { if (!PD[k]) continue; let g = Math.abs(PH[k] - hAt(P[k * 2], P[k * 2 + 1])) <= .15 * PD[k];
        for (const j of [Math.max(0, k - 5), Math.min(m, k + 5)]) if (j !== k && (!PD[j] || Math.abs(PD[j] - PD[k]) > 2)) g = false; ok[k] = g ? 1 : 0; }
      for (let k = 0; k <= m; k++) if (!ok[k]) { PD[k] = 0; PS[k] = 0; } }
    const hAxis = (k, f, x, z) => { const k2 = Math.min(m, k + 1), d0 = PD[k], d1 = PD[k2]; const h = hAt(x, z); if (!d0 && !d1) return h; const ph = d0 && d1 ? PH[k] + (PH[k2] - PH[k]) * f : d0 ? PH[k] : PH[k2]; return (h + ph) / 2; };
    { /* axis height: terrain at stations every 8 m, linear in between (a smooth, nearly planar raster - big pieces stay whole) */ const st = [0]; let acc = 0; const cum = [0];
      for (let k = 1; k <= m; k++) { acc += Math.hypot(P[k * 2] - P[k * 2 - 2], P[k * 2 + 1] - P[k * 2 - 1]); cum.push(acc); }
      const ns = Math.max(1, Math.round(acc / 8)), sv = []; for (let q = 0; q <= ns; q++) { const t = acc * q / ns; let k = 0; while (k < m && cum[k + 1] < t) k++; const f = cum[k + 1] > cum[k] ? (t - cum[k]) / (cum[k + 1] - cum[k]) : 0; sv.push(hAxis(k, f, P[k * 2] + (P[k * 2 + 2] - P[k * 2]) * f, P[k * 2 + 1] + (P[k * 2 + 3] - P[k * 2 + 1]) * f)); }
      for (let k = 0; k <= m; k++) { const t = acc ? cum[k] / acc * ns : 0, q = Math.min(ns - 1, Math.floor(t)); H[k] = sv[q] + (sv[q + 1] - sv[q]) * (t - q); } }
    /* only steep streets: strength from the cross slope (8 % -> 0, 14 % -> 1), widened and averaged over +-12 m along the street (gentle ramps) */
    for (let k = 0; k < m; k++) { const ex = P[k * 2 + 2] - P[k * 2], ez = P[k * 2 + 3] - P[k * 2 + 1], L = Math.hypot(ex, ez); if (L < 1e-3) continue;
      const qx = -ez / L, qz = ex / L, mx = P[k * 2] + ex / 2, mz = P[k * 2 + 1] + ez / 2; let g = Math.abs(hAt(mx + qx * a, mz + qz * a) - hAt(mx - qx * a, mz - qz * a)) / (2 * a);
      if (PD[k]) g = Math.max(g, Math.abs(PH[k] - hAt(P[k * 2], P[k * 2 + 1])) / PD[k]); /* the slope across the whole street (both directions) */
      s0[k] = Math.max(0, Math.min(1, (g - .08) / .06)); }
    for (let k = 0; k < m; k++) { let v = 0; for (let q = Math.max(0, k - R); q <= Math.min(m - 1, k + R); q++) v = Math.max(v, s0[q]); s1[k] = v; }
    for (let k = 0; k < m; k++) { let v = 0, c = 0; for (let q = Math.max(0, k - R); q <= Math.min(m - 1, k + R); q++) { v += s1[q]; c++; } s[k] = v / c; }
    if (lines.force && lines.force.has(li)) s.fill(1); /* Runde 343: open underpass - always levelled */
    const rp = ramps && ramps[li]; if (rp) { let cum = 0; for (let k = 0; k <= m; k++) { if (k) cum += Math.hypot(P[k * 2] - P[k * 2 - 2], P[k * 2 + 1] - P[k * 2 - 1]); const h0 = H[k]; H[k] += rp.E * Math.max(0, 1 - cum / rp.Lr); if (deckOver) { const dk = deckOver(P[k * 2], P[k * 2 + 1]); if (dk < Infinity) H[k] = Math.max(h0, Math.min(H[k], dk - 4.7)); } if (k < m) s[k] = cum < rp.Lr + 4 ? 1.1 : 0; } } /* Runde 330: a ramp passing under another deck stays 4.7 m below it (Ludwigshafen) */ /* 1.1: wins over the level-street rule on the same road */
    for (let k = 0; k < m; k++) { if (s[k] < .01) continue; const x0 = P[k * 2], z0 = P[k * 2 + 1], ex = P[k * 2 + 2] - x0, ez = P[k * 2 + 3] - z0, L2 = ex * ex + ez * ez; if (L2 < 1e-6) continue;
      const pd = Math.max(PD[k], PD[k + 1]), aP = pd ? Math.max(a, pd / 2 + .5) : a, sideP = PS[k] || PS[k + 1], e = aP + DZB, Ls = Math.sqrt(L2); /* towards the partner: level up to the middle */
      const i0 = Math.max(0, Math.ceil((Math.min(x0, x0 + ex) - e) / DZC) - gx0), i1 = Math.min(nx - 1, Math.floor((Math.max(x0, x0 + ex) + e) / DZC) - gx0);
      const j0 = Math.max(0, Math.ceil((Math.min(z0, z0 + ez) - e) / DZC) - gz0), j1 = Math.min(nz - 1, Math.floor((Math.max(z0, z0 + ez) + e) / DZC) - gz0);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const px = (i + gx0) * DZC, pz = (j + gz0) * DZC, q = Math.max(0, Math.min(1, ((px - x0) * ex + (pz - z0) * ez) / L2)), d = Math.hypot(px - x0 - ex * q, pz - z0 - ez * q); if (d >= e) continue;
        const aa = sideP && Math.sign(((px - x0) * -ez + (pz - z0) * ex) / Ls) === sideP ? aP : a; if (d >= aa + DZB) continue;
        const w = (d <= aa ? 1 : 1 - (d - aa) / DZB) * s[k], t = H[k] + (H[k + 1] - H[k]) * q, o = j * nx + i; if (w <= 0) continue;
        if (w > W[o] + .05) { W[o] = w; TS[o] = t; TN[o] = 1; } else if (w > W[o] - .05) { if (w > W[o]) W[o] = w; TS[o] += t; TN[o]++; } any = true; } } });
  /* Runde 325 (Nutzer, Köln Hohenzollernbrücke: "alles durcheinander" - the tracks mapped as bridge lay on their decks 53-56 m high, the
     tracks beside them followed the ground falling to the Rhine bank, 42-50 m): an embankment under a track on the ground that runs alongside
     a raised track deck, up to the deck, running out at 3 % - one level track field, as on the real viaduct */
  const RAILSRC = new Set([325, 328, 330, 343]); /* track beds: their core (3.5 m around the track and its end - it meets the deck) is cut only over the carriageway itself (street + 1.5 m: tracks doubled from the neighbouring tile without their bridge flag cross it on the ground) for an open underpass - the track runs on to the deck */
  /* (Runde 425: each cell of a track bed tested every open underpass of the tile - city tiles with many of them took 1.5 s longer; now only
     the underpasses whose box reaches the track piece) */
  const RBED = emb && emb.length ? new Uint8Array(nx * nz) : null;
  const CUTB = emb && emb.cut ? emb.cut.map(([l, r0, hw]) => { const r = Math.max(r0, hw + 1.5); let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity; for (let i = 0; i + 1 < l.length; i += 2) { a = Math.min(a, l[i]); b = Math.min(b, l[i + 1]); c = Math.max(c, l[i]); d = Math.max(d, l[i + 1]); } return [a - r, b - r, c + r, d + r]; }) : null;
  if (emb) for (const E of emb) { const P = E.P, a = E.a, fb = E.fb || DZB; for (let k = 0; k + 3 < P.length; k += 2) { const h0e = E.H[k / 2], h1e = E.H[k / 2 + 1]; if (h0e === null || h1e === null) continue;
      const x0 = P[k], z0 = P[k + 1], ex = P[k + 2] - x0, ez = P[k + 3] - z0, L2 = ex * ex + ez * ez; if (L2 < 1e-6) continue; const e = a + fb;
      const sx0 = Math.min(x0, x0 + ex) - e, sz0 = Math.min(z0, z0 + ez) - e, sx1 = Math.max(x0, x0 + ex) + e, sz1 = Math.max(z0, z0 + ez) + e, cuts = CUTB ? emb.cut.filter((_, ci) => { const B = CUTB[ci]; return B[0] <= sx1 && B[2] >= sx0 && B[1] <= sz1 && B[3] >= sz0; }) : null;
      const i0 = Math.max(0, Math.ceil((Math.min(x0, x0 + ex) - e) / DZC) - gx0), i1 = Math.min(nx - 1, Math.floor((Math.max(x0, x0 + ex) + e) / DZC) - gx0);
      const j0 = Math.max(0, Math.ceil((Math.min(z0, z0 + ez) - e) / DZC) - gz0), j1 = Math.min(nz - 1, Math.floor((Math.max(z0, z0 + ez) + e) / DZC) - gz0);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const px = (i + gx0) * DZC, pz = (j + gz0) * DZC, q = Math.max(0, Math.min(1, ((px - x0) * ex + (pz - z0) * ez) / L2)), d = Math.hypot(px - x0 - ex * q, pz - z0 - ez * q); if (d >= e) continue;
        const w = d <= a ? 1 : 1 - (d - a) / fb, t = h0e + (h1e - h0e) * q, o = j * nx + i; if (w <= 0) continue;
        const Ls = Math.sqrt(L2), al = ((px - x0) * ex + (pz - z0) * ez) / Ls, strip = Math.abs((px - x0) * ez - (pz - z0) * ex) / Ls <= 2.5 && al >= -4 && al <= Ls + 4; /* the track's own strip, on to 4 m beyond its end */
        if (cuts && cuts.length && cuts.some(([l, r0, hw, n4]) => { const r = E.keep && strip && !n4 ? hw + 1.5 : r0; /* Runde 415: not beside an open underpass under railway bridges - there the track strip rose into the street; its wall hides the cut */ /* (Runde 345, Münster Hbf: street + 2.2 / + 3 m made the street there flatter but cut notches into the tracks at Stolbergstraße, where the deck end lies 2.8 m from the street edge - less than one raster cell; unbroken tracks first) */ for (let c = 0; c + 3 < l.length; c += 2) { const ax = l[c], az = l[c + 1], dx = l[c + 2] - ax, dz = l[c + 3] - az, LL = dx * dx + dz * dz || 1, tt = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / LL)); if (Math.hypot(ax + dx * tt - px, az + dz * tt - pz) < r) return true; } return false; })) continue; /* Runde 343: open underpass */
        if (E.ex && E.ex.some(an => { const ax = px - an.x, az = pz - an.z; return Math.abs(ax * an.sz - az * an.sx) < an.sw + 1 && Math.abs(ax * an.sx + az * an.sz) < 18; })) continue; /* Runde 328: the street passing under the bridge */
        if (w > W[o] + .05 || (w > W[o] - .05 && t > TS[o] / (TN[o] || 1))) { W[o] = Math.max(w, W[o]); TS[o] = t; TN[o] = 1; any = true; if (RBED) RBED[o] = RAILSRC.has(E.src) && w >= .99 ? 1 : 0; } } } }
  /* Runde 426 (Köln Hauptbahnhof against Google Earth: a level track field; in the game the ground came up through ballast and tracks in
     patches - each track brings its own profile from the laser (+-0.3 m), and the 4 m points of the field took the one or the other track
     in a checkerboard): the core of the track beds (full weight) is evened out over its neighbours within 4 m (twice) - one level plateau */
  if (RBED) for (let pass = 0; pass < 2; pass++) { const NT = new Float32Array(TS.length);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const o = j * nx + i; if (!RBED[o]) continue; let sm = 0, c = 0;
      for (let v = Math.max(0, j - 1); v <= Math.min(nz - 1, j + 1); v++) for (let u = Math.max(0, i - 1); u <= Math.min(nx - 1, i + 1); u++) { const q = v * nx + u; if (RBED[q]) { sm += TS[q] / (TN[q] || 1); c++; } }
      NT[o] = sm / c; }
    for (let o = 0; o < TS.length; o++) if (RBED[o]) { TS[o] = NT[o]; TN[o] = 1; } }
  if (!any) return null;
  const WT = new Float32Array(nx * nz), T = new Float32Array(nx * nz), mod = new Uint8Array(nx * nz);
  for (let o = 0; o < W.length; o++) if (W[o] > .001) { W[o] = Math.min(1, W[o]); T[o] = TS[o] / TN[o]; WT[o] = W[o] * T[o]; } else W[o] = 0;
  for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) { const o = j * nx + i; if (W[o] || W[o + 1] || W[o + nx] || W[o + nx + 1]) mod[o] = 1; }
  return { gx0, gz0, nx, nz, W, WT, T, mod };
}
/* Runde 328 (Nutzer, Bielefeld: "Gleise, die vom Bahnhof weggehen, verlaufen eigentlich auf einem Damm" - Brackwede against Google Earth:
   the tracks lie 3 m over the land beside them, in the game 0.8 m; the height model (12 m pixels) blurs a 15 m wide embankment away, the
   map data say nothing about it): a railway that crosses a street or path on a short bridge lies on an embankment - in the game the track
   stayed on the ground and the street was dug 4.6 m deep. Every such crossing is an anchor: the track there lies 3.5 m over the street (the
   street still sinks the rest of its clearance); from the anchors the embankment runs level 150 m along the line, then down at 1 %
   (between near underpasses one dam); a level crossing holds the track to the ground (up at 1 % from it). A pure function of the anchors
   (each tile enters those of its own square when its troughs are found - the 3 x 3 tiles around a tile are known before it is built, the
   reach of 550 m stays inside them): the same in every tile. */
const DIPS = new Map(), dipGrid = new Map(), dgk = (x, z) => Math.floor(x / 64) * 100003 + Math.floor(z / 64);
function addDip(d) { const k = Math.round(d.x) + ',' + Math.round(d.z); if (DIPS.has(k)) return;
  // the same underpass seen from a neighbouring tile (clipped differently) must not make a second, shifted trough: the first one wins
  // (Runde 87: only a trough of the same kind - a street trough beside a motorway trough is not the same underpass)
  for (const e of dipsIn(d.x - 1, d.z - 1, d.x + 1, d.z + 1)) if (!!e.cut === !!d.cut && !!e.portal === !!d.portal && Math.abs(e.ux * d.ux + e.uz * d.uz) > .85 && Math.abs(dipT(e, d.x, d.z)) < Math.min(e.hw, d.hw) * .5 && Math.abs(dipS(e, d.x, d.z)) < e.F + d.F + e.R) return; // (Runde 87: on the same centre line - the other carriageway 10 m beside it is not the same underpass)
  DIPS.set(k, d); const e = d.F + d.R + d.hw;
  for (let x = Math.floor((d.x - e) / 64); x <= Math.floor((d.x + e) / 64); x++) for (let z = Math.floor((d.z - e) / 64); z <= Math.floor((d.z + e) / 64); z++) { const kk = x * 100003 + z; let a = dipGrid.get(kk); if (!a) dipGrid.set(kk, a = []); a.push(d); } }
function dipsIn(x0, z0, x1, z1) { const out = new Set(); for (let x = Math.floor(x0 / 64); x <= Math.floor(x1 / 64); x++) for (let z = Math.floor(z0 / 64); z <= Math.floor(z1 / 64); z++) { const a = dipGrid.get(x * 100003 + z); if (a) for (const d of a) out.add(d); } return [...out]; }
const dipS = (d, x, z) => (x - d.x) * d.ux + (z - d.z) * d.uz, dipT = (d, x, z) => -(x - d.x) * d.uz + (z - d.z) * d.ux;
const dipProfile = (d, s) => { if (d.F < 0) { if (s > 0) return 0; s = -s; } else s = Math.abs(s); const F = Math.max(0, d.F); return s <= F ? d.D : s >= F + d.R ? 0 : d.D * (1 - (s - F) / d.R); }; // F < 0: tunnel approach, one-sided (Runde 79)
function dipAtList(L, x, z) { let m = 0; for (const d of L) { if (Math.abs(dipT(d, x, z)) > d.hw) continue; const v = dipProfile(d, dipS(d, x, z)); if (v > m) m = v; } return m; }
const wetCells = new Set(), wk = (x, z) => Math.floor(x / 8) * 100003 + Math.floor(z / 8); // 8 m cells with water (all loaded tiles)
const fpgrid = new Map(), castleAreas = new Set(), bridgeGrid = new Map(), bk = (i, j) => i * 100003 + j; function bgAdd(x, z) { const k = bk(Math.floor(x / 8), Math.floor(z / 8)); let a = bridgeGrid.get(k); if (!a) bridgeGrid.set(k, a = []); a.push(x, z); if (CAP) CAP.bg.push(x, z); } // bridgeGrid: points every 2 m along bridge roads/paths (rdk cells)
function gAdd(grid, it) {
  for (let ix = Math.floor(it.minx / CELL); ix <= Math.floor(it.maxx / CELL); ix++)
    for (let iz = Math.floor(it.minz / CELL); iz <= Math.floor(it.maxz / CELL); iz++) { const k = gkey(ix, iz); let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(it); }
  if (grid === fpgrid) { if (CAP) CAP.fp.push(it); else if (MAINREC) MAINREC.fp.push(it); } /* Runde 463: worker pool */
}
function gRemove(grid, pred) { for (const [k, a] of grid) { const b = a.filter(i => !pred(i)); if (b.length) grid.set(k, b); else grid.delete(k); } }
function fpAt(x, z, not, withParts) { /* withParts: also OSM building parts (Runde 479) - for the LoD2 block rule only */
  const a = fpgrid.get(gkey(Math.floor(x / CELL), Math.floor(z / CELL))); if (!a) return null; let best = null;
  for (const it of a) { if (it === not || (it.part && !withParts) || x < it.minx || x > it.maxx || z < it.minz || z > it.maxz) continue; if (inPoly(x, z, it.p) && (!best || it.h > best.h)) best = it; }
  return best;
}
/* Runde 498 (Earth-Gegenprobe: Schloss Charlottenburg als weißer Wohnblock): OSM records are points at the middle of their building - for a U-, L- or ring-shaped
   building that point lies in the courtyard, outside the outline, and the type, year and material were lost. fpNear: the outline that holds the point, else the
   outline whose own area middle lies at the point (within a tenth of its size) */
function areaMid(r) { let A = 0, cx = 0, cz = 0; for (let i = 0, n = r.length; i < n; i += 2) { const j = (i + 2) % n, c = r[i] * r[j + 1] - r[j] * r[i + 1]; A += c; cx += (r[i] + r[j]) * c; cz += (r[i + 1] + r[j + 1]) * c; } return Math.abs(A) < 1e-6 ? null : [cx / (3 * A), cz / (3 * A)]; }
function edgeDist(x, z, r) { let d = Infinity; for (let i = 0, n = r.length; i < n; i += 2) { const j = (i + 2) % n, ax = r[i], az = r[i + 1], ux = r[j] - ax, uz = r[j + 1] - az, L = ux * ux + uz * uz;
  const t = L > 0 ? Math.max(0, Math.min(1, ((x - ax) * ux + (z - az) * uz) / L)) : 0; d = Math.min(d, Math.hypot(x - ax - ux * t, z - az - uz * t)); } return d; }
function fpNear(x, z, onlyParts) { if (!onlyParts) { const hit = fpAt(x, z); if (hit) return hit; }
  const a = fpgrid.get(gkey(Math.floor(x / CELL), Math.floor(z / CELL))); if (!a) return null; let best = null, bd = Infinity;
  for (const it of a) { if (!!it.part !== !!onlyParts || x < it.minx - 6 || x > it.maxx + 6 || z < it.minz - 6 || z > it.maxz + 6) continue;
    let d = inPoly(x, z, it.p) ? 0 : edgeDist(x, z, it.p); // up to 6 m beside the outline
    const m = it.mid || (it.mid = areaMid(it.p)); if (m && Math.hypot(m[0] - x, m[1] - z) < 2 + 0.1 * Math.hypot(it.maxx - it.minx, it.maxz - it.minz)) d = Math.min(d, 1); // the middle of a courtyard building
    if (d <= 6 && (d < bd || (d === bd && best && it.h > best.h))) { bd = d; best = it; } }
  return best; }
/* Runde 498: the tile builder puts a record at the mean of its outline's nodes - for a U-shaped palace with a detailed front that is somewhere in the courtyard.
   When no outline holds the point or lies within 6 m: the smallest outline whose box holds it (only for records with a type or year) */
function fpBox(x, z, parts) { const a = fpgrid.get(gkey(Math.floor(x / CELL), Math.floor(z / CELL))); if (!a) return null; let best = null, ba = Infinity;
  for (const it of a) { if (!!it.part !== !!parts || x < it.minx || x > it.maxx || z < it.minz || z > it.maxz) continue; const ar = (it.maxx - it.minx) * (it.maxz - it.minz); if (ar < ba) { ba = ar; best = it; } }
  return best; }
/* Runde 498: a part without its own record takes type, year and levels from the hidden outline of its building (filled from the records, any tile) */
function inheritFp(fp, x, z) { if (!fp || fp.btype) return fp; const a = fpgrid.get(gkey(Math.floor(x / CELL), Math.floor(z / CELL))); if (!a) return fp;
  for (const it of a) if (it.part && (it.btype || it.year) && x >= it.minx && x <= it.maxx && z >= it.minz && z <= it.maxz && inPoly(x, z, it.p)) { if (it.btype) fp.btype = it.btype; if (it.year && !fp.year) fp.year = it.year; if (it.landmark) fp.landmark = true; if (it.levels && !fp.levels) fp.levels = it.levels; break; }
  return fp; }
// coarse grid of where streets and squares are (6 m cells): decides which side of a house faces the street
const roadGrid = new Set(), rg = (x, z) => Math.floor(x / 6) * 100003 + Math.floor(z / 6);
const DRVG = new Set(), rg4 = (x, z) => Math.floor(x / 4) * 100003 + Math.floor(z / 4); /* Runde 328c: 4 m cells on the axis of carriageways on the ground (no bridge, no tunnel) */
/* Runde 250 (Earth, Polizei Muenster Moltkestrasse: the street lies 20 m away behind a parking strip): public buildings look up to 35 m for their street */
function farStreet(cx, cz, nx, nz) { for (let d = 2.5; d <= 35; d += 2.5) { const x = cx + nx * d, z = cz + nz * d; if (roadGrid.has(rg(x, z))) return true; if (d > 3 && fpAt(x, z)) return false; } return false; }
function facesStreet(cx, cz, nx, nz) {
  for (let d = 2.5; d <= 16; d += 2.5) {
    const x = cx + nx * d, z = cz + nz * d;
    if (roadGrid.has(rg(x, z))) return true;
    if (d > 3 && fpAt(x, z)) return false; // another house in between
  }
  return false;
}
const SHOPRX =/shop|store|grocery|clothing|restaurant|cafe|fast_food|bar|pub|bank|pharmacy|bakery|hairdresser|ice_cream|beer|alcohol|jewel|books|shoes|butcher|florist|optician|gift|furniture|hardware|mobile|electronics|toys|beauty|laundry|kiosk|deli|confection|travel|post|chemist|supermarket|department|convenience|bicycle_shop|music|art|photo|tobacco|wine|tea|coffee|chocolate|cosmetics|perfum|stationery|copyshop|tailor|dry_cleaning|bookmaker|money|nightclub|biergarten|food_court/;

/* geometry writer (non-indexed, flat normals; optional per-vertex facade code) */
/* Runde 338 (loading speed): the ground of a map tile (Geo.drape, about half of the build time) is laid by 1-3 helper workers, each
   taking every n-th column of terrain cells - every cell is cut, levelled and joined on its own, so the pieces are the same as in one
   worker (only their order differs). The inputs are frozen when the tile is built (terrain grid, height raster, troughs, water field),
   so the main worker can build the next tile meanwhile. No helpers (few cores, or a helper fails): laid here as before. */
/* Runde 340: the settings of the start message, also for the helper that works out bridge pieces (it must work exactly like this worker) */
let INITMSG = null;
function applyInit(m) { WELT = /^(west|cyber|mittel)$/.test(m.welt) ? m.welt : 'heute'; TERRAIN_ON = !!m.terrain; LEVEL_DZ = m.eben !== false; STR_ON = m.breiten !== false; self.NOREPRIO = m.reprio === false; if (m.hc) self.HCTEST = m.hc; self.KERBOFF = m.kerboff === true; MERGE = m.verbinden !== false; self.GASSEN = m.gassen !== false; /* Runde 356: ?gassen=0 keeps the class widths (comparison) */
    { const v = Math.max(1, Math.min(3, m.view || 1)) - 1; MVT_RADIUS = [750, 1100, 1500][v]; MVT_DROP = [2600, 3000, 3400][v]; L2_RADIUS = WELT === 'heute' ? [450, 700, 950][v] : 0; L2_DROP = [1000, 1350, 1700][v]; } /* view distance setting */ const o = merc(m.lat, m.lon); O = { X0: o.X, Y0: o.Y, c: Math.cos(m.lat * Math.PI / 180) }; pos = { X: o.X, Y: o.Y }; }
/* Runde 340 (Köln Deutz: the deck stood up to 1.8 m higher after a detour to the east - the bridge net took every piece entered in the
   session so far): the net of a tile is the bridge structure it belongs to and nothing else. Which tiles that is follows from the map data
   alone - a bridge line within 12 m of a shared edge (in the data of either tile) joins the two tiles, and so on (brKomp). The pieces of the
   other tiles are worked out by a helper worker from their own data, the same way as here (buildMVT in 'pieces only' mode, in its own
   memory, so nothing here changes). Every tile of a structure solves the same net: no seams, no rebuilding, the same in any order. */
/* Runde 426 (Münster Hbf: a 2.8 m hole in the tracks at a tile edge): the bridge pieces of the neighbours came from the store with the key of
   v988 - worked out by rules 90 versions old (70 pieces instead of 84, the tracks at the edge missing), so each tile had its own idea of the
   deck there. Pieces worked out by the game's rules are kept under the game's version - every new version works them out afresh */
const BRP_VER = (() => { try { return new URLSearchParams(self.location.search).get('v') || '0'; } catch (e) { return '0'; } })();
const BRP = new Map(), brpPend = new Map(), sthWait = new Map(); let STH = null, sthOk = null, sthSeq = 0;
/* Runde 512 (Nutzer-Protokolle Handy v1173/v1176, Berlin: die ersten Kacheln erst nach 22-28 s; Bauzeiten am PC: 3,7 von 8,4 s "Warte auf
   das Brückennetz"): the Spree bridges join 15 tiles into one structure. One helper worked out their pieces one tile after the other, and
   brKomp asked for them one at a time as it found them - seven waves, 5 s on the PC, about 25 s on a phone, while the builders waited with
   their cores idle. Now 1-3 helpers share the tiles (one queue, one tile at a time each, the ones waited for first), and brKomp asks for
   the neighbours of every piece in its queue at once. The result is the same: the tiles are taken into the search in the same order as
   before. Runde 513 (Handy-Protokoll v1185: no faster, the phone's cores are all busy at the start): the 3x3 fetched ahead is gone - a
   third of the pieces worked out were not part of any structure, extra work exactly when the phone has none to spare */
let STHN = 1;
function sthStart() { if (sthOk !== null) return sthOk; sthOk = false; if (HELFER || !INITMSG || !tilesUrl) return false;
  const hc = (self.navigator && navigator.hardwareConcurrency) || 2, mem = (self.navigator && navigator.deviceMemory) || 8; STHN = hc >= 8 && mem > 4 ? 3 : hc >= 6 ? 2 : 1;
  STH = []; for (let i = 0; i < STHN; i++) { try { const w = new Worker(helferUrl()), W = { w, busy: false }; w.onmessage = e => { const m = e.data, cb = sthWait.get(m.id); if (cb) { sthWait.delete(m.id); cb(m); } };
    w.postMessage({ type: 'stinit', init: INITMSG, tilesUrl }); STH.push(W); } catch (e) { break; } }
  sthOk = STH.length > 0; return sthOk; }
const STQ = [], STJ = new Map(); let STN = 0;
function sthPump() { for (const W of STH) { if (W.busy || !STQ.length) continue; let b = 0; for (let i = 1; i < STQ.length; i++) if (STQ[i].p < STQ[b].p || (STQ[i].p === STQ[b].p && STQ[i].n < STQ[b].n)) b = i;
    const j = STQ.splice(b, 1)[0]; W.busy = true; j.go(W); } }
/* Runde 514 (Handy-Protokolle: 8 s "Warte auf das Brückennetz" nach jeder neuen Version - the pieces were kept under the game version, so
   every release made every player work them out again on the first visit, for the whole structure): the pieces of the last version are kept
   too (brp:last:tile) and used at once when the current ones are missing. Once the world is free, each piece list taken over that way is
   worked out again by the current rules (behind everything else); is it different (the rules changed), it is kept and every tile built
   with it is built again - so Runde 426 (old pieces, a hole in the tracks) cannot stay */
const BRV = [], BRVS = new Set(), KUSE = new Map(), STALEB = new Set(); let BRVrun = false;
function brVerifyKick() { if (PAR || BRVrun || !BRV.length) return; BRVrun = true; const k = BRV.shift();
  brRechne(k, 2).then(r => { BRVS.delete(k); const same = brSame(BRP.get(k), r); BRP.set(k, r);
    if (!same) { post({ type: 'info', msg: 'Brückenstücke nach neuen Regeln: ' + k }); for (const t of KUSE.get(k) || []) { const R = mvt.get(t); if (!R) continue;
      if (R.state === 'ready') { R.state = 'loading'; enqueue({ kind: 'Karte', rec: R, prio: -300, run: () => loadMVT(R, t) }); } else STALEB.add(t); } } })
    .catch(() => { }).finally(() => { BRVrun = false; brVerifyKick(); }); }
function brRechne(k, p) { const ck = 'brp:' + BRP_VER + ':' + k;
  return new Promise((res, rej) => { const j = { p, n: ++STN, go: W => { STJ.delete(k); const id = ++sthSeq, [x, y] = k.split('/').map(Number), done = () => { W.busy = false; sthPump(); },
        t = setTimeout(() => { sthWait.delete(id); done(); rej(new Error('Brueckenstuecke ' + k + ': keine Antwort')); }, 90000);
      sthWait.set(id, m => { clearTimeout(t); done(); if (m.err) rej(new Error(m.err)); else res(m.r); }); W.w.postMessage({ type: 'stuecke', id, tx: x, ty: y }); } };
      if (p < 2) STJ.set(k, j); STQ.push(j); sthPump(); }).then(r => { const js = JSON.stringify(Object.assign({ o: [O.X0, O.Y0, O.c, H0] }, r)); cput(ck, js); cput('brp:last:' + k, js); return r; }); }
/* Runde 517 (gemessen, Bielefeld: every kept piece list "after new rules", the kept and the new pieces 1267 m apart): the pieces are in the
   local frame of the start point (lx, lz), and they were kept without it - a later start elsewhere took them shifted by the distance between
   the two starts (bridges joined wrong, ramps at the wrong place), and Runde 514 found them all changed and built every tile again. They are
   kept with their start point now and moved into this one when read; lists kept without it are worked out again */
function brpRead(js) { const r = JSON.parse(js); if (!r || !r.o || r.o.length < 4) return null; const [X0, Y0, c, h0] = r.o; delete r.o; if (X0 === O.X0 && Y0 === O.Y0 && c === O.c && h0 === H0) return r;
  const P = q => { const X = q[0] / c + X0, Y = -q[1] / c + Y0; q[0] = (X - O.X0) * O.c; q[1] = -(Y - O.Y0) * O.c; }, dh = (h0 || 0) - (H0 || 0); /* heights: over the terrain height at the start point (H0) */
  const Hm = (o, f) => { if (typeof o[f] === 'number') o[f] += dh; };
  for (const pc of r.pcs || []) { if (pc.a) P(pc.a); if (pc.b) P(pc.b); if (pc.pts) for (const q of pc.pts) P(q); Hm(pc, 'ga'); Hm(pc, 'gb'); Hm(pc, 'na'); Hm(pc, 'nb'); } for (const q of r.upf || []) { P(q); Hm(q, 2); } return r; }
function brSame(a, b) { if (typeof a === 'number' && !isFinite(a)) a = null; if (typeof b === 'number' && !isFinite(b)) b = null; /* kept as JSON: NaN and Infinity became null */
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < .05; /* moved from another start point: some mm */
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return a === b; if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b); if (ka.length !== kb.length) return false; for (const k of ka) if (!brSame(a[k], b[k])) return false; return true; }
function brStuecke(k, pre) { if (BRP.has(k)) return Promise.resolve(BRP.get(k)); if (brpPend.has(k)) { const j = STJ.get(k); if (j && !pre) j.p = 0; return brpPend.get(k); }
  const ck = 'brp:' + BRP_VER + ':' + k; /* worked out once per tile and kept (the version in the key: new rules, new pieces) */
  const p = (async () => { if (TERRAIN_ON && H0 === null) await ensureTerrain(0, 0, 0, 0); const c = await cget(ck, 60 * 864e5), rc = c && brpRead(c); if (rc) { BRP.set(k, rc); return rc; }
    { const o = await cget('brp:last:' + k, 60 * 864e5), r = o && brpRead(o); if (r) { BRP.set(k, r); if (!BRVS.has(k)) { BRVS.add(k); BRV.push(k); brVerifyKick(); } return r; } } /* Runde 514 */
    const r = await brRechne(k, pre ? 1 : 0); BRP.set(k, r); return r; })();
  brpPend.set(k, p); p.finally(() => brpPend.delete(k)).catch(() => { }); return p; }
function tileMk(tx, ty, ext) { const n = 1 << Z; return (x, y) => { const X = (tx + x / ext) / n * WORLD - HALF, Y = HALF - (ty + y / ext) / n * WORLD; return [lx(X), lz(Y)]; }; }
/* Runde 426 (Nutzer, Bielefeld Arndtstrasse: a pale sheet sloping 12 m from the expressway deck down to the street under it): the outline and
   the walking area of a bridge are flat decks - a piece of them falling more than 25 % (where one corner lies on the deck and another on the
   ground under it, beside a street running along) is left out */
/* Runde 427: profile along a line - minimises sum w (h - y)^2 + lam * sum (second difference of h)^2 (a five-band system, solved directly);
   then three times more with the weights of a robust fit (points c or more off the profile drop out, Tukey); an upper bound U (where given)
   that the profile passes by less than 5 m holds it down there (strong weight), the rest of the profile bends to it; anchors A (where given) hold it at their heights */
function fit427(y, w0, lam, c, U, A) { const n = y.length; if (n < 3) return Array.from(y); const solve = (w, t) => { const B = new Float64Array(n * 5), r = new Float64Array(n);
    for (let i = 0; i < n; i++) { B[i * 5 + 2] = w[i] + 1e-4; r[i] = (w[i] + 1e-4) * t[i]; }
    for (let i = 0; i + 2 < n; i++) { const cf = [1, -2, 1]; for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) { const R = i + a, C = i + b; B[R * 5 + 2 + C - R] += lam * cf[a] * cf[b]; } }
    for (let i = 0; i < n; i++) { const pv = B[i * 5 + 2]; for (let R = i + 1; R <= Math.min(i + 2, n - 1); R++) { const f = B[R * 5 + 2 + i - R] / pv; if (!f) continue; for (let C = i; C <= Math.min(i + 2, n - 1); C++) B[R * 5 + 2 + C - R] -= f * B[i * 5 + 2 + C - i]; r[R] -= f * r[i]; } }
    const h = new Float64Array(n); for (let i = n - 1; i >= 0; i--) { let v = r[i]; for (let C = i + 1; C <= Math.min(i + 2, n - 1); C++) v -= B[i * 5 + 2 + C - i] * h[C]; h[i] = v / B[i * 5 + 2]; } return h; };
  const t = Float64Array.from(y), fix = new Uint8Array(n), wts = h => { const w = new Float64Array(n); for (let i = 0; i < n; i++) { if (fix[i]) { w[i] = 20; continue; } const u = (y[i] - h[i]) / c; w[i] = Math.abs(u) < 1 ? w0[i] * (1 - u * u) * (1 - u * u) : 0; } return w; };
  if (A) for (let i = 0; i < n; i++) if (A[i] === A[i]) { fix[i] = 1; t[i] = A[i]; } /* anchors: held there from the start */
  let h = solve(A ? Float64Array.from(w0, (v, i) => fix[i] ? 20 : v) : w0, t); for (let it = 0; it < 3; it++) h = solve(wts(h), t);
  if (U) for (let it = 0; it < 4; it++) { let more = false; for (let i = 0; i < n; i++) if (!fix[i] && U[i] < h[i] - .05 && h[i] - U[i] < 5) { fix[i] = 1; t[i] = U[i]; more = true; } if (!more) break; h = solve(wts(h), t); }
  return h; }
function noSteep426(G) { const P = G.p, N = G.n, C = G.c; if (!P || !P.length) return; const k = [];
  for (let i = 0; i < P.length; i += 9) { const y0 = P[i + 1], y1 = P[i + 4], y2 = P[i + 7], dy = Math.max(y0, y1, y2) - Math.min(y0, y1, y2); if (dy < .5) { k.push(i); continue; }
    const dx = Math.max(Math.hypot(P[i] - P[i + 3], P[i + 2] - P[i + 5]), Math.hypot(P[i] - P[i + 6], P[i + 2] - P[i + 8]), Math.hypot(P[i + 3] - P[i + 6], P[i + 5] - P[i + 8])); if (dy <= .3 + .25 * dx) k.push(i); }
  if (k.length * 9 === P.length) return; const np = [], nn = [], nc = []; for (const i of k) for (let j = 0; j < 9; j++) { np.push(P[i + j]); nn.push(N[i + j]); nc.push(C[i + j]); } G.p = np; G.n = nn; G.c = nc; }
function tileBoxL(k) { const [tx, ty] = k.split('/').map(Number), toL = tileMk(tx, ty, 1), a = toL(0, 0), b = toL(1, 1); return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]; }
async function brKomp(tx, ty) { // the bridge structures of this tile: its pieces and every piece joined to them (an end within 12 m of the other's line), across tiles
  const own = tx + '/' + ty, M = 12, T = new Map(), got = new Map(), sel = new Map(), q = [];
  const load = async k => { if (!T.has(k)) { const v = (await brStuecke(k)).pcs; if (!T.has(k)) T.set(k, v); } return T.get(k); };
  const dSeg = (x, z, P) => { let m = Infinity; for (let i = 0; i + 1 < P.length; i++) { const ex = P[i + 1][0] - P[i][0], ez = P[i + 1][1] - P[i][1], l2 = ex * ex + ez * ez || 1, u = Math.max(0, Math.min(1, ((x - P[i][0]) * ex + (z - P[i][1]) * ez) / l2)); m = Math.min(m, Math.hypot(P[i][0] + ex * u - x, P[i][1] + ez * u - z)); } return m; };
  const joined = (r, o) => [r.a, r.b].some(q => dSeg(q[0], q[1], o.pts || [o.a, o.b]) < M) || [o.a, o.b].some(q => dSeg(q[0], q[1], r.pts || [r.a, r.b]) < M);
  const add = (k, i, r) => { let s2 = sel.get(k); if (!s2) sel.set(k, s2 = new Set()); if (s2.has(i)) return; s2.add(i); q.push([k, r]); };
  (await load(own)).forEach((r, i) => add(own, i, r));
  const nks = it => { if (it.nk) return it.nk; const [k, r] = it, [tx0, ty0] = k.split('/').map(Number), tb = tileBoxL(k), P = r.pts || [r.a, r.b], NK = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) { if (!dx && !dy) continue; /* a piece near this edge or corner: the neighbour's pieces may join it */
      if (P.some(([x, z]) => (dx > 0 ? x >= tb[2] - M : dx < 0 ? x <= tb[0] + M : true) && (dy > 0 ? z >= tb[3] - M : dy < 0 ? z <= tb[1] + M : true))) NK.push((tx0 + dx) + '/' + (ty0 + dy)); }
    for (const nk of NK) brStuecke(nk).catch(() => { }); /* Runde 512: asked for as soon as the piece is in the queue - all pieces waiting are looked at in turn */
    return it.nk = NK; };
  while (q.length && sel.size <= 25) { for (const it of q) nks(it); const it = q.shift(), r = it[1];
    for (const nk of nks(it)) { const L = await load(nk); L.forEach((o, i) => { if (!(sel.get(nk) && sel.get(nk).has(i)) && joined(r, o)) add(nk, i, o); }); }
    for (const [k2, L] of T) L.forEach((o, i) => { if (!(sel.get(k2) && sel.get(k2).has(i)) && joined(r, o)) add(k2, i, o); }); }
  const out = new Map(); for (const k of [...sel.keys()].sort()) { out.set(k, [...sel.get(k)].sort((a, b) => a - b)); let u = KUSE.get(k); if (!u) KUSE.set(k, u = new Set()); u.add(own); } return out; }
async function stueckeTask(tx, ty) { // (in the helper) the bridge pieces of a tile from its own data, as loadMVT gathers them
  await quellen(); const url = tilesUrl.replace('{z}', Z).replace('{x}', tx).replace('{y}', ty); let buf = await cget(url); if (!buf) { buf = await (await fetchOk(url)).arrayBuffer(); cput(url, buf); }
  const n = 1 << Z, cx = (tx + .5) / n * WORLD - HALF, cy = HALF - (ty + .5) / n * WORLD, half = WORLD / n / 2;
  await ensureTerrain(lx(cx - half - 50), lz(cy + half + 50), lx(cx + half + 50), lz(cy - half - 50));
  const osm = await osmFor(lx(cx - half), lz(cy + half), lx(cx + half), lz(cy - half));
  try { osm.streets = await strFor(lx(cx - half), lz(cy + half), lx(cx + half), lz(cy - half)); } catch (e) { osm.streets = []; } osm.trees = [];
  try { osm.daemme = TERRAIN_ON ? await dammFor(lx(cx - half - 60), lz(cy + half + 60), lx(cx + half + 60), lz(cy - half - 60)) : []; } catch (e) { osm.daemme = []; }
  try { if (TERRAIN_ON) await hoehenFor(lx(cx - half - 60), lz(cy + half + 60), lx(cx + half + 60), lz(cy - half - 60)); } catch (e) { } /* Runde 342 */
  const layers = decodeMVT(buf); await Promise.all([dipsAround(tx, ty, layers), WELT === 'heute' ? wsvLoad() : null]);
  const out = buildMVT(layers, tx, ty, [], osm, { stuecke: true }); return out && out.stuecke ? out.stuecke : { pcs: [], upf: [] }; }
function helferUrl() { const base = new URL('.', self.location.href).href, src = 'self.HX_HELFER = ' + JSON.stringify(base) + '; importScripts(' + JSON.stringify(base + 'worker.js?v=1308') + ');'; return URL.createObjectURL(new Blob([src], { type: 'text/javascript' })); }
/* Runde 439: wet or dry beside narrow line water by its smooth cut - segments [ax, az, bx, bz, re] (re: half width of the cut), no pond
   near them; null = not beside such a line (the raster decides). plain numbers */
const NWC = new WeakMap();
function nwTest(S, x, z) { if (!S || !S.length) return null; let g = NWC.get(S); if (!g) { g = new Map(); for (let i = 0; i < S.length; i += 5) { const r = S[i + 4] + 4.5;
      for (let cx = Math.floor((Math.min(S[i], S[i + 2]) - r) / 8); cx <= Math.floor((Math.max(S[i], S[i + 2]) + r) / 8); cx++) for (let cz = Math.floor((Math.min(S[i + 1], S[i + 3]) - r) / 8); cz <= Math.floor((Math.max(S[i + 1], S[i + 3]) + r) / 8); cz++) { const k = cx * 100003 + cz; let l = g.get(k); if (!l) g.set(k, l = []); l.push(i); } }
    NWC.set(S, g); }
  const l = g.get(Math.floor(x / 8) * 100003 + Math.floor(z / 8)); if (!l) return null; let bd = Infinity, wet = false;
  for (const i of l) { const ax = S[i], az = S[i + 1], ex = S[i + 2] - ax, ez = S[i + 3] - az, L2 = ex * ex + ez * ez || 1, u = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / L2)), d = Math.hypot(ax + ex * u - x, az + ez * u - z), e = d - S[i + 4];
    if (e < bd) { bd = e; wet = e <= 0; } }
  return bd <= 4.5 ? wet : null; }
/* Runde 429 (experiment, ?boden=raster; Nutzer: "auf dem Handy optimal laufen"): the flat ground layers (meadow, areas, roads, squares - all
   one-level triangles below 9.5 cm) are not cut on the 16 m / 4 m rasters any more (that made 300 000 - 670 000 triangles per tile out of
   100 000). They are painted into a colour texture of the tile (RAS_PX m per texel, exact 8-bit colours, later layers over earlier ones, no
   smoothing - the ground shader reads its codes from the colour as before), and the ground is one regular 4 m grid with the same heights
   the laid ground had at its corners (terrain grid, height raster with its levelling, troughs, sinking on open water). Its corners carry
   the colour (255, 0, shade): the shader takes the colour from the texture and the hill shade from blue. Everything else stays as it was */
/* markings (the thin-line colours of the ground shader: runway, pitch, road lines, tram rails) stay geometry - narrower than a texel */
const RAS_MARK = new Set([[240, 240, 234], [226, 185, 58], [242, 242, 238], [227, 220, 203], [167, 171, 177]].map(([r, g, b]) => r * 65536 + g * 256 + b));
const RAS_PX = 1, RAS_G = 4; /* Runde 460: the grid ground is the only ground (?boden=alt, ?tx, ?rtop, ?rerr gone) - also in the bridge-piece helper, which built its troughs
   4 m narrower than this worker (it never had the URL switch) */
/* layers from this height up stay geometry: kerb (.036), road edge band, carriageway - visible strips narrower than a texel (later: road ribbons) */
/* Runde 448 (load time): the house floors (4.5 cm, 10 000 - 15 000 triangles per tile) were the bulk of what was still laid as geometry -
   now painted like the areas; streets are ribbons since Runde 430, kerbs and narrow strips stay geometry by the thin rule */
const RAS_TOP = .046, RAS_ERR = .015;
/* RTIN triangle corners for a grid of size K (power of two), kept per size */
const RTINC = new Map(); function rtinCoords(K) { let c = RTINC.get(K); if (c) return c; const n = K * K * 2 - 2; c = new Uint16Array(n * 4);
  for (let i = 0; i < n; i++) { let id = i + 2, ax = 0, ay = 0, bx = 0, by = 0, cx = 0, cy = 0; if (id & 1) { bx = by = cx = K; } else { ax = ay = cy = K; }
    while ((id >>= 1) > 1) { const mx = (ax + bx) >> 1, my = (ay + by) >> 1; if (id & 1) { bx = ax; by = ay; ax = cx; ay = cy; } else { ax = bx; ay = by; bx = cx; by = cy; } cx = mx; cy = my; }
    c[i * 4] = ax; c[i * 4 + 1] = ay; c[i * 4 + 2] = bx; c[i * 4 + 3] = by; }
  RTINC.set(K, c); return c; }
/* Runde 430: street ribbons along the ground grid. A line becomes cross sections every 4 m - the grid's cell (and at each corner, the corner on the
   bisector, at most twice as wide); across, columns at most 4 m apart; an underlay (pavement, kerb) only its side strips beyond the carriageway. Heights come straight from the grid surface (hf) plus the layer
   height, the hill shade like the laid ground. Ends and sharp bends (over 60 degrees) get a round disc like the old joints. Dashes:
   2.5 m every 6 m, 16 cm wide, as before (in 0.5 m pieces). Returns positions, normals, colours, index, detail per triangle (dashes 1) */
/* Runde 505 (Ladezeit: ~550 000 ribbon corners per tile, pushed one by one into plain lists): growing typed buffers - positions in
   64 bit as before (they are read back for the winding and the bend test), normals and colours straight in 32 bit, as Float32Array.from
   rounded them; the shade comes in a shared scratch instead of a new list per corner. The same numbers, less memory traffic */
function growF(T, need) { if (need <= T.length) return T; const N = new T.constructor(Math.max(need, T.length * 2)); N.set(T); return N; }
function ribBuild(ribs, hf, shade, TB) {
  let p = new Float64Array(1 << 16), n = new Float32Array(1 << 16), c = new Float32Array(1 << 16), I = new Uint32Array(1 << 16), D = new Uint8Array(1 << 14), np = 0, nI = 0, nD = 0;
  const pushI = (a, b, q) => { if (nI + 3 > I.length) I = growF(I, nI + 3); I[nI++] = a; I[nI++] = b; I[nI++] = q; }, pushD = d => { if (nD + 1 > D.length) D = growF(D, nD + 1); D[nD++] = d; };
  const pushV = (x, y, z, a, b, q, r, g, bl) => { if (np + 3 > p.length) { p = growF(p, np + 3); n = growF(n, np + 3); c = growF(c, np + 3); } p[np] = x; p[np + 1] = y; p[np + 2] = z; n[np] = a; n[np + 1] = b; n[np + 2] = q; c[np] = r; c[np + 1] = g; c[np + 2] = bl; np += 3; return np / 3 - 1; };
  /* heights from the grid as it lies under bridge decks already (pushed down at its corners); the ribbon's own 3-8 cm keep it below the deck */
  /* Runde 433: a ribbon may bring its own height function (bridge decks); it is asked with the point and the centre of its cross section */
  let H = hf; const V = (x, z, y, col, cx = x, cz = z, h) => { const s = shade(x, z), yy = (h === undefined ? H(x, z, cx, cz) : h) + y; /* h: the height, when the caller has it already (Runde 481) */ return pushV(x, yy, z, s[1], s[2], s[3], col[0] * s[0], col[1] * s[0], col[2] * s[0]); };
  const T0 = (a, b, q, d) => { const ax = p[a * 3], az = p[a * 3 + 2]; if ((p[b * 3 + 2] - az) * (p[q * 3] - ax) - (p[b * 3] - ax) * (p[q * 3 + 2] - az) < 0) pushI(a, q, b); else pushI(a, b, q); pushD(d); };
  /* a piece of a line (4 m) belongs to the tile its middle lies in (a disc: its centre) and is drawn there whole - cut at the tile edge, a
     line the neighbour has a little differently left gaps; drawn by both, overlaps */
  const T = T0, own = (x, z) => !TB || (x >= TB[0] && x < TB[2] && z >= TB[1] && z < TB[3]);
  /* Runde 506 (Nutzer, Berlin Luisenstraße: eine grüne Linie quer über die Straße an der Kachelgrenze): each tile has the line clipped a
     little differently, so its cross sections lie elsewhere than the neighbour's - between the last piece of one and the first of the other
     a gap up to half a metre opened and the ground showed through. Pieces (not dashes, not discs) are drawn up to 2 m past the tile: the
     ends overlap instead of leaving a gap (same colour and height, the overlap does not show) */
  const ownP = (x, z) => !TB || (x >= TB[0] - 2 && x < TB[2] + 2 && z >= TB[1] - 2 && z < TB[3] + 2);
  const disc = (x, z, h, y, col) => { if (!own(x, z)) return; const nr = Math.max(1, Math.ceil(h / 5)), K = 8, ctr = V(x, z, y, col); let prev = null;
    for (let r = 1; r <= nr; r++) { const ring = []; for (let k = 0; k < K; k++) { const a = k / K * Math.PI * 2; ring.push(V(x + Math.cos(a) * h * r / nr, z + Math.sin(a) * h * r / nr, y, col, x, z)); }
      for (let k = 0; k < K; k++) { const k2 = (k + 1) % K; if (!prev) T(ctr, ring[k], ring[k2], 0); else { T(prev[k], ring[k], ring[k2], 0); T(prev[k], ring[k2], prev[k2], 0); } } prev = ring; } };
  /* Runde 447: a street on its own height line may lie over the ground beside it (two levels side by side, the lower band wins the grid):
     its outer edges get a wall down to the ground (skirt, 20 % darker), where the ground lies 12 cm to 2 m under the edge (higher: a
     ramp at its abutment over a street passing under - a wall there hid the street, Bielefeld Stapenhorststraße); ramps have none */
  const SK = (x, z, top, col) => { const gy = hf(x, z); if (top - gy < .12 || top - gy > 2) return -1; const a = pushV(x, top, z, 0, 1, 0, col[0] * .8, col[1] * .8, col[2] * .8); pushV(x, gy - .05, z, 0, 1, 0, col[0] * .8, col[1] * .8, col[2] * .8); return a; };
  for (const [l0, w, y, col, kind, inner, , hOwn, skirt] of ribs) { H = hOwn || hf;
    const L = []; for (let i = 0; i + 1 < l0.length; i += 2) { const x = l0[i], z = l0[i + 1]; if (!L.length || Math.hypot(x - L[L.length - 2], z - L[L.length - 1]) > .01) L.push(x, z); }
    if (L.length < 4) continue;
    if (kind === 1) { let acc = 0; /* dashes */
      for (let i = 0; i + 3 < L.length; i += 2) { const ax = L[i], az = L[i + 1], dx = L[i + 2] - ax, dz = L[i + 3] - az, Ls = Math.hypot(dx, dz), ux = dx / Ls, uz = dz / Ls, nx = -uz * w / 2, nz = ux * w / 2;
        for (let t = (6 - acc % 6) % 6; t + 2.5 < Ls; t += 6) { const sx = ax + ux * t, sz = az + uz * t, ex = sx + ux * 2.5, ez = sz + uz * 2.5; if (!own(sx + ux * 1.25, sz + uz * 1.25)) continue;
          let a = V(sx + nx, sz + nz, y, col, sx, sz), r = V(sx - nx, sz - nz, y, col, sx, sz); /* in five pieces: over a crest a straight dash would sink into the street */
          for (let k = 1; k <= 5; k++) { const fx = sx + ux * .5 * k, fz = sz + uz * .5 * k, b = V(fx + nx, fz + nz, y, col, fx, fz), q = V(fx - nx, fz - nz, y, col, fx, fz); T(a, b, q, 1); T(a, q, r, 1); a = b; r = q; } }
        acc += Ls; } continue; }
    /* columns: across the whole width, or (inner > 0: an underlay like pavement and kerb) only the two side strips beyond inner */
    const h = w / 2, TS = []; if (inner > 0) { const m = Math.max(1, Math.ceil((h - inner) / 4)); for (let k = 0; k <= m; k++) TS.push(-h + (h - inner) * k / m); for (let k = 0; k <= m; k++) TS.push(inner + (h - inner) * k / m); }
    else { const m = Math.max(1, Math.ceil(w / 4)); for (let k = 0; k <= m; k++) TS.push(-h + w * k / m); }
    const half = inner > 0 ? TS.length / 2 : 0, np_ = L.length / 2;
    const dir = []; for (let i = 0; i + 1 < np_; i++) { const dx = L[i * 2 + 2] - L[i * 2], dz = L[i * 2 + 3] - L[i * 2 + 1], Ls = Math.hypot(dx, dz); dir.push(dx / Ls, dz / Ls, Ls); }
    const mc = TS.length >> 1; let row = null, rowP = null;
    const ctrOf = P => [(P[0][0] + P[P.length - 1][0]) / 2, (P[0][1] + P[P.length - 1][1]) / 2];
    /* Runde 508 (Nutzer: "weniger Punkte, wenn sich optisch und funktional nichts ändert"): a cross section that lies on the straight
       piece between the one before and the one after it - every corner within 1 mm of the line between theirs, the strip between two
       neighbouring columns plane within 1 mm, shade and colour the mean of theirs at that point (as the GPU would interpolate) - adds
       nothing: the two pieces become one. Rows dropped since the last kept one are checked again against each longer piece. Tile edges,
       bends and line ends break the run; the skirt walls keep their own corners per row. Measured at 8 places (Berlin, Bielefeld hill,
       Stuttgart Weinsteige, Elbbrücken, Deutzer Brücke, Wuppertal, Bremen Breitenweg, Blaues Wunder): 20-50 % fewer corners, of ~2 million
       samples per tile at most 84 off by more than 2 mm (at most 7 mm, slopes), the picture the same */
    const piece = (A, B) => { for (let k = 0; k + 1 < B.length; k++) { if (half && k === half - 1) continue; T(A[k], B[k], B[k + 1], 0); T(A[k], B[k + 1], A[k + 1], 0); } };
    const onLine = (A, B, Cq) => { for (let k = 0; k < B.length; k++) { const a = A[k] * 3, b = B[k] * 3, q = Cq[k] * 3, ex = p[q] - p[a], ey = p[q + 1] - p[a + 1], ez = p[q + 2] - p[a + 2], L2 = ex * ex + ey * ey + ez * ez; if (L2 < 1e-8) return false;
        const t = ((p[b] - p[a]) * ex + (p[b + 1] - p[a + 1]) * ey + (p[b + 2] - p[a + 2]) * ez) / L2; if (!(t > 0 && t < 1)) return false;
        const dx = p[a] + ex * t - p[b], dy = p[a + 1] + ey * t - p[b + 1], dz = p[a + 2] + ez * t - p[b + 2]; if (dx * dx + dy * dy + dz * dz > 1e-6) return false;
        for (let j = 0; j < 3; j++) if (Math.abs(n[a + j] + (n[q + j] - n[a + j]) * t - n[b + j]) > 1e-3 || Math.abs(c[a + j] + (c[q + j] - c[a + j]) * t - c[b + j]) > 1 / 1024) return false; }
      for (let k = 0; k + 1 < A.length; k++) { const a = A[k] * 3, a2 = A[k + 1] * 3, q = Cq[k] * 3, q2 = Cq[k + 1] * 3, ux = p[q] - p[a], uy = p[q + 1] - p[a + 1], uz = p[q + 2] - p[a + 2], vx = p[q2] - p[a], vy = p[q2 + 1] - p[a + 1], vz = p[q2 + 2] - p[a + 2];
        const Nx = uy * vz - uz * vy, Ny = uz * vx - ux * vz, Nz = ux * vy - uy * vx, Nl = Math.hypot(Nx, Ny, Nz); if (Nl < 1e-6) return false;
        if (Math.abs((p[a2] - p[a]) * Nx + (p[a2 + 1] - p[a + 1]) * Ny + (p[a2 + 2] - p[a + 2]) * Nz) / Nl > 1e-3) return false; }
      return true; };
    let mA = null, mB = null, mD = []; const flush = () => { if (mA) piece(mA, mB); mA = mB = null; mD = []; };
    let skP = null; const emitRow = (pts, HS) => { const C = ctrOf(pts), r = pts.map((q, k) => V(q[0], q[1], y, col, C[0], C[1], HS ? HS[k] : undefined));
      const sk = skirt ? [0, r.length - 1].map(k => SK(pts[k][0], pts[k][1], p[r[k] * 3 + 1], col)) : null;
      if (row && ownP((rowP[mc][0] + pts[mc][0]) / 2, (rowP[mc][1] + pts[mc][1]) / 2)) { /* each piece: the tile its middle lies in (and 2 m beyond, Runde 506) */
        if (mA && mB === row && onLine(mA, row, r) && mD.every(B => onLine(mA, B, r))) { mD.push(row); mB = r; }
        else { flush(); mA = row; mB = r; }
        if (sk && skP) for (let e = 0; e < 2; e++) { const a = skP[e], b = sk[e]; if (a < 0 || b < 0) continue; pushI(a, b, b + 1); pushI(a, b + 1, a + 1); pushI(a, b + 1, b); pushI(a, a + 1, b + 1); for (let q = 0; q < 4; q++) pushD(0); } }
      else flush();
      row = r; rowP = pts; skP = sk; };
    /* where the ground bends between two cross sections (embankment edge, cut) the straight piece would cut the corner and sink below the
       grid: halved while the middle of a column lies more than 1.5 cm off the ground, down to 0.5 m */
    /* Runde 481 (Ladezeit: ~0.5 s per tile went into the own height line of profiled streets, asked ~900 000 times): the heights this test
       computes (the new cross section, the middle one) are handed on to the halves and the drawn row instead of being asked again */
    const refine = (B, dep, HB) => { const A = rowP, Ar = row;
      if (dep < 3 && ownP((A[mc][0] + B[mc][0]) / 2, (A[mc][1] + B[mc][1]) / 2)) { let bad = false; const CA = ctrOf(A), CB = ctrOf(B), CM = [(CA[0] + CB[0]) / 2, (CA[1] + CB[1]) / 2];
        if (!HB) HB = B.map(q => H(q[0], q[1], CB[0], CB[1])); const M = A.map((a, k) => [(a[0] + B[k][0]) / 2, (a[1] + B[k][1]) / 2]), HM = new Array(B.length);
        for (let k = 0; k < B.length; k++) { const hA = p[Ar[k] * 3 + 1] - y; HM[k] = H(M[k][0], M[k][1], CM[0], CM[1]); if (Math.abs(HM[k] - (hA + HB[k]) / 2) > .015) { bad = true; break; } }
        if (bad) { for (let k = 0; k < B.length; k++) if (HM[k] === undefined) HM[k] = H(M[k][0], M[k][1], CM[0], CM[1]); refine(M, dep + 1, HM); refine(B, dep + 1, HB); return; } }
      emitRow(B, HB); };
    const station = (x, z, nx, nz) => { const pts = TS.map(t => [x + nx * t, z + nz * t]); if (row) refine(pts, 0); else emitRow(pts); };
    const cap = (x, z) => { if (w >= 3) disc(x, z, h, y, col); }, endCap = hOwn ? () => {} : cap; /* a deck ends square at its abutment: no round end */
    endCap(L[0], L[1]);
    for (let s = 0; s + 1 < np_; s++) { const ux = dir[s * 3], uz = dir[s * 3 + 1], Ls = dir[s * 3 + 2], nx = -uz, nz = ux; /* a segment far from this tile: only its corners (its pieces are the neighbour's) */
      const far = !own(L[s * 2], L[s * 2 + 1]) && !own(L[s * 2 + 2], L[s * 2 + 3]) && !own(L[s * 2] + ux * Ls / 2, L[s * 2 + 1] + uz * Ls / 2) && (L[s * 2] < TB[0] - Ls && L[s * 2 + 2] < TB[0] - Ls || L[s * 2] > TB[2] + Ls && L[s * 2 + 2] > TB[2] + Ls || L[s * 2 + 1] < TB[1] - Ls && L[s * 2 + 3] < TB[1] - Ls || L[s * 2 + 1] > TB[3] + Ls && L[s * 2 + 3] > TB[3] + Ls);
      if (s === 0) { row = rowP = null; station(L[0], L[1], nx, nz); }
      const m = far ? 1 : Math.max(1, Math.ceil(Ls / 4)); for (let k = 1; k < m; k++) station(L[s * 2] + ux * Ls * k / m, L[s * 2 + 1] + uz * Ls * k / m, nx, nz);
      const ex = L[s * 2 + 2], ez = L[s * 2 + 3];
      if (s + 2 < np_) { const vx = dir[s * 3 + 3], vz = dir[s * 3 + 4], cs = ux * vx + uz * vz;
        if (cs < .5) { station(ex, ez, nx, nz); cap(ex, ez); row = rowP = null; station(ex, ez, -vz, vx); } /* sharp bend: end, disc, start again */
        else { let bx = nx - vz, bz = nz + vx; const bl = Math.hypot(bx, bz); bx /= bl; bz /= bl; const sc = 1 / Math.max(.5, bx * nx + bz * nz); station(ex, ez, bx * sc, bz * sc); } }
      else { station(ex, ez, nx, nz); endCap(ex, ez); } } flush(); }
  /* Runde 508: corners no triangle uses any more (dropped cross sections, pieces of the neighbour's) are left out, the rest keeps its order */
  const nv = np / 3, NEW = new Int32Array(nv).fill(-1); for (let i = 0; i < nI; i++) NEW[I[i]] = 0; let m = 0; for (let v = 0; v < nv; v++) if (NEW[v] === 0) NEW[v] = m++;
  const P2 = new Float32Array(m * 3), N2 = new Float32Array(m * 3), C2 = new Float32Array(m * 3);
  for (let v = 0; v < nv; v++) { const w = NEW[v]; if (w < 0) continue; for (let j = 0; j < 3; j++) { P2[w * 3 + j] = p[v * 3 + j]; N2[w * 3 + j] = n[v * 3 + j]; C2[w * 3 + j] = c[v * 3 + j]; } }
  const I2 = new Uint32Array(nI); for (let i = 0; i < nI; i++) I2[i] = NEW[I[i]];
  return { p: P2, n: N2, c: C2, i: I2, d: D.slice(0, nD) };
}
/* Runde 481: does the triangle (6 numbers from o in T) overlap the box [a, b] x [c, d]? - no edge has the whole box strictly outside */
function triBox(T, o, a, b, c, d) { for (let k = 0; k < 3; k++) { const k2 = (k + 1) % 3, k3 = (k + 2) % 3, ax = T[o + k * 2], az = T[o + k * 2 + 1], ex = T[o + k2 * 2] - ax, ez = T[o + k2 * 2 + 1] - az;
    const sd = (x, z) => ex * (z - az) - ez * (x - ax), s3 = sd(T[o + k3 * 2], T[o + k3 * 2 + 1]); if (s3 === 0) continue;
    if (s3 > 0 ? (sd(a, c) < 0 && sd(b, c) < 0 && sd(a, d) < 0 && sd(b, d) < 0) : (sd(a, c) > 0 && sd(b, c) > 0 && sd(a, d) > 0 && sd(b, d) > 0)) return false; }
  return true; }
let RASP = () => {}; /* Runde 480: progress inside the grid ground (set by buildMVT) */
function rasterGround(g, hf, deckAt, deckOwn, deckEnds) {
  const TB = g.tileBox; if (!TB || !TERRAIN_ON) return null;
  const P = g.p, N = g.n, C = g.c, kp = [], kn = [], kc = [], tri = [];
  for (let i = 0; i < P.length; i += 9) {
    const y = P[i + 1], mk = RAS_MARK.has(Math.round(C[i] * 255) * 65536 + Math.round(C[i + 1] * 255) * 256 + Math.round(C[i + 2] * 255));
    /* thin pieces stay geometry too: a triangle whose inscribed circle is smaller than half a texel belongs to a strip narrower than a texel
       (kerbs, edge bands) - in the texture it would fall between the texel centres and leave only blobs */
    const e1 = Math.hypot(P[i + 3] - P[i], P[i + 5] - P[i + 2]), e2 = Math.hypot(P[i + 6] - P[i + 3], P[i + 8] - P[i + 5]), e3 = Math.hypot(P[i] - P[i + 6], P[i + 2] - P[i + 8]);
    const ar = Math.abs((P[i + 3] - P[i]) * (P[i + 8] - P[i + 2]) - (P[i + 6] - P[i]) * (P[i + 5] - P[i + 2])), thin = ar / (e1 + e2 + e3 || 1) < RAS_PX * .5;
    /* layers far below the ground (the bed that closes gaps under water lies 13 m down) stay geometry: in the map they would come up to
       ground height and cover the water (Hamburg, Runde 431) */
    if (!mk && !thin && N[i + 1] > 0.9 && y < RAS_TOP && y > -1 && Math.abs(P[i + 4] - y) < 1e-6 && Math.abs(P[i + 7] - y) < 1e-6) tri.push(i);
    else for (let a = 0; a < 9; a++) { kp.push(P[i + a]); kn.push(N[i + a]); kc.push(C[i + a]); } }
  if (!tri.length) return null;
  const PR = drapeGrid(P, hf, g.forceS); g.forceS = PR.S; /* the rest is laid on the same terrain grid as before */
  g.p = kp; g.n = kn; g.c = kc;
  RASP(0.61, 'Male die Bodenfarben');
  /* ---- colour texture: per row of texels the triangle's span, centre of the texel inside */
  /* one byte per texel: the number of the colour in the tile's palette (0 = nothing; a tile has some 30 colours, at most 255) */
  const px = RAS_PX, W = Math.ceil((TB[2] - TB[0]) / px), H = Math.ceil((TB[3] - TB[1]) / px), img = new Uint8Array(W * H), pal = new Uint8Array(256 * 4), PI = new Map();
  tri.sort((a, b) => P[a + 1] - P[b + 1] || a - b); /* lower layers first, within a layer in the order drawn */
  const SH = g.shore, nT = tri.length, TX = new Float64Array(nT * 6), TC = new Uint8Array(nT), TS = new Uint8Array(nT);
  for (let t = 0; t < nT; t++) { const i = tri[t], y = P[i + 1], r = Math.round(Math.max(0, Math.min(1, C[i])) * 255), gg = Math.round(Math.max(0, Math.min(1, C[i + 1])) * 255), bb = Math.round(Math.max(0, Math.min(1, C[i + 2])) * 255), ck = r * 65536 + gg * 256 + bb;
    let ci = PI.get(ck); if (ci === undefined) { if (PI.size >= 255) { let bd = Infinity; for (const [k2, v] of PI) { const d = Math.abs((k2 >> 16) - r) + Math.abs(((k2 >> 8) & 255) - gg) + Math.abs((k2 & 255) - bb); if (d < bd) { bd = d; ci = v; } } } else { ci = PI.size + 1; PI.set(ck, ci); pal.set([r, gg, bb, 255], ci * 4); } }
    TC[t] = ci; TS[t] = SH && y <= .02 && y > -.05 ? 1 : 0;
    for (let k = 0; k < 3; k++) { TX[t * 6 + k * 2] = (P[i + k * 3] - TB[0]) / px; TX[t * 6 + k * 2 + 1] = (P[i + k * 3 + 2] - TB[1]) / px; } }
  /* Runde 468 (Nutzer: Linien quer über die Straße zum Horizont hin): side streets and driveways end on the axis of the street they join, and
     their lighter asphalt was painted over it (they lie on a lower layer only where the main road is of a lower class or tram bed) - seen
     from afar each joint became a light line across the road. Where asphalt meets asphalt the darker one (the higher class, see ROAD) wins */
  const ASPH = new Uint8Array(256), ALUM = new Float32Array(256);
  for (const [k2, v] of PI) { if (ASPHC.has(k2)) ASPH[v] = 1; ALUM[v] = (k2 >> 16) * .3 + ((k2 >> 8) & 255) * .59 + (k2 & 255) * .11; }
  const wetT = (x, z) => SH.wet(TB[0] + x * px, TB[1] + z * px);
  for (let t = 0; t < nT; t++) { const ci = TC[t], shoreL = TS[t], o6 = t * 6, asp = ASPH[ci];
    const ax = TX[o6], az = TX[o6 + 1], bx = TX[o6 + 2], bz = TX[o6 + 3], cx = TX[o6 + 4], cz = TX[o6 + 5];
    const r0 = Math.max(0, Math.ceil(Math.min(az, bz, cz) - .5)), r1 = Math.min(H - 1, Math.floor(Math.max(az, bz, cz) - .5));
    for (let row = r0; row <= r1; row++) { const zc = row + .5; let lo = Infinity, hi = -Infinity;
      for (let e = 0; e < 3; e++) { const x0 = TX[o6 + e * 2], z0 = TX[o6 + e * 2 + 1], e2 = e === 2 ? 0 : e + 1, x1 = TX[o6 + e2 * 2], z1 = TX[o6 + e2 * 2 + 1]; /* Runde 505: no arrays per row (was 4 per row and triangle) */
        if ((z0 <= zc && z1 >= zc) || (z1 <= zc && z0 >= zc)) { const x = z1 === z0 ? Math.min(x0, x1) : x0 + (x1 - x0) * (zc - z0) / (z1 - z0), x2 = z1 === z0 ? Math.max(x0, x1) : x; if (x < lo) lo = x; if (x2 > hi) hi = x2; } }
      const c0 = Math.max(0, Math.ceil(lo - .5)), c1 = Math.min(W - 1, Math.floor(hi - .5)); if (c1 < c0) continue;
      let o = row * W + c0;
      for (let col = c0; col <= c1; col++, o++) {
        if (shoreL && wetT(col + .5, zc)) continue; /* areas end at the shore (the water and its bed show) */
        if (asp && ASPH[img[o]] && ALUM[img[o]] < ALUM[ci]) continue;
        img[o] = ci; } } }
  RASP(0.63, 'Glätte die Kanten');
  /* ---- edge distance (Runde 429): where two neighbouring texels differ, the exact edge between their centres is looked up in the
     triangles (topmost wins, as painted) and each texel keeps its distance to it (0..1 texel). The shader interpolates these signed
     distances and so draws straight, sharp edges between the texel centres - like a font drawn from a distance field */
  const BC = 8, BW = Math.ceil(W / BC), BH = Math.ceil(H / BC), BK = new Array(BW * BH);
  for (let t = 0; t < nT; t++) { const o6 = t * 6, x0 = Math.min(TX[o6], TX[o6 + 2], TX[o6 + 4]), x1 = Math.max(TX[o6], TX[o6 + 2], TX[o6 + 4]), z0 = Math.min(TX[o6 + 1], TX[o6 + 3], TX[o6 + 5]), z1 = Math.max(TX[o6 + 1], TX[o6 + 3], TX[o6 + 5]);
    const bj0 = Math.max(0, Math.floor(z0 / BC)), bj1 = Math.min(BH - 1, Math.floor(z1 / BC)), bi0 = Math.max(0, Math.floor(x0 / BC)), bi1 = Math.min(BW - 1, Math.floor(x1 / BC));
    /* Runde 481 (Ladezeit: 1.5 million lookups per tile walked long lists): a long slanted triangle (a road) has a box over many blocks but
       touches few - it goes only into blocks it really overlaps (separating edge test; the border blocks reach on outwards, as the lookup
       clamps there). A triangle in no block of its box could hold no looked-up point, so the answers stay the same */
    const big = (bj1 - bj0 + 1) * (bi1 - bi0 + 1) > 2;
    for (let bj = bj0; bj <= bj1; bj++) for (let bi = bi0; bi <= bi1; bi++) { if (big && !triBox(TX, o6, bi === 0 ? -1e9 : bi * BC, bi === BW - 1 ? 1e9 : (bi + 1) * BC, bj === 0 ? -1e9 : bj * BC, bj === BH - 1 ? 1e9 : (bj + 1) * BC)) continue; const k = bj * BW + bi; (BK[k] || (BK[k] = [])).push(t); } }
  const matAt = (x, z) => { const l = BK[Math.min(BH - 1, Math.max(0, Math.floor(z / BC))) * BW + Math.min(BW - 1, Math.max(0, Math.floor(x / BC)))]; if (!l) return 0;
    for (let q = l.length - 1; q >= 0; q--) { const t = l[q], o6 = t * 6, ax = TX[o6], az = TX[o6 + 1], bx = TX[o6 + 2], bz = TX[o6 + 3], cx = TX[o6 + 4], cz = TX[o6 + 5];
      const d1 = (bx - ax) * (z - az) - (bz - az) * (x - ax), d2 = (cx - bx) * (z - bz) - (cz - bz) * (x - bx), d3 = (ax - cx) * (z - cz) - (az - cz) * (x - cx);
      if ((d1 >= 0 && d2 >= 0 && d3 >= 0) || (d1 <= 0 && d2 <= 0 && d3 <= 0)) { if (TS[t] && wetT(x, z)) continue;
        if (!ASPH[TC[t]]) return TC[t]; /* asphalt: the darkest of the asphalt layers stacked here (as painted above) */
        let best = TC[t]; for (let q2 = q - 1; q2 >= 0; q2--) { const t2 = l[q2], p6 = t2 * 6, ax2 = TX[p6], az2 = TX[p6 + 1], bx2 = TX[p6 + 2], bz2 = TX[p6 + 3], cx2 = TX[p6 + 4], cz2 = TX[p6 + 5];
          const e1 = (bx2 - ax2) * (z - az2) - (bz2 - az2) * (x - ax2), e2 = (cx2 - bx2) * (z - bz2) - (cz2 - bz2) * (x - bx2), e3 = (ax2 - cx2) * (z - cz2) - (az2 - cz2) * (x - cx2);
          if (!((e1 >= 0 && e2 >= 0 && e3 >= 0) || (e1 <= 0 && e2 <= 0 && e3 <= 0)) || (TS[t2] && wetT(x, z))) continue;
          if (!ASPH[TC[t2]]) break; if (ALUM[TC[t2]] < ALUM[best]) best = TC[t2]; }
        return best; } }
    return 0; };
  /* edges of the map: triangle sides that are not shared with a triangle of the same colour; along them in pieces of at most one texel,
     a piece counts where the colour left and right of it differs (an upper layer may cover it). Each texel within two texels keeps its
     distance to the nearest such piece (0..2 texels, 255 = farther) */
  const EK = new Map(), qk = v => Math.round(v * 64);
  for (let t = 0; t < nT; t++) { const o6 = t * 6; for (let k = 0; k < 3; k++) { const k2 = (k + 1) % 3, x0 = qk(TX[o6 + k * 2]), z0 = qk(TX[o6 + k * 2 + 1]), x1 = qk(TX[o6 + k2 * 2]), z1 = qk(TX[o6 + k2 * 2 + 1]);
    const key = (x0 < x1 || (x0 === x1 && z0 < z1) ? x0 + ',' + z0 + ',' + x1 + ',' + z1 : x1 + ',' + z1 + ',' + x0 + ',' + z0) + ',' + TC[t];
    const e = EK.get(key); if (e === undefined) EK.set(key, t * 3 + k); else EK.set(key, -1); } }
  const dst = new Uint8Array(W * H).fill(255), R2 = 2, eps = .02;
  const seg = (x0, z0, x1, z1) => { const i0 = Math.max(0, Math.floor(Math.min(x0, x1) - R2)), i1 = Math.min(W - 1, Math.ceil(Math.max(x0, x1) + R2)), j0 = Math.max(0, Math.floor(Math.min(z0, z1) - R2)), j1 = Math.min(H - 1, Math.ceil(Math.max(z0, z1) + R2));
    const dx = x1 - x0, dz = z1 - z0, L2 = dx * dx + dz * dz || 1e-9;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const px_ = i + .5, pz = j + .5, u = Math.max(0, Math.min(1, ((px_ - x0) * dx + (pz - z0) * dz) / L2)), ex = x0 + dx * u - px_, ez = z0 + dz * u - pz, d2 = ex * ex + ez * ez; if (d2 >= R2 * R2) continue; const d = Math.sqrt(d2); /* Runde 481: no root for texels out of reach */
      if (d < R2) { const v = Math.round(d / R2 * 254); const o = j * W + i; if (v < dst[o]) dst[o] = v; } } };
  for (const v of EK.values()) { if (v < 0) continue; const t = (v / 3) | 0, k = v % 3, k2 = (k + 1) % 3, o6 = t * 6, ax = TX[o6 + k * 2], az = TX[o6 + k * 2 + 1], bx = TX[o6 + k2 * 2], bz = TX[o6 + k2 * 2 + 1];
    if (bx < -R2 && ax < -R2 || bz < -R2 && az < -R2 || bx > W + R2 && ax > W + R2 || bz > H + R2 && az > H + R2) continue;
    const L = Math.hypot(bx - ax, bz - az); if (L < 1e-6) continue; const n = Math.max(1, Math.ceil(L)), nx = -(bz - az) / L * eps, nz = (bx - ax) / L * eps;
    /* Runde 481 (Ladezeit: 385 000 one-texel pieces stamped one by one, ~0.15 s): neighbouring boundary pieces of one edge are stamped
       together, up to 8 texels - the distance to the joined piece is the smallest distance to its parts, the field stays the same */
    let r0 = -1;
    for (let q = 0; q <= n; q++) { let on = false; if (q < n) { const sx = ax + (bx - ax) * q / n, sz = az + (bz - az) * q / n, tx_ = ax + (bx - ax) * (q + 1) / n, tz = az + (bz - az) * (q + 1) / n, mx = (sx + tx_) * .5, mz = (sz + tz) * .5; on = matAt(mx + nx, mz + nz) !== matAt(mx - nx, mz - nz); }
      if (r0 >= 0 && (!on || q - r0 >= 8)) { seg(ax + (bx - ax) * r0 / n, az + (bz - az) * r0 / n, ax + (bx - ax) * q / n, az + (bz - az) * q / n); r0 = -1; }
      if (on && r0 < 0) r0 = q; } }
  const tex = new Uint8Array(W * H * 2); for (let o = 0; o < W * H; o++) { tex[o * 2] = img[o]; tex[o * 2 + 1] = dst[o]; }
  RASP(0.7, 'Miss die Höhen');
  /* ---- grid: heights as the laid ground had them at its corners (see Geo.drape: tH, dzN, tHz) */
  const S = PR.S, GH = new Map(), GA = PR.GA, Gn = (i, j) => { const a = i - PR.GI0, b = j - PR.GJ0; if (GA && a >= 0 && b >= 0 && a < PR.GNI && b < PR.GNJ) { const o = b * PR.GNI + a; let h = GA[o]; if (h !== h) { h = hf(i * S, j * S); GA[o] = h; } return h; }
    const k = i * 100003 + j; let h = GH.get(k); if (h === undefined) { h = hf(i * S, j * S); GH.set(k, h); } return h; };
  const tH = (x, z) => { const i = Math.floor(x / S), j = Math.floor(z / S), u = x / S - i, v = z / S - j;
    if (u + v <= 1) { const h00 = Gn(i, j); return h00 + (Gn(i + 1, j) - h00) * u + (Gn(i, j + 1) - h00) * v; }
    const h11 = Gn(i + 1, j + 1); return h11 + (Gn(i, j + 1) - h11) * (1 - u) + (Gn(i + 1, j) - h11) * (1 - v); };
  const sH = (x, z) => { const i = Math.floor(x / S), j = Math.floor(z / S), u = x / S - i, v = z / S - j; return (Gn(i, j) * (1 - u) + Gn(i + 1, j) * u) * (1 - v) + (Gn(i, j + 1) * (1 - u) + Gn(i + 1, j + 1) * u) * v; };
  const DZ = DZF, DL = g.dips || [], SK = g.sinkAt, DLB = new Map(), DLC = 32; /* troughs in a 32 m grid: a corner asks only the troughs near it */
  for (const d of DL) { const e = d.F + d.R + d.hw; for (let a = Math.floor((d.x - e) / DLC); a <= Math.floor((d.x + e) / DLC); a++) for (let b = Math.floor((d.z - e) / DLC); b <= Math.floor((d.z + e) / DLC); b++) { const k = a * 100003 + b; let l = DLB.get(k); if (!l) DLB.set(k, l = []); l.push(d); } }
  const hNode = (x, z) => { const h = tH(x, z); let b = h;
    if (DZ) { const i = Math.round(x / DZC) - DZ.gx0, j = Math.round(z / DZC) - DZ.gz0;
      if (i >= 0 && j >= 0 && i < DZ.nx - 1 && j < DZ.nz - 1) { const o = j * DZ.nx + i, w = DZ.W[o];
        if (w) { let v = w * (DZ.T[o] - h); if (Math.abs(v) < .01) v = 0; b = h + v; if (w > .5) { const k = Math.min(1, (w - .5) * 2); b = b + (DZ.WT[o] + (1 - w) * h - b) * k; } } } }
    if (DL.length) { const l = DLB.get(Math.floor(x / DLC) * 100003 + Math.floor(z / DLC)); if (l) b -= dipAtList(l, x, z); }
    if (SK) { const sk = SK(x, z); if (sk) b -= typeof sk === 'number' ? sk : SK.depth; }
    return b; };
  /* heights reach 24 m past the tile: a street piece this tile owns may stick out that far (the grid itself is drawn only over painted texels) */
  const GM = 24, gi0 = Math.floor((TB[0] - GM) / RAS_G), gj0 = Math.floor((TB[1] - GM) / RAS_G), gi1 = Math.ceil((TB[2] + GM) / RAS_G), gj1 = Math.ceil((TB[3] + GM) / RAS_G), nI = gi1 - gi0 + 1, nJ = gj1 - gj0 + 1;
  const HN = new Float64Array(nI * nJ), SHD = new Float64Array(nI * nJ * 4);
  for (let j = 0; j < nJ; j++) for (let i = 0; i < nI; i++) { const x = (gi0 + i) * RAS_G, z = (gj0 + j) * RAS_G, o = j * nI + i; HN[o] = hNode(x, z);
    if (deckAt) { const d = deckAt(x, z); if (d !== null && HN[o] > d - .12) HN[o] = d - .12; } /* under bridge decks, before the grid is thinned (Runde 430) */
    const d = S * .5, gx = sH(x + d, z) - sH(x - d, z), gz = sH(x, z + d) - sH(x, z - d), l2 = Math.hypot(gx, 2 * d, gz), mx = -gx / l2, my = 2 * d / l2, mz = -gz / l2, lit = mx * SUN_L[0] + my * SUN_L[1] + mz * SUN_L[2] - SUN_L[1];
    SHD[o * 4] = Math.max(0.7, Math.min(1.15, 1 + lit * 2.6)); SHD[o * 4 + 1] = mx; SHD[o * 4 + 2] = my; SHD[o * 4 + 3] = mz; }
  RASP(0.7, 'Führe Straßen über Rampen');
  /* Runde 441 (Nutzer, OWD: "die Verbindungen der Straßen sind nicht sauber", "grüne Dinge scheinen durch"; Runde 440 showed that
     single fixes on ramp, embankment band and grid do not add up): deck, ramp and the street beyond are one height line per carriageway
     chain, and the ground follows the bands, not the other way round.
     1. Before the grid is thinned: where a ground line crosses the end plane of a deck (within its half width + 1 m, along the deck,
        |cos| > 0.7) or begins just beyond it, its height runs from the deck (+ its lift) to the original ground, cosine-smoothed over
        |difference| / grade (road 8 %, track 3 %). A line too short hands the rest of the same profile on to the lines that begin at
        its end. The profile blends deck and ground - never over or under both (a fixed rise on a rising dam made a 2.6 m hump).
     2. The grid itself is fitted to these bands: under the band and one 4 m cell beside it the ground lies at the band, then a slope
        1 : 1.5 back to the original ground - the slope is the ground (its own texture), no separate embankment band that could lie
        over a neighbouring road. Where another street lies, only the band itself counts (no slope over it). Under lines on a deck the
        grid only goes down (12 cm under the deck), never up.
     Every other street band rides on the fitted grid and so meets the ramp without a step. */
  const HN0 = HN.slice(), g0 = (x, z) => { let fi = x / RAS_G - gi0, fj = z / RAS_G - gj0, i = Math.max(0, Math.min(nI - 2, Math.floor(fi))), j = Math.max(0, Math.min(nJ - 2, Math.floor(fj))), u = fi - i, v = fj - j, o = j * nI + i;
    const h00 = HN0[o], h10 = HN0[o + 1], h01 = HN0[o + nI], h11 = HN0[o + nI + 1]; return u + v <= 1 ? h00 + (h10 - h00) * u + (h01 - h00) * v : h11 + (h01 - h11) * (1 - u) + (h10 - h11) * (1 - v); };
  const GR = (g.ribs || []).slice(), DE = deckEnds || [], rampOf = new Map();
  const isRail = col => Math.abs(col[0] - 95 / 255) < .004 && Math.abs(col[1] - 89 / 255) < .004 && Math.abs(col[2] - 82 / 255) < .004;
  const LI = new Map(), lineOf = L => { let A = LI.get(L); if (!A) { const cum = [0]; for (let i = 2; i < L.length; i += 2) cum.push(cum[cum.length - 1] + Math.hypot(L[i] - L[i - 2], L[i + 1] - L[i - 1])); A = { R: [], cum, T: cum[cum.length - 1], seen: new Set() }; LI.set(L, A); } return A; };
  const ptAt = (L, A, sv) => { const cm = A.cum; let lo = 1, hi = cm.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (cm[m] < sv) lo = m + 1; else hi = m; } const i = Math.max(0, Math.min(cm.length - 2, lo - 1)); /* Runde 448: binary search (was a walk from the start) */ const u = Math.max(0, Math.min(1, (sv - A.cum[i]) / ((A.cum[i + 1] - A.cum[i]) || 1))); return [L[i * 2] + (L[i * 2 + 2] - L[i * 2]) * u, L[i * 2 + 1] + (L[i * 2 + 3] - L[i * 2 + 1]) * u]; };
  /* Runde 481 (Ladezeit): each line once - a set instead of searching the list for every ribbon; a box per line for the searches below */
  const lines = [], wMax = new Map(), LSEEN = new Set(), LBB = new Map(); for (const r of GR) { if (r[4] === 1 || r[0].length < 4) continue; wMax.set(r[0], Math.max(wMax.get(r[0]) || 0, r[1])); if (!LSEEN.has(r[0])) { LSEEN.add(r[0]); lines.push([r[0], isRail(r[3]) ? .03 : .08]);
      const L = r[0]; let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; for (let i = 0; i < L.length; i += 2) { if (L[i] < a) a = L[i]; if (L[i] > b) b = L[i]; if (L[i + 1] < c) c = L[i + 1]; if (L[i + 1] > d) d = L[i + 1]; } LBB.set(L, [a, b, c, d]); } }
  const Q = [];
  const addR = (L, A, sv0, dir, Lr, s0, tag, Ha) => { if (A.seen.has(tag)) return; A.seen.add(tag); A.R.push({ sv0, dir, Lr, s0, Ha });
    const room = dir > 0 ? A.T - sv0 : sv0; if (s0 + room < Lr) { const e = ptAt(L, A, dir > 0 ? A.T : 0); Q.push({ x: e[0], z: e[1], Lr, s0: s0 + room, src: L, Ha }); } };
  if (DE.length) for (const [L] of lines) lineOf(L); /* the lines' table in the same order as before (it was filled by the search below) */
  for (const d of DE) { const [ex, ez, dh, lift, ox, oz, dhw] = d;
    /* Runde 481 (Ladezeit: every deck end went through every line, ~0.1 s): a hit lies within dhw + 1 across and 3 along the end
       (in units of the direction's length) - a line whose box stays farther away cannot be hit */
    const ol = Math.hypot(ox, oz), RQ = ol > 1e-9 ? (dhw + 4) / ol + .5 : Infinity;
    for (const [L, grade] of lines) { const bb = LBB.get(L); if (ex < bb[0] - RQ || ex > bb[1] + RQ || ez < bb[2] - RQ || ez > bb[3] + RQ) continue; const A = lineOf(L), n = L.length;
      const al = (x, z) => (x - ex) * ox + (z - ez) * oz, la = (x, z) => Math.abs((x - ex) * oz - (z - ez) * ox);
      let hit = null;
      for (let i = 0; i + 3 < n && !hit; i += 2) { const a0 = al(L[i], L[i + 1]), a1 = al(L[i + 2], L[i + 3]); if ((a0 < 0) === (a1 < 0) || a0 === a1) continue;
        const u = a0 / (a0 - a1), x = L[i] + (L[i + 2] - L[i]) * u, z = L[i + 1] + (L[i + 3] - L[i + 1]) * u, sl = A.cum[i >> 1] + (A.cum[(i >> 1) + 1] - A.cum[i >> 1]) * u;
        const tx = L[i + 2] - L[i], tz = L[i + 3] - L[i + 1], tl = Math.hypot(tx, tz) || 1, c = (tx * ox + tz * oz) / tl;
        if (la(x, z) <= dhw + 1 && Math.abs(c) > .7) hit = [sl, c > 0 ? 1 : -1, x, z]; }
      if (!hit) for (const [k, dir] of [[0, 1], [n - 2, -1]]) { const x = L[k], z = L[k + 1], a = al(x, z); if (a < -.5 || a > 3 || la(x, z) > dhw + 1) continue;
        const j = dir > 0 ? 2 : n - 4, tx = L[j] - x, tz = L[j + 1] - z, tl = Math.hypot(tx, tz) || 1; if ((tx * ox + tz * oz) / tl < .7) continue; hit = [dir > 0 ? 0 : A.T, dir, x, z]; break; }
      if (!hit) continue; const D = dh + lift - g0(hit[2], hit[3]); if (Math.abs(D) < .3) continue;
      addR(L, A, hit[0], hit[1], Math.abs(D) / grade, 0, 'd' + ex.toFixed(1) + ',' + ez.toFixed(1), dh + lift); } }
  for (let qi = 0; qi < Q.length && qi < 4000; qi++) { const q = Q[qi];
    for (const [L] of lines) { if (L === q.src) continue; const A = lineOf(L), n = L.length;
      for (const [k, dir] of [[0, 1], [n - 2, -1]]) if (Math.hypot(L[k] - q.x, L[k + 1] - q.z) < 1.5) addR(L, A, dir > 0 ? 0 : A.T, dir, q.Lr, q.s0, 'c' + q.x.toFixed(1) + ',' + q.z.toFixed(1), q.Ha); } }
  for (const [L, A] of LI) if (A.R.length) rampOf.set(L, A);
  /* height of a ramped line at position sv along it, centre (cx, cz): the original ground blended towards each deck it comes from */
  /* Runde 474 (Nutzer, Köln Deutzer Brücke: ein Weg stieg am Brückenende auf 14.6 m, 8 m über dem Deck, quer über die Fahrbahn): a line beginning
     where three deck ends meet (footway, carriageway, steps) got three ramps, and their rises were ADDED. Of several ramps the largest rise
     counts (the largest drop, if all go down) - the profile never leaves the span between deck and ground */
  const profAt = (A, sv, cx, cz) => { const gc = g0(cx, cz); let up = 0, dn = 0; for (const q of A.R) { const sd = (sv - q.sv0) * q.dir + q.s0; if (sd >= q.s0 && sd < q.Lr) { const c = (q.Ha - gc) * .5 * (1 + Math.cos(Math.PI * sd / q.Lr)); if (c > up) up = c; if (c < dn) dn = c; } } return gc + (up > 0 ? up : dn); };
  /* Runde 448 (load time): the nearest point of a line - its segments in a 16 m cell grid, searched ring by ring around the point until no
     farther cell can hold a nearer segment (the whole line was scanned for every ribbon corner and grid node: 2-3 s per five tiles) */
  const projL = (L, A, x, z) => { let bi = 0, bd = Infinity, bu = 0; const tst = i => { const ex = L[i + 2] - L[i], ez = L[i + 3] - L[i + 1], L2 = ex * ex + ez * ez || 1, u = Math.max(0, Math.min(1, ((x - L[i]) * ex + (z - L[i + 1]) * ez) / L2)), d = Math.hypot(L[i] + ex * u - x, L[i + 1] + ez * u - z); if (d < bd || d === bd && i >> 1 < bi) { bd = d; bi = i >> 1; bu = u; } };
    if (L.length > 16) { let G = A.G; if (!G) { G = A.G = new Map(); for (let i = 0; i + 3 < L.length; i += 2) for (let a = Math.floor(Math.min(L[i], L[i + 2]) / 16); a <= Math.floor(Math.max(L[i], L[i + 2]) / 16); a++) for (let b = Math.floor(Math.min(L[i + 1], L[i + 3]) / 16); b <= Math.floor(Math.max(L[i + 1], L[i + 3]) / 16); b++) { const k = a * 100003 + b; let c = G.get(k); if (!c) G.set(k, c = []); c.push(i); } }
      const ci = Math.floor(x / 16), cj = Math.floor(z / 16); let r = 0; for (; r <= 6; r++) { for (let a = ci - r; a <= ci + r; a++) for (let b = cj - r; b <= cj + r; b++) { if (Math.max(Math.abs(a - ci), Math.abs(b - cj)) !== r) continue; const c = G.get(a * 100003 + b); if (c) for (const i of c) tst(i); } if (bd <= r * 16) break; }
      if (r > 6) for (let i = 0; i + 3 < L.length; i += 2) tst(i); }
    else for (let i = 0; i + 3 < L.length; i += 2) tst(i);
    return [A.cum[bi] + (A.cum[bi + 1] - A.cum[bi]) * bu, L[bi * 2] + (L[bi * 2 + 2] - L[bi * 2]) * bu, L[bi * 2 + 1] + (L[bi * 2 + 3] - L[bi * 2 + 1]) * bu, bd]; };
  /* Runde 447 (Nutzer: "die Straßen werden als Splines gezogen - sollte das nicht viel einfacher sein?"; Elbbrücken, Stapenhorst): every
     street, path and track on the ground has its own height line - the street does not follow the ground, the ground follows the street.
     Height every 2 m along the line: the original ground, smoothed over +-6 m (a ramp: its profile from the deck, unchanged); where the
     line passes under a deck (deck more than 2 m over that ground) the ground there is no ground (filled in from abutments): straight
     from where it enters to where it leaves. Lines meeting at one level (ends within 1.5 m, crossings, a line ending on another) are
     pinned to one common height there (a ramp keeps its own); the correction runs linearly between pins up to 30 m apart, else fades
     over 12 m. Lines more than 1.5 m apart in height where they meet are on different levels (a bypass in a cut under a street, a
     slip road beside a raised carriageway): nothing pinned. Across, every line lies level (its height at the centre). */
  const PROF = new Map(), parentOf = new Map();
  for (const r of GR) if (r[8]) parentOf.set(r[0], r[8]);
  for (const [L, P] of parentOf) wMax.set(P, Math.max(wMax.get(P) || 0, (wMax.get(P) || 0) + 4.1));
  for (const [L] of lines) { if (parentOf.has(L)) continue; const A = lineOf(L); if (A.T < .5) continue; const N = Math.max(1, Math.ceil(A.T / 2)), ds = A.T / N, R = new Float64Array(N + 1), ramp = rampOf.has(L), und = new Uint8Array(N + 1);
    for (let k = 0; k <= N; k++) { const sv = k * ds, [x, z] = ptAt(L, A, sv); R[k] = ramp ? profAt(A, sv, x, z) : g0(x, z); if (!ramp && deckAt) { const dk = deckAt(x, z); if (dk !== null && dk - R[k] > 2) und[k] = 1; } }
    for (let k = 0; k <= N;) { if (!und[k]) { k++; continue; } let e = k; while (e <= N && und[e]) e++; const a = k > 0 ? R[k - 1] : null, b = e <= N ? R[e] : null;
      if (a !== null || b !== null) for (let q = k; q < e; q++) R[q] = a !== null && b !== null ? a + (b - a) * (q - k + 1) / (e - k + 1) : a !== null ? a : b; k = e; }
    let H_ = R; if (!ramp) { const W = Math.max(1, Math.round(6 / ds)); H_ = new Float64Array(N + 1); for (let k = 0; k <= N; k++) { let sw = 0, sh = 0; for (let q = Math.max(0, k - W); q <= Math.min(N, k + W); q++) { const wt = W + 1 - Math.abs(q - k); sw += wt; sh += R[q] * wt; } H_[k] = sh / sw; } }
    PROF.set(L, { A, N, ds, H: H_, ramp, pins: [] }); }
  const profS = (Pf, sv) => { const f = Math.max(0, Math.min(Pf.N, sv / Pf.ds)), k = Math.min(Pf.N - 1, Math.floor(f)); if (Pf.N < 1) return Pf.H[0]; const u = f - k; return Pf.H[k] * (1 - u) + Pf.H[k + 1] * u; };
  { /* pins: segments of all profiled lines in a 16 m cell grid */ const C = 16, SG = new Map(), PL = [...PROF.keys()];
    PL.forEach((L, li) => { for (let i = 0; i + 3 < L.length; i += 2) { for (let gx = Math.floor((Math.min(L[i], L[i + 2]) - 2) / C); gx <= Math.floor((Math.max(L[i], L[i + 2]) + 2) / C); gx++) for (let gz = Math.floor((Math.min(L[i + 1], L[i + 3]) - 2) / C); gz <= Math.floor((Math.max(L[i + 1], L[i + 3]) + 2) / C); gz++) { const key = gx * 100003 + gz; let l = SG.get(key); if (!l) SG.set(key, l = []); l.push(li, i); } } });
    const meets = []; /* [la, sa, lb, sb] */
    const svAt = (L, A, i, u) => A.cum[i >> 1] + (A.cum[(i >> 1) + 1] - A.cum[i >> 1]) * u;
    /* Runde 505 (Ladezeit): a segment pair is tested once per segment of this line - a stamp per segment of the others (its number from SO)
       instead of a growing set per line, and the cells of a segment straight from the loops (they are distinct anyway) */
    const SO = new Int32Array(PL.length + 1); for (let q = 0; q < PL.length; q++) SO[q + 1] = SO[q] + (PL[q].length >> 1); const STP = new Int32Array(SO[PL.length] + 1); let stp = 0;
    PL.forEach((L, la) => { const A = lineOf(L);
      /* ends of this line near any other line (ends meeting, a line ending on another) */
      for (const [k, sv] of [[0, 0], [L.length - 2, A.T]]) { const x = L[k], z = L[k + 1], l = SG.get(Math.floor(x / C) * 100003 + Math.floor(z / C)) || []; const bestBy = new Map();
        for (let t = 0; t < l.length; t += 2) { const lb = l[t], i = l[t + 1]; if (lb === la) continue; const M = PL[lb], ex = M[i + 2] - M[i], ez = M[i + 3] - M[i + 1], L2 = ex * ex + ez * ez || 1, u = Math.max(0, Math.min(1, ((x - M[i]) * ex + (z - M[i + 1]) * ez) / L2)), d = Math.hypot(M[i] + ex * u - x, M[i + 1] + ez * u - z);
          if (d < 1.5 && (!bestBy.has(lb) || bestBy.get(lb)[0] > d)) bestBy.set(lb, [d, svAt(M, lineOf(M), i, u)]); }
        for (const [lb, [, sb]] of bestBy) meets.push([la, sv, lb, sb]); }
      /* proper crossings of two segments (la < lb once) */
      for (let i = 0; i + 3 < L.length; i += 2) { const ax = L[i], az = L[i + 1], bx = L[i + 2], bz = L[i + 3]; stp++;
        for (let gx = Math.floor(Math.min(ax, bx) / C); gx <= Math.floor(Math.max(ax, bx) / C); gx++) for (let gz = Math.floor(Math.min(az, bz) / C); gz <= Math.floor(Math.max(az, bz) / C); gz++) { const l = SG.get(gx * 100003 + gz); if (!l) continue; for (let t = 0; t < l.length; t += 2) { const lb = l[t], j = l[t + 1]; if (lb <= la) continue; const sg = SO[lb] + (j >> 1); if (STP[sg] === stp) continue; STP[sg] = stp; const M = PL[lb], cx = M[j], cz = M[j + 1], dx = M[j + 2], dz = M[j + 3];
          const den = (bx - ax) * (dz - cz) - (bz - az) * (dx - cx); if (Math.abs(den) < 1e-9) continue; const u = ((cx - ax) * (dz - cz) - (cz - az) * (dx - cx)) / den, v = ((cx - ax) * (bz - az) - (cz - az) * (bx - ax)) / den;
          if (u <= .001 || u >= .999 || v <= .001 || v >= .999) continue; meets.push([la, svAt(L, A, i, u), lb, svAt(M, lineOf(M), j, v)]); } } } });
    for (const [la, sa, lb, sb] of meets) { const Pa = PROF.get(PL[la]), Pb = PROF.get(PL[lb]), ha = profS(Pa, sa), hb = profS(Pb, sb); if (Math.abs(ha - hb) > 1.5) continue; /* different levels */
      const h = Pa.ramp && !Pb.ramp ? ha : Pb.ramp && !Pa.ramp ? hb : (ha + hb) / 2; Pa.pins.push([sa, h]); Pb.pins.push([sb, h]); }
    for (const Pf of PROF.values()) { if (Pf.ramp || !Pf.pins.length) continue; const pins = Pf.pins.sort((a, b) => a[0] - b[0]).map(([sv, h]) => [sv, h - profS(Pf, sv)]);
      const H2 = Pf.H.slice(); for (let k = 0; k <= Pf.N; k++) { const sv = k * Pf.ds; let c = 0, q = 0; while (q < pins.length && pins[q][0] < sv) q++;
        const lo = pins[q - 1], hi = pins[q]; if (lo && hi && hi[0] - lo[0] <= 30) c = lo[1] + (hi[1] - lo[1]) * (sv - lo[0]) / ((hi[0] - lo[0]) || 1);
        else { const n = !lo ? hi : !hi ? lo : sv - lo[0] < hi[0] - sv ? lo : hi; c = n[1] * Math.max(0, 1 - Math.abs(sv - n[0]) / 12); } H2[k] = Pf.H[k] + c; } Pf.H = H2; }
    /* inside the band of the wider of two lines meeting at one level the narrower lies at the wider one's height (level across it):
       its own slope over those metres put a footway crossing a carriageway in a trough on top of the carriageway (Bremen Breitenweg) */
    const yOf = new Map(); for (const r of GR) if (r[4] !== 1 && !r[5]) yOf.set(r[0], Math.max(yOf.get(r[0]) || 0, r[2]));
    for (const [la, sa, lb, sb] of meets) { const La = PL[la], Lb = PL[lb], Pa = PROF.get(La), Pb = PROF.get(Lb); if (Math.abs(profS(Pa, sa) - profS(Pb, sb)) > 1.5) continue;
      const wa = wMax.get(La) || 0, wb = wMax.get(Lb) || 0, aW = wa > wb || wa === wb && (yOf.get(La) || 0) >= (yOf.get(Lb) || 0);
      const [W, PW, N, PN, sN] = aW ? [La, Pa, Lb, Pb, sb] : [Lb, Pb, La, Pa, sa]; if (PN.ramp) continue; const hwW = (wMax.get(W) || 3) / 2, span = hwW * 3 + 2;
      for (let k = Math.max(0, Math.floor((sN - span) / PN.ds)); k <= Math.min(PN.N, Math.ceil((sN + span) / PN.ds)); k++) { const [x, z] = ptAt(N, PN.A, k * PN.ds), q = projL(W, PW.A, x, z); if (q[3] <= hwW) PN.H[k] = profS(PW, q[0]); } } }
  let pmL = null, pmX = NaN, pmZ = NaN, pmV = null; /* Runde 448: the corners of one cross section share its centre - asked once */
  const profH = (L, cx, cz) => { if (L === pmL && cx === pmX && cz === pmZ) return pmV; const Pf = PROF.get(parentOf.get(L) || L); pmL = L; pmX = cx; pmZ = cz; pmV = Pf ? profS(Pf, projL(parentOf.get(L) || L, Pf.A, cx, cz)[0]) : null; return pmV; };
  RASP(0.77, 'Passe den Boden an die Straßen an');
  /* 2. the grid fitted to the bands: nodes covered by other streets (not ramped) take no slope */
  const idx = (x, z) => { const i = Math.round(x / RAS_G) - gi0, j = Math.round(z / RAS_G) - gj0; return i >= 0 && j >= 0 && i < nI && j < nJ ? j * nI + i : -1; };
  const forEachNode = (L, reach, f) => { for (let k = 0; k + 3 < L.length; k += 2) { const ax = L[k], az = L[k + 1], ex = L[k + 2] - ax, ez = L[k + 3] - az, L2 = ex * ex + ez * ez || 1;
      const i0 = Math.max(0, Math.floor((Math.min(ax, ax + ex) - reach) / RAS_G) - gi0), i1 = Math.min(nI - 1, Math.ceil((Math.max(ax, ax + ex) + reach) / RAS_G) - gi0), j0 = Math.max(0, Math.floor((Math.min(az, az + ez) - reach) / RAS_G) - gj0), j1 = Math.min(nJ - 1, Math.ceil((Math.max(az, az + ez) + reach) / RAS_G) - gj0);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const x = (gi0 + i) * RAS_G, z = (gj0 + j) * RAS_G, ru = ((x - ax) * ex + (z - az) * ez) / L2, u = Math.max(0, Math.min(1, ru)), cx = ax + ex * u, cz = az + ez * u, d = Math.hypot(x - cx, z - cz); if (d <= reach) f(j * nI + i, x, z, cx, cz, d, k >> 1, u, (k === 0 && ru < 0) || (k + 4 >= L.length && ru > 1)); } } };
  /* Runde 447: the fit of Runde 441 for every profiled line (not only ramps). Under a band (and one cell beside it) the band's height:
     a node under the band itself beats one in another band's side cell; under two bands the lower one wins - ground never comes up
     through a street (Bremen Breitenweg: a road in its trough beside the ramps up to the deck; Elbbrücken: a slip road 1.6 m over the
     carriageway it leaves); the higher band then stands on a wall (its skirt, see ribBuild). Between two side-cell claims the lower one
     wins if they differ by less than 1 m, else the one whose band edge is nearer (the step lies between them in the slope). Beyond, a slope 1 : 1.5 back to the original ground, the nearest slope wins */
  if (PROF.size) { const best = new Float64Array(nI * nJ).fill(NaN), rank = new Float64Array(nI * nJ).fill(Infinity), edge = new Float64Array(nI * nJ).fill(Infinity);
    for (const [L, Pf] of PROF) { const A = Pf.A, hw = (wMax.get(L) || 3) / 2, core = hw + RAS_G;
      let maxO = 0; for (let k = 0; k <= Pf.N; k++) { const [x, z] = ptAt(L, A, k * Pf.ds); maxO = Math.max(maxO, Math.abs(Pf.H[k] - g0(x, z))); } const reach = core + maxO * 1.5 + 1;
      forEachNode(L, reach, (o, x, z, cx, cz, d, sk, su, past) => { const P = profS(Pf, A.cum[sk] + (A.cum[sk + 1] - A.cum[sk]) * su) - .02, h0 = HN0[o]; /* Runde 448: the position along the line from the segment at hand */
        if (d <= core) { const rk = d <= hw + .5 ? 0 : 1, ed = Math.max(0, d - hw);
          if (rk < rank[o] || rk === rank[o] && (rk === 0 || Math.abs(P - best[o]) < 1 ? P < best[o] : ed < edge[o])) { rank[o] = rk; best[o] = P; edge[o] = ed; } return; }
        /* Runde 472 (Nutzer, Köln Deutzer Werft: der Uferweg lief über einen Wall quer über die Brückenfahrbahn): the slope ran round the END of
           a line too - the approach that starts at a bridge end (8-11 m up) threw a 6.5 m mound back under the deck, over the path that passes
           under it. Past a line's end there is no slope: a raised end is an abutment (a wall), the bridge or the next street goes on there */
        if (past) return;
        const sw = Math.abs(P - h0) * 1.5 + 1, t = (d - core) / sw; if (t >= 1) return; const sm = t * t * (3 - 2 * t), h = P + (h0 - P) * sm, rk = 1000 + t;
        if (rk < rank[o]) { rank[o] = rk; best[o] = h; } }); }
    for (let o = 0; o < nI * nJ; o++) if (best[o] === best[o]) HN[o] = best[o]; }
  if (deckOwn && g.bribs) for (const r of g.bribs) forEachNode(r[0], r[1] / 2 + RAS_G, (o, x, z, cx, cz) => { const d = deckOwn(cx, cz); if (d !== null && HN[o] > d - .12) HN[o] = d - .12; });
  RASP(0.79, 'Vereinfache das Bodennetz');
  /* Runde 430: the grid thinned where the ground is plane (RTIN, as map engines do: a right-triangle tree over a (2^k+1)^2 grid; a triangle
     is split only where the height in the middle of its long side differs from the straight line by more than RAS_ERR) - plains need few
     triangles, slopes and street edges keep every 4 m corner. Corners beyond the tile repeat the edge heights (no error there). Triangles
     over no painted texel are left out (a sum table of the painted texels answers per box) */
  const sc = v => (20 + Math.round((Math.max(.7, Math.min(1.15, v)) - .7) / .45 * 235)) / 255;
  let K2 = 2; while (K2 < Math.max(nI, nJ) - 1) K2 *= 2; const GS = K2 + 1, TT = new Float64Array(GS * GS);
  for (let j = 0; j < GS; j++) for (let i = 0; i < GS; i++) TT[j * GS + i] = HN[Math.min(nJ - 1, j) * nI + Math.min(nI - 1, i)];
  const CO = rtinCoords(K2), NT = CO.length / 4, NP = NT - K2 * K2, ER = new Float32Array(GS * GS);
  for (let i = NT - 1; i >= 0; i--) { const k = i * 4, ax = CO[k], ay = CO[k + 1], bx = CO[k + 2], by = CO[k + 3], mx = (ax + bx) >> 1, my = (ay + by) >> 1, cx = mx + my - ay, cy = my + ax - mx, mi = my * GS + mx;
    const e = Math.abs((TT[ay * GS + ax] + TT[by * GS + bx]) / 2 - TT[mi]); if (e > ER[mi]) ER[mi] = e;
    if (i < NP) { const l = ((ay + cy) >> 1) * GS + ((ax + cx) >> 1), r = ((by + cy) >> 1) * GS + ((bx + cx) >> 1); if (ER[l] > ER[mi]) ER[mi] = ER[l]; if (ER[r] > ER[mi]) ER[mi] = ER[r]; } }
  const SAT = new Int32Array((W + 1) * (H + 1)); for (let r = 0; r < H; r++) { let acc = 0; for (let q = 0; q < W; q++) { if (img[r * W + q]) acc++; SAT[(r + 1) * (W + 1) + q + 1] = SAT[r * (W + 1) + q + 1] + acc; } }
  const painted = (x0, z0, x1, z1) => { const a = Math.max(0, Math.floor((x0 - TB[0]) / px)), b = Math.min(W, Math.ceil((x1 - TB[0]) / px)), c = Math.max(0, Math.floor((z0 - TB[1]) / px)), d = Math.min(H, Math.ceil((z1 - TB[1]) / px)); if (b <= a || d <= c) return false;
    return SAT[d * (W + 1) + b] - SAT[c * (W + 1) + b] - SAT[d * (W + 1) + a] + SAT[c * (W + 1) + a] > 0; };
  const VI = new Int32Array(GS * GS).fill(-1), gp = [], gn = [], gc = [], GI = [];
  const gv = (i, j) => { const o = j * GS + i; let v = VI[o]; if (v >= 0) return v; v = VI[o] = gp.length / 3; const q = Math.min(nJ - 1, j) * nI + Math.min(nI - 1, i);
    gp.push((gi0 + i) * RAS_G, TT[o], (gj0 + j) * RAS_G); gn.push(SHD[q * 4 + 1], SHD[q * 4 + 2], SHD[q * 4 + 3]); gc.push(1, 0, sc(SHD[q * 4])); return v; };
  const emitT = (ax, ay, bx, by, cx, cy) => { const X0 = (gi0 + Math.min(ax, bx, cx)) * RAS_G, X1 = (gi0 + Math.max(ax, bx, cx)) * RAS_G, Z0 = (gj0 + Math.min(ay, by, cy)) * RAS_G, Z1 = (gj0 + Math.max(ay, by, cy)) * RAS_G;
    if (!painted(X0, Z0, X1, Z1)) return; const a = gv(ax, ay), b = gv(bx, by), c = gv(cx, cy);
    if ((by - ay) * (cx - ax) - (bx - ax) * (cy - ay) < 0) GI.push(a, c, b); else GI.push(a, b, c); }; /* wound to face up (y = +z of the grid) */
  const proc = (ax, ay, bx, by, cx, cy) => { const mx = (ax + bx) >> 1, my = (ay + by) >> 1;
    if (Math.abs(ax - cx) + Math.abs(ay - cy) > 1 && ER[my * GS + mx] > RAS_ERR) { proc(cx, cy, ax, ay, mx, my); proc(bx, by, cx, cy, mx, my); } else emitT(ax, ay, bx, by, cx, cy); };
  proc(0, 0, K2, K2, K2, 0); proc(K2, K2, 0, 0, 0, K2);
  const GP = Float32Array.from(gp), GN = Float32Array.from(gn), GC = Float32Array.from(gc);
  const gridH = (x, z) => { /* height of the grid surface (its two triangles per cell) */
    let fi = x / RAS_G - gi0, fj = z / RAS_G - gj0, i = Math.max(0, Math.min(nI - 2, Math.floor(fi))), j = Math.max(0, Math.min(nJ - 2, Math.floor(fj))), u = fi - i, v = fj - j, o = j * nI + i;
    const h00 = HN[o], h10 = HN[o + 1], h01 = HN[o + nI], h11 = HN[o + nI + 1]; /* both diagonals, the higher: the thinned grid may cut the cell either way */
    const d1 = u + v <= 1 ? h00 + (h10 - h00) * u + (h01 - h00) * v : h11 + (h01 - h11) * (1 - u) + (h10 - h11) * (1 - v), d2 = u >= v ? h00 + (h10 - h00) * u + (h11 - h10) * v : h00 + (h01 - h00) * v + (h11 - h01) * u;
    return Math.max(d1, d2); };
  RASP(0.81, 'Lege Straßenbänder');
  /* Runde 433: lines on bridges as ribbons on the deck of their own chain (its height profile along the line, asked at the centre of the
     cross section: level across, never the deck of a crossing bridge); where no deck lies under a line it lies on the ground, without the
     lift a line on a deck has over its slab */
  const BR = (g.bribs || []).map(r => { const lift = r[6] || 0; return [r[0], r[1], r[2], r[3], r[4], r[5], lift, (x, z, cx, cz) => { const d = deckOwn ? deckOwn(cx, cz) : null; return d !== null ? d : gridH(x, z) - lift; }]; });
  /* Runde 441: ramped lines lie on their own height line (see above); the ground under them was fitted to it */
  /* Runde 447: every profiled line (and a sidewalk beside its parent line) lies on its own height line, level across */
  for (let k = 0; k < GR.length; k++) { const r = GR[k], L = r[0]; if (!PROF.has(parentOf.get(L) || L)) continue; GR[k] = [r[0], r[1], r[2], r[3], r[4], r[5], 0, (x, z, cx, cz) => profH(L, cx, cz), rampOf.has(parentOf.get(L) || L) ? 0 : 1]; }
  /* Runde 437 (vehicles on the line net): the ramps go to the game as segments [x0, z0, o0, x1, z1, o1, half width, embankment] - o is the
     rise over the ground along the centre line; cars, trains and the figure add it (and the embankment beside) to their ground height */
  const RS = []; for (const [L, A] of rampOf) { const hw = (wMax.get(L) || 3) / 2 + RAS_G;
    for (const q of A.R) { const len = Math.min(q.Lr - q.s0, q.dir > 0 ? A.T - q.sv0 : q.sv0), m = Math.max(1, Math.ceil(len / 2)); let prev = null;
      for (let k = 0; k <= m; k++) { const sv = q.sv0 + q.dir * len * k / m, [x, z] = ptAt(L, A, sv), o = profAt(A, sv, x, z) - g0(x, z); if (prev) RS.push(prev[0], prev[1], prev[2], x, z, o, hw, 1); prev = [x, z, o]; } } }
  const SHS = new Float64Array(4), RB = ribBuild(GR.concat(BR), gridH,
    (x, z) => { const d = S * .5, gx = sH(x + d, z) - sH(x - d, z), gz = sH(x, z + d) - sH(x, z - d), l2 = Math.hypot(gx, 2 * d, gz), mx = -gx / l2, my = 2 * d / l2, mz = -gz / l2, lit = mx * SUN_L[0] + my * SUN_L[1] + mz * SUN_L[2] - SUN_L[1];
      SHS[0] = Math.max(0.7, Math.min(1.15, 1 + lit * 2.6)); SHS[1] = mx; SHS[2] = my; SHS[3] = mz; return SHS; }, TB);
  g.ribs = null; g.bribs = null;
  return { img: tex, pal, W, H, px, x0: TB[0], z0: TB[1], GP, RB, RS: RS.length ? new Float32Array(RS) : null,
    merge(r) { /* the laid rest (not indexed) and the grid in one indexed geometry; det 0 for the grid */
      const n0 = r.pos.length / 3, n1 = n0 + GP.length / 3, pos = new Float32Array(r.pos.length + GP.length + RB.p.length), nor = new Float32Array(pos.length), col = new Float32Array(pos.length), idx = new Uint32Array(n0 + GI.length + RB.i.length);
      pos.set(r.pos); pos.set(GP, r.pos.length); pos.set(RB.p, r.pos.length + GP.length); nor.set(r.nor); nor.set(GN, r.nor.length); nor.set(RB.n, r.nor.length + GN.length); col.set(r.col); col.set(GC, r.col.length); col.set(RB.c, r.col.length + GC.length);
      for (let k = 0; k < n0; k++) idx[k] = k; for (let k = 0; k < GI.length; k++) idx[n0 + k] = GI[k] + n0; for (let k = 0; k < RB.i.length; k++) idx[n0 + GI.length + k] = RB.i[k] + n1;
      const nd = (r.det ? r.det.length : n0 / 3), det = new (r.det ? r.det.constructor : Uint8Array)(nd + GI.length / 3 + RB.d.length); if (r.det) det.set(r.det); det.set(RB.d, nd + GI.length / 3);
      r.pos = pos; r.nor = nor; r.col = col; r.idx = idx; r.det = det; return r; } };
}
/* grid size from the roughness of this piece of map and the grid of terrain heights (filled lazily); Runde 338: own function, so helper workers get the same grid */
function drapeGrid(P, hf, forceS) {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < P.length; i += 3) { if (P[i] < x0) x0 = P[i]; if (P[i] > x1) x1 = P[i]; if (P[i + 2] < z0) z0 = P[i + 2]; if (P[i + 2] > z1) z1 = P[i + 2]; }
    let lo = Infinity, hi = -Infinity; for (let a = 0; a <= 8; a++) for (let b = 0; b <= 8; b++) { const h = hf(x0 + (x1 - x0) * a / 8, z0 + (z1 - z0) * b / 8); lo = Math.min(lo, h); hi = Math.max(hi, h); }
    const S = forceS || (hi - lo < 3 ? 48 : 16); // bridges reuse the ground's grid, else deck and road below disagree by decimetres
    /* Runde 224 (loading speed): grid heights in a typed array over this piece (a Map before - millions of lookups per tile); same values */
    const GI0 = Math.floor(x0 / S) - 3, GJ0 = Math.floor(z0 / S) - 3, GNI = Math.max(1, Math.floor(x1 / S) + 4 - GI0), GNJ = Math.max(1, Math.floor(z1 / S) + 4 - GJ0), GA = GNI * GNJ < 4e6 ? new Float64Array(GNI * GNJ).fill(NaN) : null;
    return { x0, x1, z0, z1, S, GI0, GJ0, GNI, GNJ, GA };
}
class Geo {
  constructor(useFac) { this.p = []; this.n = []; this.c = []; this.f = useFac ? [] : null; this.w = useFac ? [] : null; this.b = useFac ? [] : null; }
  tri(ax, ay, az, bx, by, bz, cx, cy, cz, col, hx, hy, hz, f0, f1, w0, w1, w2) {
    const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz); if (l < 1e-9) return;
    nx /= l; ny /= l; nz /= l;
    if (nx * hx + ny * hy + nz * hz < 0) { let t = bx; bx = cx; cx = t; t = by; by = cy; cy = t; t = bz; bz = cz; cz = t; nx = -nx; ny = -ny; nz = -nz; }
    this.p.push(ax, ay, az, bx, by, bz, cx, cy, cz); if (this.tg) this.tg[this.p.length / 9 - 1] = this.tagNow || 0;
    for (let i = 0; i < 3; i++) { this.n.push(nx, ny, nz); this.c.push(col[0], col[1], col[2]); if (this.f) { this.f.push(f0 || 0, f1 || 0); this.w.push(w0 || 0, w1 || 0, w2 || 0); this.b.push(0); } }
  }
  quad(a, b, c, d, col, hx, hy, hz, f0, f1, w0, w1, w2) { this.tri(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], col, hx, hy, hz, f0, f1, w0, w1, w2); this.tri(a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2], col, hx, hy, hz, f0, f1, w0, w1, w2); }
  flat(rings, y, col, f0, f1, ny = 1) { // rings: [outer, ...holes] Float arrays [x,z,...]; ny -1: an underside (Runde 501)
    const flatArr = [], holes = [];
    for (let r = 0; r < rings.length; r++) { if (r) holes.push(flatArr.length / 2); for (const v of rings[r]) flatArr.push(v); }
    const idx = earcut(flatArr, holes.length ? holes : null, 2);
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i] * 2, b = idx[i + 1] * 2, c = idx[i + 2] * 2;
      this.tri(flatArr[a], y, flatArr[a + 1], flatArr[b], y, flatArr[b + 1], flatArr[c], y, flatArr[c + 1], col, 0, ny, 0, f0, f1);
    }
    return { flatArr, idx };
  }
  box(x, y, z, sx, sy, sz, col) {
    const x0 = x - sx / 2, x1 = x + sx / 2, z0 = z - sz / 2, z1 = z + sz / 2, y1 = y + sy;
    this.quad([x0, y, z1], [x1, y, z1], [x1, y1, z1], [x0, y1, z1], col, 0, 0, 1);
    this.quad([x1, y, z0], [x0, y, z0], [x0, y1, z0], [x1, y1, z0], col, 0, 0, -1);
    this.quad([x1, y, z1], [x1, y, z0], [x1, y1, z0], [x1, y1, z1], col, 1, 0, 0);
    this.quad([x0, y, z0], [x0, y, z1], [x0, y1, z1], [x0, y1, z0], col, -1, 0, 0);
  }
  crown(x, y, z, r, h, col) { // low-poly octahedron, 6 sides
    const pts = []; for (let k = 0; k < 6; k++) { const a = k / 6 * Math.PI * 2 + 0.3; pts.push([x + Math.cos(a) * r, y + h * 0.45, z + Math.sin(a) * r]); }
    const top = [x, y + h, z], bot = [x, y, z];
    for (let k = 0; k < 6; k++) {
      const a = pts[k], b = pts[(k + 1) % 6], mx = (a[0] + b[0]) / 2 - x, mz = (a[2] + b[2]) / 2 - z;
      const c2 = [col[0] * 1.06, col[1] * 1.06, col[2] * 1.06];
      this.tri(a[0], a[1], a[2], b[0], b[1], b[2], top[0], top[1], top[2], k % 2 ? col : c2, mx, 0.6, mz);
      this.tri(a[0], a[1], a[2], b[0], b[1], b[2], bot[0], bot[1], bot[2], col, mx, -0.6, mz);
    }
  }
  out() { return { pos: new Float32Array(this.p), nor: new Float32Array(this.n), col: new Float32Array(this.c), fac: this.f ? new Float32Array(this.f) : null, wal: this.w ? new Float32Array(this.w) : null, base: this.b ? new Float32Array(this.b) : null }; }
  // lift vertices from 'from' on by a fixed base height (a house stands on one level, its facade code uses heights above that base)
  lift(from, base) { if (!base) return; for (let i = from; i < this.p.length; i += 3) this.p[i + 1] += base; if (this.b) for (let i = from / 3; i < this.b.length; i++) this.b[i] = base; }
  // put ground geometry onto the terrain: flat parts are split where the terrain bends (more than ~15 cm off, not below 6 m), the thin layers
  // (areas, sidewalks, roads) are spread 3× further apart so the different triangulations never cut through each other
  // put ground geometry onto the terrain (phone test: stripes and triangles where thin layers cut through each other on slopes).
  // The terrain is a fixed grid of flat triangles (16 m, 48 m on flat tiles); every ground polygon is cut along that same grid and
  // lifted onto it, so all layers (meadow, square, sidewalk, road) lie exactly parallel and can never cut through each other.
  drape(hf) {
    if (!TERRAIN_ON) return;
    const P = this.p, N = this.n, C = this.c, np = [], nn = [], nc = [], gf = [], dt = [], th = [];
    const PR = this.pre || drapeGrid(P, hf, this.forceS), x0 = PR.x0, x1 = PR.x1, z0 = PR.z0, z1 = PR.z1, S = PR.S, gh = new Map(); this.S = S; // bridges reuse the ground's grid (forceS), else deck and road below disagree by decimetres
    const GI0 = PR.GI0, GJ0 = PR.GJ0, GNI = PR.GNI, GNJ = PR.GNJ, GA = PR.GA, PART = this.part; /* Runde 338: PART = {k, n}: only every n-th column of cells (helper workers) */
    const G = (i, j) => { const a = i - GI0, b = j - GJ0; if (GA && a >= 0 && b >= 0 && a < GNI && b < GNJ) { const o = b * GNI + a; let h = GA[o]; if (h !== h) { h = hf(i * S, j * S); GA[o] = h; } return h; }
      const k = i * 100003 + j; let h = gh.get(k); if (h === undefined) { h = hf(i * S, j * S); gh.set(k, h); } return h; };
    const tH = (x, z) => { // piecewise flat terrain: each grid cell split along the diagonal
      const i = Math.floor(x / S), j = Math.floor(z / S), u = x / S - i, v = z / S - j;
      if (u + v <= 1) { const h00 = G(i, j); return h00 + (G(i + 1, j) - h00) * u + (G(i, j + 1) - h00) * v; }
      const h11 = G(i + 1, j + 1); return h11 + (G(i, j + 1) - h11) * (1 - u) + (G(i + 1, j) - h11) * (1 - v);
    };
    this.tH = tH;
    /* Runde 428 (loading speed): the deck height of a bridge piece (elev) searched the decks again for every corner - about 160 000 times per
       tile, two thirds of them for a corner already asked (neighbouring pieces share their corners). Asked once per corner and kind of piece */
    const ELV = this.elev ? (() => { const f = this.elev, M = new Map(); return (x, z) => { const k = x + ',' + z + ',' + DRAPE_TAG; let v = M.get(k); if (v === undefined) { v = f(x, z); M.set(k, v); } return v; }; })() : null;
    const sH = (x, z) => { // smooth (bilinear) terrain for the shading normal
      const i = Math.floor(x / S), j = Math.floor(z / S), u = x / S - i, v = z / S - j;
      return (G(i, j) * (1 - u) + G(i + 1, j) * u) * (1 - v) + (G(i, j + 1) * (1 - u) + G(i + 1, j + 1) * u) * v; };
    const clip = (poly, a, b, c) => { // keep the part with a*x + b*z + c >= 0
      /* Runde 337 (loading speed): most pieces lie wholly on one side of a cut line - then the piece itself (or nothing) without new arrays */
      let pos = 0; for (let k = 0; k < poly.length; k++) if (a * poly[k][0] + b * poly[k][2] + c >= 0) pos++;
      if (pos === poly.length) return poly; if (pos === 0) return [];
      const out = [];
      for (let k = 0; k < poly.length; k++) {
        const p = poly[k], q = poly[(k + 1) % poly.length], dp = a * p[0] + b * p[2] + c, dq = a * q[0] + b * q[2] + c;
        if (dp >= 0) out.push(p);
        if ((dp >= 0) !== (dq >= 0)) { const t = dp / (dp - dq); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t]); }
      }
      return out;
    };
    const DL = this.noDip ? [] : (this.dips || []);
    /* Runde 337 (loading speed): troughs in a 32 m grid - a piece only looks at the troughs whose box reaches its cells (in the same order as before) */
    const DLG = new Map(), DLC = 32; DL.forEach((d, k) => { const e = d.F + d.R + d.hw; for (let gx = Math.floor((d.x - e) / DLC); gx <= Math.floor((d.x + e) / DLC); gx++) for (let gz = Math.floor((d.z - e) / DLC); gz <= Math.floor((d.z + e) / DLC); gz++) { const q = gx * 100003 + gz; let l = DLG.get(q); if (!l) DLG.set(q, l = []); l.push(k); } });
    const dlNear = (px0, pz0, px1, pz1) => { const out = []; for (let gx = Math.floor(px0 / DLC); gx <= Math.floor(px1 / DLC); gx++) for (let gz = Math.floor(pz0 / DLC); gz <= Math.floor(pz1 / DLC); gz++) { const l = DLG.get(gx * 100003 + gz); if (l) for (const k of l) if (!out.includes(k)) out.push(k); } return out.length > 1 ? out.sort((a, b) => a - b) : out; };
    const area2 = p => { let a = 0; for (let k = 0; k < p.length; k++) { const q = p[(k + 1) % p.length]; a += p[k][0] * q[2] - q[0] * p[k][2]; } return Math.abs(a); };
    const SHORE = this.shore, TB = this.tileBox;
    /* shared height raster: delta to this drape's terrain per 4 m node (W * (T - terrain)), cached */
    const DZ = (this.noDip && !this.useDZ) || this.noShade ? null : DZF, dzc = DZ ? new Float32Array(DZ.nx * DZ.nz).fill(NaN) : null;
    const dzN = o => { let v = dzc[o]; if (v !== v) { const w = DZ.W[o]; if (!w) v = 0; else { const i = o % DZ.nx, j = (o - i) / DZ.nx; v = w * (DZ.T[o] - tH((i + DZ.gx0) * DZC, (j + DZ.gz0) * DZC)); if (Math.abs(v) < .01) v = 0; } dzc[o] = v; } return v; };
    /* Runde 415 (Nutzer, Unterfuehrung Schillerstrasse: "die Wellen in der Strasse muessen weg, die Strasse muss eben sein"): the lift per
       4 m node let the fine laser shape between the nodes show through - on the edge of an embankment a street lay in 1 m waves. Where
       the street is fully levelled (weight 1 at the nodes) the ground lies on the levelled plane itself; from weight 0.5 to 1 it blends over */
    const dzD = (x, z) => DZ ? dzI(DZ, dzN, x, z) : 0, tHz = (x, z) => { const h = tH(x, z), b = h + dzD(x, z); if (!DZ) return b; const w = dzI(DZ, o => DZ.W[o], x, z); if (w <= .5) return b; const k = Math.min(1, (w - .5) * 2); return b + (dzI(DZ, o => DZ.WT[o], x, z) + (1 - w) * h - b) * k; }; this._tHz = tHz; // (raised decks measure against it, Runde 79)
    const dzTouch = (x0, z0, x1, z1) => { if (!DZ) return false; const i0 = Math.max(0, Math.floor(x0 / DZC) - DZ.gx0), i1 = Math.min(DZ.nx - 2, Math.floor(x1 / DZC) - DZ.gx0), j0 = Math.max(0, Math.floor(z0 / DZC) - DZ.gz0), j1 = Math.min(DZ.nz - 2, Math.floor(z1 / DZC) - DZ.gz0);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (DZ.mod[j * DZ.nx + i]) return true; return false; };
    /* adaptive: a piece stays whole while the height change over it is flat (within 1 cm) - on the straight level street and in the
       middle of a slope that is the rule; only where it bends (embankment edges, curves, junctions) it is cut into 16 / 8 / 4 m cells */
    let dzTol = .02; const dzFlat = poly => { const n = poly.length, D0 = poly.map(v => dzD(v[0], v[2]));
      let best = 0, ia = 1, ib = 2; for (let a = 1; a < n; a++) for (let b = a + 1; b < n; b++) { const ar = Math.abs((poly[a][0] - poly[0][0]) * (poly[b][2] - poly[0][2]) - (poly[b][0] - poly[0][0]) * (poly[a][2] - poly[0][2])); if (ar > best) { best = ar; ia = a; ib = b; } }
      if (best < 1e-6) return true;
      const x0 = poly[0][0], z0 = poly[0][2], ax = poly[ia][0] - x0, az = poly[ia][2] - z0, bx = poly[ib][0] - x0, bz = poly[ib][2] - z0, da = D0[ia] - D0[0], db = D0[ib] - D0[0], det = ax * bz - bx * az;
      const pl = (x, z) => { const u = ((x - x0) * bz - bx * (z - z0)) / det, v = (ax * (z - z0) - (x - x0) * az) / det; return D0[0] + da * u + db * v; };
      for (let k = 0; k < n; k++) if (Math.abs(D0[k] - pl(poly[k][0], poly[k][2])) > dzTol) return false;
      for (let k = 0; k < n; k++) { const p = poly[k], q = poly[(k + 1) % n], L = Math.hypot(q[0] - p[0], q[2] - p[2]), m = Math.floor(L / 1.5);
        for (let s = 1; s <= m; s++) { const x = p[0] + (q[0] - p[0]) * s / (m + 1), z = p[2] + (q[2] - p[2]) * s / (m + 1); if (Math.abs(dzD(x, z) - pl(x, z)) > dzTol) return false; } }
      let px0 = Infinity, px1 = -Infinity, pz0 = Infinity, pz1 = -Infinity; for (const v of poly) { px0 = Math.min(px0, v[0]); px1 = Math.max(px1, v[0]); pz0 = Math.min(pz0, v[2]); pz1 = Math.max(pz1, v[2]); }
      for (let x = Math.ceil(px0 / DZC) * DZC; x <= px1; x += DZC) for (let z = Math.ceil(pz0 / DZC) * DZC; z <= pz1; z += DZC) { let ins = true;
        for (let k = 0; k < n && ins; k++) { const p = poly[k], q = poly[(k + 1) % n]; if ((q[0] - p[0]) * (z - p[2]) - (q[2] - p[2]) * (x - p[0]) < -1e-6 * (det > 0 ? 1 : 1)) ins = false; }
        if (!ins) { ins = true; for (let k = 0; k < n && ins; k++) { const p = poly[k], q = poly[(k + 1) % n]; if ((q[0] - p[0]) * (z - p[2]) - (q[2] - p[2]) * (x - p[0]) > 1e-6) ins = false; } }
        if (ins && Math.abs(dzD(x, z) - pl(x, z)) > dzTol) return false; }
      return true; };
    const dzRefine = (poly, c, out) => { if (dzFlat(poly)) { out(poly); return; }
      let px0 = Infinity, px1 = -Infinity, pz0 = Infinity, pz1 = -Infinity; for (const v of poly) { px0 = Math.min(px0, v[0]); px1 = Math.max(px1, v[0]); pz0 = Math.min(pz0, v[2]); pz1 = Math.max(pz1, v[2]); }
      let pieces = [poly]; const cut = (a, b, cc) => { const o = []; for (const p of pieces) { const A = clip(p, a, b, cc), B = clip(p, -a, -b, -cc); if (A.length >= 3 && area2(A) > 1e-5) o.push(A); if (B.length >= 3 && area2(B) > 1e-5) o.push(B); } pieces = o; };
      for (let a = Math.floor(px0 / c) + 1; a * c < px1; a++) cut(1, 0, -a * c);
      for (let b = Math.floor(pz0 / c) + 1; b * c < pz1; b++) cut(0, 1, -b * c);
      for (let d = Math.floor((px0 + pz0) / c) + 1; d * c < px1 + pz1; d++) cut(1, 1, -d * c);
      for (const p of pieces) { if (c <= DZC) out(p); else if (pieces.length === 1) dzRefine(p, c / 2, out); else dzRefine(p, c / 2, out); } };
    let stC = null, stY = NaN, stS = NaN, stK = '', stI = 0; const SID = new Map(); /* last layer key and its number (Runde 337) */
    const cnum = (t, i, j, h) => Math.abs(i) < 16384 && Math.abs(j) < 16384 ? ((t * 32768 + i + 16384) * 32768 + j + 16384) * 2 + h : (t ? 'd' : 's') + i + ',' + j + ',' + h; /* a cell as one number (string far out) */
    const emit = (poly, col, k0 = 0, sh = 0, dzd = 0) => {
      if (poly.length < 3) return;
      /* Runde 186 (phone test, pond in Bethel: a lawn lay over the lake): the vector tile's buffer reaches beyond the tile, and an area
         (park, lawn, forest) there was only cut where this tile's own water field knows water - the neighbour's lake was not in it.
         Areas end at the tile edge; the neighbour draws its own (with its water). */
      if (TB && !sh && ((poly[0][1] <= .02 && poly[0][1] > -.05) || this.clipAll)) { let inside = true; for (const v of poly) if (v[0] < TB[0] || v[0] > TB[2] || v[2] < TB[1] || v[2] > TB[3]) { inside = false; break; }
        if (inside) { if (area2(poly) < 1e-4) return; } else { /* Runde 337: most pieces lie wholly inside - no cutting needed */ let p = clip(poly, 1, 0, -TB[0]); if (p.length >= 3) p = clip(p, -1, 0, TB[2]); if (p.length >= 3) p = clip(p, 0, 1, -TB[1]); if (p.length >= 3) p = clip(p, 0, -1, TB[3]);
        if (p.length < 3 || area2(p) < 1e-4) return; poly = p; } }
      if (SHORE && !sh && poly[0][1] <= .02 && poly[0][1] > -.05) { // area layers only (not the base meadow, not roads, paths, piers)
        let px0 = Infinity, px1 = -Infinity, pz0 = Infinity, pz1 = -Infinity; for (const v of poly) { px0 = Math.min(px0, v[0]); px1 = Math.max(px1, v[0]); pz0 = Math.min(pz0, v[2]); pz1 = Math.max(pz1, v[2]); }
        const segs = new Set(); for (let i = Math.floor(px0 / SHORE.K); i <= Math.floor(px1 / SHORE.K); i++) for (let j = Math.floor(pz0 / SHORE.K); j <= Math.floor(pz1 / SHORE.K); j++) { const l = SHORE.grid.get(i * 100003 + j); if (l) for (let q = 0; q < l.length; q += 4) segs.add(l[q] + ',' + l[q + 1] + ',' + l[q + 2] + ',' + l[q + 3]); }
        let pieces = [poly];
        for (const sg of segs) { const [ax, az, bx, bz] = sg.split(',').map(Number), ex = bx - ax, ez = bz - az, l = Math.hypot(ex, ez); if (l < .05) continue;
          if (Math.max(ax, bx) < px0 || Math.min(ax, bx) > px1 || Math.max(az, bz) < pz0 || Math.min(az, bz) > pz1) continue;
          const nx = -ez / l, nz = ex / l, c = -(nx * ax + nz * az), o = [];
          for (const p of pieces) { const A = clip(p, nx, nz, c), B = clip(p, -nx, -nz, -c); if (A.length >= 3 && area2(A) > 1e-4) o.push(A); if (B.length >= 3 && area2(B) > 1e-4) o.push(B); }
          pieces = o; if (pieces.length > 64) break; }
        for (const p of pieces) { let cx = 0, cz = 0; for (const v of p) { cx += v[0]; cz += v[2]; } if (SHORE.wet(cx / p.length, cz / p.length)) continue; emit(p, col, k0, 1); }
        return; }
      // cut the piece along the trough edges and the ramp breaks, so every piece lies wholly inside or outside and sinks linearly
      // (k0: troughs already handled for this piece - a piece lying on a cut line must not be cut again and again)
      if (k0 < DL.length) {
        let px0 = Infinity, px1 = -Infinity, pz0 = Infinity, pz1 = -Infinity; for (const v of poly) { px0 = Math.min(px0, v[0]); px1 = Math.max(px1, v[0]); pz0 = Math.min(pz0, v[2]); pz1 = Math.max(pz1, v[2]); }
        for (const k of dlNear(px0, pz0, px1, pz1)) { if (k < k0) continue; const d = DL[k], e = d.F + d.R + d.hw; if (px1 < d.x - e || px0 > d.x + e || pz1 < d.z - e || pz0 > d.z + e) continue;
          const nx = -d.uz, nz = d.ux, cT = -(nx * d.x + nz * d.z), cS = -(d.ux * d.x + d.uz * d.z);
          let pieces = [poly];
          const cut = (a, b, c) => { const o = []; for (const p of pieces) { const A = clip(p, a, b, c), B = clip(p, -a, -b, -c); if (A.length >= 3 && area2(A) > 1e-4) o.push(A); if (B.length >= 3 && area2(B) > 1e-4) o.push(B); } pieces = o; };
          cut(nx, nz, cT - d.hw); cut(nx, nz, cT + d.hw);
          for (const s of [-d.F - d.R, -d.F, d.F, d.F + d.R]) cut(d.ux, d.uz, cS - s);
          for (const p of pieces) emit(p, col, k + 1, sh); return;
        }
      }
      if (DZ && !dzd) { /* (the bed under the water too: where a street is cut deeper than 1.55 m into the slope it stuck out above it - phone test Rheinstrasse) piece over moved raster cells: cut along the 4 m cells and their diagonals, so it stays flat in every piece */
        let px0 = Infinity, px1 = -Infinity, pz0 = Infinity, pz1 = -Infinity; for (const v of poly) { px0 = Math.min(px0, v[0]); px1 = Math.max(px1, v[0]); pz0 = Math.min(pz0, v[2]); pz1 = Math.max(pz1, v[2]); }
        if (dzTouch(px0, pz0, px1, pz1)) { dzTol = poly[0][1] < -1 ? .3 : poly[0][1] < -.05 ? .05 : .02; /* the base meadow lies 11 cm below the next layer */ dzRefine(poly, 16, p => emit(p, col, k0, sh, 1)); return; } }
      let sink = 0; // land areas lying on open water sink with the lowered water (tidal flats, beaches, reed in the river)
      if (this.sinkAt && poly[0][1] <= .02 && poly[0][1] > -.05) { let cx = 0, cz = 0; for (const v of poly) { cx += v[0]; cz += v[2]; } { const sk = this.sinkAt(cx / poly.length, cz / poly.length); if (sk) sink = typeof sk === 'number' ? sk : this.sinkAt.depth; } }
      let cxp = 0, czp = 0; for (const v of poly) { cxp += v[0]; czp += v[2]; } cxp /= poly.length; czp /= poly.length;
      const inDip = DL.length ? dlNear(cxp, czp, cxp, czp).map(k => DL[k]).filter(d => Math.abs(dipT(d, cxp, czp)) < d.hw && Math.abs(dipS(d, cxp, czp)) < d.F + d.R) : DL;
      const dipV = (x, z) => { let m = 0; for (const d of inDip) { const v = dipProfile(d, dipS(d, x, z)); if (v > m) m = v; } return m; };
      if (MG && !inDip.length) { const y0 = poly[0][1]; let same = true; for (const v of poly) if (Math.abs(v[1] - y0) > 1e-6) { same = false; break; }
        if (same) { /* pieces of one layer and colour in one flat cell are collected and joined at the end (see mergeLoops) */ let cell = null, par = null;
          if (dzd) { const a = Math.floor(cxp / DZC), b = Math.floor(czp / DZC), h2 = cxp / DZC - a + czp / DZC - b <= 1 ? 0 : 1; let ok = true;
            for (const v of poly) { const u = v[0] / DZC - a, w = v[2] / DZC - b; if (u < -1e-6 || w < -1e-6 || u > 1 + 1e-6 || w > 1 + 1e-6 || (h2 ? u + w < 1 - 1e-6 : u + w > 1 + 1e-6)) { ok = false; break; } }
            if (ok) { cell = cnum(1, a, b, h2); const i = Math.floor(cxp / S), j = Math.floor(czp / S); par = cnum(0, i, j, cxp / S - i + czp / S - j <= 1 ? 0 : 1); } }
          else { const i = Math.floor(cxp / S), j = Math.floor(czp / S); cell = cnum(0, i, j, cxp / S - i + czp / S - j <= 1 ? 0 : 1); }
          if (cell !== null) {
            if (col !== stC || y0 !== stY || sink !== stS) { stC = col; stY = y0; stS = sink; stK = '|' + y0.toFixed(4) + '|' + sink.toFixed(3) + '|' + col[0].toFixed(4) + ',' + col[1].toFixed(4) + ',' + col[2].toFixed(4); stI = SID.get(stK); if (stI === undefined) SID.set(stK, stI = SID.size); } /* Runde 337: the layer part of the key once per source triangle, not per piece */
            const key = typeof cell === 'number' && stI < 2097152 ? cell * 2097152 + stI : cell + stK; /* Runde 337: a number key (cell, layer) - same groups, same order, faster */
            let g = MG.get(key); if (!g) MG.set(key, g = { polys: [], y: y0, sink, col, cell, par, isD: !!dzd }); g.polys.push(poly.map(v => [v[0], v[2]])); return; } } }
      const EL = ELV, L = poly.map(v => [v[0], (EL ? EL(v[0], v[2]) : 0) + v[1] + tHz(v[0], v[2]) - sink - (inDip.length ? dipV(v[0], v[2]) : 0), v[2]]);
      // normal over all corners (Newell): clipped pieces often start with three corners on one line (phone test: holes in the ground)
      let nx = 0, ny = 0, nz = 0;
      for (let k = 0; k < L.length; k++) { const p = L[k], q = L[(k + 1) % L.length]; nx += (p[1] - q[1]) * (p[2] + q[2]); ny += (p[2] - q[2]) * (p[0] + q[0]); nz += (p[0] - q[0]) * (p[1] + q[1]); }
      const l = Math.hypot(nx, ny, nz); if (l < 1e-9) return;
      nx /= l; ny /= l; nz /= l; if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
      // hillshade in 6 % steps (like the sprite shading); slopes towards the light at most 15 % brighter, away at most 30 % darker
      // hill shading per corner from a smooth terrain normal (phone test: per-triangle steps showed the terrain grid as light and dark
      // triangles across roads and meadows); shared corners get the same value, so the shading runs on without edges
      const shade = v => { if (this.noShade) return [1, 0, 1, 0]; return shadeM(v[0], v[2]); };
      const shade0 = v => { if (this.noShade) return [1, 0, 1, 0];
        const d = S * .5, gx = sH(v[0] + d, v[2]) - sH(v[0] - d, v[2]), gz = sH(v[0], v[2] + d) - sH(v[0], v[2] - d), l2 = Math.hypot(gx, 2 * d, gz);
        const mx = -gx / l2, my = 2 * d / l2, mz = -gz / l2, lit = mx * SUN_L[0] + my * SUN_L[1] + mz * SUN_L[2] - SUN_L[1];
        return [Math.max(0.7, Math.min(1.15, 1 + lit * 2.6)), mx, my, mz]; };
      const SH = L.map(shade);
      for (let k = 1; k + 1 < L.length; k++) {
        np.push(...L[0], ...L[k], ...L[k + 1]); gf.push(1);
        if (poly[0][1] > -.05) { const ux = L[k][0] - L[0][0], uy = L[k][1] - L[0][1], uz = L[k][2] - L[0][2], vx = L[k + 1][0] - L[0][0], vy = L[k + 1][1] - L[0][1], vz = L[k + 1][2] - L[0][2];
          if (Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) < 1) dt.push(gf.length - 1); } /* detail: small piece of an upper layer (never the base meadow: no holes when far blocks leave it out) */
        for (const m of [0, k, k + 1]) { const q = SH[m]; if (this.noShade) nn.push(nx, ny, nz); else nn.push(q[1], q[2], q[3]); { const s = col[2] > .005 && col[2] < .016 ? 1 : q[0]; nc.push(col[0] * s, col[1] * s, col[2] * s); } } /* Runde 220: field code colours stay exact */
      }
    };
    /* Runde 42: join the flat pieces of one layer and colour per flat cell (the cuts along the terrain grid, the shore and the height
       raster leave many slivers: half of all ground triangles were smaller than 0.5 m^2). Inner edges cancel, the outline is traced,
       points on straight lines dropped, then triangulated again. Heights stay exact: inside one cell the ground is one plane. */
    const MG = MERGE && !this.noShade && !this.elev ? new Map() : null;
    /* hill shade per corner (Runde 224 remembered it per position; Runde 337: computing it is cheaper than the lookup) */
    const shadeM = (x, z) => { const d = S * .5, gx = sH(x + d, z) - sH(x - d, z), gz = sH(x, z + d) - sH(x, z - d), l2 = Math.hypot(gx, 2 * d, gz);
      const mx = -gx / l2, my = 2 * d / l2, mz = -gz / l2, lit = mx * SUN_L[0] + my * SUN_L[1] + mz * SUN_L[2] - SUN_L[1];
      return [Math.max(0.7, Math.min(1.15, 1 + lit * 2.6)), mx, my, mz]; };
    /* Runde 224 (loading speed, ~3x faster here): number keys instead of strings - each corner (to 1 mm) gets a small index, an edge is
       index * 2^24 + index; insertion order and results exactly as before (checked against the old version on 4 tiles) */
    const mergeLoops = polys => { const E = new Map(), PI = new Map(), PTS = [];
      const K = q => { const k = (Math.round(q[0] * 1000) + 4194304) * 8388608 + (Math.round(q[1] * 1000) + 4194304); let i = PI.get(k); if (i === undefined) { i = PTS.length; PI.set(k, i); PTS.push(q); } return i; };
      for (let p of polys) { let A = 0; for (let k = 0; k < p.length; k++) { const q = p[(k + 1) % p.length]; A += p[k][0] * q[1] - q[0] * p[k][1]; } if (A < 0) p = p.slice().reverse();
        for (let k = 0; k < p.length; k++) { const a = K(p[k]), b = K(p[(k + 1) % p.length]); if (a === b) continue; PTS[a] = p[k]; PTS[b] = p[(k + 1) % p.length];
          const r = b * 16777216 + a, f = a * 16777216 + b; if (E.has(r)) E.delete(r); else if (E.has(f)) return null; else E.set(f, [a, b]); } }
      const out = new Map(); for (const [a, b] of E.values()) { if (out.has(a)) return null; out.set(a, b); }
      const loops = []; let guard = 0;
      while (out.size) { const st = out.keys().next().value; const lp = []; let cur = st;
        do { lp.push(PTS[cur]); const nx = out.get(cur); out.delete(cur); if (nx === undefined || ++guard > 100000) return null; cur = nx; } while (cur !== st);
        let A = 0; for (let k = 0; k < lp.length; k++) { const q = lp[(k + 1) % lp.length]; A += lp[k][0] * q[1] - q[0] * lp[k][1]; } if (A <= 0) return null; // a hole: keep the pieces
        for (let k = 0; k < lp.length && lp.length > 3;) { const p = lp[(k + lp.length - 1) % lp.length], q = lp[k], r = lp[(k + 1) % lp.length], cr = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]), dt2 = (q[0] - p[0]) * (r[0] - q[0]) + (q[1] - p[1]) * (r[1] - q[1]);
          if (Math.abs(cr) < 2e-5 && dt2 > 0) lp.splice(k, 1); else k++; }
        loops.push(lp); }
      return loops; };
    const putTri = (a, b, c, g) => { // one triangle of a joined group: exact height, smooth hill shade, facing up
      let A = [a[0], g.y + tHz(a[0], a[1]) - g.sink, a[1]], B = [b[0], g.y + tHz(b[0], b[1]) - g.sink, b[1]], Cc = [c[0], g.y + tHz(c[0], c[1]) - g.sink, c[1]]; /* Runde 337: computed directly - the cache lookup cost more than the sum */
      if ((B[2] - A[2]) * (Cc[0] - A[0]) - (B[0] - A[0]) * (Cc[2] - A[2]) < 0) { const t = B; B = Cc; Cc = t; }
      const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2], vx = Cc[0] - A[0], vy = Cc[1] - A[1], vz = Cc[2] - A[2], cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx, cl = Math.hypot(cx, cy, cz); if (cl < 1e-9) return;
      np.push(A[0], A[1], A[2], B[0], B[1], B[2], Cc[0], Cc[1], Cc[2]); gf.push(1); if (g.y > -.05 && cl < 1) dt.push(gf.length - 1);
      for (const v of [A, B, Cc]) { const sv = shadeM(v[0], v[2]), mx = sv[1], my = sv[2], mz = sv[3], q = sv[0];
        nn.push(mx, my, mz); { const s = g.col[2] > .005 && g.col[2] < .016 ? 1 : q; nc.push(g.col[0] * s, g.col[1] * s, g.col[2] * s); } } };
    for (let i = 0; i < P.length; i += 9) { DRAPE_TAG = this.tg ? this.tg[i / 9] || 0 : 0;
      const a = [P[i], P[i + 1], P[i + 2]], b = [P[i + 3], P[i + 4], P[i + 5]], c = [P[i + 6], P[i + 7], P[i + 8]], col = [C[i], C[i + 1], C[i + 2]];
      if (N[i + 1] > 0.9 && a[1] < 0.25 && b[1] < 0.25 && c[1] < 0.25) { // ground layer: cut along the terrain grid
        const ci0 = Math.floor(Math.min(a[0], b[0], c[0]) / S), ci1 = Math.floor(Math.max(a[0], b[0], c[0]) / S);
        const cj0 = Math.floor(Math.min(a[2], b[2], c[2]) / S), cj1 = Math.floor(Math.max(a[2], b[2], c[2]) / S);
        /* Runde 428 (loading speed): a long thin triangle (earcut of a big area, a bridge deck) has a box of hundreds of cells but touches
           only a band of them. Per row of cells the triangle's x range in that row: cells outside it are skipped (they gave nothing - an
           empty or zero-area cut). Same cells, same order, same pieces as before */
        let RX = null; if (ci1 - ci0 > 1 && cj1 - cj0 > 1) { RX = new Float64Array((cj1 - cj0 + 1) * 2);
          for (let cj = cj0; cj <= cj1; cj++) { const r = clip(clip([a, b, c], 0, 1, -cj * S), 0, -1, cj * S + S), o = (cj - cj0) * 2; if (r.length < 3) { RX[o] = Infinity; RX[o + 1] = -Infinity; continue; }
            let lo = Infinity, hi = -Infinity; for (const v of r) { if (v[0] < lo) lo = v[0]; if (v[0] > hi) hi = v[0]; } RX[o] = Math.floor(lo / S - 1e-6); RX[o + 1] = Math.floor(hi / S + 1e-6); } }
        for (let ci = ci0; ci <= ci1; ci++) for (let cj = cj0; cj <= cj1; cj++) {
          if (RX && (ci < RX[(cj - cj0) * 2] || ci > RX[(cj - cj0) * 2 + 1])) continue;
          if (PART && ((ci % PART.n) + PART.n) % PART.n !== PART.k) continue; const gx = ci * S, gz = cj * S;
          let cell = clip(clip(clip(clip([a, b, c], 1, 0, -gx), -1, 0, gx + S), 0, 1, -gz), 0, -1, gz + S); if (cell.length < 3) continue;
          emit(clip(cell, -1, -1, gx + gz + S), col); // lower-left half of the cell
          emit(clip(cell, 1, 1, -(gx + gz + S)), col); // upper-right half
        }
      } else if (!PART || PART.k === 0) { // objects (poles, crowns, boxes): each vertex lifted by the terrain at its own x/z (corners shared by faces stay together)
        if (this.clipAll && TB) { const cx = (a[0] + b[0] + c[0]) / 3, cz = (a[2] + b[2] + c[2]) / 3; if (cx < TB[0] || cx > TB[2] || cz < TB[1] || cz > TB[3]) continue; } /* Runde 426: bridge objects of the tile's own square only */
        for (const v of [a, b, c]) np.push(v[0], v[1] + tHz(v[0], v[2]) - (DL.length ? dipAtList(DL, v[0], v[2]) : 0) + (ELV ? ELV(v[0], v[2]) : 0), v[2]); gf.push(0);
        { const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
          if (thinTri(a, b, c)) th.push(gf.length - 1); else if (Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) < 1) dt.push(gf.length - 1); } /* small object faces; Runde 286: thin ones (rails, wires, posts, laths) apart */
        for (let k = 0; k < 3; k++) { nn.push(N[i + k * 3], N[i + k * 3 + 1], N[i + k * 3 + 2]); nc.push(col[0], col[1], col[2]); }
      }
    }
    if (MG) { /* Runde 42, hidden layers: a layer that covers its whole cell (one outline = exactly the cell triangle) hides every lower
         layer in that cell - meadow under a residential area, area under the road. Exact test, so no holes can open. */
      const cover = new Map();
      for (const g of MG.values()) { g.loops = g.polys.length > 1 ? mergeLoops(g.polys) : g.polys.length === 1 ? [g.polys[0]] : null; if (g.sink) continue;
        const L = g.loops; if (!L || L.length !== 1 || L[0].length !== 3) continue; const c = g.isD ? DZC : S, t = L[0];
        if (Math.abs(Math.abs((t[1][0] - t[0][0]) * (t[2][1] - t[0][1]) - (t[1][1] - t[0][1]) * (t[2][0] - t[0][0])) / 2 - c * c / 2) > 1e-3) continue;
        if (!(cover.get(g.cell) >= g.y)) cover.set(g.cell, g.y); }
      for (const [k, g] of MG) if (!g.sink && (cover.get(g.cell) > g.y + 1e-6 || (g.par !== null && cover.get(g.par) > g.y + 1e-6))) MG.delete(k);
      for (const g of MG.values()) { const loops = g.polys.length > 1 ? g.loops : null;
        if (!loops) { for (const p of g.polys) for (let k = 1; k + 1 < p.length; k++) putTri(p[0], p[k], p[k + 1], g); continue; }
        const tris = [], ar = (a, b, c) => Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2; let A0 = 0, A1 = 0;
        for (const p of g.polys) for (let k = 1; k + 1 < p.length; k++) A0 += ar(p[0], p[k], p[k + 1]);
        for (const lp of loops) { const fl = []; for (const q of lp) fl.push(q[0], q[1]); const ix = lp.length === 3 ? [0, 1, 2] : earcut(fl, null, 2);
          for (let k = 0; k < ix.length; k += 3) { const t = [lp[ix[k]], lp[ix[k + 1]], lp[ix[k + 2]]]; tris.push(t); A1 += ar(t[0], t[1], t[2]); } }
        if (Math.abs(A1 - A0) > 1e-3 + A0 * 1e-4) { for (const p of g.polys) for (let k = 1; k + 1 < p.length; k++) putTri(p[0], p[k], p[k + 1], g); continue; } // triangulation lost area: keep the pieces
        for (const t of tris) putTri(t[0], t[1], t[2], g); } }
    // retaining walls along both edges of every trough (only the stretches whose middle lies on this tile)
    if (this.walls && !(PART && PART.k)) for (const d of DL) { const WALL = [.47, .42, .36], e = d.F + d.R;
      for (const sd of [-1, 1]) for (let s = -e; s < e - .01; s += 4) { const s2 = Math.min(e, s + 4), ox = -d.uz * d.hw * sd, oz = d.ux * d.hw * sd;
        const ax = d.x + d.ux * s + ox, az = d.z + d.uz * s + oz, bx = d.x + d.ux * s2 + ox, bz = d.z + d.uz * s2 + oz, mx = (ax + bx) / 2, mz = (az + bz) / 2;
        if (mx < x0 || mx > x1 || mz < z0 || mz > z1) continue;
        const ta = tHz(ax, az), tb = tHz(bx, bz), da = dipProfile(d, s), db = dipProfile(d, s2); if (da < .05 && db < .05) continue;
        { const ox2 = -d.uz * .6 * sd, oz2 = d.ux * .6 * sd, mxo = (ax + bx) / 2 + ox2, mzo = (az + bz) / 2 + oz2; let other = 0; for (const e2 of DL) if (e2 !== d) other = Math.max(other, dipAtList([e2], mxo, mzo)); if (other > Math.min(da, db) - .3) continue; } // beside it another trough as deep: one wide cutting (parallel tracks), no wall in between
        const q = [[ax, ta - da, az], [bx, tb - db, bz], [bx, tb + .25, bz], [ax, ta + .25, az]], hx = -ox, hz = -oz; // faces into the trough
        for (const [i0, i1, i2] of (sd > 0 ? [[0, 2, 1], [0, 3, 2]] : [[0, 1, 2], [0, 2, 3]])) { /* winding so the face looks into the trough on both sides (one side was culled: sky showed through) */ const P1 = q[i0], P2 = q[i1], P3 = q[i2]; np.push(...P1, ...P2, ...P3); gf.push(0); const l = Math.hypot(hx, hz) || 1; for (let k = 0; k < 3; k++) { nn.push(hx / l, 0, hz / l); nc.push(WALL[0], WALL[1], WALL[2]); } } } }
    /* Runde 415 (Nutzer, Schildescher Straße: "die Wände an der Seite der Unterführung müssen gerade sein, von oben nach unten - nicht so
       schräg und gewellt", "die Zacken an der Seite müssen weg"): the ground is a height field on a 4 m raster - beside an open underpass it
       rises from the street to the embankment in slanted, jagged cells. A vertical wall stands along both edges of the street (street level up
       to the highest ground within 6 m behind it), with a flat top that covers the slope behind it. Not between two open lines side by side
       (street and its footway: one opening) */
    if (this.walls && !(PART && PART.k) && this.uw && this.uw.length) { const sH = (x, z) => { try { return tHz(x, z); } catch (e) { return NaN; } }, rH = (x, z) => { try { return tH(x, z); } catch (e) { return NaN; } }; /* outside this ground's grid: no sample (no wall there) */ const UW = this.uw, WALL = [.47, .42, .36], TOP = [.50, .55, .38];
      const dSeg = (px, pz, l) => { let m = Infinity; for (let i = 0; i + 3 < l.length; i += 2) { const fx = l[i + 2] - l[i], fz = l[i + 3] - l[i + 1], L2 = fx * fx + fz * fz, t = L2 ? Math.max(0, Math.min(1, ((px - l[i]) * fx + (pz - l[i + 1]) * fz) / L2)) : 0; m = Math.min(m, Math.hypot(px - l[i] - fx * t, pz - l[i + 1] - fz * t)); } return m; };
      const quad = (A, B, C, D, nx, ny, nz, col) => { for (const [P1, P2, P3] of [[A, B, C], [A, C, D]]) { const ux = P2[0] - P1[0], uy = P2[1] - P1[1], uz = P2[2] - P1[2], vx = P3[0] - P1[0], vy = P3[1] - P1[1], vz = P3[2] - P1[2]; /* wound to face (nx, ny, nz) */
          const fl = (uy * vz - uz * vy) * nx + (uz * vx - ux * vz) * ny + (ux * vy - uy * vx) * nz < 0; const T = fl ? [P1, P3, P2] : [P1, P2, P3]; for (const v of T) np.push(v[0], v[1], v[2]); gf.push(0); for (let k = 0; k < 3; k++) { nn.push(nx, ny, nz); nc.push(col[0], col[1], col[2]); } } };
      let cx0 = Infinity, cx1 = -Infinity, cz0 = Infinity, cz1 = -Infinity; for (const [l] of UW) for (let i = 0; i < l.length; i += 2) { cx0 = Math.min(cx0, l[i] - 24); cx1 = Math.max(cx1, l[i] + 24); cz0 = Math.min(cz0, l[i + 1] - 24); cz1 = Math.max(cz1, l[i + 1] + 24); }
      const CG = new Map(); for (let i = 0; i < np.length; i += 3) { const x = np[i], z = np[i + 2]; if (x < cx0 || x > cx1 || z < cz0 || z > cz1) continue; const k = Math.floor(x / 2) * 100003 + Math.floor(z / 2); if (!CG.has(k)) CG.set(k, i); }
      const colAt = (x, z) => { const gx = Math.floor(x / 2), gz = Math.floor(z / 2); for (let r = 0; r <= 2; r++) for (let u = -r; u <= r; u++) for (let v = -r; v <= r; v++) { const i = CG.get((gx + u) * 100003 + gz + v); if (i !== undefined) return [nc[i], nc[i + 1], nc[i + 2]]; } return TOP; }; /* the top takes the colour of the ground it meets (ballast, grass) */
      /* Runde 481 (Ladezeit: 0.39 s of a Köln tile here): each wall sample asked every opening line, segment by segment, whether it is the
         other line of the same opening. Now only lines whose box (grown by their reach) holds the point - the same answer */
      const UWB = UW.map(([l2, hw2]) => { let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; for (let i = 0; i < l2.length; i += 2) { a = Math.min(a, l2[i]); b = Math.max(b, l2[i]); c = Math.min(c, l2[i + 1]); d = Math.max(d, l2[i + 1]); } const r = hw2 + 1.5; return [a - r, b + r, c - r, d + r]; });
      for (const [l, hw] of UW) { const W = hw + .6, S2 = 2; const pts = []; let acc = 0;
        for (let i = 0; i + 3 < l.length; i += 2) { const sl = Math.hypot(l[i + 2] - l[i], l[i + 3] - l[i + 1]); if (sl < .01) continue; const ux = (l[i + 2] - l[i]) / sl, uz = (l[i + 3] - l[i + 1]) / sl; for (let q = 0; q < sl; q += S2) pts.push([l[i] + ux * q, l[i + 1] + uz * q, ux, uz]); if (i + 4 >= l.length) pts.push([l[i + 2], l[i + 3], ux, uz]); acc += sl; }
        if (pts.length < 2) continue;
        for (const sd of [-1, 1]) { const S = pts.map(([x, z, ux, uz]) => { const nx = -uz * sd, nz = ux * sd, fx = x + nx * W, fz = z + nz * W;
            { const px = fx + nx * .8, pz = fz + nz * .8; for (let u = 0; u < UW.length; u++) { const [l2, hw2] = UW[u], B = UWB[u]; if (l2 !== l && px >= B[0] && px <= B[1] && pz >= B[2] && pz <= B[3] && dSeg(px, pz, l2) < hw2 + 1.5) return null; } } /* the other line of the same opening */
            const foot = sH(x + nx * hw * .7, z + nz * hw * .7); let top = -Infinity; for (const o of [1, 2, 3, 4]) { const r = rH(fx + nx * o, fz + nz * o); top = Math.max(top, r === r ? r : -Infinity); } /* the ground before levelling: the embankment */
            let ca = 4; for (let o = 2; o <= 12; o++) { const r = rH(fx + nx * o, fz + nz * o), v = sH(fx + nx * o, fz + nz * o); ca = o; if (!(v === v) || Math.abs(v - r) < .05) break; } /* the top reaches back to where the levelling ends */
            const SA = this.streetAcross; let lim = Infinity; if (SA) { if (SA(fx, fz)) return null; for (let o = .5; o <= 12 + DZC; o += .5) { const qx = fx + nx * o, qz = fz + nz * o; if ((TB && (qx < TB[0] || qx > TB[2] || qz < TB[1] || qz > TB[3])) || SA(qx, qz)) { lim = Math.max(.5, o - .5); break; } } } /* Runde 442 */
            return [fx, fz, nx, nz, foot, top, 0, sH(fx + nx * Math.min(ca, lim), fz + nz * Math.min(ca, lim)), Math.min(ca, lim), lim]; });
          for (let k = 0; k < S.length; k++) if (S[k]) S[k][6] = Math.max(...S.slice(Math.max(0, k - 4), k + 5).filter(Boolean).map(v => v[5])); /* the top over nine samples (16 m): straight, not wavy, and up to the bridge (the laser ground dips under its edge) */
          for (let k = 0; k < S.length; k++) { if (!S[k]) continue; let e = k; while (e + 1 < S.length && S[e + 1]) e++; const cm = Math.max(...S.slice(k, e + 1).map(v => v[8])) + DZC; /* one raster cell further: the cells where the levelling ends rise in steps (jagged from above) - the top lies over them */
            for (let q = k; q <= e; q++) { const v = S[q], c = Math.min(cm, v[9]), r = sH(v[0] + v[2] * c, v[1] + v[3] * c); v[8] = c; if (r === r) v[7] = r; } k = e; } /* the top's outer edge parallel to the wall: one depth per run */
          for (let k = 0; k + 1 < S.length; k++) { const a = S[k], b = S[k + 1]; if (!a || !b || [a[4], a[6], a[7], b[4], b[6], b[7]].some(v => v !== v)) continue; const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2; if (mx < x0 || mx > x1 || mz < z0 || mz > z1) continue;
            const ha = a[6] - a[4], hb = b[6] - b[4]; if (ha < .3 && hb < .3) continue; const ta = Math.max(a[6], a[4] + .05), tb = Math.max(b[6], b[4] + .05), nx = -(a[2] + b[2]) / 2, nz = -(a[3] + b[3]) / 2; /* faces into the street */
            quad([a[0], a[4] - .3, a[1]], [b[0], b[4] - .3, b[1]], [b[0], tb + .12, b[1]], [a[0], ta + .12, a[1]], nx, 0, nz, WALL);
            const A2 = [a[0] + a[2] * a[8], a[7] + .02, a[1] + a[3] * a[8]], B2 = [b[0] + b[2] * b[8], b[7] + .02, b[1] + b[3] * b[8]]; /* the top behind it back to where the levelled strip ends (tracks on the embankment beyond stay visible) */
            quad([a[0], ta + .12, a[1]], [b[0], tb + .12, b[1]], B2, A2, 0, 1, 0, colAt((A2[0] + B2[0]) / 2 + (a[2] + b[2]) * .75, (A2[2] + B2[2]) / 2 + (a[3] + b[3]) * .75)); } } } }
    this.p = np; this.n = nn; this.c = nc; this.gf = gf; this.dt = dt; this.th = th;
  }
}

/* ------------------------------------------------------------ MVT decoding */
function Pbf(buf) { this.b = new Uint8Array(buf); this.p = 0; }
Pbf.prototype.v = function () { let r = 0, m = 1, b; do { b = this.b[this.p++]; r += (b & 127) * m; m *= 128; } while (b >= 128); return r; };
Pbf.prototype.skip = function (w) { if (w === 0) this.v(); else if (w === 1) this.p += 8; else if (w === 2) { const l = this.v(); this.p += l; } else if (w === 5) this.p += 4; };
const td = new TextDecoder();
function decodeMVT(buf) {
  const pb = new Pbf(buf), layers = {};
  while (pb.p < pb.b.length) {
    const tag = pb.v(), f = tag >> 3, w = tag & 7;
    if (f === 3 && w === 2) { const len = pb.v(), end = pb.p + len; const L = readLayer(pb, end); layers[L.name] = L; pb.p = end; }
    else pb.skip(w);
  }
  return layers;
}
function readLayer(pb, end) {
  const L = { name: '', keys: [], vals: [], feats: [], extent: 4096 };
  while (pb.p < end) {
    const tag = pb.v(), f = tag >> 3, w = tag & 7;
    if (f === 1) { const l = pb.v(); L.name = td.decode(pb.b.subarray(pb.p, pb.p + l)); pb.p += l; }
    else if (f === 2) { const l = pb.v(); L.feats.push([pb.p, pb.p + l]); pb.p += l; }
    else if (f === 3) { const l = pb.v(); L.keys.push(td.decode(pb.b.subarray(pb.p, pb.p + l))); pb.p += l; }
    else if (f === 4) { const l = pb.v(), e = pb.p + l; let val = null;
      while (pb.p < e) { const t2 = pb.v(), f2 = t2 >> 3, w2 = t2 & 7;
        if (f2 === 1) { const l2 = pb.v(); val = td.decode(pb.b.subarray(pb.p, pb.p + l2)); pb.p += l2; }
        else if (f2 === 2) { val = new DataView(pb.b.buffer, pb.b.byteOffset + pb.p, 4).getFloat32(0, true); pb.p += 4; }
        else if (f2 === 3) { val = new DataView(pb.b.buffer, pb.b.byteOffset + pb.p, 8).getFloat64(0, true); pb.p += 8; }
        else if (f2 === 4 || f2 === 5) val = pb.v();
        else if (f2 === 6) { const n = pb.v(); val = (n % 2) ? -(n + 1) / 2 : n / 2; }
        else if (f2 === 7) val = !!pb.v();
        else pb.skip(w2); }
      L.vals.push(val); }
    else if (f === 5) L.extent = pb.v();
    else pb.skip(w);
  }
  L.pb = pb;
  return L;
}
function readFeature(L, rng) {
  const pb = L.pb; pb.p = rng[0]; const ft = { props: {}, type: 0, geom: null };
  while (pb.p < rng[1]) {
    const tag = pb.v(), f = tag >> 3, w = tag & 7;
    if (f === 2) { const l = pb.v(), e = pb.p + l; while (pb.p < e) { const k = pb.v(), v = pb.v(); ft.props[L.keys[k]] = L.vals[v]; } }
    else if (f === 3) ft.type = pb.v();
    else if (f === 4) { const l = pb.v(), e = pb.p + l, g = []; while (pb.p < e) g.push(pb.v()); ft.geom = g; }
    else pb.skip(w);
  }
  return ft;
}
/* geometry -> rings/lines of local coords; returns array of Float64Array [x,z,...] */
function geomLines(ft, toL) {
  if (ft._clip) return ft._clip; // Runde 165: medieval streets cut to the pieces that serve a settlement
  const g = ft.geom, out = []; let x = 0, y = 0, cur = null, i = 0;
  while (i < g.length) {
    const ci = g[i++], cmd = ci & 7, cnt = ci >> 3;
    if (cmd === 1 || cmd === 2) {
      for (let k = 0; k < cnt; k++) {
        const dx = g[i++], dy = g[i++]; x += (dx >> 1) ^ (-(dx & 1)); y += (dy >> 1) ^ (-(dy & 1));
        if (cmd === 1) { if (cur && cur.length >= 4) out.push(cur); cur = []; }
        const p = toL(x, y); cur.push(p[0], p[1]);
      }
    } else if (cmd === 7) { /* close: ring implied */ }
  }
  if (cur && cur.length >= 4) out.push(cur);
  return out;
}
function pointsOf(ft, toL) { // MVT point geometry
  const g = ft.geom, out = []; let x = 0, y = 0, i = 0;
  while (i < g.length) { const ci = g[i++], cmd = ci & 7, cnt = ci >> 3;
    if (cmd === 1) for (let k = 0; k < cnt; k++) { const dx = g[i++], dy = g[i++]; x += (dx >> 1) ^ (-(dx & 1)); y += (dy >> 1) ^ (-(dy & 1)); out.push(toL(x, y)); } else break; }
  return out;
}
function polygons(rings) { // classify by winding (local coords: z is south-positive like tile y)
  const polys = []; let curP = null;
  for (const r of rings) {
    if (r.length < 6) continue;
    const a = ringArea(r);
    if (a > 0) { curP = [r]; polys.push(curP); } else if (curP) curP.push(r);
  }
  return polys;
}

/* ------------------------------------------------------------ LoD2 index */
let l2root = null;
async function lod2Root() {
  if (l2root) return l2root;
  let j = await cget('l2root', 30 * 864e5);
  if (!j) { j = await (await fetchOk(L2BASE + 'lod2_3857_null.json')).json(); j = j.root.children.map(c => c.box); cput('l2root', j); }
  l2root = j; return j;
}
const l2cols = new Map();
function lod2Col(uri) {
  if (!l2cols.has(uri)) l2cols.set(uri, (async () => {
    let v = await cget('l2c:' + uri, 30 * 864e5);
    if (!v) {
      const j = await (await fetchOk(L2BASE + uri)).json(); const rt = j.root, T = rt.transform, G = rt.global_transform || [0, 0, 0];
      v = { ox: T[0] + G[0], oy: T[1] + G[1], oz: (T[2] || 0) + (G[2] || 0), dir: uri.slice(0, uri.lastIndexOf('/') + 1), tiles: rt.children.map(c => c.b) };
      cput('l2c:' + uri, v);
    }
    return v;
  })().catch(e => { l2cols.delete(uri); throw e; }));
  return l2cols.get(uri);
}
async function lod2TilesNear(X, Y, rM) { // rM: radius in mercator metres
  const q = quelleMerc('gebaeude3d', X, Y); if (!q) return []; // no 3D buildings here: footprints + estimated roofs are used
  L2BASE = q.url || L2BASE;
  const root = await lod2Root();
  const cols = root.filter(b => Math.abs(b[0] - X) < b[2] + rM && Y > b[1] - b[3] - rM && Y < b[1] + b[3] + rM)
    .sort((a, b) => Math.abs(a[0] - X) - Math.abs(b[0] - X)).slice(0, 3);
  const out = [];
  for (const b of cols) {
    let col; try { col = await lod2Col(b[5]); } catch (e) { continue; }
    for (const t of col.tiles) {
      const cx = col.ox + t[0], cy = col.oy + t[1];
      if (Math.abs(cx - X) < 500 + rM && Math.abs(cy - Y) < 500 + rM) out.push({ id: t[2], cx, cy, col });
    }
  }
  return out;
}

/* ------------------------------------------------------------ colour sources */
// spatial grid of polygons that carry colours: {p:Float32Array, minx,maxx,minz,maxz, wall, roof, src}
const CELL = 40, cgrid = new Map();
function gkey(ix, iz) { return ix * 100003 + iz; }
function gridAdd(item) {
  for (let ix = Math.floor(item.minx / CELL); ix <= Math.floor(item.maxx / CELL); ix++)
    for (let iz = Math.floor(item.minz / CELL); iz <= Math.floor(item.maxz / CELL); iz++) {
      const k = gkey(ix, iz); let a = cgrid.get(k); if (!a) cgrid.set(k, a = []); a.push(item);
    }
  if (CAP) CAP.cg.push(item); else if (MAINREC) MAINREC.cg.push(item); /* Runde 463 */
}
function gridRemove(pred) { for (const [k, a] of cgrid) { const b = a.filter(i => !pred(i)); if (b.length) cgrid.set(k, b); else cgrid.delete(k); } }
function colourAt(x, z) {
  const a = cgrid.get(gkey(Math.floor(x / CELL), Math.floor(z / CELL))); if (!a) return null;
  let best = null;
  for (const it of a) {
    if (x < it.minx || x > it.maxx || z < it.minz || z > it.maxz) continue;
    if (!inPoly(x, z, it.p)) continue;
    if (!best || it.src > best.src) best = it; // overpass (src 2) beats vector tile (src 1)
  }
  return best;
}
function nearRing(x, z, p, r) { for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) { const ax = p[j], az = p[j + 1], dx = p[i] - ax, dz = p[i + 1] - az, l2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)); if ((ax + dx * t - x) ** 2 + (az + dz * t - z) ** 2 < r * r) return true; } return false; }
function bbox(p) { let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; for (let i = 0; i < p.length; i += 2) { if (p[i] < a) a = p[i]; if (p[i] > b) b = p[i]; if (p[i + 1] < c) c = p[i + 1]; if (p[i + 1] > d) d = p[i + 1]; } return { minx: a, maxx: b, minz: c, maxz: d }; }

/* ------------------------------------------------------------ building parts (OSM Simple 3D Buildings) */
const PART_MAT = { 1: '#9a4e3c', 2: '#e6dfcf', 3: '#b9b09c', 4: '#8a6a4a', 5: '#ece4d2', 6: '#5a7fa8', 7: '#b5b2aa', 8: '#8c9096' };
function partBuilding(G, pt, fp) {
  /* Runde 238: parts of churches, castles and civic buildings without a roof:shape were flat boxes (Bardowick, Petruskirche). Slender
     parts become towers with a helm, the others get a gable (church) or a hipped roof (castle, civic), coloured by the roof chain. */
  { const st = fp && fp.btype; if (!pt.shape && (st === 1 || st === 3 || st === 6) && pt.h - pt.mh > 4 && pt.mat !== 6) { const o = obb(pt.ring);
    if (o) { const tower = o.w < 14 && pt.h - pt.mh > 2.2 * o.w, seed = hashStr('pb' + pt.x.toFixed(0) + pt.z.toFixed(0));
      const rh = tower ? Math.min(30, o.w * (st === 1 ? 2.2 : 1.2)) : st === 1 ? Math.min(16, Math.max(3, o.d * 0.6)) : Math.min(9, Math.max(2.5, o.d * 0.32));
      pt = Object.assign({}, pt, { shape: tower ? 5 : st === 1 ? 2 : 3, rh: Math.min(rh, (pt.h - pt.mh) * 0.6), roof: pt.roof || (tower && hashStr('hm' + seed) < 0.25 ? hex('#5f8a76') : roofGuess(pt.x, pt.z, seed, pt.h, st)) }); } } }
  const ring = pt.ring, n = ring.length / 2, sgn = ringArea(ring) > 0 ? 1 : -1, cx = pt.x, cz = pt.z;
  const style = pt.mat === 6 ? 5 : fp && fp.btype ? fp.btype : 0, era = (fp && eraFromYear(fp.year)) || 1;
  const wall = pt.wall ? liftWall(...pt.wall) : pt.mat === 3 ? stoneWall(hashStr('pw' + cx.toFixed(0) + cz.toFixed(0)), cx, cz) /* stone: regional (red sandstone in the south-west) */ : pt.mat && PART_MAT[pt.mat] ? hex(PART_MAT[pt.mat]) : style === 3 ? stoneWall(hashStr('pw' + cx.toFixed(0) + cz.toFixed(0)), cx, cz) : style === 1 || style === 2 ? sacredWall(era, hashStr('pw' + cx.toFixed(0) + cz.toFixed(0)), cx, cz) : hex('#d8d2c4');
  const apex = pt.shape === 5 || pt.shape === 8 || pt.shape === 9 || pt.shape === 10;
  const roof = pt.roof || (apex && (pt.shape === 8 || pt.shape === 9) ? hex('#5f8a76') : apex ? hex('#45484e') : pt.shape > 1 ? hex('#5b5d62') : FLATROOF);
  const rh = pt.shape > 1 ? Math.min(pt.rh || (apex ? Math.min(12, (pt.maxx - pt.minx) * 0.9) : 2.5), pt.h - pt.mh) : 0, top = pt.h - rh, mh = pt.mh;
  const code = era + style * 512 + (pt.h - mh < 2.2 ? 8 : 0); // very low parts: plain walls
  // walls (outward normals as for the fallback houses)
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, ax = ring[i * 2], az = ring[i * 2 + 1], bx = ring[j * 2], bz = ring[j * 2 + 1], dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz); if (L < 0.01) continue;
    const ox = dz / L * sgn, oz = -dx / L * sgn, ta = ax * -oz + az * ox, tb = bx * -oz + bz * ox;
    if (top - mh > 0.05) G.quad([ax, mh, az], [bx, mh, bz], [bx, top, bz], [ax, top, az], wall, ox, 0, oz, code, Math.min(top, 499) + (rh > 0.5 ? 500 : 0), Math.min(ta, tb), Math.abs(tb - ta), top);
  }
  if (mh > 0.3) G.flat([ring], mh, wall, 0, 0, -1); // underside of parts that start higher up (overhangs, upper tower stages); Runde 501: normal down - drawn only from below (it lay on the roof of the part beneath and flickered)
  if (!rh) { G.flat([ring], top, roof, 0, 2); return; }
  if (apex) { // pyramid, cone, dome, onion: rings drawn towards the centre
    const prof = pt.shape === 8 ? [[0, 1], [.35, .93], [.62, .75], [.84, .47], [1, 0]] : pt.shape === 9 ? [[0, 1], [.22, 1.16], [.45, 1.04], [.68, .55], [.86, .18], [1, 0]] : [[0, 1], [1, 0]];
    for (let k = 0; k + 1 < prof.length; k++) {
      const [h0, s0] = prof[k], [h1, s1] = prof[k + 1], y0 = top + rh * h0, y1 = top + rh * h1;
      for (let i = 0; i < n; i++) { const j = (i + 1) % n;
        const P0 = [cx + (ring[i * 2] - cx) * s0, y0, cz + (ring[i * 2 + 1] - cz) * s0], P1 = [cx + (ring[j * 2] - cx) * s0, y0, cz + (ring[j * 2 + 1] - cz) * s0];
        const Q0 = [cx + (ring[i * 2] - cx) * s1, y1, cz + (ring[i * 2 + 1] - cz) * s1], Q1 = [cx + (ring[j * 2] - cx) * s1, y1, cz + (ring[j * 2 + 1] - cz) * s1];
        const hx = (P0[0] + P1[0]) / 2 - cx, hz = (P0[2] + P1[2]) / 2 - cz;
        if (s1 > 0.001) G.quad(P0, P1, Q1, Q0, roof, hx, 0.6, hz); else G.tri(P0[0], P0[1], P0[2], P1[0], P1[1], P1[2], Q0[0], Q0[1], Q0[2], roof, hx, 0.6, hz);
      }
    }
    if (pt.shape === 9) G.box(cx, top + rh, cz, .15, Math.max(1, rh * 0.25), .15, hex('#c9a85a')); // little golden tip on onion domes
    return;
  }
  // ridge roofs on the oriented box of the part: gabled/mansard (2, 7), hipped/half-hipped (3, 4), skillion (6)
  const o = obb(ring); if (!o) { G.flat([ring], top, roof, 0, 2); return; }
  const hw = o.w / 2, hd = o.d / 2, P = (u, y, v) => [o.cx + u * o.c - v * o.s, top + y, o.cz + u * o.s + v * o.c];
  const T = (a, b, c, col, f0) => G.tri(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], col, (a[0] + b[0] + c[0]) / 3 - o.cx, (a[1] + b[1] + c[1]) / 3 - top - rh * 0.3, (a[2] + b[2] + c[2]) / 3 - o.cz, f0 || 0, f0 ? top : 0, 0, 0);
  const A = P(-hw, 0, hd), B = P(hw, 0, hd), C = P(hw, 0, -hd), D = P(-hw, 0, -hd);
  if (pt.shape === 6) { const A2 = P(-hw, rh, hd), B2 = P(hw, rh, hd);
    T(A2, B2, C, roof); T(A2, C, D, roof); T(A, B, B2, wall, code); T(A, B2, A2, wall, code); T(B, C, B2, wall, code); T(D, A, A2, wall, code); return; }
  const r = pt.shape === 3 || pt.shape === 4 ? Math.max(0, hw - hd) : hw, R1 = P(-r, rh, 0), R2 = P(r, rh, 0);
  T(A, B, R2, roof); T(A, R2, R1, roof); T(C, D, R1, roof); T(C, R1, R2, roof);
  if (r === hw) { T(B, C, R2, wall, code); T(D, A, R1, wall, code); } else { T(B, C, R2, roof); T(D, A, R1, roof); }
}
/* ------------------------------------------------------------ fallback building (no LoD2) */
const HOUSEY = /^(house|detached|semidetached_house|terrace|bungalow|farm|villa|residential|yes|cabin|church|chapel)$/;
function obb(p) {
  let best = null; const n = p.length / 2;
  for (let i = 0; i < n && i < 40; i++) {
    const j = (i + 1) % n, dx = p[j * 2] - p[i * 2], dz = p[j * 2 + 1] - p[i * 2 + 1], L = Math.hypot(dx, dz); if (L < 0.5) continue;
    const c = dx / L, s = dz / L; let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (let k = 0; k < p.length; k += 2) { const u = p[k] * c + p[k + 1] * s, v = -p[k] * s + p[k + 1] * c; if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v; }
    const a = (u1 - u0) * (v1 - v0);
    if (!best || a < best.a) best = { a, c, s, u0, u1, v0, v1 };
  }
  if (!best) return null;
  let { c, s } = best, w = best.u1 - best.u0, d = best.v1 - best.v0;
  const cu = (best.u0 + best.u1) / 2, cv = (best.v0 + best.v1) / 2;
  const cx = cu * c - cv * s, cz = cu * s + cv * c;
  if (w < d) { const t = w; w = d; d = t; const c2 = -s, s2 = c; c = c2; s = s2; }
  return { cx, cz, w, d, c, s, a: best.a };
}
/* Runde 136 (phone test Bielefeld, Kreuzstrasse: a house hung 16 m above a lawn): OSM building parts may start above the ground
   (min_height) - over a passage, on top of another part, or because the ground under them is higher than the street the height
   was measured from (hillside). In the game the last case floats. Rule: a raised part with nothing under it - no lower part
   reaching up to it, no road, path or railway underneath, and not a bridge between two buildings - is drawn down to the ground
   (and becomes solid like any house). */
function groundFloating(items, roads) { for (const it of items) if (it.minH >= 2) { if (floatFix(it, [items], roads)) gAdd(fpgrid, it); else if (it.minH >= 2.5 && !it.onPart && !it.bridgeP && !it.smallP) it.pillars = pillarsFor(it, roads); } }
/* Runde 204 (Brandenburger Tor: the attic floated above the passages): columns and pillars are often too thin for the map tiles
   (dropped by the tile's simplification), so a raised part over a road or an open arcade stands on nothing. Rule: a raised part
   that stays raised and is not carried by another part, not a bridge between buildings and not an oriel gets pillars from the
   ground to its bottom - rows along both long sides (more rows when it is deep), about every 4.5 m, thicker the higher it is,
   never on a road or path line (passages stay free), only where the part is above open ground. */
function pillarsFor(it, roads) { const o = obb(it.p); if (!o) return null; const H = it.minH, sz = Math.max(.45, Math.min(1.7, .07 * H + .35)), ins = sz / 2 + .3;
  const vs = [-o.d / 2 + ins, o.d / 2 - ins]; if (o.d > 14) for (let v = -o.d / 2 + 7; v < o.d / 2 - 6; v += 7) vs.push(v);
  const n = Math.max(2, Math.round((o.w - 2 * ins) / 4.5) + 1), out = [], segD = (x, z, q) => { let m = Infinity; for (let i = 0; i + 3 < q.length; i += 2) { const ax = q[i], az = q[i + 1], dx = q[i + 2] - ax, dz = q[i + 3] - az, L2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / L2)); m = Math.min(m, Math.hypot(ax + dx * t - x, az + dz * t - z)); } return m; };
  for (const v of vs) for (let k = 0; k < n; k++) { const u = -o.w / 2 + ins + k * (o.w - 2 * ins) / (n - 1), x = o.cx + u * o.c - v * o.s, z = o.cz + u * o.s + v * o.c;
    if (!inPoly(x, z, it.p) || fpAt(x, z)) continue; let onRoad = false;
    for (const r of roads) { if (r.k === 't' || r.p[0] === undefined) continue; if (segD(x, z, r.p) < 1.4 + sz / 2) { onRoad = true; break; } } if (onRoad) continue;
    out.push([x, z]); if (out.length >= 60) break; }
  return out.length ? { pts: out, sz, c: o.c, s: o.s } : null; }
function floatFix(it, lists, roads) {
  const ov = (a, b) => { for (let i = 0; i < a.p.length; i += 2) if (inPoly(a.p[i], a.p[i + 1], b.p)) return true; for (let i = 0; i < b.p.length; i += 2) if (inPoly(b.p[i], b.p[i + 1], a.p)) return true;
    let cx = 0, cz = 0; for (let i = 0; i < a.p.length; i += 2) { cx += a.p[i]; cz += a.p[i + 1]; } return inPoly(cx / (a.p.length / 2), cz / (a.p.length / 2), b.p); };
  const baseF = o => { if (o.bF === undefined) o.bF = !TERRAIN_ON ? 0 : o.ring ? hAt(o.x, o.z) : baseOf(o.p); return o.bF; }; // parts stand on the terrain at their centre
  // small or narrow raised parts are oriels, battlements, turrets, balconies, bridges: they belong to a wall beside them, not on the ground
  { const A = Math.abs(ringArea(it.p)); let per = 0; for (let i = 0; i < it.p.length; i += 2) { const j = (i + 2) % it.p.length; per += Math.hypot(it.p[j] - it.p[i], it.p[j + 1] - it.p[i + 1]); }
    if (A < 60 || 2 * A / per < 3) { it.smallP = true; return false; } }
  // low raised parts on flat ground are arcades, canopies on columns, halls on stilts: they stay open. Only high ones (8 m and more)
  // or ones on a slope (the ground under them differs by more than 2 m) are taken as standing on ground the terrain smooths away
  if (it.minH < 8) { if (!TERRAIN_ON) return false; let lo = Infinity, hi = -Infinity; for (let i = 0; i < it.p.length; i += 2) { const h = hAt(it.p[i], it.p[i + 1]); if (h < lo) lo = h; if (h > hi) hi = h; } if (hi - lo < 2) return false; }
  const bottom = baseF(it) + it.minH; let sup = false, near = 0;
  for (const l of lists) { for (const o of l) { if (o === it || !o.p || o.maxx < it.minx - 1 || o.minx > it.maxx + 1 || o.maxz < it.minz - 1 || o.minz > it.maxz + 1) continue; const om = o.minH0 !== undefined ? o.minH0 : o.minH || 0; // the mapped bottom, also after this rule drew it down
    if (om < it.minH && baseF(o) + o.h >= bottom - 1.5 && ov(it, o)) { sup = true; it.onPart = true; break; }
    if (baseF(o) + o.h >= bottom) near++; } if (sup) break; }
  if (!sup && near >= 2) { let per = 0; for (let i = 0; i < it.p.length; i += 2) { const j = (i + 2) % it.p.length; per += Math.hypot(it.p[j] - it.p[i], it.p[j + 1] - it.p[i + 1]); }
    if (2 * Math.abs(ringArea(it.p)) / per < 5) { sup = true; it.bridgeP = true; } } // a narrow bridge between two buildings (about under 5-6 m wide)
  if (!sup) for (const r of roads) { const q = r.p; if (r.k === 't') continue;
    for (let i = 0; i + 1 < q.length && !sup; i += 2) for (const u of [0, .5]) { const j = Math.min(q.length - 2, i + 2), x = q[i] + (q[j] - q[i]) * u, z = q[i + 1] + (q[j + 1] - q[i + 1]) * u;
      if (x >= it.minx && x <= it.maxx && z >= it.minz && z <= it.maxz && inPoly(x, z, it.p)) { sup = true; break; } }
    if (sup) break; }
  if (sup) return false;
  it.minH0 = it.minH; it.minH = 0; if (it.mh !== undefined) it.mh = 0; it.grounded = true;
  if (it.ring && TERRAIN_ON) { const lo = baseOf(it.p), c = hAt(it.x, it.z); if (c > lo) { it.h += c - lo; it.lift = lo; } } // a part: from the lowest ground under it, top unchanged
  return true;
}
/* Runde 242: move every corner of a ring by d along the mitred normal (d > 0: into the ring's own inside) */
function insetRingM(r0, d) { const r = Array.from(r0); /* own name - insetRing exists already (it broke tiles in round 242) */ if (r.length > 4 && r[0] === r[r.length - 2] && r[1] === r[r.length - 1]) r.length -= 2;
  const n = r.length / 2, sg = ringArea(r) > 0 ? 1 : -1, out = [];
  for (let i = 0; i < n; i++) { const p0 = (i + n - 1) % n, p2 = (i + 1) % n, ax = r[i * 2] - r[p0 * 2], az = r[i * 2 + 1] - r[p0 * 2 + 1], bx = r[p2 * 2] - r[i * 2], bz = r[p2 * 2 + 1] - r[i * 2 + 1];
    const la = Math.hypot(ax, az) || 1, lb = Math.hypot(bx, bz) || 1, n1x = -az / la * sg, n1z = ax / la * sg, n2x = -bz / lb * sg, n2z = bx / lb * sg;
    let mx = n1x + n2x, mz = n1z + n2z; const ml = Math.hypot(mx, mz) || 1; mx /= ml; mz /= ml; const k = Math.min(3, 1 / Math.max(.33, mx * n1x + mz * n1z));
    out.push(r[i * 2] + mx * d * k, r[i * 2 + 1] + mz * d * k); }
  return { ring: r, inset: out }; }
function ringLen(r) { let L = 0; for (let i = 0; i < r.length; i += 2) { const j = (i + 2) % r.length; L += Math.hypot(r[j] - r[i], r[j + 1] - r[i + 1]); } return L; }
function fallbackBuilding(G, poly, H, minH, wall, roof, seed, type, code, own) {
  const outer = poly[0], area = Math.abs(ringArea(outer));
  if (area < 6) return;
  if (own && own.lh) return; /* Runde 244: the lighthouse tower stands here */
  if (own && own.pyl) return; /* Runde 555: power tower mapped as a building - the lattice tower stands here */
  if (own && own.mill) return; /* Runde 245: drawn as windmill model */
  if (own && own.wt) { const ar = Math.sqrt(area); waterTower(G, outer, own.wt > 0 ? own.wt : Math.max(12, Math.min(38, Math.max(H < 45 ? H : 0, 10 + ar * 1.8))), seed, own.wallTag || own.wall || null); return; } /* Runde 245 */
  if (own && own.hall && own.btype === 4 && H - minH < 7) H = minH + 7; /* Runde 242: halls from OSM without height (they replace flat LoD2 blocks) */
  /* Runde 238: special buildings get their own roofs instead of a flat box. Church: gable along the long axis, walls no higher than the nave
     needs (a tall height value belongs to the tower), a west tower with a helm if no tower stands there, a dome on a round or polygonal plan.
     Castle / civic: hipped roof on compact plans. Halls: light flat roof with rows of skylights. */
  if (own && own.btype === 7) { H = minH + Math.min(H - minH, 1.2 + Math.sqrt(area) * 0.35); /* Runde 241: low walls on small ruins (one was a tall block) */ /* Runde 240: ruin - open walls with a broken crown in 2 m steps, seen from both sides, no roof, no windows */
    for (const p of poly) for (let i = 0; i < p.length; i += 2) { const j = (i + 2) % p.length, ax = p[i], az = p[i + 1], bx = p[j], bz = p[j + 1], L = Math.hypot(bx - ax, bz - az); if (L < .05) continue;
      const nx = (bz - az) / L, nz = -(bx - ax) / L, m = Math.max(1, Math.round(L / 2));
      for (let k = 0; k < m; k++) { const t0 = k / m, t1 = (k + 1) / m, x0 = ax + (bx - ax) * t0, z0 = az + (bz - az) * t0, x1 = ax + (bx - ax) * t1, z1 = az + (bz - az) * t1;
        const hk = minH + (H - minH) * (0.3 + 0.7 * hashStr('ru' + Math.round(x0 * 2) + ',' + Math.round(z0 * 2))); if (hashStr('rg' + Math.round(x1) + Math.round(z1)) < .12) continue; // some gaps
        G.quad([x0, minH, z0], [x1, minH, z1], [x1, hk, z1], [x0, hk, z0], wall, nx, 0, nz, (code % 512) + 8, hk, 0, 0, hk);
        G.quad([x1, minH, z1], [x0, minH, z0], [x0, hk, z0], [x1, hk, z1], wall, -nx, 0, -nz, (code % 512) + 8, hk, 0, 0, hk);
        G.quad([x0, hk, z0], [x1, hk, z1], [x1 - nx * .6, hk, z1 - nz * .6], [x0 - nx * .6, hk, z0 - nz * .6], wall, 0, 1, 0, (code % 512) + 8, hk, 0, 0, hk); } }
    return; }
  const bt = own && own.btype === 1 && own.year >= 1950 ? 0 : own && own.btype, ob = (bt === 1 || bt === 3 || bt === 6) /* Runde 241: modern church halls keep their flat form */ && area >= 40 && area < 9000 && poly.length === 1 ? obb(outer) : null;
  const special = ob && area / ob.a > (bt === 1 ? 0.62 : 0.75) && ob.d > 4;
  if (special && bt === 1) H = Math.min(Math.max(H, minH + Math.min(16, 6 + ob.d * 0.45)), minH + Math.max(7, Math.min(24, ob.d * 0.75 + 5))); // no height in OSM (Bardowick: 5 m) -> eaves from the nave width
  for (let r = 0; r < poly.length; r++) {
    const p = poly[r], sgn = ringArea(p) > 0 ? 1 : -1;
    for (let i = 0; i < p.length; i += 2) {
      const j = (i + 2) % p.length, ax = p[i], az = p[i + 1], bx = p[j], bz = p[j + 1], dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz); if (L < 0.01) continue;
      // outward normal of the ring itself: (dz, -dx) for positive area; for holes we flip it below
      let ox = dz / L * sgn, oz = -dx / L * sgn; if (r) { ox = -ox; oz = -oz; }
      const nb = fpAt((ax + bx) / 2 + ox * 0.8, (az + bz) / 2 + oz * 0.8, own); // neighbour right behind this wall?
      const util = own && (own.util || (H < 4.5 && area < 60)); // sheds, garages: no windows
      const c = code + ((nb && nb.h > 3) || util ? 8 : 0) + (facesStreet((ax + bx) / 2, (az + bz) / 2, ox, oz) ? 256 : 0);
      const ta = ax * -oz + az * ox, tb = bx * -oz + bz * ox; // position along the wall, same axis as in the shader
      G.quad([ax, minH, az], [bx, minH, bz], [bx, H, bz], [ax, H, az], wall, ox, 0, oz, c, H + ((own && own.levels) || 0) * 1000, Math.min(ta, tb), Math.abs(tb - ta), H);
    }
  }
  let pitched = false;
  /* Runde 242 (castles and town halls round a courtyard were flat blocks): wings round the court get one roof - slopes from the outer
     wall and from the courtyard wall up to a ridge in the middle of the wing, the ridge strip closed on top */
  if ((bt === 1 || bt === 3 || bt === 6) && poly.length > 1 && area > 300 && area < 30000) {
    let hole = poly[1]; for (const h of poly.slice(2)) if (Math.abs(ringArea(h)) > Math.abs(ringArea(hole))) hole = h;
    const Ai = Math.abs(ringArea(hole)), w = 2 * (area - Ai) / (ringLen(outer) + ringLen(hole));
    if (w > 5 && w < 32 && Ai > 80) { const O = insetRingM(outer, w / 2), I = insetRingM(hole, -w / 2), rh = Math.min(9, w * 0.38);
      const okO = Math.sign(ringArea(O.inset)) === Math.sign(ringArea(O.ring)) && Math.abs(ringArea(O.inset)) < area, okI = Math.sign(ringArea(I.inset)) === Math.sign(ringArea(I.ring)) && Math.abs(ringArea(I.inset)) > Ai;
      if (okO && okI) { pitched = true;
        for (const [R, S] of [[O.ring, O.inset], [I.ring, I.inset]]) for (let i = 0; i < R.length; i += 2) { const j = (i + 2) % R.length, mx = (R[i] + R[j]) / 2 - (S[i] + S[j]) / 2, mz = (R[i + 1] + R[j + 1]) / 2 - (S[i + 1] + S[j + 1]) / 2;
          G.quad([R[i], H, R[i + 1]], [R[j], H, R[j + 1]], [S[j], H + rh, S[j + 1]], [S[i], H + rh, S[i + 1]], roof, mx, rh, mz); }
        G.flat([Float32Array.from(O.inset), Float32Array.from(I.inset)], H + rh, roof, 0, 0); } } }
  if (special && bt === 1 && ob.w / ob.d < 1.3 && area / ob.a < 0.86 && area > 150) { // central plan (round, octagon): dome over the ring
    pitched = true; const top = H + Math.min(18, ob.w * 0.42), cupr = hashStr('cu' + seed) < 0.5 ? hex('#5f8a76') : ROOFS[4];
    for (let i = 0; i < outer.length; i += 2) { const j = (i + 2) % outer.length; G.tri(outer[i], H, outer[i + 1], outer[j], H, outer[j + 1], ob.cx, top, ob.cz, cupr, (outer[i] + outer[j]) / 2 - ob.cx, 0.6, (outer[i + 1] + outer[j + 1]) / 2 - ob.cz, 0, 0, 0, 0); } }
  else if (special || (H - minH < 14 && area < 450 && HOUSEY.test(type))) {
    const o = special ? ob : obb(outer);
    if (o && (special || area / o.a > 0.8) && o.d > 3) {
      pitched = true;
      const rh = bt === 1 ? Math.min(16, Math.max(3, o.d * 0.6)) : special ? Math.min(9, Math.max(2.5, o.d * 0.32)) : Math.min(7, Math.max(1.6, o.d * 0.42)), hw = o.w / 2 + 0.35, hd = o.d / 2 + 0.35;
      const P = (u, y, v) => [o.cx + u * o.c - v * o.s, H + y, o.cz + u * o.s + v * o.c];
      const r = bt === 1 ? hw : special ? Math.max(0, hw - hd) : seed < 0.7 ? hw : Math.max(0, hw - hd);
      const A = P(-hw, 0, hd), B = P(hw, 0, hd), C = P(hw, 0, -hd), D = P(-hw, 0, -hd), R1 = P(-r, rh, 0), R2 = P(r, rh, 0);
      const cy = H + rh * 0.3, T = (a, b, c, col, f0) => G.tri(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], col, (a[0] + b[0] + c[0]) / 3 - o.cx, (a[1] + b[1] + c[1]) / 3 - cy, (a[2] + b[2] + c[2]) / 3 - o.cz, f0 || 0, f0 ? H : 0, 0, 0);
      T(A, B, R2, roof); T(A, R2, R1, roof); T(C, D, R1, roof); T(C, R1, R2, roof);
      if (r === hw) { T(B, C, R2, wall, code); T(D, A, R1, wall, code); } else { T(B, C, R2, roof); T(D, A, R1, roof); }
      if (bt === 1 && area >= 150 && o.w > o.d * 1.25) { // west tower with a helm, unless a mapped tower stands at that end
        const west = (o.c > 0 ? -1 : 1), ts = Math.min(9, Math.max(4, o.d * 0.5)), tu = west * (o.w / 2 - ts / 2), [tx, , tz] = P(tu, 0, 0), [ex, , ez] = P(west * (o.w / 2 + 2), 0, 0);
        const other = fpAt(ex, ez, own) || fpAt(tx, tz, own);
        if (!(other && other.btype === 2)) {
          const th = H + rh + Math.max(6, Math.min(30, o.w * 0.45)), hs = ts / 2, Q = (u, v) => [tx + u * o.c - v * o.s, tz + u * o.s + v * o.c], k = [Q(-hs, -hs), Q(hs, -hs), Q(hs, hs), Q(-hs, hs)], tcode = (code % 512) + 2 * 512 + 8;
          for (let i = 0; i < 4; i++) { const a = k[i], b = k[(i + 1) % 4], nx = (a[0] + b[0]) / 2 - tx, nz = (a[1] + b[1]) / 2 - tz, nl = Math.hypot(nx, nz) || 1;
            G.quad([a[0], minH, a[1]], [b[0], minH, b[1]], [b[0], th, b[1]], [a[0], th, a[1]], wall, nx / nl, 0, nz / nl, tcode, th, 0, ts, th); }
          const helm = hashStr('hm' + seed) < 0.25 ? hex('#5f8a76') : ROOFS[4 + Math.floor(seed * 2)], hh = ts * (toLatLon(tx, tz)[0] < 48.9 ? 1.4 : 2.4);
          for (let i = 0; i < 4; i++) { const a = k[i], b = k[(i + 1) % 4]; G.tri(a[0], th, a[1], b[0], th, b[1], tx, th + hh, tz, helm, (a[0] + b[0]) / 2 - tx, 0.5, (a[1] + b[1]) / 2 - tz, 0, 0, 0, 0); } } }
    }
  }
  if (!pitched && own && own.hall && own.shape === 8 && poly.length === 1) { const o = obb(outer); // Runde 240: tennis hall - barrel roof across the short side
    if (o && area / o.a > 0.75) { const rh = Math.min(10, o.d * 0.45), N = 8, P = (u, v) => [o.cx + u * o.c - v * o.s, o.cz + u * o.s + v * o.c], ROOFB = hex('#d6d9da');
      for (let k = 0; k < N; k++) { const a0 = k / N, a1 = (k + 1) / N, v0 = -o.d / 2 + o.d * a0, v1 = -o.d / 2 + o.d * a1, y0 = H + rh * Math.sin(Math.PI * a0), y1 = H + rh * Math.sin(Math.PI * a1);
        const A = P(-o.w / 2, v0), B = P(o.w / 2, v0), C = P(o.w / 2, v1), Dd = P(-o.w / 2, v1), nv = (y1 - y0) / (o.d / N);
        G.quad([A[0], y0, A[1]], [B[0], y0, B[1]], [C[0], y1, C[1]], [Dd[0], y1, Dd[1]], ROOFB, -nv * -o.s * 0, 1, 0);
        for (const sg of [-1, 1]) { const E0 = P(sg * o.w / 2, v0), E1 = P(sg * o.w / 2, v1); G.tri(E0[0], H, E0[1], E1[0], H, E1[1], E1[0], y1, E1[1], wall, sg * o.c, 0, sg * o.s, (code % 512) + 8, H, 0, 0, H); G.tri(E0[0], H, E0[1], E1[0], y1, E1[1], E0[0], y0, E0[1], wall, sg * o.c, 0, sg * o.s, (code % 512) + 8, H, 0, 0, H); } }
      return; } }
  if (!pitched && own && own.hall && area > 500 && poly.length === 1) { // hall: light flat roof, rows of skylights along the long axis
    const o = obb(outer);
    if (o && area / o.a > 0.7) { const SKY = hex('#9fb8c6'), rows = Math.max(1, Math.floor(o.d / 8)); let n = 0;
      for (let rI = 0; rI < rows && n < 60; rI++) { const v = -o.d / 2 + (rI + 0.5) * o.d / rows;
        for (let u = -o.w / 2 + 3; u + 3 < o.w / 2 && n < 60; u += 7) { const x = o.cx + (u + 1.5) * o.c - v * o.s, z = o.cz + (u + 1.5) * o.s + v * o.c; obox2(G, x, H, z, 3, .35, 1.4, o.c, o.s, SKY, true); n++; } } }
    G.flat(poly, H, hex('#c3c6c8'), 0, 2); return; }
  const fg = pitched ? null : flatGuess((code || 0) % 8, (code || 0) % 16 >= 8, seed);
  G.flat(poly, H, pitched ? roof : fg ? fg[0] : FLATROOF, 0, pitched ? 0 : fg ? fg[1] : 2);
}

/* ------------------------------------------------------------ vector tile -> geometry */
const TRAMBED = hex('#55575c'), TRAMRAIL = hex('#a7abb1');
const ROAD = { motorway: [12, '#4a4d52', .1], trunk: [10, '#4a4d52', .1], primary: [9, '#4c4f54', .09], secondary: [8, '#4e5156', .085], tertiary: [7, '#505358', .08],
  minor: [6, '#54575b', .07], service: [3.6, '#5c5e61', .06], track: [3, '#8a7a5c', .05], path: [2, '#c4b496', .045], raceway: [8, '#4e5156', .08], busway: [6, '#54575b', .07],
  rail: [1.6, '#5f5952', .046], transit: [1.4, '#5f5952', .046], bridleway: [2, '#b8a888', .045] };
const ASPHC = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service', 'raceway', 'busway'].map(k => parseInt(ROAD[k][1].slice(1), 16))); /* Runde 468: asphalt colours */
const WL = () => TERRAIN_ON ? HX_WL : 0; // water surface this far below its level: quay walls and banks show (needs the terrain meadow, which is cut out over water)
/* Runde 455: 1.2 m while the level was the lowest land (Runde 292); since Runde 454 the level is the water itself (laser, gauge) - the
   1.2 m put every river 1.2 m too low. 0.5 m: the edge stays just under the bank (USGS hydro-flattening: the water edge at or below the
   surrounding ground) and the flat laser shore never covers the water */
const WCOL = { river: hex('#58808a'), canal: hex('#58808a'), lake: hex('#4f80a2'), ocean: hex('#3f7ba8'), sea: hex('#3f7ba8'), bay: hex('#3f7ba8'), dock: hex('#4b6d80'), pond: hex('#5b8a84'), stream: hex('#5f8c86'), ditch: hex('#66907f'), drain: hex('#66907f'), swimming_pool: hex('#5fb6cf'), basin: hex('#5b8a84'), reservoir: hex('#4f80a2') };
/* Runde 453 (Nutzer: Freibäder hatten über sieben Runden immer neue Sondermaße - 248, 259-263, 271): one table for the outdoor-pool basin.
   Every rule of the basin reads its measures here; app.js mirrors the three it needs (POOLM_APP) */
const POOLM = {
  cope: .3, copeY: .035,   /* white coping on the edge, outside the basin outline */
  deck: 3.6, deckY: .03,   /* light deck beyond the coping (1.2 m, or the coping alone, where another basin lies close) */
  deckMid: 1.2,
  surf: .18,               /* water surface below the edge (Runde 262) */
  floor: .3,               /* tiled floor this far below the ordinary water level (1.2 m): 1.5 m below the edge, 1.32 m water */
  grow: 2.2,               /* the 2 m water raster sees the basin this much larger - its shore lies under the deck (Runde 263) */
  zone: 4.6,               /* deck + 1 m: no bank faces and no shore snapping there; in the game no sinking in (Runde 271) */
  tree: 3.5,               /* no trees or shrubs this close (Runde 248) */
  boat: 8,                 /* no boats this close (Runde 259, 262) */
  garden: 3.2,             /* deck band of other pools (garden and hotel pools), 1.6 m each side */
  basinL: 50, basinW: 21   /* basin put into a pool area without mapped water: 50 m x 21 m at most */
};
const PONTOON = hex('#8d9094'), QUAY = hex('#8e8a80'), PLANK = hex('#8a6a4a'), PEDESTRIAN = hex('#b9b2a6'), WATER = hex('#4f7f9c'), MARK = hex('#e3dccb');
const FLOOR = hex('#c2a982'), PAVED_LAND = hex('#a39e8e'); // industry, rail yards: grey; everything unmapped is meadow (see app.js ground)
const SIDEWALK = hex('#b8b1a3'), CURB = hex('#8d8a84'), POLE = hex('#34363a'), LAMP = [1, 1, 1];
// tree density per m² (satellite checks: parks, gardens and forests were far too bare)
const AREA = { wood: ['#4f6e3a', .014, 1 / 95], forest: ['#4f6e3a', .014, 1 / 95], grass: ['#7a9a52', .01, 0], meadow: ['#86a05a', .01, 0], park: ['#76985a', .012, 1 / 280],
  farmland: ['#a7a46b', .006, 0], wetland: ['#6f8a6a', .008, 0], scrub: ['#6a7a44', .011, 1 / 500], sand: ['#d8c99a', .009, 0], cemetery: ['#6f8a58', .012, 1 / 500],
  pitch: ['#5f9a5a', .016, 0], playground: ['#c9b07a', .016, 0], garden: ['#73975a', .012, 1 / 300], allotments: ['#86985a', .011, 1 / 250], stadium: ['#6b8a5a', .012, 0],
  village_green: ['#7a9a52', .01, 0], recreation_ground: ['#7a9a52', .01, 0], residential: ['#8f9e6c', .004, 1 / 380], nature_reserve: ['#5f7e45', .009, 1 / 250], heath: ['#8a8a5a', .008, 0], grassland: ['#86a05a', .009, 0],
  railway: ['#a39e8e', .004, 0], school: ['#a3a488', .004, 1 / 600], hospital: ['#a3a488', .004, 1 / 600], university: ['#a3a488', .004, 1 / 600], kindergarten: ['#a3a488', .004, 1 / 600], college: ['#a3a488', .004, 1 / 600] };
const CONIFER = ['#2f4a30', '#34502f', '#2a4430', '#3a5634'].map(hex), CANOPY = hex('#4a6638'), LEAF = ['#5f7a3a', '#4a6b3a', '#6f8a4a', '#3f5b3a', '#7a8a42'].map(hex), TRUNK = hex('#5a4030');

function mulberry(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

/* Runde 93: world switch (Heute / Western / Cyberpunk / Mittelalter). Same OSM map, other rules: streets are filtered and
   recoloured, buildings are replaced by a few models from Blender (demo/welten/*.glb, placed by the app), trees become cacti.
   General rules only (POI class, distance to the street, spacing, building blocks), so it works everywhere. */
let WELT = 'heute', WOUT = null;
function weltRoad(cls, sub, spec) {
  if (WELT === 'heute') return spec;
  const ped = cls === 'path' && (sub === 'pedestrian' || sub === 'living_street');
  if (WELT === 'west') { if (/^(motorway|trunk|service|transit|busway|raceway|bridleway)$/.test(cls) || (cls === 'path' && !ped)) return null;
    if (cls === 'rail') return spec; return [Math.max(6, spec[0]), cls === 'track' ? '#c4955f' : '#b98a58', spec[2]]; }
  if (WELT === 'mittel') { if (/^(motorway|trunk|rail|transit|busway|raceway)$/.test(cls) || (cls === 'path' && /cycle/.test(sub || ''))) return null;
    if (cls === 'path') return [ped ? 5 : 2.6, ped ? '#8f8577' : '#9a8466', spec[2]];
    if (cls === 'track' || cls === 'service') return [Math.min(spec[0], 4), '#a88d64', spec[2]];
    return [Math.min(spec[0], 7), '#8f8577', spec[2]]; }
  if (WELT === 'cyber') { if (/^(track|service|bridleway)$/.test(cls) || (cls === 'path' && !ped)) return null;
    if (cls === 'rail' || cls === 'transit') return spec; return [spec[0], ped ? '#262638' : '#1c1c28', spec[2]]; }
  return spec;
}
function weltArea(c, dens) { return WELT === 'west' ? (dens > 1 / 300 ? '#cfa56a' : '#d8ad74') : WELT === 'cyber' ? (dens > 1 / 300 ? '#171724' : '#12121a') : c; }
function weltBase(x, z) { return TERRAIN_ON ? dzLift(x, z, hAt(x, z)) : 0; }
const W_WEST = { pub: 'SALOON', bar: 'SALOON', restaurant: 'SALOON', biergarten: 'SALOON', nightclub: 'SALOON', fast_food: 'CHUCK WAGON', bank: 'BANK', police: 'SHERIFF', townhall: 'SHERIFF',
  hotel: 'HOTEL', guest_house: 'HOTEL', pharmacy: 'DOC', doctors: 'DOC', dentist: 'DOC', cafe: 'COFFEE', bakery: 'BAKERY', hairdresser: 'BARBER', clothes: 'GENERAL STORE', shoes: 'BOOTS',
  jewelry: 'ASSAY OFFICE', theatre: 'OPERA', cinema: 'OPERA', books: 'GAZETTE', post_office: 'TELEGRAPH', weapons: 'GUNSMITH', hardware: 'HARDWARE', supermarket: 'GENERAL STORE', butcher: 'BUTCHER' };
const W_PRIO = { SALOON: 9, BANK: 8, SHERIFF: 8, HOTEL: 7, DOC: 6, 'GENERAL STORE': 6, BARBER: 5, GUNSMITH: 5, TELEGRAPH: 5 };
const W_MITTEL = { restaurant: 'TAVERNE', pub: 'TAVERNE', bar: 'TAVERNE', cafe: 'TAVERNE', biergarten: 'TAVERNE', fast_food: 'GARKÜCHE', wine: 'WEINKELLER', bakery: 'BÄCKER', pastry: 'BÄCKER',
  clothes: 'GEWANDHAUS', tailor: 'SCHNEIDER', shoes: 'SCHUSTER', jewelry: 'GOLDSCHMIED', pharmacy: 'APOTHEKE', hairdresser: 'BADER', beauty: 'BADER', doctors: 'BADER', dentist: 'BADER',
  bank: 'WECHSLER', books: 'SCHREIBER', stationery: 'SCHREIBER', pottery: 'TÖPFER', houseware: 'TÖPFER', weapons: 'SCHMIED', hardware: 'SCHMIED', furniture: 'SCHREINER', butcher: 'METZGER', townhall: 'RATHAUS', hotel: 'HERBERGE' };
const W_CYBER = { restaurant: 'RAMEN', fast_food: 'NUDELN 24/7', cafe: 'KAFFEE', bar: 'BAR', pub: 'BAR', nightclub: 'CLUB', bank: 'KREDIT', pharmacy: 'APOTHEKE', doctors: 'KLINIK',
  hotel: 'KAPSELHOTEL', clothes: 'MODE', mobile_phone: 'IMPLANTATE', electronics: 'CHIPS', optician: 'OPTIK', jewelry: 'CHROM', books: 'DATEN', hairdresser: 'STYLE', bakery: 'SYNTHBROT', supermarket: 'MARKT 24/7' };
const W_POOL = ['NEXUS', 'SYNTH', 'OMNI', 'DATEN', 'ARCADE', 'NEON', 'KAIROS', 'VOLT'], W_GEN = ['STORE', 'FEED & SEED', 'STABLES', 'LAUNDRY', 'SUPPLY', 'SALOON'];
// model sizes (local x = width along the front, z = depth; front faces +z), height for collision
const W_DIM = { w_saloon: [12, 12, 10], w_bank: [11, 11, 10], w_sheriff: [9, 10, 7], w_store: [14, 12, 7], w_hotel: [13, 12, 10], w_laden_a: [10, 10, 7], w_laden_b: [10, 11, 7], w_laden_c: [11, 10, 10],
  w_kapelle: [8, 14, 9], m_haus_a: [8.7, 10.7, 12], m_haus_b: [7.7, 11.7, 14], m_haus_c: [9.7, 10.7, 12], m_haus_d: [8.7, 12.7, 14], m_laden_a: [8.7, 10.7, 12], m_laden_b: [9.7, 11.7, 14],
  m_taverne: [10.7, 12.7, 15], m_rathaus: [14.7, 12.7, 15], c_turm: [19, 19, 110], m_burg: [38, 38, 22], m_windmuehle: [7.4, 7.4, 14], m_wassermuehle: [8.4, 9.6, 12], m_scheune: [10, 14, 9], m_bauernhaus: [8.4, 9.6, 11], m_schloss: [33, 42, 16], m_gutshof: [44, 40, 13], m_kapelle: [7, 15.2, 9], m_remise: [12.4, 6.4, 6], m_orangerie: [26.4, 8.4, 8] };
/* Runde 154: Mittelalter - castles and their towns. One chance per cell of a global grid (3600 mercator metres, ~2.2 km in Germany).
   The castle sits on the highest point of the cell (hills, ridges); its town lies on the nearest plain (gentle slope, low in the cell's
   relief), never on the hill. On flat land the town hugs the castle. Houses stand only in towns (plus a few farmsteads), so the
   land between is open. Terrain for the whole cell is loaded first (burgPrep), so every tile computes the same sites. */
const BURG_C = 3600, BURGS = new Map(); let BURG_CLR = [], HAMLETS = []; // HAMLETS (Runde 165): small house groups on river banks, this tile // castles of the tile being built: no trees inside
const BURG_A = ['Falken', 'Raben', 'Wolfs', 'Adler', 'Eber', 'Hirsch', 'Greifen', 'Löwen', 'Drachen', 'Eichen', 'Hohen', 'Schwarzen', 'Rot', 'Silber', 'Kron', 'Sturm', 'Bären', 'Habichts'],
  BURG_B = ['stein', 'fels', 'eck', 'berg', 'hagen', 'wart', 'horst', 'au', 'schild', 'stolz'];
function burgSite(i, j) {
  const key = i + ',' + j; if (BURGS.has(key)) return BURGS.get(key);
  let b = null;
  if (hashStr('burg' + key) < .72) {
    const S = [], N = 9; let hi = null, lo = Infinity;
    for (let a = 0; a < N; a++) for (let c = 0; c < N; c++) { const X = (i + .1 + .8 * a / (N - 1)) * BURG_C, Y = (j + .1 + .8 * c / (N - 1)) * BURG_C, h = TERRAIN_ON ? rawH(lx(X), lz(Y)) : 0;
      const q = { X, Y, h: h === null ? 0 : h }; S.push(q); if (!hi || q.h > hi.h + .01 || (Math.abs(q.h - hi.h) <= .01 && hashStr('bk' + a + c + key) > .5)) hi = q; if (q.h < lo) lo = q.h; }
    if (TERRAIN_ON) for (let a = -10; a <= 10; a++) for (let c = -10; c <= 10; c++) { const X = hi.X + a * 15 / O.c, Y = hi.Y + c * 15 / O.c, h = rawH(lx(X), lz(Y)); if (h !== null && h > hi.h) hi = { X, Y, h }; } // the summit itself, not the nearest coarse sample
    const relief = hi.h - lo; let site = hi, town = null;
    if (relief < 30) { site = S[Math.floor(hashStr('bs' + key) * S.length)]; const a = hashStr('bt' + key) * 6.283; town = { X: site.X + Math.cos(a) * 170 / O.c, Y: site.Y + Math.sin(a) * 170 / O.c }; }
    else { let bd = Infinity; const step = 25 / O.c;
      for (let a = 0; a < 25; a++) for (let c = 0; c < 25; c++) { const X = (i - .1 + 1.2 * a / 24) * BURG_C, Y = (j - .1 + 1.2 * c / 24) * BURG_C, x = lx(X), z = lz(Y), h = rawH(x, z); if (h === null) continue;
        if (h > lo + .4 * relief) continue; const hx1 = rawH(x + 25, z), hx0 = rawH(x - 25, z), hz1 = rawH(x, z + 25), hz0 = rawH(x, z - 25); if ([hx1, hx0, hz1, hz0].some(v => v === null)) continue;
        if (Math.max(Math.abs(hx1 - hx0), Math.abs(hz1 - hz0)) / 50 > .07) continue; // not flat enough
        const d = Math.hypot(X - site.X, Y - site.Y); if (d < bd) { bd = d; town = { X, Y }; } }
      if (!town) { const a = hashStr('bt' + key) * 6.283; town = { X: site.X + Math.cos(a) * 260 / O.c, Y: site.Y + Math.sin(a) * 260 / O.c }; } }
    const nm = 'Burg ' + BURG_A[Math.floor(hashStr('bn' + key) * BURG_A.length)] + BURG_B[Math.floor(hashStr('bm' + key) * BURG_B.length)];
    b = { X: site.X, Y: site.Y, tX: town.X, tY: town.Y, R: 300 + hashStr('br' + key) * 260, name: nm, key };
    if (realNear(site.X, site.Y, 6000 / O.c)) b = null; // Runde 163: a real castle nearby - no invented one
    hanseSnap(b);
  }
  BURGS.set(key, b); return b;
}
/* Runde 163: real castles and castle ruins from OSM (daten/burgen/<lat>_<lon>.json, werkzeuge/burgen.py; Germany): a castle stands
   where one stands or stood (Sparrenburg above Bielefeld); invented castles only where no real one lies within 6 km. The list is
   fixed, so every tile knows the same castles. Near-duplicates (several OSM objects of one castle) within 400 m count once. */
/* Runde 244: lighthouses (daten/leuchttuerme.json from OSM seamarks, werkzeuge/leuchttuerme.py): loaded once, kept as Mercator points */
/* Runde 342: bridge clearances of the federal waterways (WSV Inland ENC, werkzeuge/wsv_bruecken.py -> daten/wsv_bruecken.json:
   [lat, lon, clearance m, kind, name]) - loaded once, kept in a 200 m grid of Mercator cells */
let WSVB = null, WSVP = null; const WSVG = new Map(), wsvK = (X, Y) => Math.floor(X / 200) * 100003 + Math.floor(Y / 200);
function wsvLoad() { if (WSVP) return WSVP; WSVP = (async () => { try { const r = await fetch('daten/wsv_bruecken.json?v=1'); const A = r.ok ? await r.json() : []; WSVB = A;
    for (const a of A) { if (a[3] === 'o') continue; const m = merc(a[0], a[1]), k = wsvK(m.X, m.Y); let l = WSVG.get(k); if (!l) WSVG.set(k, l = []); l.push([m.X, m.Y, a[2]]); } } catch (e) { WSVB = []; } })(); return WSVP; }
function wsvAt(x, z, r) { if (!O || !WSVG.size) return null; const X = x / O.c + O.X0, Y = -z / O.c + O.Y0, R = r / O.c; let best = null; /* the highest clearance within r m (a fixed bridge, or a lift bridge when closed) */
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const l = WSVG.get(wsvK(X, Y) + a * 100003 + b); if (l) for (const q of l) if (Math.hypot(q[0] - X, q[1] - Y) < R && (best === null || q[2] > best)) best = q[2]; } return best; }
let LHS = null, LHP = null, ROOFID = 0;
if (!HELFER) setTimeout(() => lhLoad(), 0);
function lhLoad() { if (LHP) return LHP; LHP = (async () => { try { const r = await fetch('daten/leuchttuerme.json?v=2'); const A = r.ok ? await r.json() : [];
  LHS = A.map(a => { const m = merc(a[0], a[1]); return { X: m.X, Y: m.Y, H: a[2], ch: a[3], per: a[4], grp: a[5], rng: a[6], cols: a[7], sec: a[8], st: a[9], s: hashStr('lh' + a[0] + ',' + a[1]) }; }); } catch (e) { LHS = []; } })(); return LHP; }
/* a round tower, slightly tapered, in colour bands; gallery, glass lantern and a cap on top (y from the ground, lifted with the terrain) */
/* the footprint that is the lighthouse: the one under the point or the nearest within 15 m, under 400 m² (Helgoland: point beside the
   square tower, Westerhever: LoD2 cylinder) */
function lhFp(x, z) { let f = fpAt(x, z); if (f && f.p && Math.abs(ringArea(f.p)) < 400) return f; if (f) return null;
  for (const d of [4, 8, 12, 15]) for (let a = 0; a < 16; a++) { const q = fpAt(x + Math.cos(a / 16 * 6.2832) * d, z + Math.sin(a / 16 * 6.2832) * d); if (q && q.p && Math.abs(ringArea(q.p)) < 400) return q; } return null; }
function lhTower(G, x, z, y0, H, r0, cols, cap) {
  const N = 12, r1 = r0 * .64, nb = cols.length, P = (a, r, y) => [x + Math.cos(a) * r, y, z + Math.sin(a) * r];
  const ring = (ra, rb, ya, yb, col, n) => { for (let k = 0; k < n; k++) { const a0 = k / n * 6.2832, a1 = (k + 1) / n * 6.2832, am = (a0 + a1) / 2;
    G.quad(P(a1, ra, ya), P(a0, ra, ya), P(a0, rb, yb), P(a1, rb, yb), col, Math.cos(am), (ra - rb) / Math.max(.1, yb - ya), Math.sin(am)); } };
  for (let b = 0; b < nb; b++) ring(r0 + (r1 - r0) * b / nb, r0 + (r1 - r0) * (b + 1) / nb, y0 + H * b / nb, y0 + H * (b + 1) / nb, cols[b], N);
  const yg = y0 + H, rg = r1 + .9, DARK = hex('#2e3134'), GLASS = hex('#fff0b0'), circ = (r, n) => { const o = []; for (let k = 0; k < n; k++) o.push(x + Math.cos(-k / n * 6.2832) * r, z + Math.sin(-k / n * 6.2832) * r); return Float32Array.from(o); };
  ring(rg, rg, yg, yg + .35, DARK, N); G.flat([circ(rg, N)], yg + .35, DARK, 0, 0); ring(rg, rg, yg + .35, yg + 1.2, DARK, N); // gallery with railing
  const rl = Math.max(.9, r1 * .72), hl = Math.max(1.6, H * .07); ring(rl, rl, yg + .35, yg + .35 + hl, GLASS, 8); // lantern
  const yc = yg + .35 + hl, rc = rl + .25, ya = yc + rl * 1.1;
  for (let k = 0; k < 8; k++) { const a0 = k / 8 * 6.2832, a1 = (k + 1) / 8 * 6.2832, am = (a0 + a1) / 2, p0 = P(a0, rc, yc), p1 = P(a1, rc, yc); G.tri(p1[0], p1[1], p1[2], p0[0], p0[1], p0[2], x, ya, z, cap, Math.cos(am), .7, Math.sin(am)); }
  G.flat([circ(rc, 8)], yc, cap, 0, 0); return yg + .35 + hl * .55; }
/* Runde 245: models from the comparison with aerial views and Google Earth (stations, water towers, windmills, stadiums).
   MILLS / ARENAS persist (Mercator) so the LoD2 pass can give way to them as well. */
let STADV = 0; const STADP = new Map(); /* full-size pitches in stadium areas (Mercator) */
const PLATP = new Map(), RAILP = new Map(); /* Runde 248: points every 6 m along railway platforms / along tracks within 400 m of a station (Mercator) - the LoD2 pass finds station halls over them */
const MILLS = new Map(), ARENAS = new Map(), mX = x => x / O.c + O.X0, mY = z => -z / O.c + O.Y0;
function ptModels() { const out = []; if (LHS) for (const L of LHS) out.push([lx(L.X), lz(L.Y)]); for (const m of MILLS.values()) out.push([lx(m.X), lz(m.Y)]); return out; }
/* a flat blade (two faces) from point a along unit vector b (length L), width w across unit vector q */
function blade(G, a, b, q, L, w, col) { const P0 = (t, s2) => [a[0] + b[0] * t + q[0] * s2, a[1] + b[1] * t + q[1] * s2, a[2] + b[2] * t + q[2] * s2];
  const A = P0(.4, -w / 2), B = P0(.4, w / 2), C = P0(L, w / 2), D = P0(L, -w / 2), nx = b[1] * q[2] - b[2] * q[1], ny = b[2] * q[0] - b[0] * q[2], nz = b[0] * q[1] - b[1] * q[0];
  G.quad(A, B, C, D, col, nx, ny, nz); G.quad(D, C, B, A, col, -nx, -ny, -nz); }
/* tapered n-gon from radius r0 at y0 to r1 at y1 */
function taper(G, x, z, n, r0, r1, y0, y1, col, a0) { for (let k = 0; k < n; k++) { const a = a0 + k / n * 6.2832, b = a0 + (k + 1) / n * 6.2832, m = (a + b) / 2;
  G.quad([x + Math.cos(b) * r0, y0, z + Math.sin(b) * r0], [x + Math.cos(a) * r0, y0, z + Math.sin(a) * r0], [x + Math.cos(a) * r1, y1, z + Math.sin(a) * r1], [x + Math.cos(b) * r1, y1, z + Math.sin(b) * r1], col, Math.cos(m), (r0 - r1) / Math.max(.1, y1 - y0), Math.sin(m)); } }
function cone(G, x, z, n, r, y0, y1, col, a0) { for (let k = 0; k < n; k++) { const a = a0 + k / n * 6.2832, b = a0 + (k + 1) / n * 6.2832, m = (a + b) / 2;
  G.tri(x + Math.cos(b) * r, y0, z + Math.sin(b) * r, x + Math.cos(a) * r, y0, z + Math.sin(a) * r, x, y1, z, col, Math.cos(m), r / Math.max(.1, y1 - y0), Math.sin(m)); } }
/* Runde 554: tall things with a wide reach (rotor blades 50 m out) stand level: the ground geometry is laid onto the terrain vertex by vertex,
   so a vertex is first lowered by the terrain height there and raised by the one at the foot - on a slope the rotor stays straight */
function pinG(G, x0, z0) { if (!TERRAIN_ON) return G; const h0 = hAt(x0, z0), f = q => [q[0], q[1] + h0 - hAt(q[0], q[2]), q[2]];
  return { quad: (a, b, c, d, ...r) => G.quad(f(a), f(b), f(c), f(d), ...r), tri: (ax, ay, az, bx, by, bz, cx, cy, cz, ...r) => G.tri(ax, ay + h0 - hAt(ax, az), az, bx, by + h0 - hAt(bx, bz), bz, cx, cy + h0 - hAt(cx, cz), cz, ...r), flat: (...r) => G.flat(...r) }; }
/* Runde 554: wind turbine - white tapered tower (8 sides), nacelle, three blades; rotor diameter D and hub height H from OSM (rotor:diameter,
   height:hub), else D 82 m, H 1.15 D. All rotors of a region face the prevailing wind (west-south-west), the blade angle varies */
function windTurbine(G, x, z, D, H, seed) {
  /* Runde 555 (Nutzer: "da sind auch immer so Streifen dran"; AVV day marking, manufacturer papers): over 100 m total height three 6 m bands
     at each blade tip (red - grey - red) and a 2 m red band round the nacelle; over 150 m also a 3 m red ring on the tower at 40 m */
  const MARK = H + D / 2 > 100, RED = hex('#c8402e'), GRY = hex('#b9bcbb');
  const W = hex('#e9ebe9'), W2 = hex('#d4d7d6'), r0 = Math.max(1.6, D * .025 + .8), r1 = Math.max(1, r0 * .55), fx = -Math.cos(.35), fz = Math.sin(.35); /* rotor faces 250 degrees */
  for (let k = 0; k < 8; k++) { const a0 = k / 8 * 6.2832, a1 = (k + 1) / 8 * 6.2832, c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
    G.quad([x + c0 * r0, 0, z + s0 * r0], [x + c1 * r0, 0, z + s1 * r0], [x + c1 * r1, H, z + s1 * r1], [x + c0 * r1, H, z + s0 * r1], W, (c0 + c1) / 2, 0, (s0 + s1) / 2); }
  const nl = Math.max(5, D * .11), nh = Math.max(2.4, D * .035); obox2(G, x - fx * nl * .25, H - nh * .3, z - fz * nl * .25, nl, nh, nh, fx, fz, W, true);
  const hx = x + fx * nl * .3, hz = z + fz * nl * .3, hy = H + nh * .2, sx = -fz, sz = fx, R = D / 2, ph = seed * 6.2832;
  for (let b = 0; b < 3; b++) { const ang = ph + b * 2.0944, ca = Math.cos(ang), sa = Math.sin(ang), wr = Math.max(1, D * .035), wt = Math.max(.3, D * .006), nx = -sa, ny = ca;
    const P = (r, w) => [hx + sx * (ca * r + nx * w), hy + sa * r + ny * w, hz + sz * (ca * r + nx * w)];
    const wd = r => wr * .5 + (wt - wr * .5) * (r - 1) / (R - 1), seg = MARK ? [[1, R - 18, W], [R - 18, R - 12, RED], [R - 12, R - 6, GRY], [R - 6, R, RED]] : [[1, R, W]];
    for (const [ra, rb, c] of seg) for (const sg of [1, -1]) G.quad(P(ra, -wd(ra)), P(rb, -wd(rb)), P(rb, wd(rb)), P(ra, wd(ra)), c, fx * sg, 0, fz * sg); }
  if (MARK) { const bh = Math.min(2, nh * .6); obox2(G, x - fx * nl * .25, H - nh * .3 + (nh - bh) / 2, z - fz * nl * .25, nl + .12, bh, nh + .12, fx, fz, RED, true); } /* nacelle band */
  if (H + D / 2 > 150) for (let k = 0; k < 8; k++) { const a0 = k / 8 * 6.2832, a1 = (k + 1) / 8 * 6.2832, c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1), rA = r0 + (r1 - r0) * 40 / H + .05, rB = r0 + (r1 - r0) * 43 / H + .05;
    G.quad([x + c0 * rA, 40, z + s0 * rA], [x + c1 * rA, 40, z + s1 * rA], [x + c1 * rB, 43, z + s1 * rB], [x + c0 * rB, 43, z + s0 * rB], RED, (c0 + c1) / 2, 0, (s0 + s1) / 2); } /* tower ring at 40 m */
  beam3(G, hx, hy, hz, hx + fx * 1.5, hy, hz + fz * 1.5, Math.max(1.4, D * .03), W2); }
/* Runde 554: towers from OSM man_made: 1 telecommunication tower (concrete shaft, cabin at 0.62 H, antenna), 2 lattice mast, 3 observation
   tower, 4 chimney, 5 silo, 6 storage tank, 7 gas holder, 8 cooling tower, 9 bell tower, 10 other tower. Height from the tag, else a
   typical one; r the radius of a mapped outline. Returns the height (0: not drawn) */
function towerModel(G, x, z, kind, Ht, r, seed) {
  const CON = hex('#b9b6ae'), CON2 = hex('#a19e96'), RED = hex('#b8473b'), WH = hex('#e6e4de'), STL = hex('#7d8486'), ring = (y0, y1, ra, rb, col, n = 10) => { for (let k = 0; k < n; k++) { const a0 = k / n * 6.2832, a1 = (k + 1) / n * 6.2832, c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
    G.quad([x + c0 * ra, y0, z + s0 * ra], [x + c1 * ra, y0, z + s1 * ra], [x + c1 * rb, y1, z + s1 * rb], [x + c0 * rb, y1, z + s0 * rb], col, (c0 + c1) / 2, 0, (s0 + s1) / 2); } },
    lid = (y, ra, col, n = 10) => { for (let k = 0; k < n; k++) { const a0 = k / n * 6.2832, a1 = (k + 1) / n * 6.2832; G.tri(x, y, z, x + Math.cos(a0) * ra, y, z + Math.sin(a0) * ra, x + Math.cos(a1) * ra, y, z + Math.sin(a1) * ra, col, 0, 1, 0); } };
  if (kind === 1) { const H = Ht > 30 ? Ht : 140, rs = Math.max(3, H * .035), yc = H * .62; ring(0, yc, rs * 1.3, rs, CON); ring(yc, yc + H * .08, rs * 2.6, rs * 2.6, CON2); lid(yc + H * .08, rs * 2.6, CON2); G.flat([Float32Array.from(Array.from({ length: 10 }, (_, k) => [x + Math.cos(k / 10 * 6.2832) * rs * 2.6, z + Math.sin(k / 10 * 6.2832) * rs * 2.6]).flat())], yc, CON2, 0, 0, -1);
    ring(yc + H * .08, H * .8, rs * .8, rs * .7, CON); lid(H * .8, rs * .7, CON); for (let k = 0; k < 4; k++) beam3(G, x, H * .8 + k * H * .05, z, x, H * .8 + (k + 1) * H * .05, z, Math.max(.4, 1.2 - k * .25), k % 2 ? WH : RED); return H; }
  if (kind === 2) { const H = Ht > 5 ? Ht : 40, b = Math.max(1.2, H * .06), lev = Math.max(2, Math.round(H / Math.max(6, b * 1.6))), t = Math.max(.15, H * .004);
    const C = (y, i) => { const f = 1 - .75 * y / H, a = i * 1.5708 + .785; return [x + Math.cos(a) * b * f, y, z + Math.sin(a) * b * f]; };
    for (let i = 0; i < 4; i++) for (let l = 0; l < lev; l++) { const y0 = H * l / lev, y1 = H * (l + 1) / lev, A = C(y0, i), B = C(y1, i), A2 = C(y0, (i + 1) % 4), B2 = C(y1, (i + 1) % 4), col = H > 60 && l % 2 ? WH : H > 60 ? RED : STL;
      beam3(G, A[0], A[1], A[2], B[0], B[1], B[2], t * 1.5, col); beam3(G, A[0], A[1], A[2], B2[0], B2[1], B2[2], t, col); beam3(G, B[0], B[1], B[2], B2[0], B2[1], B2[2], t, col); } return H; }
  if (kind === 3) { const H = Ht > 4 ? Ht : 28, b = Math.max(2, r * .8 || 2.6), t = .35, lev = Math.max(2, Math.round(H / 5));
    for (let i = 0; i < 4; i++) { const a = i * 1.5708 + .785, a2 = a + 1.5708, f = .7; beam3(G, x + Math.cos(a) * b, 0, z + Math.sin(a) * b, x + Math.cos(a) * b * f, H, z + Math.sin(a) * b * f, t * 1.4, STL);
      for (let l = 1; l <= lev; l++) { const y = H * l / lev, g = 1 - (1 - f) * l / lev, y0 = H * (l - 1) / lev, g0 = 1 - (1 - f) * (l - 1) / lev; beam3(G, x + Math.cos(a) * b * g, y, z + Math.sin(a) * b * g, x + Math.cos(a2) * b * g, y, z + Math.sin(a2) * b * g, t, STL); beam3(G, x + Math.cos(a) * b * g0, y0, z + Math.sin(a) * b * g0, x + Math.cos(a2) * b * g, y, z + Math.sin(a2) * b * g, t * .8, STL); } }
    obox2(G, x, H, z, b * 1.9, .4, b * 1.9, 1, 0, hex('#8a6d4e'), true); return H + .4; }
  if (kind === 4) { const H = Ht > 8 ? Ht : 60, rs = Math.max(1.2, r || H * .03); ring(0, H, rs * 1.25, rs * .8, hashStr('ch' + seed) < .5 ? hex('#9b5b43') : CON); lid(H, rs * .8, hex('#3a3a3a')); return H; }
  if (kind === 5 || kind === 6 || kind === 7) { const rr = r > 1.5 ? r : kind === 7 ? 25 : kind === 6 ? 9 : 4, H = Ht > 2 ? Ht : kind === 7 ? Math.max(30, rr * 2.2) : kind === 6 ? Math.min(18, rr * 1.2) : Math.max(15, rr * 6), col = kind === 5 ? CON : kind === 6 ? WH : hex('#8d9890');
    ring(0, H, rr, rr, col, 14); lid(H, rr, kind === 5 ? CON2 : col, 14); if (kind === 7) for (let k = 1; k < 6; k++) ring(H * k / 6 - .3, H * k / 6 + .3, rr + .25, rr + .25, STL, 14); return H; }
  if (kind === 8) { const H = Ht > 20 ? Ht : 100, rb = Math.max(r || H * .4, H * .3), rw = rb * .62, rt = rb * .7; ring(0, H * .75, rb, rw, CON, 16); ring(H * .75, H, rw, rt, CON, 16); return H; }
  if (kind === 10) { const H = Ht > 4 ? Ht : 20, rs = Math.max(1.8, r || 2.5); ring(0, H, rs, rs * .85, CON, 8); lid(H, rs * .85, CON2, 8); return H; }
  return 0; }
/* windmill: 1 tower mill (tapered octagon, gallery on tall ones, cap, four sails), 2 post mill (dark wooden box on a trestle, sails),
   3 stump without sails. r and H from the footprint, else typical sizes. */
function millModel(G, x, z, kind, r, H, seed) {
  const SAIL = hex('#f2eee4'), SPAR = hex('#5a4a3a'), CAP = hex('#4b4845'), WOOD = hex('#4a3b2e'), dirA = seed * 6.2832, dx = Math.cos(dirA), dz = Math.sin(dirA);
  let hub, hubR;
  if (kind === 2) { const w = 4.4, d = 5.6, y0 = 2.6, y1 = 8.2; ground.box(x, 0, z, 1.2, y0, 1.2, WOOD);
    obox2(G, x, y0, z, d, y1 - y0, w, dx, dz, WOOD, true);
    for (const sg of [-1, 1]) G.quad([x - dx * d / 2 + dz * sg * w / 2, y1, z - dz * d / 2 - dx * sg * w / 2], [x + dx * d / 2 + dz * sg * w / 2, y1, z + dz * d / 2 - dx * sg * w / 2], [x + dx * d / 2, y1 + 1.6, z + dz * d / 2], [x - dx * d / 2, y1 + 1.6, z - dz * d / 2], CAP, dz * sg, .8, -dx * sg);
    hub = [x + dx * (d / 2 + .4), y1 - .6, z + dz * (d / 2 + .4)]; hubR = 9.5; }
  else { const wr = hashStr('mw' + seed), col = hex(wr < .45 ? '#f1ede4' : wr < .7 ? '#a8583f' : wr < .9 ? '#c9bda6' : '#4a4540'), r1 = r * .62; /* Runde 246: mostly white or rendered, brick, stone; tarred black rarely */
    taper(G, x, z, 8, r, r1, 0, H, col, .39);
    if (H > 14 && r > 4 && kind === 1) { /* Runde 246: gallery only on big mills */ taper(G, x, z, 8, r * 1.35, r * 1.35, H * .38, H * .38 + .3, WOOD, .39); G.flat([Float32Array.from([0, 1, 2, 3, 4, 5, 6, 7].flatMap(k => [x + Math.cos(-k / 8 * 6.2832) * r * 1.35, z + Math.sin(-k / 8 * 6.2832) * r * 1.35]))], H * .38 + .3, WOOD, 0, 0); }
    if (kind === 3) { G.flat([Float32Array.from([0, 1, 2, 3, 4, 5, 6, 7].flatMap(k => [x + Math.cos(-k / 8 * 6.2832 + .39) * r1, z + Math.sin(-k / 8 * 6.2832 + .39) * r1]))], H, CAP, 0, 0); return; }
    taper(G, x, z, 8, r1 + .3, r1 * .7, H, H + r1 * .7, CAP, .39); cone(G, x, z, 8, r1 * .7, H + r1 * .7, H + r1 * 1.1, CAP, .39);
    hub = [x + dx * (r1 + .8), H + r1 * .45, z + dz * (r1 + .8)]; hubR = Math.min(14, Math.max(7, H * .62)); }
  const up = [0, 1, 0], hz = [-dz, 0, dx];
  for (let k = 0; k < 4; k++) { const a = Math.PI / 4 + k * Math.PI / 2, b = [hz[0] * Math.cos(a), Math.sin(a), hz[2] * Math.cos(a)], q = [hz[0] * -Math.sin(a), Math.cos(a), hz[2] * -Math.sin(a)];
    blade(G, hub, b, q, hubR, .3, SPAR);
    const off = [hub[0] + q[0] * 1.25 + dx * .05, hub[1] + q[1] * 1.25, hub[2] + q[2] * 1.25 + dz * .05]; blade(G, off, b, q, hubR, 2.2, SAIL); /* Runde 246: wide light sails, seen from afar */ } }
/* water tower: shaft (footprint shrunk to 80 %), wider head (the footprint) and a pointed roof - colour from the map, else brick,
   render or concrete; height from the tag, else from the footprint (no 40 m chimneys on small rings) */
function waterTower(G, outer, H, seed, wall) {
  let cx = 0, cz = 0; const n = outer.length / 2; for (let i = 0; i < outer.length; i += 2) { cx += outer[i]; cz += outer[i + 1]; } cx /= n; cz /= n;
  const sc = (f) => { const o = []; for (let i = 0; i < outer.length; i += 2) o.push(cx + (outer[i] - cx) * f, cz + (outer[i + 1] - cz) * f); return o; };
  const WT = [hex('#9b5b43'), hex('#d8cdb5'), hex('#a4a6a3')], col = wall || WT[Math.floor(hashStr('wt' + seed) * 3)], ROOF = hex(hashStr('wr' + seed) < .5 ? '#4b4f55' : '#8a4a3a');
  const prism = (ring, y0, y1, c) => { for (let i = 0; i < ring.length; i += 2) { const j = (i + 2) % ring.length, mx = (ring[i] + ring[j]) / 2 - cx, mz = (ring[i + 1] + ring[j + 1]) / 2 - cz;
    G.quad([ring[j], y0, ring[j + 1]], [ring[i], y0, ring[i + 1]], [ring[i], y1, ring[i + 1]], [ring[j], y1, ring[j + 1]], c, mx, 0, mz); } };
  const shaft = sc(.78), y1 = H * .72, y2 = H * .9; prism(shaft, 0, y1, col); G.flat([Float32Array.from(outer)], y1, col, 0, 0); prism(Array.from(outer), y1, y2, col);
  for (let i = 0; i < outer.length; i += 2) { const j = (i + 2) % outer.length, mx = (outer[i] + outer[j]) / 2 - cx, mz = (outer[i + 1] + outer[j + 1]) / 2 - cz; G.tri(outer[j], y2, outer[j + 1], outer[i], y2, outer[i + 1], cx, H, cz, ROOF, mx, .6, mz); } }
/* arena bowl in the pitch frame: raked stands on four sides (trapezoids mitred at the corners), front wall, outer wall with a light band,
   a light roof ring over the stands, the pitch open */
function arenaBowl(G, A) { const W2 = (u, v, y) => [A.cx + u * A.c - v * A.s, y, A.cz + u * A.s + v * A.c];
  const SEATS = [hex('#2f4f8f'), hex('#a33a32'), hex('#3a3c40'), hex('#2f4f8f'), hex('#c9a227')], seat = SEATS[Math.floor(A.seed * SEATS.length)], seat2 = seat.map(v => v * .8);
  const WALL = hex('#4a4d52'), BAND = hex('#d9dcdd'), ROOF = hex('#e3e5e5'), CON = hex('#a7a49c'), UNDER = hex('#9a9c9e'), H = A.H, ou = A.ou, ov = A.ov, iu = A.iu, iv = A.iv;
  const Q = (a, b, c, d, col) => { const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2]; G.quad(a, b, c, d, col, uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx); };
  const sides = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([sv, su]) => (t, f, y) => { const in0 = su ? [su * iu, -iv + 2 * iv * t] : [-iu + 2 * iu * t, sv * iv], out0 = su ? [su * ou, -ov + 2 * ov * t] : [-ou + 2 * ou * t, sv * ov];
    return W2(in0[0] + (out0[0] - in0[0]) * f, in0[1] + (out0[1] - in0[1]) * f, y); });
  const rows = 6, yIn = 1.4, yOut = H - 5, gate = 3.5; /* Runde 245: an entrance (7 m) in the middle of every side, through stands and wall onto the pitch */
  const yAt = f => f <= .92 ? yIn + (yOut - yIn) * f / .92 : yOut + (H - yOut) * (f - .92) / .08;
  sides.forEach((P, si) => { const half = (si < 2 ? ou : ov), g = gate / (2 * half);
    for (const [ta, tb] of [[0, .5 - g], [.5 + g, 1]]) { const S2 = (t, f, y) => P(ta + (tb - ta) * t, f, y);
      for (let r2 = 0; r2 < rows; r2++) { const f0 = r2 / rows * .92, f1 = (r2 + 1) / rows * .92; Q(S2(0, f0, yAt(f0)), S2(1, f0, yAt(f0)), S2(1, f1, yAt(f1)), S2(0, f1, yAt(f1)), r2 % 2 ? seat : seat2); }
      Q(S2(0, 0, 0), S2(1, 0, 0), S2(1, 0, yIn), S2(0, 0, yIn), BAND);
      Q(S2(1, 1, 0), S2(0, 1, 0), S2(0, 1, H), S2(1, 1, H), WALL); Q(S2(1, 1.002, H - 3), S2(0, 1.002, H - 3), S2(0, 1.002, H - 2.4), S2(1, 1.002, H - 2.4), BAND);
      Q(S2(0, .92, yOut), S2(1, .92, yOut), S2(1, 1, H), S2(0, 1, H), CON); }
    for (const t of [.5 - g, .5 + g]) { const a = P(t, 0, 0), b = P(t, 1, 0), c = P(t, 1, H), d2 = P(t, .92, yOut), e = P(t, 0, yIn); Q(a, b, c, d2, CON); Q(a, d2, d2, e, CON); } // the cut faces of the passage
    const r0 = P(0, .3, H + .6), r1 = P(1, .3, H + .6), r3 = P(1, 1, H + .2), r4 = P(0, 1, H + .2); Q(r4, r3, r1, r0, ROOF); Q(r0, r1, r3, r4, UNDER); }); }
/* collision of a bowl: per side two blocks, the entrance free */
function arenaCollide(A, out, base) { const W2 = (u, v) => [A.cx + u * A.c - v * A.s, A.cz + u * A.s + v * A.c];
  for (const [sv, su] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const half = su ? A.ov : A.ou, g = 3.5 / (2 * half);
    for (const [ta, tb] of [[0, .5 - g], [.5 + g, 1]]) { const R = []; for (const [t, f] of [[ta, 0], [tb, 0], [tb, 1], [ta, 1]]) {
        const in0 = su ? [su * A.iu, -A.iv + 2 * A.iv * t] : [-A.iu + 2 * A.iu * t, sv * A.iv], out0 = su ? [su * A.ou, -A.ov + 2 * A.ov * t] : [-A.ou + 2 * A.ou * t, sv * A.ov];
        const [x, z] = W2(in0[0] + (out0[0] - in0[0]) * f, in0[1] + (out0[1] - in0[1]) * f); R.push(x, z); }
      out.push(4, base + A.H, base - 1, ...R); } } }
const REAL_CELLS = new Map(), REAL = [];
async function realLoad(lat, lon) {
  const k = Math.floor(lat) + '_' + Math.floor(lon); if (REAL_CELLS.has(k)) return REAL_CELLS.get(k);
  const pr = (async () => { let L = []; try { const r = await fetch('daten/burgen/' + k + '.json?v=2'); if (r.ok) L = await r.json(); } catch (e) { }
    L.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    for (const c of L) { const m = merc(c[0], c[1]); if (REAL.some(o => Math.hypot(o.X - m.X, o.Y - m.Y) * O.c < 400)) continue; REAL.push({ X: m.X, Y: m.Y, name: c[2], ruin: c[3], key: 'R' + c[0] + ',' + c[1] }); } })();
  REAL_CELLS.set(k, pr); return pr;
}
const realNear = (X, Y, r) => REAL.some(o => Math.hypot(o.X - X, o.Y - Y) < r);
/* Runde 166: real palaces ("s"), moated palaces ("w") and manors ("g") from OSM (daten/schloesser/<lat>_<lon>.json). A palace that is
   also in the castle list stays a castle (no double building); near-duplicates within 300 m count once. */
const SCHL_CELLS = new Map(), SCHL = [];
async function schlLoad(lat, lon) {
  const k = Math.floor(lat) + '_' + Math.floor(lon); if (SCHL_CELLS.has(k)) return SCHL_CELLS.get(k);
  const pr = (async () => { let L = []; try { const r = await fetch('daten/schloesser/' + k + '.json?v=1'); if (r.ok) L = await r.json(); } catch (e) { }
    L.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    for (const c of L) { const m = merc(c[0], c[1]); if (SCHL.some(o => Math.hypot(o.X - m.X, o.Y - m.Y) * O.c < 300)) continue; SCHL.push({ X: m.X, Y: m.Y, name: c[2], k: c[3], key: 'S' + c[0] + ',' + c[1] }); } })();
  SCHL_CELLS.set(k, pr); return pr;
}
/* Runde 167: old Hanse towns (daten/hanse.json, werkzeuge/hanse_pbf.py) are medieval towns by the same rules as the castle towns -
   houses, church in the middle, mills, roads only where people live - but at their real centre, larger, in brick (hz) and without
   a castle of their own. A castle within 3.5 km gets the Hanse town as its town (Sparrenburg → Bielefeld). */
let HANSE = null;
async function hanseLoad() { if (HANSE) return; HANSE = []; let L = []; try { const r = await fetch('daten/hanse.json?v=1'); if (r.ok) L = await r.json(); } catch (e) { }
  for (const c of L) { const m = merc(c[0], c[1]); HANSE.push({ X: m.X, Y: m.Y, name: c[2], key: 'H' + c[2], R: 650 + hashStr('hr' + c[2]) * 250 }); } }
function hanseSnap(b) { if (!b || !HANSE) return b; let best = null, bd = 3500 / O.c; for (const h of HANSE) { const d = Math.hypot(h.X - b.X, h.Y - b.Y); if (d < bd) { bd = d; best = h; } }
  if (best) { b.tX = best.X; b.tY = best.Y; b.R = best.R; b.hz = 1; } return b; }
function schlNear(x0, z0, x1, z1) { // palaces and manors of a box, local coordinates (not where a real castle stands)
  const out = []; for (const o of SCHL) { const x = lx(o.X), z = lz(o.Y); if (x < x0 - 60 || x > x1 + 60 || z < z0 - 60 || z > z1 + 60) continue;
    if (/villa/i.test(o.name) || REAL.some(c => Math.hypot(c.X - o.X, c.Y - o.Y) * O.c < 300)) continue; out.push({ x, z, name: o.name, k: o.k, key: o.key }); }
  return out;
}
function townFor(sX, sY, key, span) { // the nearest plain to a castle site: gentle slope, low in the local relief, never on the hill
  const hs = TERRAIN_ON ? rawH(lx(sX), lz(sY)) : 0; let lo = Infinity;
  if (TERRAIN_ON) for (let a = -4; a <= 4; a++) for (let c = -4; c <= 4; c++) { const h = rawH(lx(sX + a * span / 4), lz(sY + c * span / 4)); if (h !== null && h < lo) lo = h; }
  const relief = (hs === null ? 0 : hs) - lo; let town = null;
  if (!TERRAIN_ON || !(relief >= 30)) { const a = hashStr('bt' + key) * 6.283; return { X: sX + Math.cos(a) * 170 / O.c, Y: sY + Math.sin(a) * 170 / O.c }; }
  let bd = Infinity;
  for (let a = -12; a <= 12; a++) for (let c = -12; c <= 12; c++) { const X = sX + a * span / 11, Y = sY + c * span / 11, x = lx(X), z = lz(Y), h = rawH(x, z); if (h === null || h > lo + .4 * relief) continue;
    const hx1 = rawH(x + 25, z), hx0 = rawH(x - 25, z), hz1 = rawH(x, z + 25), hz0 = rawH(x, z - 25); if ([hx1, hx0, hz1, hz0].some(v => v === null)) continue;
    if (Math.max(Math.abs(hx1 - hx0), Math.abs(hz1 - hz0)) / 50 > .07) continue;
    const d = Math.hypot(X - sX, Y - sY); if (d < bd) { bd = d; town = { X, Y }; } }
  if (!town) { const a = hashStr('bt' + key) * 6.283; town = { X: sX + Math.cos(a) * 260 / O.c, Y: sY + Math.sin(a) * 260 / O.c }; }
  return town;
}
async function burgPrep(X0, Y0, X1, Y1) { // castles touching this box (plus a town radius): load the real list and the terrain, then fix their sites
  await hanseLoad();
  for (const h of HANSE) if (!BURGS.has(h.key) && h.X > X0 - 3000 / O.c && h.X < X1 + 3000 / O.c && h.Y > Y0 - 3000 / O.c && h.Y < Y1 + 3000 / O.c) BURGS.set(h.key, { X: h.X, Y: h.Y, tX: h.X, tY: h.Y, R: h.R, name: h.name, key: h.key, nb: 1, hz: 1 });
  { const pad = 9000 / O.c, a = Math.atan(Math.sinh((Y0 - pad) / 6378137)) * 180 / Math.PI, b = Math.atan(Math.sinh((Y1 + pad) / 6378137)) * 180 / Math.PI,
      c = (X0 - pad) / 6378137 * 180 / Math.PI, d = (X1 + pad) / 6378137 * 180 / Math.PI;
    for (let la = Math.floor(a); la <= Math.floor(b); la++) for (let lo = Math.floor(c); lo <= Math.floor(d); lo++) { await realLoad(la + .5, lo + .5); await schlLoad(la + .5, lo + .5); }
    const near = 1200 / O.c;
    for (const o of REAL) { if (BURGS.has(o.key) || o.X < X0 - near || o.X > X1 + near || o.Y < Y0 - near || o.Y > Y1 + near) continue;
      const span = 1500 / O.c; if (TERRAIN_ON) await ensureTerrain(lx(o.X - span * 1.1), lz(o.Y + span * 1.1), lx(o.X + span * 1.1), lz(o.Y - span * 1.1));
      const t = townFor(o.X, o.Y, o.key, span);
      BURGS.set(o.key, hanseSnap({ X: o.X, Y: o.Y, tX: t.X, tY: t.Y, R: 300 + hashStr('br' + o.key) * 260, name: o.name || (o.ruin ? 'Burg' : 'Burg'), key: o.key, real: 1 })); } }
  const m = 900 / O.c, i0 = Math.floor((X0 - m) / BURG_C), i1 = Math.floor((X1 + m) / BURG_C), j0 = Math.floor((Y0 - m) / BURG_C), j1 = Math.floor((Y1 + m) / BURG_C);
  for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { if (BURGS.has(i + ',' + j)) continue;
    if (TERRAIN_ON) await ensureTerrain(lx((i - .15) * BURG_C), lz((j + 1.15) * BURG_C), lx((i + 1.15) * BURG_C), lz((j - .15) * BURG_C));
    burgSite(i, j); }
}
function burgsNear(x0, z0, x1, z1) { // sites as local coordinates, for one tile
  const out = []; for (const b of BURGS.values()) { if (!b) continue; const x = lx(b.X), z = lz(b.Y), tx = lx(b.tX), tz = lz(b.tY);
    if (Math.min(x, tx) > x1 + 1000 || Math.max(x, tx) < x0 - 1000 || Math.min(z, tz) > z1 + 1000 || Math.max(z, tz) < z0 - 1000) continue; out.push({ x, z, tx, tz, R: b.R, name: b.name, key: b.key, nb: b.nb, hz: b.hz }); }
  return out;
}
function weltBauten(items, roads, collide, map, plazas, box, wet) {
  const out = WOUT, R = roads.filter(r => r.k === 'm' || (r.k === 'p' && r.w >= 5)), grid = new Map(), C = 24;
  for (const r of R) { const p = r.p; for (let i = 0; i + 3 < p.length; i += 2) { const x0 = Math.min(p[i], p[i + 2]), x1 = Math.max(p[i], p[i + 2]), z0 = Math.min(p[i + 1], p[i + 3]), z1 = Math.max(p[i + 1], p[i + 3]);
    if ((x1 - x0) * (z1 - z0) > 300 * 300) continue;
    for (let a = Math.floor(x0 / C); a <= Math.floor(x1 / C); a++) for (let b = Math.floor(z0 / C); b <= Math.floor(z1 / C); b++) { const k = a * 100003 + b; let l = grid.get(k); if (!l) grid.set(k, l = []); l.push(r, i); } } }
  const near = (x, z, md) => { let bd = md, bx = 0, bz = 0, bw = 0; const n = Math.ceil(md / C);
    for (let a = -n; a <= n; a++) for (let b = -n; b <= n; b++) { const l = grid.get((Math.floor(x / C) + a) * 100003 + Math.floor(z / C) + b); if (!l) continue;
      for (let k = 0; k < l.length; k += 2) { const p = l[k].p, i = l[k + 1], ax = p[i], az = p[i + 1], dx = p[i + 2] - ax, dz = p[i + 3] - az, l2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
        const px = ax + dx * t, pz = az + dz * t, d = Math.hypot(px - x, pz - z); if (d < bd) { bd = d; bx = px; bz = pz; bw = l[k].w; } } }
    return bd < md ? { d: bd, x: bx, z: bz, w: bw } : null; };
  const chosen = [], free = (x, z, r) => !chosen.some(c => Math.hypot(c.x - x, c.z - z) < Math.max(r, c.r));
  const put = (v, x, z, ry, t, sx, sy, sz, r) => { let y = weltBase(x, z); if (v === 'm_burg') for (let a = -19; a <= 19; a += 9.5) for (let b = -19; b <= 19; b += 9.5) y = Math.max(y, weltBase(x + a, z + b)); /* the castle floor: the highest ground under it, nothing pokes through */ out.push({ v, x, y, z, ry, sx: sx || 1, sy: sy || 1, sz: sz || 1, t: t || '' }); if (r) chosen.push({ x, z, r });
    if (v === 'm_burg') { // Runde 154: the castle collides piece by piece - rock base (walk on it), walls, towers, keep, hall; the gate stays open
      const c = Math.cos(ry), s = Math.sin(ry), rect = (x0, z0, x1, z1, h) => { const ring = []; for (const [u, v2] of [[x0, z0], [x1, z0], [x1, z1], [x0, z1]]) ring.push(x + u * c + v2 * s, z - u * s + v2 * c); collide.push(4, y + h, y - 30, ...ring); return ring; };
      map.blds.push(Float32Array.from(rect(-19, -19, 19, 19, .4)));
      for (const r of [[-17, -17, 17, -15, 9], [-17, -17, -15, 17, 9], [15, -17, 17, 17, 9], [-17, 15, -2.4, 17, 9], [2.4, 15, 17, 17, 9], [-6, 13, -2.4, 18.5, 13], [2.4, 13, 6, 18.5, 13],
        [-20.4, -20.4, -13.6, -13.6, 14], [13.6, -20.4, 20.4, -13.6, 14], [-20.4, 13.6, -13.6, 20.4, 14], [13.6, 13.6, 20.4, 20.4, 14], [-10, -12, -1, -3, 24], [3, -13, 13, 3, 10], [-13, 6, -6, 12, 4]]) rect(...r);
      // a stone stair from the gate down to the slope (castles on hills stand on a rock base above the ground in front)
      for (let v = 19; v < 70; v++) { const T = .4 - (v - 18) * .4, wx = x + (v + .5) * s, wz = z + (v + .5) * c, g = weltBase(wx, wz) - y; if (T <= g + .05) break;
        rect(-2.6, v, 2.6, v + 1, T); out.push({ v: 'm_stufe', x: wx, y: y + g, z: wz, ry, sx: 1, sy: T - g, sz: 1, t: '' }); }
      return; }
    const D = W_DIM[v.startsWith('c_turm') || v.startsWith('c_stufen') ? 'c_turm' : v]; if (!D) return;
    const w = D[0] * (sx || 1) / 2, d = D[1] * (sz || 1) / 2, c = Math.cos(ry), s = Math.sin(ry), ring = [];
    for (const [u, v2] of [[-w, -d], [w, -d], [w, d], [-w, d]]) ring.push(x + u * c + v2 * s, z - u * s + v2 * c);
    collide.push(4, D[2] * (sy || 1) + y, y, ...ring); map.blds.push(Float32Array.from(ring)); };
  // in front of the street: the model's front (+z) looks at the nearest street, set back to the street edge
  const front = (it, v, md) => { const nr = near(it.cx, it.cz, md); if (!nr) return null; const D = W_DIM[v]; let dx = nr.x - it.cx, dz = nr.z - it.cz; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
    const back = nr.w / 2 + D[1] / 2 + (v.startsWith('w_') ? 4.5 : 1.5); return { x: nr.x - dx * back, z: nr.z - dz * back, ry: Math.atan2(dx, dz), dx, dz }; };
  for (const it of items) { let cx = 0, cz = 0; for (let i = 0; i < it.p.length; i += 2) { cx += it.p[i]; cz += it.p[i + 1]; } it.cx = cx / (it.p.length / 2); it.cz = cz / (it.p.length / 2); it.ar = Math.abs(ringArea(it.p)); it.hs = hashStr('w' + it.cx.toFixed(1) + ',' + it.cz.toFixed(1)); }
  if (WELT === 'west') {
    const cand = [];
    for (const it of items) { if (it.ar < 40) continue; const n = W_WEST[it.poi] || (it.poi ? 'STORE' : null); cand.push({ it, n, pr: n ? (W_PRIO[n] || 3) + it.hs : it.ar > 120 ? it.hs * .5 : -1 }); }
    cand.sort((a, b) => b.pr - a.pr); let ns = 0;
    for (const c of cand) { if (c.pr < 0) break; const poi = !!c.n, sp = poi ? 34 : 70;
      const v = c.n === 'SALOON' ? 'w_saloon' : c.n === 'BANK' ? 'w_bank' : c.n === 'SHERIFF' ? 'w_sheriff' : c.n === 'HOTEL' ? 'w_hotel' : c.n === 'GENERAL STORE' ? 'w_store' : ['w_laden_a', 'w_laden_b', 'w_laden_c'][Math.floor(c.it.hs * 3)];
      const f = front(c.it, v, poi ? 28 : 22); if (!f || !free(f.x, f.z, sp)) continue;
      put(v, f.x, f.z, f.ry, c.n || W_GEN[Math.floor(c.it.hs * 7) % W_GEN.length], 1, 1, 1, sp);
      if (c.n === 'SALOON' && ns++ % 2 === 0) put('w_kutsche', f.x + f.dx * 14 - f.dz * 6, f.z + f.dz * 14 + f.dx * 6, f.ry + Math.PI / 2);
      if (poi && c.it.hs > .85) put(c.it.hs > .9 ? 'w_wasserturm' : 'w_windpumpe', f.x - f.dx * 14 + f.dz * 6, f.z - f.dz * 14 - f.dx * 6, c.it.hs * 6, '', 1, 1, 1, 10);
    }
  } else if (WELT === 'mittel') {
    const TW = box ? burgsNear(box[0], box[1], box[2], box[3]) : [];
    const townD = (x, z) => { let best = 9; for (const t of TW) { const d = Math.hypot(x - t.tx, z - t.tz) / t.R; if (d < best) best = d; } return best; }; // distance to the nearest town centre, in town radii
    const inTown = (x, z, hs) => { const d = townD(x, z); return d < .65 || (d < 1 && hs > (d - .65) / .35); };
    for (const t of TW) if (!t.nb && box && t.x >= box[0] && t.x < box[2] && t.z >= box[1] && t.z < box[3] && !wet(t.x, t.z)) { const rt = Math.atan2(t.tx - t.x, t.tz - t.z); let ry = rt, best = -Infinity; for (let k = 0; k < 16; k++) { const a = rt + k / 16 * 6.283, h = weltBase(t.x + Math.sin(a) * 32, t.z + Math.cos(a) * 32) - .02 * Math.min(k, 16 - k); if (h > best) { best = h; ry = a; } } // the gate looks down the gentlest side (towards the town when it is as gentle)
      const n0 = out.length; put('m_burg', t.x, t.z, ry, t.name, 1, 1, 1, 46); const o = out[n0]; o.tx = t.tx; o.tz = t.tz; o.R = t.R; BURG_CLR.push(t.x, t.z); } // gate towards the town; the town centre goes along (map)
    /* Runde 160: every town gets a windmill on the highest open ground just outside it and, where water is near, a watermill
       on the bank with its wheel towards the water */
    const inBox = (x, z) => box && x >= box[0] && x < box[2] && z >= box[1] && z < box[3];
    const offRoad = (x, z, r) => { const nr = near(x, z, r + 8); return !nr || nr.d > nr.w / 2 + r; };
    const forest = (x, z) => map.areas.some(a => a.k === 'f' && inPoly(x, z, a.rings[0])); // mills stand on open land
    /* Runde 166: palaces and manors. The worker fixes the base form (wings or pavilions, with or without moat; manor mirrored, 4 or 5
       bays) and passes it as it.f - the kit (mittel_bau.js) builds exactly that, so collision and look agree. Rects in the kit's
       Blender frame (x right, y back, front -y): [x0, y0, x1, y1, height]; three.js local = (x, -y). */
    const putGross = (v, x, z, ry, f, name) => {
      const c = Math.cos(ry), s = Math.sin(ry), L = [];
      if (v === 'm_schloss') { const FL = f[0] === 'f', wa = f[1] === 'w', W = FL ? 28.8 : 22.4, zi = wa ? .6 : 0, H = zi + 13;
        if (wa) { const IX = W / 2 + (FL ? 3.8 : 4.7), IY0 = -(6.4 + (FL ? 13.4 : 8.7)), IY1 = 6.4 + (FL ? 1.5 : 4.7), M = 6;
          L.push([-IX - M - 1, IY0 - M - 1, IX + M + 1, IY1 + M + 1, .02], [-IX, IY0, IX, IY1, zi], // ground, island
            [-IX - M, IY0 - M, -1.9, IY0, 1], [1.9, IY0 - M, IX + M, IY0, 1], [-IX - M, IY1, IX + M, IY1 + M, 1], [-IX - M, IY0, -IX, IY1, 1], [IX, IY0, IX + M, IY1, 1]); // moat
          for (let i = 0; i < 4; i++) { const y0 = IY0 - M - .3 + i * (M + .3) / 4; L.push([-1.9, y0, 1.9, y0 + (M + .3) / 4, .15 * (i + 1)]); } } // bridge in four low steps
        else L.push(FL ? [-16.4, -25, 16.4, 8.4, .02] : [-16.4, -17.8, 16.4, 11.6, .02]);
        if (FL) { L.push([-14.4, -6.4, 14.4, 6.4, H], [8, -16, 14.4, -6.4, H], [-14.4, -16, -8, -6.4, H]); if (wa) L.push([12.1, -18.3, 16.7, -13.7, H + 4], [-16.7, -18.3, -12.1, -13.7, H + 4]); }
        else L.push([-14.4, -9.6, 14.4, 9.6, H + 3]);
        L.push([-4.8, -7.2, 4.8, -6.4, H], [-1.8, -9.8, 1.8, -7.2, zi + 1.2]); }
      else { const sx = f[0] === 'l' ? -1 : 1, hw = +f[1] * 3.2, left = sx > 0 ? -23.2 : -20, right = sx > 0 ? 20 : 23.2, ys = sx > 0 ? -9.2 : -7.6, ys2 = sx > 0 ? -7.6 : -9.2;
        L.push([left - 1, -19.5, right + 1, 20.6, .02], [-hw / 2, 10, hw / 2, 19.6, 13], // ground, manor house
          sx > 0 ? [-23.2, -9.2, -12, 10, 11.6] : [12, -9.2, 23.2, 10, 11.6], sx > 0 ? [12, -7.6, 20, 10, 7] : [-20, -7.6, -12, 10, 7], // barn, stable
          [left, -12.25, -2.6, -11.75, 2.2], [2.6, -12.25, right, -11.75, 2.2], [left - .25, -12, left + .25, ys, 2.2], [right - .25, -12, right + .25, ys2, 2.2],
          [-12, 10, -hw / 2, 10.5, 2.2], [hw / 2, 10, 12, 10.5, 2.2]);
        if (f[2] === 't') L.push([-3.8, -14.5, -1.4, -9.5, 5.4], [1.4, -14.5, 3.8, -9.5, 5.4]); else L.push([-3.1, -12.45, -2.2, -11.55, 3], [2.2, -12.45, 3.1, -11.55, 3]); } // gatehouse or gate pillars
      const ring = (x0, y0, x1, y1) => { const R = []; for (const [u, w] of [[x0, -y1], [x1, -y1], [x1, -y0], [x0, -y0]]) R.push(x + u * c + w * s, z - u * s + w * c); return R; };
      const G = L[0]; let y = -Infinity; for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) { const u = G[0] + (G[2] - G[0]) * i / 4, w = -(G[1] + (G[3] - G[1]) * j / 4); y = Math.max(y, weltBase(x + u * c + w * s, z - u * s + w * c)); } // the floor: the highest ground under it
      out.push({ v, x, y, z, ry, sx: 1, sy: 1, sz: 1, t: name || '', f }); chosen.push({ x, z, r: v === 'm_schloss' ? 40 : 32 });
      for (const q of L) { const R = ring(q[0], q[1], q[2], q[3]); collide.push(4, y + q[4], y - 30, ...R); if (q[4] > 2) map.blds.push(Float32Array.from(R)); }
      for (let i = 0; i < 40; i++) { const v0 = -G[1] + i, T = .02 - (i + 1) * .4, wx = x + (v0 + .5) * s, wz = z + (v0 + .5) * c, g = weltBase(wx, wz) - y; if (T <= g + .05) break; // on a slope: a stone stair from the front down to the ground (like the castle)
        collide.push(4, y + T, y - 30, ...ring(-2.6, -(v0 + 1), 2.6, -v0)); out.push({ v: 'm_stufe', x: wx, y: y + g, z: wz, ry, sx: 1, sy: T - g, sz: 1, t: '' }); }
      for (const [u, w] of [[-14, -14], [14, -14], [14, 14], [-14, 14], [0, -18], [0, 18]]) BURG_CLR.push(x + u * c + w * s, z - u * s + w * c); // the estate stands in a clearing
      // Runde 167: outbuildings beside the estate (kit frame like L): manor chapel, carriage shed; palace chapel, orangery behind
      const sat = (v2, bx, by, rot) => { const X = x + bx * c - by * s, Z = z - bx * s - by * c; if (wet(X, Z) || !offRoad(X, Z, 4)) return; put(v2, X, Z, ry + rot, '', 1, 1, 1, 10); BURG_CLR.push(X, Z); };
      const hk = hashStr('sat' + Math.round(x) + ',' + Math.round(z));
      if (v === 'm_gutshof') { const sx = f[0] === 'l' ? -1 : 1; if (hk < .5) sat('m_kapelle', sx > 0 ? G[2] + 5 : G[0] - 5, -6, 0); if (hashStr('re' + hk) < .5) sat('m_remise', sx > 0 ? G[0] - 4.5 : G[2] + 4.5, 2, -sx * Math.PI / 2); }
      else { if (hk < .55) sat('m_kapelle', (hk < .27 ? -1 : 1) * (G[2] + 6), -2, 0); if (hashStr('or' + hk) < .6) sat('m_orangerie', 0, G[3] + 7, 0); }
    };
    for (const q of schlNear(box[0], box[1], box[2], box[3])) { if (!inBox(q.x, q.z) || wet(q.x, q.z) || !free(q.x, q.z, 36) || (q.k === 'g' && townD(q.x, q.z) < 1)) continue; // a manor is a country estate, never inside a town
      const nr = near(q.x, q.z, 90), t = TW.length ? TW.reduce((a, b) => Math.hypot(a.tx - q.x, a.tz - q.z) < Math.hypot(b.tx - q.x, b.tz - q.z) ? a : b) : null;
      const ry = nr ? Math.atan2(nr.x - q.x, nr.z - q.z) : t ? Math.atan2(t.tx - q.x, t.tz - q.z) : hashStr('sr' + q.key) * 6.283; // the front looks at the road (or the town)
      if (q.k === 'g') putGross('m_gutshof', q.x, q.z, ry, (hashStr('gs' + q.key) < .5 ? 'l' : 'r') + (hashStr('gn' + q.key) < .5 ? 4 : 5) + (hashStr('gt' + q.key) < .4 ? 't' : '-'), q.name);
      else putGross('m_schloss', q.x, q.z, ry, (hashStr('sf' + q.key) < .5 ? 'f' : 'p') + (q.k === 'w' || hashStr('sw' + q.key) < .25 ? 'w' : '-'), q.name); }
    for (const t of TW) {
      let best = null, bh = -Infinity;
      for (let k = 0; k < 12; k++) { const a = hashStr('wm' + t.key) * 6.283 + k / 12 * 6.283, d = t.R * (1.05 + .25 * hashStr('wd' + t.key + k)), x = t.tx + Math.cos(a) * d, z = t.tz + Math.sin(a) * d;
        if (!inBox(x, z) || wet(x, z) || !free(x, z, 22) || !offRoad(x, z, 6) || forest(x, z)) continue; const h = weltBase(x, z); if (h > bh) { bh = h; best = { x, z }; } }
      if (best) { const nr = near(best.x, best.z, 60); put('m_windmuehle', best.x, best.z, nr ? Math.atan2(nr.x - best.x, nr.z - best.z) : 0, '', 1, 1, 1, 22); BURG_CLR.push(best.x, best.z); }
      let wm = null, wd = Infinity;
      for (let ri = 0; ri < 6; ri++) for (let k = 0; k < 16; k++) { const a = k / 16 * 6.283, d = t.R * (.4 + ri * .18), x = t.tx + Math.cos(a) * d, z = t.tz + Math.sin(a) * d;
        if (!inBox(x, z) || wet(x, z) || !free(x, z, 16) || !offRoad(x, z, 5)) continue;
        for (let q = 0; q < 8; q++) { const b2 = q / 8 * 6.283, wx = x + Math.sin(b2) * 8, wz = z + Math.cos(b2) * 8; if (wet(wx, wz) && !wet(x + Math.sin(b2) * 4, z + Math.cos(b2) * 4)) { if (d < wd) { wd = d; wm = { x, z, ry: b2 }; } break; } } }
      if (wm) { put('m_wassermuehle', wm.x, wm.z, wm.ry, '', 1, 1, 1, 16); BURG_CLR.push(wm.x, wm.z); }
    }
    /* Runde 167: the church stands in the middle of the town, as it was - the nearest free spot to the centre, off the streets, tower to
       the west (altar east); the houses keep 26 m away, so a church square forms. Collision: nave and tower. */
    const kirche = (x, z, ry, hz) => { const n0 = out.length; put('m_kirche', x, z, ry, '', 1, 1, 1, 26); const o = out[n0]; if (hz) o.f = 'h'; const c = Math.cos(ry), s2 = Math.sin(ry), y = o.y;
      for (const [u0, v0, u1, v1, h] of [[-4.5, -8, 4.5, 8, 12], [-2.7, 8, 2.7, 13.4, hz ? 37 : 28]]) { const R = []; for (const [u, w] of [[u0, v0], [u1, v0], [u1, v1], [u0, v1]]) R.push(x + u * c + w * s2, z - u * s2 + w * c); collide.push(4, y + h, y, ...R); map.blds.push(Float32Array.from(R)); } };
    const kt = [];
    for (const t of TW) { if (!inBox(t.tx, t.tz) || kt.some(q => Math.hypot(q.x - t.tx, q.z - t.tz) < 250)) continue; let best = null;
      for (let r = 0; r <= 140 && !best; r += 6) { const n = Math.max(1, Math.round(r / 3)); for (let k = 0; k < n; k++) { const a = k / n * 6.283 + r * .1, x = t.tx + Math.cos(a) * r, z = t.tz + Math.sin(a) * r;
        if (wet(x, z) || !free(x, z, 26) || !offRoad(x, z, 10)) continue; best = { x, z }; break; } }
      if (best) { kirche(best.x, best.z, -Math.PI / 2, t.hz); kt.push(best); } }
    const ch = kt.length ? null : items.filter(it => (it.btype === 1 || it.poi === 'place_of_worship') && townD(it.cx, it.cz) < .8).sort((a, b) => b.ar - a.ar)[0];
    if (ch && ch.ar > 150) { const o = obb(ch.p); if (o) kirche(o.cx, o.cz, Math.atan2(o.c, o.s), false); }
    for (const pl of plazas.slice().sort((a, b) => Math.abs(ringArea(b)) - Math.abs(ringArea(a))).slice(0, 2)) { if (Math.abs(ringArea(pl)) < 600) break;
      let x = 0, z = 0; for (let i = 0; i < pl.length; i += 2) { x += pl[i]; z += pl[i + 1]; } x /= pl.length / 2; z /= pl.length / 2; if (!inPoly(x, z, pl) || !free(x, z, 18) || townD(x, z) > .8) continue;
      put('m_brunnen', x, z, 0, '', 1, 1, 1, 18); for (let k = 0; k < 5; k++) { const a = k / 5 * 6.283 + .4, sx = x + Math.cos(a) * 9, sz = z + Math.sin(a) * 9; if (inPoly(sx, sz, pl)) put(k % 2 ? 'm_stand_a' : 'm_stand_b', sx, sz, Math.atan2(x - sx, z - sz)); } }
    const farm = new Set(), isFarm = it => { const k = Math.floor(it.cx / 250) + ',' + Math.floor(it.cz / 250); if (farm.has(k) || hashStr('fh' + k) > .25 || it.ar < 60) return false; farm.add(k); return true; }; // farmsteads: at most one per 250 m cell, in a quarter of the cells
    const cand = items.filter(it => it !== ch && it.ar > 30 && (inTown(it.cx, it.cz, it.hs) || (it.farm = isFarm(it)))).map(it => ({ it, n: W_MITTEL[it.poi] || null })) /* Runde 154: only in towns, plus a few farmsteads */.map(c => Object.assign(c, { pr: (c.n === 'RATHAUS' ? 5 : c.n ? 2 : 0) + c.it.hs })).sort((a, b) => b.pr - a.pr);
    const used = {}, dg = new Map(), dk = (x, z) => Math.floor(x / 50) * 100003 + Math.floor(z / 50); // building density: dense old cores keep their houses close together
    for (const it of items) dg.set(dk(it.cx, it.cz), (dg.get(dk(it.cx, it.cz)) || 0) + 1);
    for (const c of cand) { let n = c.n; const dense = (dg.get(dk(c.it.cx, c.it.cz)) || 0) >= 9, sp = n ? 13 : dense ? 15 : 60; if (n && (used[n] || 0) >= (n === 'TAVERNE' ? 3 : 1)) n = null;
      const v = n === 'RATHAUS' ? 'm_rathaus' : n === 'TAVERNE' ? 'm_taverne' : n ? (c.it.hs < .5 ? 'm_laden_a' : 'm_laden_b') : ['m_haus_a', 'm_haus_b', 'm_haus_c', 'm_haus_d'][Math.floor(c.it.hs * 4)];
      if (c.it.farm) { const f = front(c.it, 'm_bauernhaus', 30); if (!f || !free(f.x, f.z, 20) || !inBox(f.x, f.z)) continue; // Runde 166: a building on the tile edge is in both tiles - only the tile that holds the farm builds it // Runde 160: a farmstead - farmhouse to the road, barn beside it, set back
        if (hashStr('gh' + c.it.hs) < .2 && !forest(f.x, f.z)) { const gx = f.x - f.dx * 14.7, gz = f.z - f.dz * 14.7; // Runde 166: every fifth farmstead on open land is a manor, its gate to the road
          if (free(gx, gz, 34) && ![[0, 0], [20, 0], [-20, 0], [0, 20], [0, -20]].some(([a, b]) => wet(gx + a, gz + b))) { putGross('m_gutshof', gx, gz, f.ry, (hashStr('gs' + c.it.hs) < .5 ? 'l' : 'r') + (hashStr('gn' + c.it.hs) < .5 ? 4 : 5) + (hashStr('gt' + c.it.hs) < .4 ? 't' : '-'), ''); continue; } }
        put('m_bauernhaus', f.x, f.z, f.ry, '', 1, 1, 1, 12); const sd = hashStr('fs' + c.it.hs) < .5 ? -1 : 1, rx = Math.cos(f.ry), rz = -Math.sin(f.ry);
        const bx = f.x + rx * sd * 11 - f.dx * 5, bz = f.z + rz * sd * 11 - f.dz * 5; if (!forest(f.x, f.z) && free(bx, bz, 12) && !wet(bx, bz) && offRoad(bx, bz, 7)) { put('m_scheune', bx, bz, f.ry + sd * Math.PI / 2, '', 1, 1, 1, 12); BURG_CLR.push((f.x + bx) / 2, (f.z + bz) / 2); } continue; } // in a wood: just the house (forester), no barn
      const f = front(c.it, v, 22); if (!f || !free(f.x, f.z, sp)) continue; if (n) used[n] = (used[n] || 0) + 1; put(v, f.x, f.z, f.ry, n || '', 1, 1, 1, sp); }
    for (const h of HAMLETS) { const n = h.n; // Runde 165: a hamlet - houses in a loose ring, fronts to its little green
      if (n >= 4 && !wet(h.x, h.z) && free(h.x, h.z, 10) && hashStr('hk' + Math.round(h.x)) < .7) put('m_kapelle', h.x, h.z, Math.atan2(h.fx, h.fz), '', 1, 1, 1, 9); // Runde 167: a chapel on the green
      for (let i = 0; i < n; i++) { const a = Math.atan2(h.fz, h.fx) + Math.PI + (i - (n - 1) / 2) * .9, r = 16 + hashStr('hr' + i + Math.round(h.x)) * 6, x = h.x + Math.cos(a) * r, z = h.z + Math.sin(a) * r;
        const v = ['m_haus_a', 'm_haus_b', 'm_haus_c', 'm_haus_d'][Math.floor(hashStr('hv' + i + Math.round(h.z)) * 4)]; if (!free(x, z, 12) || wet(x, z)) continue; put(v, x, z, Math.atan2(h.x - x, h.z - z), '', 1, 1, 1, 12); } }
    // the town is a town even where today there are few buildings: houses along its streets, dense in the core, thinning out
    for (const t of TW) { for (const r of R) { if (r.k !== 'm' || r.b || r.a || r.t) continue;
      sampleLineDir(r.p, 15, (x, z, dx, dz) => { const d = Math.hypot(x - t.tx, z - t.tz) / t.R; if (d > .8) return;
        for (const sd of [-1, 1]) { const hs = hashStr('mh' + x.toFixed(0) + ',' + z.toFixed(0) + sd); if (hs > 1.15 - d) continue;
          const v = ['m_haus_a', 'm_haus_b', 'm_haus_c', 'm_haus_d'][Math.floor(hashStr('mv' + x.toFixed(0) + z.toFixed(0) + sd) * 4)], D = W_DIM[v], o = r.w / 2 + D[1] / 2 + 1.5;
          const hx = x - dz * o * sd, hz = z + dx * o * sd; if (!free(hx, hz, 13) || wet(hx, hz)) continue; const nr = near(hx, hz, o + 4); if (nr && nr.d < nr.w / 2 + D[1] / 2) continue; // not on another street
          put(v, hx, hz, Math.atan2(dz * sd, -dx * sd), '', 1, 1, 1, 13); } }); } }
    if (TW.some(t => t.hz)) for (const it of out) if (/^m_(haus|laden|taverne|rathaus)/.test(it.v)) { let bt = null, bd = 1.25; for (const t of TW) { const d = Math.hypot(it.x - t.tx, it.z - t.tz) / t.R; if (d < bd) { bd = d; bt = t; } } if (bt && bt.hz) it.f = 'h'; } // Runde 167: brick houses in Hanse towns
  } else if (WELT === 'cyber') {
    const n = items.length, par = items.map((_, i) => i), fd = i => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { const a = items[i], b = items[j]; if (a.minx - 2 < b.maxx + 2 && b.minx - 2 < a.maxx + 2 && a.minz - 2 < b.maxz + 2 && b.minz - 2 < a.maxz + 2) par[fd(i)] = fd(j); }
    const groups = new Map(); items.forEach((it, i) => { const k = fd(i); let g = groups.get(k); if (!g) groups.set(k, g = []); g.push(it); });
    let pi = 0;
    for (const bs of groups.values()) { const A = bs.reduce((s2, b) => s2 + b.ar, 0); if (A <= 60) continue;
      const pts = []; for (const b of bs) for (let i = 0; i < b.p.length; i++) pts.push(b.p[i]); const o = obb(Float32Array.from(pts)); if (!o) continue;
      const named = (bs.find(b => W_CYBER[b.poi]) || {}).poi, nx = Math.max(1, Math.round(o.w / 55)), nz = Math.max(1, Math.round(o.d / 55));
      for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) { const u = (i + .5) / nx * o.w - o.w / 2, v = (j + .5) / nz * o.d - o.d / 2, x = o.cx + u * o.c - v * o.s, z = o.cz + u * o.s + v * o.c, k = hashStr('c' + x.toFixed(1) + z.toFixed(1));
        if (nx * nz > 1 && k < .4) continue;
        const cw = o.w / nx, cd = o.d / nz, w = Math.max(10, Math.min(22, cw - 8)), d = Math.max(10, Math.min(22, cd - 8)), H = Math.min(150, 35 + Math.sqrt(cw * cd) * 1.6 + k * 55);
        const t = named && (i + j === 0 || k > .5) ? W_CYBER[named] : W_POOL[pi++ % W_POOL.length];
        const nr = near(x, z, 80), ry = nr ? Math.atan2(nr.x - x, nr.z - z) : Math.atan2(o.c, o.s);
        put(['c_turm_a', 'c_turm_b', 'c_turm_c', 'c_stufen_a', 'c_stufen_b'][Math.floor(k * 5)], x, z, ry, t, w / 16, H / 100, d / 16, 0); } }
    let lc = 0; for (const r of R) { if (r.k !== 'm' || r.w < 5) continue; sampleLineDir(r.p, 30, (x, z, dx, dz) => { const sd = lc % 2 ? 1 : -1, o = r.w / 2 + 1.2; put(lc++ % 2 ? 'c_laterne_a' : 'c_laterne_b', x - dz * o * sd, z + dx * o * sd, Math.atan2(dz * sd, -dx * sd));
      if (lc % 9 === 0) { const y = weltBase(x, z) + 24 + hashStr('h' + lc) * 50; out.push({ v: lc % 18 ? 'c_auto_a' : 'c_auto_b', x, y, z, ry: Math.atan2(dx, dz), sx: 1, sy: 1, sz: 1, t: '' }); }
      if (lc % 23 === 0) put(lc % 46 ? 'c_ramen' : 'c_holo', x - dz * (o + 3) * -sd, z + dx * (o + 3) * -sd, Math.atan2(-dz * sd, dx * sd), lc % 46 ? 'RAMEN' : W_POOL[lc % W_POOL.length]); }); }
  }
}
function buildMVT(layers, tx, ty, l2tiles, osm, opt) { /* opt (Runde 340): { stuecke: true } only the bridge pieces (helper); { komp: [keys] } the tiles of its bridge structures */
  const bauP = (f, txt) => { if (!opt || !opt.stuecke) bauMeld(tx + '/' + ty, f, txt); }; /* Runde 480: progress of this tile for the loading bar */
  WOUT = WELT === 'heute' ? null : []; BURG_CLR = []; HAMLETS = [];
  osm = osm || { blds: [], pts: [] };
  const synthLamps = osm.pts.filter(p => p.t === 6).length < 5; // invent street lamps only where OSM has none
  const strIdx = new Map(), STS = { lines: 0, wset: 0, swset: 0, dw: 0 }; // OSM street pieces by 16 m cell (each segment in every cell it passes, +8 m)
  for (const s of (osm.streets || [])) { const P = s.pts; for (let i = 0; i + 3 < P.length; i += 2) { const x0 = Math.min(P[i], P[i + 2]) - 8, x1 = Math.max(P[i], P[i + 2]) + 8, z0 = Math.min(P[i + 1], P[i + 3]) - 8, z1 = Math.max(P[i + 1], P[i + 3]) + 8;
    if ((x1 - x0) * (z1 - z0) > 400 * 400) continue; for (let a = Math.floor(x0 / 16); a <= Math.floor(x1 / 16); a++) for (let b = Math.floor(z0 / 16); b <= Math.floor(z1 / 16); b++) { const k = a * 100003 + b; let l = strIdx.get(k); if (!l) strIdx.set(k, l = []); l.push([s, i]); } } }
  const rdir = new Map(), rdk = (x, z) => Math.floor(x / 8) * 100003 + Math.floor(z / 8); // road direction samples for crossings
  const roadAt = (x, z) => { let best = null, bd = 64; const ix = Math.floor(x / 8), iz = Math.floor(z / 8);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const arr = rdir.get((ix + a) * 100003 + iz + b); if (!arr) continue;
      for (const s of arr) { const d = (s[0] - x) ** 2 + (s[1] - z) ** 2; if (d < bd) { bd = d; best = s; } } } return best; };
  const n = 1 << Z, ext0 = 4096;
  /* Runde 47 (phone test Koblenz Hohenfelder Strasse: traffic lights in the middle of the road): things moved to "the kerb" of the nearest
     street line can land on the next carriageway (dual carriageways, turning lanes, junctions). onRoad: any carriageway here;
     kerbFree: push the point further out along (nx, nz) until it stands on none, at most 8 m - else null (the thing is left out) */
  const onRoad = (x, z) => { const ix = Math.floor(x / 8), iz = Math.floor(z / 8);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const arr = rdir.get((ix + a) * 100003 + iz + b); if (!arr) continue;
      for (const s of arr) { if (s[4] < 2.5) continue; /* paths */ const ex = x - s[0], ez = z - s[1], along = Math.abs(ex * s[2] + ez * s[3]), across = Math.abs(-ex * s[3] + ez * s[2]); if (along < 1.2 && across < s[4] / 2 + .25) return true; } }
    return false; };
  const kerbFree = (x, z, nx, nz) => { if (self.KERBOFF) return [x, z]; for (let k = 0; k <= 16; k++) { const px = x + nx * k * .5, pz = z + nz * k * .5; if (!onRoad(px, pz)) return [px, pz]; } return null; };
  const mk = ext => (x, y) => { const X = (tx + x / ext) / n * WORLD - HALF, Y = HALF - (ty + y / ext) / n * WORLD; return [lx(X), lz(Y)]; };
  const brRings = [] /* Runde 320 */, brOutG = new Geo(), OUTL = [] /* Runde 325: outlines of whole bridges and their main line */, ground = new Geo(), brAreaG = new Geo() /* Runde 299: walking areas on bridges, laid on the nearest deck */, pierG = new Geo() /* Runde 294: jetties and pontoons, laid on the water level, not the ground */, bridgeG = new Geo(), waterG = new Geo(), poolG = new Geo() /* Runde 263: see-through surface of outdoor pools */, bedG = new Geo() /* Runde 264: bed of rivers and lakes */, glow = new Geo(), buckets = new Map(), collide = [], names = [], nameIdx = new Map(), samples = [], spawn = [], start = [], sqNames = [], pedNames = new Set();
  /* Runde 430 (street ribbons): with the ground grid the street ribbons are not cut and laid like areas - they are kept as lines and built
     later along the grid (rasterGround: cross sections every 4 m, heights straight from the grid). Without the grid: drawn as before */
  const ribG = TERRAIN_ON ? (ground.ribs = []) : null, RIB = (G, l, w, y, c, inner, lift) => { if (G === ground && ribG) ribG.push([l, w, y, c, 0, inner || 0]); else if (G === bridgeG && ribG) (ground.bribs = ground.bribs || []).push([l, w, y, c, 0, inner || 0, lift || 0, bridgeG.tagNow]); else ribbon(G, l, w, y, c); };
  { const c0 = mk(ext0)(0, 0), c1 = mk(ext0)(ext0, ext0); ground.tileBox = [Math.min(c0[0], c1[0]), Math.min(c0[1], c1[1]), Math.max(c0[0], c1[0]), Math.max(c0[1], c1[1])]; } // Runde 186: areas end at the tile edge
  /* Runde 335: one tile-edge test for everything a tile builds alone (areas, signs, lighthouses, playgrounds, graves, memorials, markers) */
  const TBX = ground.tileBox, inTB = (x, z) => x >= TBX[0] && x <= TBX[2] && z >= TBX[1] && z <= TBX[3];
  bauP(0.34, 'Lese Straßen und Flächen');
  const map = { areas: [], roads: [], blds: [] };
  /* Runde 356 (Nutzer, Ornbau Altstadt: houses reach into the lanes): a street without a mapped width got its class standard (living street
     5 m, minor 6 m) - in old towns wider than the gap between the houses. The footprints of this tile come in only after the streets,
     so they are gathered here first (8 m cells); fitLocal measures the free room beside a street line (see the road loop) */
  const GASSBAU = (self.GASSN = (self.GASSN || 0) + 1); /* Runde 359: one candidate list per build of this tile */ const PAVEL = []; /* Runde 361: streets without sidewalks whose front strip up to the houses is paved */
  const HSG = new Map(); { const BL = layers.building; if (BL) { const toB = mk(BL.extent || ext0);
    for (const rng of BL.feats) { const f = readFeature(BL, rng); if (f.type !== 3) continue; const ln = geomLines(f, toB)[0]; if (!ln || ln.length < 6) continue;
      let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; for (let i = 0; i < ln.length; i += 2) { a = Math.min(a, ln[i]); b = Math.max(b, ln[i]); c = Math.min(c, ln[i + 1]); d = Math.max(d, ln[i + 1]); }
      const it = { p: ln, a, b, c, d }; for (let i = Math.floor(a / 8); i <= Math.floor(b / 8); i++) for (let j = Math.floor(c / 8); j <= Math.floor(d / 8); j++) { const k = i * 100003 + j; let l = HSG.get(k); if (!l) HSG.set(k, l = []); l.push(it); } } } }
  const inBld = (x, z) => { for (const it of (HSG.get(Math.floor(x / 8) * 100003 + Math.floor(z / 8)) || [])) if (x >= it.a && x <= it.b && z >= it.c && z <= it.d && inPoly(x, z, it.p)) return true; return !!fpAt(x, z) || l2In(x, z); /* Runde 359: LoD2 plans loaded so far */ };
  /* Runde 426 (load time: building one Bielefeld tile took 7.7 s, 15 million house tests of it here - every street point walked out to the houses
     in 25 cm steps on both sides): the first house along a ray from d0 in steps st up to d1 - looked for in steps four times as long, and only
     before the first hit in the fine steps (the same answer, unless a house is thinner than one long step) */
  const firstBld = (x, z, nx, nz, d0, d1, st) => { const S4 = st * 4; let prev = d0 - st; for (let c = d0; c <= d1 + 1e-9; c += S4) { if (inBld(x + nx * c, z + nz * c)) { for (let f = prev + st; f < c - 1e-9; f += st) if (inBld(x + nx * f, z + nz * f)) return f; return c; } prev = c; }
    for (let f = prev + st; f <= d1 + 1e-9; f += st) if (inBld(x + nx * f, z + nz * f)) return f; return Infinity; };
  /* Runde 359 (Google Earth, Ornbau St. Jakob: a line along the church wall with a 15 m square on its other side was narrowed to 3.2 m -
     "twice the distance to the one house" assumed the line in the middle): a house on one side moves the street, only houses on both narrow it */
  /* Runde 360 (Nutzer, Ornbau Altstadt: "einige Haeuser reichen noch deutlich in die Strassen"): one shift for a whole line missed the corners
     of long winding streets (one line there runs 350 m). fitLocal: the line is resampled every 2 m; at each point the distance to the first
     house on each side, per side the lower quartile within 8 m before and after. The shift is worked out per point (away from a house on one
     side, into the middle between houses on both), smoothed over 4 m; the end points move at most 1 m (Runde 361: before, the shift faded out over the last 4 m); the width is narrowed
     once for the whole line, where houses stand on both sides along a fifth of it (lower quartile of those corridors, at least 3 m) */
  const fitLocal = (line, w) => { const S = []; for (let i = 0; i + 3 < line.length; i += 2) { const x0 = line[i], z0 = line[i + 1], L = Math.hypot(line[i + 2] - x0, line[i + 3] - z0); if (L < .1) continue; const ux = (line[i + 2] - x0) / L, uz = (line[i + 3] - z0) / L, n = Math.max(1, Math.round(L / 2));
      for (let k = 0; k < n; k++) S.push([x0 + ux * L * k / n, z0 + uz * L * k / n, ux, uz]); }
    S.push([line[line.length - 2], line[line.length - 1], S.length ? S[S.length - 1][2] : 1, S.length ? S[S.length - 1][3] : 0]); const N = S.length; if (N < 3) return null;
    const RL = [], RR = []; for (const [x, z, ux, uz] of S) { const l = firstBld(x, z, -uz, ux, .25, w / 2 + 2.5, .25), r = firstBld(x, z, uz, -ux, .25, w / 2 + 2.5, .25); RL.push(l); RR.push(r); }
    const q = (A, i) => { const v = []; for (let j = Math.max(0, i - 4); j <= Math.min(N - 1, i + 4); j++) if (A[j] < Infinity) v.push(A[j]); if (v.length < 3) return Infinity; v.sort((u, t) => u - t); return v[Math.floor(v.length * .25)] - .3; };
    const LQ = [], RQ = [], cor = []; for (let i = 0; i < N; i++) { LQ.push(q(RL, i)); RQ.push(q(RR, i)); if (LQ[i] < Infinity && RQ[i] < Infinity) cor.push(LQ[i] + RQ[i]); }
    let nw = w; if (cor.length >= N / 5) { cor.sort((u, t) => u - t); nw = Math.max(3, Math.min(w, cor[Math.floor(cor.length * .25)])); }
    const SH = LQ.map((lq, i) => { const rq = RQ[i]; if (lq === Infinity && rq === Infinity) return 0; const lo = nw / 2 - lq, hi = rq - nw / 2; const sh = lo <= 0 && hi >= 0 ? 0 : lo > 0 && hi < 0 ? (lo + hi) / 2 : lo > 0 ? lo : hi; return Math.max(-2.5, Math.min(2.5, sh)); });
    const SM = SH.map((_, i) => { let a = 0, c = 0; for (let j = Math.max(0, i - 2); j <= Math.min(N - 1, i + 2); j++) { a += SH[j]; c++; } return a / c; });
    let any = false; const out = new Float32Array(N * 2); for (let i = 0; i < N; i++) { const f = i > 0 && i < N - 1 ? 1 : Math.min(1, 1 / (Math.abs(SM[i]) || 1)), sh = SM[i] * f; /* Runde 361 (Nutzer, Ornbau fork: corners 1 m in the street right after the junction, cars scraped them and the player got stuck): the ends move too, at most 1 m - the ribbons of a junction overlap more than that */ if (Math.abs(sh) > .1) any = true; const [x, z, ux, uz] = S[i]; out[i * 2] = x + uz * sh; out[i * 2 + 1] = z - ux * sh; }
    return { w: nw, line: any ? out : null }; };
  /* Runde 165: medieval countryside - streets only where people live (towns, farmsteads, hamlets) plus the through roads that join
     the settlements; the land between becomes forest with clearings, real brooks and lakes stay */
  let MED = null;
  if (WELT === 'mittel') { const c0 = mk(ext0)(0, 0), c1 = mk(ext0)(ext0, ext0), bx = [Math.min(c0[0], c1[0]), Math.min(c0[1], c1[1]), Math.max(c0[0], c1[0]), Math.max(c0[1], c1[1])];
    const TW = burgsNear(bx[0], bx[1], bx[2], bx[3]), farms = [], fseen = new Set();
    const townD = (x, z) => { let b = 9; for (const t of TW) { const d = Math.hypot(x - t.tx, z - t.tz) / t.R; if (d < b) b = d; } return b; };
    const BL = layers.building; if (BL) { const toB = mk(BL.extent || ext0);
      for (const rng of BL.feats) { const f = readFeature(BL, rng); if (f.type !== 3) continue; const ln = geomLines(f, toB)[0]; if (!ln || ln.length < 6) continue;
        let x = 0, z = 0; for (let i = 0; i < ln.length; i += 2) { x += ln[i]; z += ln[i + 1]; } x /= ln.length / 2; z /= ln.length / 2;
        const k = Math.floor(x / 250) + ',' + Math.floor(z / 250); if (fseen.has(k) || hashStr('fh' + k) > .25 || townD(x, z) < 1) continue; fseen.add(k); farms.push(x, z); } }
    const SC = schlNear(bx[0], bx[1], bx[2], bx[3]), vn = (x, z) => { const S = 160, i = Math.floor(x / S), j = Math.floor(z / S), u = x / S - i, v = z / S - j, h = (a, b) => hashStr('fw' + a + ',' + b), su = u * u * (3 - 2 * u), sv = v * v * (3 - 2 * v);
      return (h(i, j) * (1 - su) + h(i + 1, j) * su) * (1 - sv) + (h(i, j + 1) * (1 - su) + h(i + 1, j + 1) * su) * sv; };
    MED = { box: bx, TW, townD, farms, vn, ponds: [], near: (x, z, r) => { for (let i = 0; i < farms.length; i += 2) if ((farms[i] - x) ** 2 + (farms[i + 1] - z) ** 2 < r * r) return true; for (const h of HAMLETS) if ((h.x - x) ** 2 + (h.z - z) ** 2 < r * r) return true;
      for (const q of SC) if ((q.x - x) ** 2 + (q.z - z) ** 2 < (r + 30) ** 2) return true; return false; } }; }
  ground.spr = []; // trees and bushes as sprites
  if (false) { // (meadow is now built at the end, cut out over water)
    const c0 = mk(ext0)(0, 0), c1 = mk(ext0)(ext0, ext0), x0 = Math.min(c0[0], c1[0]), x1 = Math.max(c0[0], c1[0]), z0 = Math.min(c0[1], c1[1]), z1 = Math.max(c0[1], c1[1]), G = hex('#8fa067'), n = 8;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const ax = x0 + (x1 - x0) * i / n, bx = x0 + (x1 - x0) * (i + 1) / n, az = z0 + (z1 - z0) * j / n, bz = z0 + (z1 - z0) * (j + 1) / n;
      ground.quad([ax, -0.02, az], [bx, -0.02, az], [bx, -0.02, bz], [ax, -0.02, bz], G, 0, 1, 0); }
  }
  const cars = []; // parked cars as baked sprites: x, z, heading, type, colour, seed
  const rnd = mulberry(tx * 7919 + ty);
  let fpItems = [];
  const PARC = [], BRB = [], passSegs = [], spanLines = [], pathBr = [], sideBr = [], hallPolys = [], lowLines = [], brLines = [], allLines = [], spirT = [] /* Runde 478 */, drvA = [], drvLines = [], bridgeDry = [], railSegs = [], dryLines = [], dryPolys = [], greenPolys = [], pierLines = [], playPolys = [], stadPolys = [], trackPolys = [], cemPolys = [], meadowPolys = [], fieldPolys = [], tallFields = new Set(), pitchPolys = [], plazaPolys = [], waterPolys = [], waterLines = [], parkRings = [], forestRings = [], waterRings = [], walkLines = [], indPolys = [], resPolys = [], hedgeCand = [], treeCand = [], roadCells = new Set(), rc = (x, z) => Math.floor(x / 3) * 100003 + Math.floor(z / 3); // trees are planted last, away from roads and houses

  /* Runde 248 (Freibad Gadderbaum, Naturbad Brackwede looked like ponds): water in an outdoor pool area (OSM leisure=water_park) or mapped as
     swimming pool is a pool - clear turquoise, tiled deck, no bank shrubs, no trees at the edge */
  const WPA = WELT === 'heute' ? ((osm && (osm.near || osm.areas)) || []).filter(a => a.kind === 8) : [], poolRings = new Set(), freiRings = new Set(), POOLC = hex('#4fb7d6'), FREIC = hex('#50b8d8'), POOLY = -POOLM.surf, POOLF = -WL() - POOLM.floor, LANEF = [80 / 255, 184 / 255, 191 / 255]; /* Runde 259: FREIC marks basins of outdoor pools - the water shader draws them clear with a tiled floor */
  const inWPA = r => { if (!WPA.length) return null; let x = 0, z = 0; const n = r.length / 2; for (let i = 0; i < r.length; i += 2) { x += r[i]; z += r[i + 1]; } x /= n; z /= n;
    return WPA.find(a => x >= a.minx && x <= a.maxx && z >= a.minz && z <= a.maxz && inPoly(x, z, a.ring)) || null; };
  // areas (landcover, landuse, park, water)
  for (const ln of ['landcover', 'landuse', 'park', 'water']) {
    const L = layers[ln]; if (!L) continue; const toL = mk(L.extent || ext0);
    for (const rng of L.feats) {
      const f = readFeature(L, rng); if (f.type !== 3) continue;
      let col, y, dens = 0, kind;
      if (ln === 'landuse' && /^(industrial|commercial|retail)$/.test(f.props.class)) { for (const poly of polygons(geomLines(f, toL))) { indPolys.push(Float32Array.from(poly[0])); if (f.props.class === 'industrial') hallPolys.push(indPolys[indPolys.length - 1]); ground.flat(poly, .004, WELT === 'heute' ? PAVED_LAND : hex(WELT === 'west' ? '#d0a46c' : WELT === 'cyber' ? '#191926' : '#a39a7c')); } continue; }
      if (ln === 'landuse' && /^(residential|garden)$/.test(f.props.class)) for (const poly of polygons(geomLines(f, toL))) resPolys.push(Float32Array.from(poly[0]));
      if (ln === 'water') { if (f.props.brunnel === 'tunnel') continue; col = WCOL[f.props.class] || WATER; y = .02 - WL(); kind = 'w';
        if (/^(lake|pond|reservoir|basin)$/.test(f.props.class || 'lake')) { let ar = 0, cut = false; const tb0 = mk(ext0)(0, 0), tb1 = mk(ext0)(ext0, ext0), bx0 = Math.min(tb0[0], tb1[0]), bx1 = Math.max(tb0[0], tb1[0]), bz0 = Math.min(tb0[1], tb1[1]), bz1 = Math.max(tb0[1], tb1[1]);
          for (const poly of polygons(geomLines(f, toL))) { ar += Math.abs(ringArea(poly[0])); const r = poly[0]; for (let i = 0; i < r.length && !cut; i += 2) if (r[i] < bx0 + 1 || r[i] > bx1 - 1 || r[i + 1] < bz0 + 1 || r[i + 1] > bz1 - 1) cut = true; }
          // a lake cut by the tile edge only shows a piece here: its size is unknown, so it counts as a mid-size lake in every tile it touches
          // (the area of the piece gave the two halves of one lake different colours with a straight seam - phone test, Schwangau)
          col = cut ? hex('#56808a') : ar < 400000 ? hex('#5e8068') : ar < 3e6 ? hex('#56808a') : WCOL.lake; } } // small lakes murky green, big lakes blue
      else { if (WELT === 'heute' && (f.props.class === 'track' || f.props.subclass === 'track')) { for (const poly of polygons(geomLines(f, toL))) trackPolys.push(poly[0]); continue; } // Runde 238: running tracks drawn as red rings below
        const a = AREA[f.props.class] || AREA[f.props.subclass]; if (!a) continue; col = hex(weltArea(a[0], a[2])); y = a[1]; dens = a[2]; kind = dens > 1 / 300 ? 'f' : 'g';
        if (MED && /^(residential|commercial|industrial|retail|railway|construction|garages|brownfield|landfill|military|parking|cemetery|school|university|hospital)$/.test(f.props.class)) { const g0 = geomLines(f, toL)[0]; if (g0) { let x = 0, z = 0; for (let i = 0; i < g0.length; i += 2) { x += g0[i]; z += g0[i + 1]; } if (MED.townD(x / (g0.length / 2), z / (g0.length / 2)) > 1.05) continue; } } }
      const G0 = ln === 'water' ? waterG : ground;
      for (const poly of polygons(geomLines(f, toL))) {
        /* Runde 218 (fields as one block with a shader): farmland gets a code colour instead of its colour - red = crop (8 kinds, by
           hash of the field), green = row direction (the long side of the field), blue = 2/255 marks it. The ground shader paints rows,
           crop colours and wind waves from it; no extra geometry. Only where the world keeps the field colour (today, middle ages). */
        let colF = col;
        if (kind === 'w' && WELT === 'heute') { const r0 = poly[0], sp = f.props.class === 'swimming_pool', big = sp && Math.abs(ringArea(r0)) >= 200;
          /* Runde 260 (Wiesenbad, Naturbad Brackwede: big basins only partly inside the mapped pool area kept their earth bank): a basin belongs to the
             outdoor pool when its middle or 30 % of its corners lie in the area; every mapped swimming pool of 200 m2 or more is an outdoor-pool basin */
          let inA = !!inWPA(r0); if (!inA && WPA.length) { let k = 0; const n = r0.length / 2; for (let i = 0; i < r0.length; i += 2) if (WPA.some(a2 => r0[i] >= a2.minx && r0[i] <= a2.maxx && r0[i + 1] >= a2.minz && r0[i + 1] <= a2.maxz && inPoly(r0[i], r0[i + 1], a2.ring))) k++; inA = k >= n * .3; }
          if (sp || inA) { const fr = inA || big; colF = fr ? FREIC : POOLC; poolRings.add(r0); if (fr) freiRings.add(r0); } }
        if (f.props.class === 'farmland' && WELT !== 'west' && WELT !== 'cyber') { const o = obb(poly[0]); let a = o ? Math.atan2(o.s, o.c) : 0; if (o && o.d > o.w) a += Math.PI / 2;
          a = ((a % Math.PI) + Math.PI) % Math.PI; const r0 = poly[0], hsh = Math.abs(Math.sin(r0[0] * 12.9898 + r0[1] * 78.233) * 43758.5453) % 1;
          colF = [(16 + 32 * Math.floor(hsh * 8)) / 255, Math.round(a / Math.PI * 255) / 255, 2 / 255]; }
        /* Runde 262: outdoor-pool water 18 cm below the edge, not 1.2 m. Runde 263 (Nutzer: the water must be see-through, floor and walls
           tiled): the tiled floor lies in the water mesh 1.5 m down, the surface is an own see-through mesh */
        const frei3 = colF === FREIC && WL() > 0; const t = G0.flat(poly, frei3 ? POOLF : y, colF); if (frei3) poolG.flat(poly, POOLY, colF);
        /* Runde 220: standing crops as one raised block that follows the ground: the field outline drawn in by ~1 m, lifted to the crop
           height (wheat .9, barley .8, rapeseed 1.2, maize 2.1 m) and joined to the edge by a slanted band (code blue 3 = side: the shader
           paints stalks). The drape puts both on the terrain like every ground layer. Beet, ploughed, young cereal and stubble stay flat. */
        if (colF !== col && f.props.class === 'farmland' && poly.length === 1) { const crop = /* Runde 261: only fields - outdoor-pool basins (own colour since Runde 259) were raised like a rapeseed field */ Math.round((colF[0] * 255 - 16) / 32), Hc = [.9, .8, 1.2, 2.1, 0, 0, 0, 0][crop];
          let r = Array.from(poly[0]); if (r.length > 4 && r[0] === r[r.length - 2] && r[1] === r[r.length - 1]) r = r.slice(0, -2);
          const n = r.length / 2, A0 = ringArea(r);
          /* Runde 239 (phone test: blocks hung over the paths - field outlines often run along the middle of a farm track - and looked
             floating beside the levelled road): the slope starts 1.8 m inside the outline, the top 1 m further in */
          if (Hc > 0 && n >= 3 && Math.abs(A0) > 600) { const sg = A0 > 0 ? 1 : -1, inset = d => { const out = [];
            for (let i = 0; i < n; i++) { const p0 = (i + n - 1) % n, p2 = (i + 1) % n, ax = r[i * 2] - r[p0 * 2], az = r[i * 2 + 1] - r[p0 * 2 + 1], bx = r[p2 * 2] - r[i * 2], bz = r[p2 * 2 + 1] - r[i * 2 + 1];
              const la = Math.hypot(ax, az) || 1, lb = Math.hypot(bx, bz) || 1, n1x = -az / la * sg, n1z = ax / la * sg, n2x = -bz / lb * sg, n2z = bx / lb * sg;
              let mx = n1x + n2x, mz = n1z + n2z; const ml = Math.hypot(mx, mz) || 1; mx /= ml; mz /= ml; const k = Math.min(3, 1 / Math.max(.33, mx * n1x + mz * n1z));
              out.push(r[i * 2] + mx * d * k, r[i * 2 + 1] + mz * d * k); } return out; };
            const foot = inset(1.8), ins = inset(Hc > 2 ? 3.0 : 2.8);
            const A1 = ringArea(ins), A2 = ringArea(foot); let cx0 = 0, cz0 = 0; for (let i = 0; i < n; i++) { cx0 += ins[i * 2]; cz0 += ins[i * 2 + 1]; }
            if (Math.sign(A1) === Math.sign(A0) && Math.sign(A2) === Math.sign(A0) && Math.abs(A1) > Math.abs(A0) * .6 && Math.abs(A1) < Math.abs(A2) && Math.abs(A2) < Math.abs(A0) && inPoly(cx0 / n, cz0 / n, r)) {
              tallFields.add(poly[0]); G0.flat([Float32Array.from(ins)], y + Hc, colF); const side = [colF[0], colF[1], 3 / 255];
              for (let i = 0; i < n; i++) { const j = (i + 1) % n; G0.quad([foot[i * 2], y + .006, foot[i * 2 + 1]], [foot[j * 2], y + .006, foot[j * 2 + 1]], [ins[j * 2], y + Hc, ins[j * 2 + 1]], [ins[i * 2], y + Hc, ins[i * 2 + 1]], side, 0, 1, 0); } } } }
        map.areas.push({ k: kind, rings: poly.map(r => Float32Array.from(r)) });
        if (kind === 'w') { waterRings.push(poly[0]); waterPolys.push(poly);
          /* Runde 264: kind of water for its bed and clearness - 1 river, 2 canal/dock, 4 lake, 8 pond/small murky water, 64 pool (own floor), 128 big lake/sea */
          const cl = f.props.class || 'lake', ar2 = Math.abs(ringArea(poly[0]));
          poly.wk = poolRings.has(poly[0]) ? 64 : cl === 'river' ? 1 : (cl === 'canal' || cl === 'dock') ? 2 : /^(ocean|sea|bay|reservoir)$/.test(cl) ? 128
            : (cl === 'pond' || cl === 'basin' || (ar2 < 8000 && col && col.join() === SMALLW)) ? 8 : ar2 > 3e6 ? 128 : 4; }
        else if (ln !== 'landuse' || /^(grass|meadow|farmland|village_green|recreation_ground|cemetery|allotments|orchard|vineyard)$/.test(f.props.class)) greenPolys.push(poly);
        if (f.props.class === 'playground' || f.props.subclass === 'playground') playPolys.push(poly[0]);
        if (f.props.class === 'cemetery' || f.props.subclass === 'grave_yard') cemPolys.push(poly[0]); // Runde 204
        if (f.props.class === 'pitch' || f.props.subclass === 'pitch') { pitchPolys.push(poly[0]); dryPolys.push(poly); } // Runde 238: water never covers a pitch (one lay under a lake)
        if (f.props.class === 'stadium' || f.props.subclass === 'stadium') stadPolys.push(poly[0]);
        if (/^(park|meadow|grass|village_green|recreation_ground|garden|nature_reserve)$/.test(f.props.class || '') || /^(meadow|garden)$/.test(f.props.subclass || '')) meadowPolys.push(poly[0]); else if (/^(farmland|orchard)$/.test(f.props.class || '') && !tallFields.has(poly[0])) fieldPolys.push(poly[0]); // Runde 213 (220: not under standing crops)
        if (/^(wood|forest)$/.test(f.props.class) || /^(wood|forest)$/.test(f.props.subclass || '')) forestRings.push(poly[0]);
        if (ln === 'park' || /^(park|garden|cemetery)$/.test(f.props.class)) parkRings.push(poly[0]);
        if (dens > 0 && !osm.trees) { // no tree map here: scatter trees over green areas (fallback)
          const fa = t.flatArr, ix = t.idx;
          for (let i = 0; i < ix.length; i += 3) {
            const a = ix[i] * 2, b = ix[i + 1] * 2, c = ix[i + 2] * 2;
            const ar = Math.abs((fa[b] - fa[a]) * (fa[c + 1] - fa[a + 1]) - (fa[c] - fa[a]) * (fa[b + 1] - fa[a + 1])) / 2;
            let cnt = ar * dens; cnt = Math.floor(cnt) + (rnd() < cnt % 1 ? 1 : 0);
            const big = dens >= 1 / 150 ? 1.5 : 1.15; // forest trees larger: closed canopy
            for (let k = 0; k < cnt && k < 400; k++) {
              let u = rnd(), v = rnd(); if (u + v > 1) { u = 1 - u; v = 1 - v; }
              const x = fa[a] + u * (fa[b] - fa[a]) + v * (fa[c] - fa[a]), z = fa[a + 1] + u * (fa[b + 1] - fa[a + 1]) + v * (fa[c + 1] - fa[a + 1]);
              treeCand.push(x, z, big + rnd() * 0.7);
            }
          }
        }
      }
    }
  }
  const inResEarly = (x, z) => resPolys.some(q => inPoly(x, z, q));
  // rivers, streams, canals and ditches drawn as lines (Google 3D Oberammergau: the river was missing, only its meadow showed)
  const bankCand = [];
  { const L = layers.waterway; if (L) { const toL = mk(L.extent || ext0), WW = { river: 10, canal: 7, stream: 2.6, ditch: 1.3, drain: 1.3 };
    for (const rng of L.feats) {
      const f = readFeature(L, rng); if (f.type !== 2 || f.props.brunnel === 'tunnel') continue;
      const w = WW[f.props.class]; if (!w) continue;
      for (const line of geomLines(f, toL)) {
        { // the river band only outside lakes: inside it lay 8 mm under the lake surface and showed through as a darker stripe (phone test, Schwangau)
          const inLake = (x, z) => { for (const pl of waterPolys) if (inPoly(x, z, pl[0])) return true; return false; }; let run = [];
          const flush = () => { if (run.length >= 4) ribbon(waterG, run, w, .012 - WL(), WCOL[f.props.class] || WATER) /* all water at one level: figure, wake and rings rely on it (streams at 40 % hid the rings) */; run = []; };
          for (let i = 0; i + 3 < line.length; i += 2) { if (inLake((line[i] + line[i + 2]) / 2, (line[i + 1] + line[i + 3]) / 2)) { flush(); continue; } if (!run.length) run.push(line[i], line[i + 1]); run.push(line[i + 2], line[i + 3]); }
          flush(); }
        waterLines.push(line, w);
        if (w <= 10 && w > 2) sampleLineDir(line, 3.4, (x, z, dx, dz) => { for (const sd of [-1, 1]) bankCand.push(x - dz * (w / 2 + 1.4) * sd, z + dx * (w / 2 + 1.4) * sd); });
      }
    } } }
  // roads
  if (MED) { // Runde 166: ponds - now and then a small water in the middle of a clearing, on level ground, away from settlements
    const [bx0, bz0, bx1, bz1] = MED.box, S = 160;
    for (let i = Math.floor(bx0 / S); i <= Math.floor(bx1 / S); i++) for (let j = Math.floor(bz0 / S); j <= Math.floor(bz1 / S); j++) { const key = i + ',' + j;
      if (hashStr('tp' + key) > .14) continue; const x = (i + .25 + .5 * hashStr('tx' + key)) * S, z = (j + .25 + .5 * hashStr('tz' + key)) * S;
      if (x < bx0 + 32 || x > bx1 - 32 || z < bz0 + 32 || z > bz1 - 32 || MED.vn(x, z) > .32 || MED.townD(x, z) < 1.3 || MED.near(x, z, 90) || waterRings.some(q => inPoly(x, z, q))) continue;
      const R = 7 + hashStr('tr' + key) * 9, ring = []; let h0 = Infinity, h1 = -Infinity;
      for (let k = 0; k < 14; k++) { const a = k / 14 * 6.283, rr = R * (.8 + .4 * hashStr('tq' + key + ',' + k)), px = x + Math.cos(a) * rr * 1.25, pz = z + Math.sin(a) * rr; ring.push(px, pz); const h = weltBase(px, pz); h0 = Math.min(h0, h); h1 = Math.max(h1, h); }
      if (h1 - h0 > 1.2) continue; // a pond needs level ground
      waterG.flat([ring], .02 - WL(), hex('#5e8068')); map.areas.push({ k: 'w', rings: [Float32Array.from(ring)] }); waterRings.push(ring); { const pq = [ring]; pq.wk = 8; waterPolys.push(pq); } MED.ponds.push(x, z, R * 1.5); BURG_CLR.push(x, z); } }
  if (MED) { // Runde 165: hamlets - every ~400 m along rivers and streams, now and then a group of 3-5 houses on the dry bank
    for (let k = 0; k < waterLines.length; k += 2) { const line = waterLines[k], w = waterLines[k + 1]; if (w < 2.5) continue;
      sampleLineDir(line, 400, (x, z, dx, dz) => { if (hashStr('hm' + Math.round(x / 50) + ',' + Math.round(z / 50)) > .22) return;
        for (const sd of [-1, 1]) { const hx = x - dz * (w / 2 + 34) * sd, hz = z + dx * (w / 2 + 34) * sd; if (MED.townD(hx, hz) < 1.4 || waterRings.some(q => inPoly(hx, hz, q))) continue;
          if (HAMLETS.some(h => Math.hypot(h.x - hx, h.z - hz) < 300)) return; HAMLETS.push({ x: hx, z: hz, fx: dz * sd, fz: -dx * sd, n: 3 + Math.floor(hashStr('hn' + Math.round(hx)) * 3) }); return; } }); } }
  /* Runde 299 (Koeln Deutz: the tracks east of the Hohenzollernbruecke are mapped with level=1 and no layer, the crossovers between them
     with neither): tracks with layer >= 1 or level >= 1 are raised, and so is a track without either whose both ends meet raised tracks or
     bridges and is at most 60 m long (switches between raised tracks); one that meets them at one end is the ramp down (below) */
  /* Runde 359 (Nutzer, Ornbau Altmuehlbruecke: railings stood on the carriageway, pieces beside the bridge): outlines of whole bridges
     (man_made=bridge) are known before the lines, so a road on a bridge is never wider than the bridge it lies on */
  const BROUT = []; { const L = layers.transportation; if (L) { const toL = mk(L.extent || ext0); for (const rng of L.feats) { const f = readFeature(L, rng); if (f.type === 3 && (f.props.class === 'bridge' || f.props.subclass === 'bridge')) for (const poly of polygons(geomLines(f, toL))) { const r = Float32Array.from(poly[0]); let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; for (let i = 0; i < r.length; i += 2) { a = Math.min(a, r[i]); b = Math.max(b, r[i]); c = Math.min(c, r[i + 1]); d = Math.max(d, r[i + 1]); } BROUT.push([a, b, c, d, r]); } } } }
  const brWidth = line => { const DL = [], DR = []; let n = 0; for (let i = 0; i + 3 < line.length; i += 2) { const x0 = line[i], z0 = line[i + 1], L = Math.hypot(line[i + 2] - x0, line[i + 3] - z0); if (L < .1) continue; const ux = (line[i + 2] - x0) / L, uz = (line[i + 3] - z0) / L;
      for (let t = 1; t < L; t += 2) { n++; const x = x0 + ux * t, z = z0 + uz * t, B = BROUT.find(b => x >= b[0] && x <= b[1] && z >= b[2] && z <= b[3] && inPoly(x, z, b[4])); if (!B) continue; let l = 0, r = 0; while (l < 15 && inPoly(x - uz * (l + .25), z + ux * (l + .25), B[4])) l += .25; while (r < 15 && inPoly(x + uz * (r + .25), z - ux * (r + .25), B[4])) r += .25; DL.push(l); DR.push(r); } }
    if (DL.length < Math.max(2, n / 2)) return Infinity; const med = A => A.sort((u, v) => u - v)[A.length >> 1]; return 2 * Math.min(med(DL), med(DR)); }; /* twice the nearer side: the line need not lie in the middle */
  /* Runde 427 (Hamburg Hauptbahnhof against Google Earth: the station's southern track field - a dozen tracks with their platforms between
     Steintordamm and Altmannbruecke - was a bare paved square in the game): the tracks lie open in a cutting under the street bridges and are
     mapped on layer -1 without a tunnel tag; a negative layer was taken for underground. With the laser terrain the cutting is in the ground:
     a railway on a negative layer without tunnel tag (and not on an underground level) lies open and is drawn on it */
  const openCut427 = f => LASER() && !f.props.brunnel && /^(rail|transit)$/.test(f.props.class) && (+f.props.level || 0) >= 0;
  const RAISEDF = new Set(), OMITF = new Set(), OMITE = [], RAILL = [], RAILBR = new Set(), OPENU = [], COVU = [], ROADBRL = []; let COVB = null; if (TERRAIN_ON) { const L = layers.transportation; if (L) { const toL = mk(L.extent || ext0), RR = [], cand = [], G = new Map(), key = (x, z) => Math.floor(x / 4) * 100003 + Math.floor(z / 4);
      const addE = q => { const k = key(q[0], q[1]); let l = G.get(k); if (!l) G.set(k, l = []); l.push(q); }, hasE = q => { const i = Math.floor(q[0] / 4), j = Math.floor(q[1] / 4); for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) { const l = G.get((i + u) * 100003 + j + v); if (l) for (const r of l) if (Math.hypot(r[0] - q[0], r[1] - q[1]) < 1.5) return true; } return false; };
      for (const rng of L.feats) { const f = readFeature(L, rng); if (f.type === 2 && f.props.brunnel === 'bridge' && !/^(rail|transit)$/.test(f.props.class)) ROADBRL.push(...geomLines(f, toL)); /* Runde 414: street bridges, see below */ if (f.type !== 2 || !/^(rail|transit)$/.test(f.props.class) || f.props.brunnel === 'tunnel' || ((+f.props.layer || 0) < 0 && !openCut427(f)) || (+f.props.level || 0) < 0) continue;
        const up = f.props.brunnel === 'bridge' || (+f.props.layer || 0) >= 1 || (+f.props.level || 0) >= 1; for (const l of geomLines(f, toL)) { RAILL.push(l); if (f.props.brunnel === 'bridge') RAILBR.add(l); }
        geomLines(f, toL).forEach((l, li) => { const e = [[l[0], l[1]], [l[l.length - 2], l[l.length - 1]]]; let len = 0; for (let i = 0; i + 3 < l.length; i += 2) len += Math.hypot(l[i + 2] - l[i], l[i + 3] - l[i + 1]); if (up) { e.forEach(addE); if (!f.props.brunnel) RAISEDF.add(rng + ':' + li); } else cand.push([rng + ':' + li, e, len]); }); }
      for (let pass = 0; pass < 3; pass++) for (const [rng, e, len] of cand) if (len <= 60 && !RAISEDF.has(rng) && e.every(hasE)) { RAISEDF.add(rng); e.forEach(addE); } /* switches are short (Bremen: a tram across the Teerhof island between two bridges is on the ground) */
      /* Runde 299 (Nutzer: better left out than wrong): a track without either that leads from raised tracks to a tunnel mouth (Koeln Deutz:
         from the Hohenzollernbruecke into the S-Bahn tunnel) has no known height - it is not drawn, and the raised track it leaves does not
         come down to the ground there (it stays level with its neighbours) */
      const TE = []; for (const rng of L.feats) { const f = readFeature(L, rng); if (f.type !== 2 || !/^(rail|transit)$/.test(f.props.class) || !(f.props.brunnel === 'tunnel' || ((+f.props.layer || 0) < 0 && !openCut427(f)))) continue; for (const l of geomLines(f, toL)) TE.push([l[0], l[1]], [l[l.length - 2], l[l.length - 1]]); }
      const atT = q => TE.some(t => Math.hypot(t[0] - q[0], t[1] - q[1]) < 1.5);
      /* Runde 427 (Hamburg Hauptbahnhof: the three main tracks under the Altmannbruecke were left out - they end at a switch where the S-Bahn
         tunnel begins, and go on there on the ground): only a track that leads into the tunnel - no other track on the ground goes on from
         that end - is of unknown height */
      const goesOn = (b, me) => cand.some(([r2, e2]) => r2 !== me && !RAISEDF.has(r2) && e2.some(q => Math.hypot(q[0] - b[0], q[1] - b[1]) < 1.5));
      for (const [rng, e] of cand) if (!RAISEDF.has(rng)) for (const [a, b] of [[e[0], e[1]], [e[1], e[0]]]) if (hasE(a) && atT(b) && !goesOn(b, rng)) { OMITF.add(rng); OMITE.push(a); } } }
  { const L = layers.transportation; if (L) { const toL = mk(L.extent || ext0);
    /* Runde 427 (Hamburg Hauptbahnhof against Google Earth: dozens of tracks south of the station - main lines, sidings, the whole yard -
       were missing, the ground stood bare where they run): the map data join all lines of one kind in a tile into one feature; "raised"
       (Runde 298) and "left out" (Runde 299) were decided per feature - one short track between raised ones raised every track of its kind
       in the tile, one track from raised tracks to a tunnel mouth left them all out. Both are decided per line: a feature whose lines differ
       is drawn as its parts (the lines on the ground, the raised lines), a line left out is left out alone */
    const VF = []; for (const rng of L.feats) { if (!RAISEDF.size && !OMITF.size) { VF.push([rng, null, false]); continue; } const f = readFeature(L, rng); if (f.type !== 2 || !/^(rail|transit)$/.test(f.props.class)) { VF.push([rng, null, false]); continue; }
      const ls = geomLines(f, toL), on = [], up = []; let om = 0; ls.forEach((l, li) => { const k = rng + ':' + li; if (OMITF.has(k)) om++; else (RAISEDF.has(k) ? up : on).push(l); });
      if (!om && !up.length) VF.push([rng, null, false]); else if (!om && !on.length) VF.push([rng, null, true]); else { if (on.length) VF.push([rng, on, false]); if (up.length) VF.push([rng, up, true]); } }
    /* Runde 468 (Nutzer: Linien quer über die Straße zum Horizont hin): a side street or driveway ends on the axis of the street it joins; its
       carriageway lay over half of that street, a few mm higher or lower depending on the two drapes, in its own (lighter) grey - from afar each
       joint was a line across the road. The carriageway of a lower-class street now ends at the edge of the higher-class street it runs
       into (the line itself stays whole: cars, sidewalks and everything else still meet on the axis) */
    const TRK = { motorway: 0, trunk: 1, primary: 2, secondary: 3, raceway: 3, tertiary: 4, minor: 5, busway: 5, service: 6, track: 7, path: 7, bridleway: 7 }, TRG = new Map(), trk = (x, z) => Math.floor(x / 16) * 100003 + Math.floor(z / 16);
    for (const rng of L.feats) { const f = readFeature(L, rng), r = TRK[f.props.class]; if (f.type !== 2 || r === undefined || r > 6 || f.props.brunnel) continue; const hw = ROAD[f.props.class][0] / 2;
      for (const l of geomLines(f, toL)) for (let i = 0; i + 3 < l.length; i += 2) { const s0 = [l[i], l[i + 1], l[i + 2], l[i + 3], hw, r];
        for (let gx = Math.floor((Math.min(l[i], l[i + 2]) - hw) / 16); gx <= Math.floor((Math.max(l[i], l[i + 2]) + hw) / 16); gx++) for (let gz = Math.floor((Math.min(l[i + 1], l[i + 3]) - hw) / 16); gz <= Math.floor((Math.max(l[i + 1], l[i + 3]) + hw) / 16); gz++) { const k = gx * 100003 + gz; let a = TRG.get(k); if (!a) TRG.set(k, a = []); a.push(s0); } } }
    const inHigher = (x, z, r) => { const a = TRG.get(trk(x, z)); if (a) for (const [x0, z0, x1, z1, hw, r2] of a) { if (r2 >= r) continue; const dx = x1 - x0, dz = z1 - z0, L2 = dx * dx + dz * dz || 1, u = Math.max(0, Math.min(1, ((x - x0) * dx + (z - z0) * dz) / L2)); if (Math.hypot(x0 + u * dx - x, z0 + u * dz - z) < hw - .3) return true; } return false; };
    /* the parts of a line that lie outside every higher-class carriageway (ends on the axis, footways and driveways across the street) */
    const cutRuns = (line, cls) => { const r = TRK[cls]; if (r === undefined || !r || line.length < 4) return [line]; { let hit = false; for (let i = 0; i + 3 < line.length && !hit; i += 2) { const L = Math.hypot(line[i + 2] - line[i], line[i + 3] - line[i + 1]), n = Math.max(1, Math.ceil(L / 2)); for (let q = 0; q <= n && !hit; q++) hit = inHigher(line[i] + (line[i + 2] - line[i]) * q / n, line[i + 1] + (line[i + 3] - line[i + 1]) * q / n, r); } if (!hit) return [line]; } const runs = []; let cur = null, any = false;
      const put = (x, z, ins) => { if (ins) { any = true; if (cur && cur.length >= 4) runs.push(cur); cur = null; } else (cur || (cur = [])).push(x, z); };
      for (let i = 0; i + 3 < line.length; i += 2) { const ax = line[i], az = line[i + 1], bx = line[i + 2], bz = line[i + 3], L = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.ceil(L / .5));
        for (let q = i ? 1 : 0; q <= n; q++) { const x = ax + (bx - ax) * q / n, z = az + (bz - az) * q / n, ins = inHigher(x, z, r); put(x, z, ins); } }
      if (cur && cur.length >= 4) runs.push(cur); if (!any) return [line];
      return runs.filter(l => { let len = 0; for (let i = 0; i + 3 < l.length; i += 2) len += Math.hypot(l[i + 2] - l[i], l[i + 3] - l[i + 1]); return len > .4; }); };
    for (const [rng, vclip, vraised] of VF) {
      const f = readFeature(L, rng), cls = f.props.class, sub = f.props.subclass;
      /* Runde 298 (Nutzer, Koeln Hauptbahnhof against Google Earth: the station's track field runs level onto the Hohenzollernbruecke; the
         tracks are mapped on layer 1 without a bridge tag, on a substructure mapped as a 4-storey building): tracks on layer >= 1 are raised
         (viaduct, station substructure, embankment) - the height model does not know such narrow structures. They join the net of bridge
         lines, and a building under their deck reaches up to it (below). */
      if (vclip) f._clip = vclip; if (f.type === 2 && !f.props.brunnel && vraised) f.props.brunnel = 'bridge'; /* Runde 299: a track of unknown height between raised tracks and a tunnel is left out (see VF) */
      if (MED && f.type === 2 && !/^(primary|secondary|tertiary)$/.test(cls)) { // only streets that serve a settlement; the through roads join them all
        const ok = (x, z) => MED.townD(x, z) < 1.15 || MED.near(x, z, 110), clip = [];
        for (const line of geomLines(f, toL)) { // densify to ~10 m, keep the runs that lie in a settlement or lead to a farm / hamlet
          const pts = []; for (let i = 0; i + 3 < line.length; i += 2) { const n = Math.max(1, Math.ceil(Math.hypot(line[i + 2] - line[i], line[i + 3] - line[i + 1]) / 10)); for (let q = 0; q < n; q++) pts.push(line[i] + (line[i + 2] - line[i]) * q / n, line[i + 1] + (line[i + 3] - line[i + 1]) * q / n); }
          pts.push(line[line.length - 2], line[line.length - 1]); let run = [];
          for (let i = 0; i < pts.length; i += 2) { if (ok(pts[i], pts[i + 1])) run.push(pts[i], pts[i + 1]); else { if (run.length >= 4) clip.push(run); run = []; } }
          if (run.length >= 4) clip.push(run); }
        if (!clip.length) continue; f._clip = clip; }
      if (f.props.brunnel !== 'tunnel' && (f.props.layer || 0) < 0 && f.type === 2 && /^(rail|transit|motorway|trunk|primary|secondary)$/.test(cls)) for (const line of geomLines(f, toL)) lowLines.push(line); /* railways and through roads in a cutting (not underground footways) */ // lowered (cutting): bridges over them stay at street level
      /* Runde 248 (Bielefeld Gundlach-Carre: the street ended at a building that stands over it): building passages are mapped as short
         tunnels on street level - a tunnel road (not rail) at layer 0 or above, shorter than 80 m (30 m for main roads), is a passage:
         drawn and driven like any street, and the app lets the figure and the cars through the building over it */
      let pass = false; if (f.props.brunnel === 'tunnel' && f.type === 2 && ROAD[cls] && cls !== 'rail' && cls !== 'transit' && (f.props.layer || 0) >= 0) { const gl = geomLines(f, toL), major = /^(motorway|trunk|primary|secondary|tertiary)$/.test(cls);
        let len = 0; for (const line of gl) for (let i = 0; i + 3 < line.length; i += 2) len += Math.hypot(line[i + 2] - line[i], line[i + 3] - line[i + 1]);
        /* Runde 326 (Nutzer, Köln Hauptbahnhof: "alles durcheinander" - the streets under the station tracks were open trenches through the
           track field): a short tunnel that crosses a railway is an underpass under the tracks, not a passage through a house - it stays a tunnel */
        const xr = (a, b, c, d) => { const ex = b[0] - a[0], ez = b[1] - a[1], fx = d[0] - c[0], fz = d[1] - c[1], den = ex * fz - ez * fx; if (Math.abs(den) < 1e-9) return false; const t = ((c[0] - a[0]) * fz - (c[1] - a[1]) * fx) / den, u = ((c[0] - a[0]) * ez - (c[1] - a[1]) * ex) / den; return t >= 0 && t <= 1 && u >= 0 && u <= 1; };
        const underRail = RAILL.length && gl.some(line => { const RL = RAILL.filter(R => boxMeet(lineBox(line), lineBox(R))); for (let i = 0; i + 3 < line.length; i += 2) for (const R of RL) for (let j = 0; j + 3 < R.length; j += 2) if (xr([line[i], line[i + 1]], [line[i + 2], line[i + 3]], [R[j], R[j + 1]], [R[j + 2], R[j + 3]])) return true; return false; });
        if (len > 1 && len < (major ? 30 : 80) && !underRail) { pass = true; const hw = (ROAD[cls][0] || 4) / 2 + .6; for (const line of gl) for (let i = 0; i + 3 < line.length; i += 2) passSegs.push(line[i], line[i + 1], line[i + 2], line[i + 3], hw); } }
      /* Runde 343 (Münster Stolbergstraße against Google Earth: the street passes in the open under four 14 m railway bridges on an
         embankment, mapped as a 35 m tunnel at layer -1; the cover rule (R326) filled the ground under the bridges and the street ran up a
         3 m block): a short road tunnel (under 60 m) whose every crossing with a railway is a railway BRIDGE is an open underpass - drawn
         and driven at ground level (the laser model has the gap), no cover fill. Under a station on the ground (Köln) the tracks are no bridges. */
      /* Runde 345 (Stuttgart, Wolframstraße under the track field against Google Earth: the street runs covered under the flat tracks; in the
         game all 20 track decks stood 4.5 m over the tracks around them): on the laser terrain (bridges cut out) a street that really passes
         under a railway bridge shows as a gap. A short railway bridge (<= 60 m, whole in the tile, not one piece of a longer chain) whose ground
         at the crossing is as high as at its ends (less than 1.5 m below) covers the street: the street is left out there (not drawn or
         driven), neither dug in nor does it lift the deck. A viaduct is a chain of pieces or stands on embankments - it is not covered. */
      let covL = null; if (!pass && f.type === 2 && !f.props.brunnel && ROAD[cls] && cls !== 'rail' && cls !== 'transit' && TERRAIN_ON && LASER() && RAILBR.size) {
        if (!COVB) { COVB = []; const c0 = mk(ext0)(0, 0), c1 = mk(ext0)(ext0, ext0), bx0 = Math.min(c0[0], c1[0]) + 2, bx1 = Math.max(c0[0], c1[0]) - 2, bz0 = Math.min(c0[1], c1[1]) + 2, bz1 = Math.max(c0[1], c1[1]) - 2, inB = (x, z) => x > bx0 && x < bx1 && z > bz0 && z < bz1;
          const BRL = [...RAILBR], en = l => [[l[0], l[1]], [l[l.length - 2], l[l.length - 1]]];
          for (const l of BRL) { let len = 0; for (let i = 0; i + 3 < l.length; i += 2) len += Math.hypot(l[i + 2] - l[i], l[i + 3] - l[i + 1]); const E = en(l); if (len > 60 || !E.every(q => inB(q[0], q[1]))) continue;
            if (BRL.some(m => m !== l && en(m).some(p => E.some(q => Math.hypot(p[0] - q[0], p[1] - q[1]) < 3) && !(Math.abs(m[0] - l[0]) < .01 && Math.abs(m[1] - l[1]) < .01)))) continue;
            /* Runde 426 (Bielefeld, a service road under four 10 m railway bridges: the laser gap is 20 m wide, the bridge ends lie in it - the
               street counted as covered, was left out and the track bed closed over it): the ground at an end is the highest within 20 m beyond it
               along the bridge (the embankment the bridge stands on; the cut slopes of the laser gap reach 15 m out) */
            const ge = (q, r) => { const dx = q[0] - r[0], dz = q[1] - r[1], dl = Math.hypot(dx, dz) || 1; let h = hAt(q[0], q[1]); for (const k of [4, 7, 10, 14, 20]) h = Math.max(h, hAt(q[0] + dx / dl * k, q[1] + dz / dl * k)); return h; };
            COVB.push({ l, g: Math.min(ge(E[0], [l[2], l[3]]), ge(E[1], [l[l.length - 4], l[l.length - 3]])) }); } }
        if (COVB.length) { const ls = geomLines(f, toL); ls.forEach((line, li) => { const iv = []; let acc = 0;
          for (let i = 0; i + 3 < line.length; i += 2) { const ex = line[i + 2] - line[i], ez = line[i + 3] - line[i + 1], sl = Math.hypot(ex, ez); if (sl < 1e-6) continue;
            for (const B of COVB) { const R = B.l; for (let j = 0; j + 3 < R.length; j += 2) { const fx = R[j + 2] - R[j], fz = R[j + 3] - R[j + 1], den = ex * fz - ez * fx; if (Math.abs(den) < 1e-9) continue;
              const t = ((R[j] - line[i]) * fz - (R[j + 1] - line[i + 1]) * fx) / den, u = ((R[j] - line[i]) * ez - (R[j + 1] - line[i + 1]) * ex) / den; if (t < 0 || t > 1 || u < 0 || u > 1) continue;
              if (hAt(line[i] + ex * t, line[i + 1] + ez * t) < B.g - 1.5) continue; const sin = Math.max(.3, Math.abs(den) / (sl * Math.hypot(fx, fz))); iv.push([acc + sl * t - 4 / sin, acc + sl * t + 4 / sin]); } }
            acc += sl; }
          if (!iv.length) return; iv.sort((a, b) => a[0] - b[0]); const M = [iv[0].slice()]; for (const v of iv.slice(1)) { const g = M[M.length - 1]; if (v[0] - g[1] < 15) g[1] = Math.max(g[1], v[1]); else M.push(v.slice()); }
          /* cut the line at the covered stretches: outside drawn, inside a tunnel */
          const cutAt = (a, b) => { const o = []; let s0 = 0; for (let i = 0; i + 3 < line.length; i += 2) { const sl = Math.hypot(line[i + 2] - line[i], line[i + 3] - line[i + 1]), s1 = s0 + sl, pt = s => { const t = sl > 0 ? (s - s0) / sl : 0; return [line[i] + (line[i + 2] - line[i]) * t, line[i + 1] + (line[i + 3] - line[i + 1]) * t]; };
              if (s1 >= a && s0 <= b) { if (!o.length) o.push(...pt(Math.max(a, s0))); o.push(...pt(Math.min(b, s1))); } s0 = s1; } return o.length >= 4 ? o : null; };
          const open = [], cov = []; let s = 0; for (const [a, b] of M) { const p = cutAt(s, a); if (p) open.push(p); const c = cutAt(Math.max(0, a), Math.min(acc, b)); if (c) cov.push(c); s = b; } { const p = cutAt(s, acc); if (p) open.push(p); }
          if (!covL) covL = new Map(); covL.set(li, open); for (const c of cov) COVU.push(c); /* not even a tunnel for the game: without a trough its tube would lie at ground level and the traffic would drive over the tracks */ }); } }
      let openU = null; if (!pass && f.props.brunnel === 'tunnel' && f.type === 2 && ROAD[cls] && cls !== 'rail' && cls !== 'transit' && TERRAIN_ON && LASER() && RAILBR.size) {
        /* each piece on its own: the map tiles merge tunnels of the same street far apart into one feature */
        let li = -1; for (const line of geomLines(f, toL)) { li++; let len = 0; const XP = [], BP = [];
          for (let i = 0; i + 3 < line.length; i += 2) { const ex = line[i + 2] - line[i], ez = line[i + 3] - line[i + 1]; len += Math.hypot(ex, ez);
            for (const R of RAILL) for (let j = 0; j + 3 < R.length; j += 2) { const fx = R[j + 2] - R[j], fz = R[j + 3] - R[j + 1], den = ex * fz - ez * fx; if (Math.abs(den) < 1e-9) continue;
              const t = ((R[j] - line[i]) * fz - (R[j + 1] - line[i + 1]) * fx) / den, u = ((R[j] - line[i]) * ez - (R[j + 1] - line[i + 1]) * ex) / den; if (t < 0 || t > 1 || u < 0 || u > 1) continue; (RAILBR.has(R) ? BP : XP).push([line[i] + ex * t, line[i + 1] + ez * t]); } }
          /* the same track can come twice (from the neighbouring tiles, without its bridge piece): a crossing counts as covered when a bridge crosses within 4 m */
          if (len > 1 && len < 60 && BP.length && XP.every(p => BP.some(b => Math.hypot(b[0] - p[0], b[1] - p[1]) < 4))) { if (!openU) openU = new Set(); openU.add(li); OPENU.push([line, (ROAD[cls][0] || 4) / 2]); } } }
      /* Runde 414: a street on the ground under railway bridges is an open underpass too (open414) - taken from OPEN4 after all streets are read (below) */
      if (!pass && f.props.brunnel === 'tunnel' && f.type === 2 && ROAD[cls] && !/^(path|track|bridleway|pier|service)$/.test(cls)) { /* Runde 388c (Nutzer, Bielefeld Kesselbrink: "unter dem Platz ist eine Tiefgarage, die darf gar nicht sichtbar sein"): service ways underground (garage aisles, driveways, delivery tunnels) are no tube for the game */ let li = -1; for (const line of geomLines(f, toL)) { li++; if (openU && openU.has(li)) continue; map.roads.push({ w: ROAD[cls][0], k: 't', p: Float32Array.from(line), a: cls === 'motorway' ? 1 : 0, rail: cls === 'rail' || cls === 'transit' ? 1 : 0, o: +f.props.oneway || 0 }); } } // tunnels: known to the game (portals), not drawn or driven (Runde 79)
      if (!openU && ((f.props.brunnel === 'tunnel' && !pass) || ((f.props.layer || 0) < 0 && !openCut427(f)))) continue; /* Runde 343: with open pieces only those are drawn (below) */
      /* Runde 319 (Nutzer, Hamburg Jungfernstieg against Google Earth: footways, steps and a platform area of the underground station lay on the
         square and out on the Alster - mapped with level -4/-5 and indoor, no layer): ways and areas below ground level or indoors are not drawn */
      if ((+f.props.level || 0) < 0 || f.props.indoor === 1 || f.props.indoor === true || f.props.indoor === 'yes') continue;
      if (f.type === 3 && f.props.subclass === 'platform') continue;
      /* Runde 324/325 (Nutzer, Lübeck Holstenbrücke: first "a white slab cutting the street", then without it "the footways of the bridge hang
         in the air one by one - in Earth the bridge is one surface"): man_made=bridge is the outline of the whole structure. It is the deck
         between its lines: laid on the deck (like a walking area on a bridge), in the grey of the structure, just below the lines on it; its
         outer edges get the railings, not the lines inside */
      if (f.type === 3 && (cls === 'bridge' || f.props.subclass === 'bridge')) { for (const poly of polygons(geomLines(f, toL))) { brOutG.flat(poly, -.03, hex('#8a877f')); brRings.push(poly[0]); const ring = Float32Array.from(poly[0]); if (![...RAILBR].some(l => { for (let i = 0; i + 3 < l.length; i += 2) if (inPoly((l[i] + l[i + 2]) / 2, (l[i + 1] + l[i + 3]) / 2, ring)) return true; return false; })) plazaPolys.push(ring); } continue; } /* Runde 346 (Stuttgart Abstellbahnhof against Google Earth: people stood all over the track field): the outline of a railway bridge is no square - only bridge areas without a railway bridge on them get people */ /* platform areas come without level (S-Bahn Jungfernstieg, level -4, lay out on the Alster): platforms are built from the own OSM data, only beside surface tracks (Runde 249) */
      if (cls === 'pier') { // jetties and piers: plank deck just above the water, posts along the edges
        if (f.type === 3) for (const poly of polygons(geomLines(f, toL))) { const big = Math.abs(ringArea(poly[0])) > 250; pierG.flat(poly, .45 - WL(), big ? PONTOON : PLANK); pierLines.push(poly[0], big ? -1 : 0); dryPolys.push(poly); }
        else if (f.type === 2) for (const line of geomLines(f, toL)) { ribbon(pierG, line, 2.4, .45 - WL() * .6, PLANK); pierLines.push(line, 2.4); dryLines.push(line, 2.4);
          sampleLineDir(line, 3, (x, z, dx, dz) => { for (const sd of [-1, 1]) pierG.box(x - dz * 1.25 * sd, -.4 - WL(), z + dx * 1.25 * sd, .22, .95 + WL() * .4, .22, hex('#4a3a2a')); }); }
        continue; }
      if (f.type === 3) { for (const poly of polygons(geomLines(f, toL))) { if (f.props.brunnel !== 'bridge') dryPolys.push(poly); /* Runde 303 (Bremen: a bright shore patch under a bridge): the water under a walking area on a bridge stays water */ /* Runde 296: a square or footway area on a bridge lies on the deck (Koeln Hohenzollernbruecke: it lay at the river, people walked under the deck) */ if (f.props.brunnel === 'bridge') brRings.push(poly[0]); const t = (f.props.brunnel === 'bridge' ? brAreaG : ground).flat(poly, f.props.brunnel === 'bridge' ? .06 : .03, WELT === 'heute' ? PEDESTRIAN : hex(WELT === 'west' ? '#c9a06a' : WELT === 'cyber' ? '#262638' : '#8f8577')); plazaPolys.push(Float32Array.from(poly[0])); map.areas.push({ k: 'p', rings: [Float32Array.from(poly[0])] }); /* squares for the app (Runde 82: pigeons) */ const fa = t.flatArr, ix = t.idx;
          for (let i = 0; i < ix.length; i += 3) { const a = ix[i] * 2, b = ix[i + 1] * 2, c = ix[i + 2] * 2; // squares and pedestrian zones count as street
            for (let u = 0; u <= 1; u += .2) for (let v = 0; u + v <= 1; v += .2) roadGrid.add(rg(fa[a] + u * (fa[b] - fa[a]) + v * (fa[c] - fa[a]), fa[a + 1] + u * (fa[b + 1] - fa[a + 1]) + v * (fa[c + 1] - fa[a + 1]))); } } continue; }
      if (f.type !== 2) continue;
      let spec = ROAD[cls]; if (!spec) continue;
      if (cls === 'path' && (sub === 'pedestrian' || sub === 'living_street')) spec = [5, '#c2b59c', .05];
      if (cls === 'minor' && sub === 'living_street') spec = [5, '#b9ad97', .05];
      spec = weltRoad(cls, sub, spec); if (!spec) continue;
      const isBr = f.props.brunnel === 'bridge', RG = isBr ? bridgeG : ground; if (!bridgeG.tg) bridgeG.tg = []; bridgeG.tagNow = isBr ? (/^(rail|transit)$/.test(cls) ? 2 : /^(path|track|bridleway)$/.test(cls) ? 1 : 3) : 0; // bridges: own geometry that keeps the terrain height over troughs
      const w0 = spec[0], col = hex(spec[1]), y = spec[2] + (isBr ? (cls === 'rail' ? .2 : .06) : 0); /* Runde 325: tracks on a deck 20 cm over its slab - on a curved track field slab and ballast cut through each other at 6 cm */ // deck above everything at ground level (it crosses over it)
      const walk0 = /^(minor|tertiary|secondary|primary)$/.test(cls) && sub !== 'living_street' && !isBr;
      const GLs = covL ? geomLines(f, toL).flatMap((l, i) => covL.has(i) ? covL.get(i) : [l]) : geomLines(f, toL); /* Runde 345: covered stretches left out */
      let lix = -1; for (let line of GLs) { lix++; if (openU && !openU.has(lix)) continue;
        /* Runde 478 (Nutzer, Köln Deutzer Brücke: die Wendeltreppe als Ring mit Wänden): a bridge path whose ends lie close together while the
           line between winds far around (see below) is a stair tower. Not drawn as a winding deck - a
           tower stands there, from the ground to the deck that meets it; the deck end there is held (no ramp down to the ground) */
        if (isBr && TERRAIN_ON && /^(path|track|bridleway)$/.test(cls) && line.length >= 8) { const n = line.length / 2, cs = [0]; for (let i = 1; i < n; i++) cs.push(cs[i - 1] + Math.hypot(line[2 * i] - line[2 * i - 2], line[2 * i + 1] - line[2 * i - 1]));
          /* the tile merges touching lines of the same kind - the loop is found as a stretch of the line (ends of the stretch < 4 m apart, under 30 % of its length, which is over 5 m - the tile simplifies a 18 m spiral to 8 m) */
          let bi = -1, bj = -1; for (let i = 0; i < n; i++) for (let j = n - 1; j > i + 2; j--) { const arc = cs[j] - cs[i]; if (arc <= 5 || (bj >= 0 && arc <= cs[bj] - cs[bi])) continue; const d = Math.hypot(line[2 * j] - line[2 * i], line[2 * j + 1] - line[2 * i + 1]); if (d < 4 && d < arc * .3) { bi = i; bj = j; } }
          if (bi >= 0) { let cx = 0, cz = 0, r = 0; for (let i = bi; i <= bj; i++) { cx += line[2 * i]; cz += line[2 * i + 1]; } cx /= bj - bi + 1; cz /= bj - bi + 1; for (let i = bi; i <= bj; i++) r = Math.max(r, Math.hypot(line[2 * i] - cx, line[2 * i + 1] - cz));
            if (r <= 4) { /* compact: a spiral, not a folded ramp (those are drawn as they are) */ spirT.push({ x: cx, z: cz, r: Math.max(1.5, r + .4) }); OMITE.push([line[2 * bi], line[2 * bi + 1]], [line[2 * bj], line[2 * bj + 1]]);
            if (bi > 0) GLs.push(line.slice(0, 2 * bi + 2)); if (bj < n - 1) GLs.push(line.slice(2 * bj)); continue; } } }
        let w = w0, walk = walk0, swSide = 0; /* swSide: 0 both, +1 / -1 only on that side of the ribbon normal */
        if (strIdx.size && !/^(rail|transit|path|track|bridleway|pier)$/.test(cls)) { const xs = crossSection(line, strIdx, w0); STS.lines++;
          if (xs.src) { STS.wset++; STS.dw += xs.w - w0; w = xs.w; line.wsrc = xs.wd; } /* Runde 356: a width only estimated from the lane count is no measurement - the house gap may still narrow it */
          if (xs.sideP !== null && !isBr && cls !== 'motorway' && cls !== 'trunk') { STS.swset++; walk = xs.sideP || xs.sideM; swSide = xs.sideP && xs.sideM ? 0 : xs.sideP ? 1 : xs.sideM ? -1 : 0; } }
        if (WELT !== 'heute') walk = false;
        /* Runde 356: no mapped width - not wider than the gap between the houses (at least 3 m: one car); then no pavements either */
        if (self.GASSEN !== false && !line.wsrc && !isBr && !pass && (HSG.size || L2HS.size) && w > 3 && !/^(rail|transit|path|track|bridleway|pier|motorway|trunk)$/.test(cls)) { const t0 = w + (walk ? 4.6 : 0); let F = fitLocal(line, t0);
          if (F && F.w < t0 - .01) { walk = false; F = fitLocal(line, Math.min(w, F.w)); if (F) w = F.w; } if (F && F.line) line = F.line; if (F && (F.w < t0 - .01 || F.line)) STS.gap = (STS.gap || 0) + 1; } /* Runde 359/360: away from a house on one side, between houses - point by point */
        if (self.GASSEN !== false && !line.wsrc && !isBr && !pass && w > 3 && !/^(rail|transit|path|track|bridleway|pier|motorway|trunk)$/.test(cls)) { let C = GASSC.get(tx + '/' + ty); if (!C || C.bau !== GASSBAU) { C = []; C.bau = GASSBAU; GASSC.set(tx + '/' + ty, C); } C.push([Float32Array.from(line), w + (walk ? 4.6 : 0)]); } /* after the fit: a later LoD2 tile rebuilds only if the street still runs into houses */
        if (isBr && BROUT.length && !/^(rail|transit)$/.test(cls)) { const bw = brWidth(line); if (bw - .6 < w + (walk ? 4.6 : 0)) { walk = false; w = Math.max(1.5, Math.min(w, bw - .6)); } } /* Runde 359: inside the railings of the mapped bridge */
        if (isBr) BRB.push(line, w / 2);
        if (isBr) for (let i = 0; i + 3 < line.length; i += 2) { // bridge: stone parapets on both sides (not on railway bridges), deck slab underneath
          const x0 = line[i], z0 = line[i + 1], x1 = line[i + 2], z1 = line[i + 3], L = Math.hypot(x1 - x0, z1 - z0); if (L < .3) continue;
          const dx = (x1 - x0) / L, dz = (z1 - z0) / L, mx = (x0 + x1) / 2, mz = (z0 + z1) / 2, o = w / 2 + .25, PAR = hex('#9a958b');
          if (cls !== 'rail' && cls !== 'transit') PARC.push([x0, z0, x1, z1, o, line, PAR]); /* railings: built after all lines are known (Runde 297), also solid in the game */
          /* Runde 426 (Nutzer, Bielefeld Arndtstrasse: grey slabs up to 12 m over the railway bridge): the slab under a deck was drawn by every tile
             whose map piece holds the line - also by the neighbour, 20 m past its own square, on its own idea of a deck it does not own. Only
             the part over the tile's own square is drawn (the neighbour draws the rest) */
          if (!/^(path|track|bridleway)$/.test(cls)) { const c0 = mk(ext0)(0, 0), c1 = mk(ext0)(ext0, ext0), X0 = Math.min(c0[0], c1[0]), X1 = Math.max(c0[0], c1[0]), Z0 = Math.min(c0[1], c1[1]), Z1 = Math.max(c0[1], c1[1]);
            let t0 = 0, t1 = 1; for (const [pp, qq] of [[-(x1 - x0), x0 - X0], [x1 - x0, X1 - x0], [-(z1 - z0), z0 - Z0], [z1 - z0, Z1 - z0]]) { if (Math.abs(pp) < 1e-12) { if (qq < 0) t1 = -1; continue; } const r = qq / pp; if (pp < 0) t0 = Math.max(t0, r); else t1 = Math.min(t1, r); }
            if (t1 - t0 > .01) { const Lc = L * (t1 - t0), cx = x0 + (x1 - x0) * (t0 + t1) / 2, cz = z0 + (z1 - z0) * (t0 + t1) / 2; obox(bridgeG, cx, -1.1, cz, Lc + .05, 1.1, w + (cls === 'rail' || cls === 'transit' ? 3 : .8), dx, dz, hex('#8e8b84')); } }
        }
        if (!isBr && !/^(rail|transit|path|track|bridleway|pier)$/.test(cls)) { (drvLines.meta = drvLines.meta || [])[drvLines.length] = { fast: /^(motorway|trunk)$/.test(cls) || +f.props.ramp === 1, svc: cls === 'service' }; drvLines.push(line); drvA.push(openU && openU.has(lix) ? w / 2 + OPW : w / 2 + (walk ? 2.3 : 0)); if (openU && openU.has(lix)) { (drvLines.force = drvLines.force || new Set()).add(drvLines.length - 1); (drvLines.solo = drvLines.solo || new Set()).add(drvLines.length - 1); } /* Runde 415: levelled as wide as the n414 ones (OPW) */ /* Runde 343: an open underpass is level across, up to its walls */ if (f.props.brunnel !== 'tunnel' && (+f.props.layer || 0) >= 0) sampleLine(line, 2, (x, z) => DRVG.add(rg4(x, z))); } /* Runde 328c: carriageways on the ground */
        if (isBr && !/^(path|track|bridleway|pier|rail|transit)$/.test(cls)) brLines.push({ line, w, cls, layer: +f.props.layer || 1 }); /* road bridges only: railway approaches get no ramp from the height raster */ else if (!isBr) allLines.push({ line, cls, w, tun: f.props.brunnel === 'tunnel', sub, cut: openCut427(f) && (+f.props.layer || 0) < 0 }); else if (/^(path|track|bridleway)$/.test(cls)) sideBr.push({ line, w, cls }); // footbridges: lifted with a raised road bridge they run along (Runde 79)
        if (isBr && cls !== 'pier') spanLines.push({ line, w, cls, layer: +f.props.layer || 1, rf: vraised, y, col, sub }); if (isBr && /^(path|track|bridleway)$/.test(cls)) pathBr.push({ line, w, cls, layer: +f.props.layer || 1 }); // Runde 83: deck spans, footbridges over expressways
        if (isBr) bridgeDry.push(line, w + 1); else dryLines.push(line, w + 1); // every street and path is walkable, also where OSM water lies underneath (promenades on flood walls, Baumwall); bridges: walkable, but the water flows on underneath
        if (f.props.brunnel === 'bridge') sampleLine(line, 2, bgAdd); // bridges: LoD2 decks over them are no houses
        if (cls !== 'rail' && cls !== 'transit' && cls !== 'path' && cls !== 'track') sampleLineDir(line, 2, (x, z, dx, dz) => { const k = rdk(x, z); let a = rdir.get(k); if (!a) rdir.set(k, a = []); a.push([x, z, dx, dz, w, y]); });
        if (walk || cls === 'minor' || cls === 'service') sampleLineDir(line, 2.2, (x, z, dx, dz) => { for (const sd of [-1, 1]) { const off = w / 2 + (walk ? 3.3 : 1.3); /* property line right behind the sidewalk */ hedgeCand.push(x - dz * off * sd, z + dx * off * sd); } });
        const tg0 = ground.p.length / 9, tw0 = glow.p.length / 9; // street surfaces drawn from here on get tagged with their segment
        if (!walk && !isBr && !pass && self.GASSEN !== false && (/^(minor|service)$/.test(cls) || (cls === 'path' && (sub === 'pedestrian' || sub === 'living_street')))) PAVEL.push(line, w);
        if (walk) { // sidewalks with a curb on both sides, and street lamps on them
          walkLines.push(line, w, cls);
          /* Runde 446 (Nutzer, Hamburg Elbbrücken: pale flecks all over the steep ramp): a sidewalk on one side lay as a band over the whole
             carriageway 3 mm under it, its own cross sections 3.6 m apart against the carriageway's 2.8 m - on a slope the two straight
             pieces cross and the band shows through. Now only its strip beyond the kerb is built, and the kerb only its side strips */
          if (swSide) { const sl = offsetLine(line, swSide * (w / 2 + 1.125)); RIB(ground, sl, 2.35, .033, SIDEWALK); if (ribG && ribG.length && ribG[ribG.length - 1][0] === sl) ribG[ribG.length - 1][8] = line; RIB(ground, line, w + 0.5, .036, CURB, w / 2 - .05); }
          else { RIB(ground, line, w + 4.6, .033, SIDEWALK, w / 2 - .05);
          RIB(ground, line, w + 0.5, .036, CURB, w / 2 - .05); } /* Runde 430: under the carriageway nothing of them shows - only the side strips are built */
          let side = 1;
          if (synthLamps) sampleLineDir(line, 27, (x, z, dx, dz) => {
            const off = w / 2 + 1.7, px = x - dz * off * side, pz = z + dx * off * side; side = -side;
            ground.box(px, 0, pz, .16, 4.2, .16, POLE);
            glow.box(px, 4.1, pz, .55, .32, .55, LAMP); glow.quad([px - .27, 4.1, pz - .27], [px + .27, 4.1, pz - .27], [px + .27, 4.1, pz + .27], [px - .27, 4.1, pz + .27], LAMP, 0, -1, 0);
          });
        }
        if (cls === 'transit' && sub === 'tram') { /* Runde 90: tram tracks in the street - a grey track bed above the carriageway (it lay below it,
           invisible in streets) and two steel rails, 1435 mm gauge: two more ribbons per tram line */
          RIB(RG, line, 2.6, .105 + (isBr ? .06 : 0), TRAMBED, 0, isBr ? .06 : 0); for (const sd of [-1, 1]) RIB(RG, offsetLine(line, sd * .72), .14, .111 + (isBr ? .06 : 0), TRAMRAIL, 0, isBr ? .06 : 0); }
        else if (isBr) RIB(RG, line, w, y, col, 0, cls === 'rail' ? .2 : .06); else for (const run of cutRuns(line, cls)) RIB(RG, run, w, y, col, 0, 0); /* Runde 468: not inside a higher street's carriageway */
        { const rr = (cls === 'path' || cls === 'track') ? 0 : Math.ceil((w / 2 + 1.5) / 3); /* footpaths: trees may stand right next to them */ sampleLine(line, 2.5, (x, z) => { const ix = Math.floor(x / 3), iz = Math.floor(z / 3); for (let a = -rr; a <= rr; a++) for (let b = -rr; b <= rr; b++) roadCells.add((ix + a) * 100003 + iz + b); if (cls !== 'rail' && cls !== 'transit') roadGrid.add(rg(x, z)); }); }
        if (w >= 7 && cls !== 'rail' && (WELT === 'heute' || WELT === 'cyber')) { if (RG === ground && ribG) ribG.push([line, .16, y + .012, MARK, 1]); else if (RG === bridgeG && ribG) (ground.bribs = ground.bribs || []).push([line, .16, y + .012, MARK, 1, 0, .06, bridgeG.tagNow]); else dashes(RG, line, y + .012); }
        map.roads.push({ w, k: cls === 'rail' || cls === 'transit' ? 'r' : (cls === 'path' || cls === 'track' ? 'p' : 'm'), p: Float32Array.from(line), o: +f.props.oneway || 0, a: cls === 'motorway' ? 1 : 0, t: cls === 'trunk' ? 1 : 0, r: +f.props.ramp || 0, b: f.props.brunnel ? 1 : 0, rk: cls === 'transit' ? (sub === 'tram' ? 1 : 2) : cls === 'rail' ? (f.props.service ? 4 : 3) : 0 }); // rk (Runde 91): 1 tram, 2 U-/Stadtbahn, 3 main line, 4 siding/yard // o: one-way; t: trunk road (Kraftfahrstrasse), r: ramp (Runde 83) (1 along, -1 against the line), a: motorway (Runde 76)
        if (cls === 'minor' || cls === 'service' || cls === 'path' || cls === 'tertiary') sampleLine(line, 22, (x, z) => spawn.push(x, z));
        if ((/^(minor|tertiary|secondary|primary)$/.test(cls) || (cls === 'path' && sub === 'pedestrian')) && f.props.brunnel !== 'bridge') sampleLine(line, 8, (x, z) => start.push(x, z)); // start points: middle of real streets only
      }
    } } }
  /* Runde 297 (Nutzer: on many bridges every footway beside the road had a railing on both sides - a bridge has railings only at its outer
     edges): a railing side is left out where another line of a bridge lies within 5 m beyond it (footway, cycle path, carriageway, tracks) */
  { const near = (x, z, self) => { for (let k = 0; k < BRB.length; k += 2) { const L = BRB[k]; if (L === self) continue; const hw = BRB[k + 1] + .6; for (let i = 0; i + 3 < L.length; i += 2) { const ex = L[i + 2] - L[i], ez = L[i + 3] - L[i + 1], L2 = ex * ex + ez * ez || 1, u = Math.max(0, Math.min(1, ((x - L[i]) * ex + (z - L[i + 1]) * ez) / L2)); if (Math.hypot(L[i] + ex * u - x, L[i + 1] + ez * u - z) < hw) return true; } } return false; };
    const plazaPB = plazaPolys.map(r => { let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; for (let i = 0; i < r.length; i += 2) { a = Math.min(a, r[i]); b = Math.max(b, r[i]); c = Math.min(c, r[i + 1]); d = Math.max(d, r[i + 1]); } return [a, b, c, d, r]; });
    const BRRB = brRings.map(r => { let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; for (let i = 0; i < r.length; i += 2) { a = Math.min(a, r[i]); b = Math.max(b, r[i]); c = Math.min(c, r[i + 1]); d = Math.max(d, r[i + 1]); } return [a, b, c, d, r]; });
    for (const [x0, z0, x1, z1, o, line, PAR] of PARC) { const L = Math.hypot(x1 - x0, z1 - z0), dx = (x1 - x0) / L, dz = (z1 - z0) / L, mx = (x0 + x1) / 2, mz = (z0 + z1) / 2, keep = [];
      /* Runde 325 (Nutzer, Lübeck Holstenbrücke: "es sind auch jeweils mehrere Geländer zu sehen"): a line inside the outline or walking area of a
         bridge has no railings of its own - that area has them at its outer edges */
      if (BRRB.some(b => mx >= b[0] && mx <= b[1] && mz >= b[2] && mz <= b[3] && inPoly(mx, mz, b[4]))) continue;
      for (const sd of [-1, 1]) { const nx = -dz * sd, nz = dx * sd; let inner = false; for (let d = 1; d <= 5 && !inner; d += 1) inner = near(mx + nx * (o + d), mz + nz * (o + d), line);
        /* Runde 320 (Nutzer, Hamburg Reesendamm: walls rose out of the square on the bridges): a walking area (square) going on beyond the edge - no railing there either */
        if (!inner) { const px = mx + nx * (o + 2), pz = mz + nz * (o + 2); inner = plazaPB.some(b => px >= b[0] && px <= b[1] && pz >= b[2] && pz <= b[3] && inPoly(px, pz, b[4])); }
        if (!inner) keep.push(sd); }
      for (const sd of keep) obox(bridgeG, mx - dz * o * sd, 0, mz + dx * o * sd, L + .05, .95, .3, dx, dz, PAR);
      if (keep.length === 2) railSegs.push(x0, z0, x1, z1, o); else if (keep.length === 1) { const sd = keep[0], ox = -dz * o * sd, oz = dx * o * sd; railSegs.push(x0 + ox, z0 + oz, x1 + ox, z1 + oz, .15); } }
    /* Runde 320: a bridge mapped as a walking area (Heidelberg Alte Bruecke, Hamburg Reesendamm) has its railings at the outer edges of that
       area - not along the lines inside it (left out above). An edge gets one where beyond it lies no other square, no bridge line and no street */
    if (brRings.length) { const PAR = hex('#9a958b'), streetNear = (x, z) => { for (const o of allLines) { const L = o.line, hw = (o.w || 4) / 2 + 1; for (let i = 0; i + 3 < L.length; i += 2) { const ex = L[i + 2] - L[i], ez = L[i + 3] - L[i + 1], L2 = ex * ex + ez * ez || 1, u = Math.max(0, Math.min(1, ((x - L[i]) * ex + (z - L[i + 1]) * ez) / L2)); if (Math.hypot(L[i] + ex * u - x, L[i + 1] + ez * u - z) < hw) return true; } } return false; };
      const lineIn = new Map(brRings.map(r => [r, (() => { for (let k = 0; k < BRB.length; k += 2) { const Lb = BRB[k]; for (let q = 0; q + 3 < Lb.length; q += 2) if (inPoly((Lb[q] + Lb[q + 2]) / 2, (Lb[q + 1] + Lb[q + 3]) / 2, r)) return true; } return false; })()]));
      for (const r of brRings) { const n = r.length / 2; for (let i = 0; i < n; i++) { const j = (i + 1) % n, x0 = r[i * 2], z0 = r[i * 2 + 1], x1 = r[j * 2], z1 = r[j * 2 + 1], L = Math.hypot(x1 - x0, z1 - z0); if (L < .6) continue;
          const dx = (x1 - x0) / L, dz = (z1 - z0) / L, mx = (x0 + x1) / 2, mz = (z0 + z1) / 2; let nx = -dz, nz = dx; if (inPoly(mx + nx * 1.2, mz + nz * 1.2, r)) { nx = -nx; nz = -nz; } const ox = mx + nx * 1.5, oz = mz + nz * 1.5;
          /* Runde 359 (Ornbau Altmuehlbruecke: the outline juts out around the cutwaters of the piers): with bridge lines on it, an edge far out
             beside the nearest line's deck or across it (more than 50 degrees) is the outline of a pier, not a parapet */
          if (lineIn.get(r)) { let bd = Infinity, bc = 1; for (let k = 0; k < BRB.length; k += 2) { const Lb = BRB[k]; for (let q = 0; q + 3 < Lb.length; q += 2) { const ex = Lb[q + 2] - Lb[q], ez = Lb[q + 3] - Lb[q + 1], L2 = ex * ex + ez * ez || 1, u = Math.max(0, Math.min(1, ((mx - Lb[q]) * ex + (mz - Lb[q + 1]) * ez) / L2)), dd = Math.hypot(Lb[q] + ex * u - mx, Lb[q + 1] + ez * u - mz) - BRB[k + 1]; if (dd < bd) { bd = dd; bc = Math.abs(dx * ex + dz * ez) / Math.sqrt(L2); } } }
            if (bd > 1.2 || bc < .64) continue; }
          if (inPoly(ox, oz, r) || plazaPB.some(b => b[4] !== r && ox >= b[0] && ox <= b[1] && oz >= b[2] && oz <= b[3] && inPoly(ox, oz, b[4])) || near(ox, oz, null) || streetNear(ox, oz)) continue;
          obox(brAreaG, mx - nx * .15, 0, mz - nz * .15, L + .05, .95, .3, dx, dz, PAR); railSegs.push(x0 - nx * .15, z0 - nz * .15, x1 - nx * .15, z1 - nz * .15, .15); /* Runde 325: solid like the others */ } } } }
  /* Runde 51: raised bridges (phone test Bielefeld Stapenhorststrasse: the Ostwestfalendamm runs on a viaduct 6 m above the street and
     its junction; the game had both on one level). A bridge that crosses a street, path or railway where no trough was dug (junctions
     under it, long viaducts) is lifted 5.5 m; connected bridge pieces too; the roads leading on get an embankment ramp (6 %) through
     the height raster; piers every 18 m, never on a carriageway. */
  bauP(0.36, 'Hebe Brücken an');
  const RAISE = 5.5, raised = [], elevSegs = [], Lr0 = RAISE / .06, tileKey = tx + '/' + ty; let endLift426 = null;
  const tb = (() => { const c0 = mk(ext0)(0, 0), c1 = mk(ext0)(ext0, ext0); return [Math.min(c0[0], c1[0]), Math.min(c0[1], c1[1]), Math.max(c0[0], c1[0]), Math.max(c0[1], c1[1])]; })();
  /* Runde 87 (Bremen Hochstrasse Breitenweg: the deck sagged 2-3 m at a tile border): a tile sees its neighbours' lines only clipped (a
     buffer around its own square), so its deck there has a different height (other chain ends). Decks over the tile's own square are
     marked as its own (half width > 0), the others as foreign (< 0): the game takes a foreign deck only where the owner has none */
  const ownP = (p, m = 0) => p[0] >= tb[0] - m && p[0] <= tb[2] + m && p[1] >= tb[1] - m && p[1] <= tb[3] + m;
  /* embankment ramps on the roads that continue from a raised end (following connected lines, most aligned first, up to 92 m).
     Runde 79: a ramp that reaches the edge of the tile is handed over (PENDR) - the neighbour tile carries it on (motorway A2 at
     Bielefeld: the road dropped 4 m within 9 m where the ramp stopped at the tile border) */
  const rampChains = ends => { const nearP = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1.5;
    // Runde 79 (Bielefeld Ostring: the cycle path on the bridge dropped 4 m at its end): footpaths and cycle paths that go on get the ramp too
    const PL = allLines.filter(o => /^(path|track|bridleway)$/.test(o.cls)).map(o => o.line);
    for (const e of ends) { let cur = e.p, ddx = e.dx, ddz = e.dz, got = e.got || 0; const used = new Set(), usedP = new Set(); let moved = false; const E0 = e.E ?? RAISE, LR = E0 / .06; /* Runde 302: a ramp may bring its own height (an abutment over a bank path) */
      /* Runde 87 (Bremen Hauptbahnhof: the tile never finished - a ramp kept picking the copy it had just made of a zero-length line,
         drvLines grew by one each turn, for ever): only the tile's own lines are followed (not the ramp copies), zero-length lines are
         skipped, at most 200 steps */
      const n0 = drvLines.length; let steps = 0;
      /* Runde 424 (Nutzer, Bielefeld Stapenhorststrasse unter dem Ostwestfalendamm: "unten durch fahren bleibt haengen, die Strasse ist nicht
         eben"): the ramp of a slip-road bridge ran on along its 35-50 m slip road and on through the junction under the bridge - the junction
         lay 2.4-3.4 m high, the street beyond on a plateau. A ramp on a motorway, trunk road or slip road ends where it meets an ordinary
         street (the traffic lights at the foot of the slip road, Street View): it reaches the ground there, steeper if the way is shorter - but
         not steeper than 20 % (the slip roads at the Stapenhorststrasse come out at 16 %; a short way would make a step: the ramp then runs
         on as before); service ways and driveways do not count */
      const meta = drvLines.meta || [], g0 = got, chainR = [], onFast = li => li >= 0 && meta[li] && meta[li].fast;
      /* (a grid of the ordinary streets' segments, built once per tile: the plain search over all lines made city tiles 20 % slower) */
      const SG = drvLines.sg || (drvLines.sg = (() => { const g = new Map(); for (let li = 0; li < n0; li++) { if (!meta[li] || meta[li].fast || meta[li].svc) continue; const L = drvLines[li];
          for (let i = 0; i + 3 < L.length; i += 2) { const x0 = Math.floor((Math.min(L[i], L[i + 2]) - 1.5) / 8), x1 = Math.floor((Math.max(L[i], L[i + 2]) + 1.5) / 8), z0 = Math.floor((Math.min(L[i + 1], L[i + 3]) - 1.5) / 8), z1 = Math.floor((Math.max(L[i + 1], L[i + 3]) + 1.5) / 8);
            if ((x1 - x0 + 1) * (z1 - z0 + 1) > 4000) continue; for (let a = x0; a <= x1; a++) for (let b = z0; b <= z1; b++) { const k = a * 100003 + b; let c = g.get(k); if (!c) g.set(k, c = []); c.push(li, i); } } } return g; })());
      const streetAtNode = (p, skip) => { const c = SG.get(Math.floor(p[0] / 8) * 100003 + Math.floor(p[1] / 8)); if (!c) return false;
          for (let q = 0; q < c.length; q += 2) { const li = c[q], i = c[q + 1]; if (li === skip) continue; const L = drvLines[li], ex = L[i + 2] - L[i], ez = L[i + 3] - L[i + 1], l2 = ex * ex + ez * ez; if (l2 < .01) continue; const u = Math.max(0, Math.min(1, ((p[0] - L[i]) * ex + (p[1] - L[i + 1]) * ez) / l2));
            if (Math.hypot(L[i] + ex * u - p[0], L[i + 1] + ez * u - p[1]) < 1.5) return true; } return false; };
      let lastLi = -1, landed = false;
      while (got < LR && steps++ < 200) { if (onFast(lastLi) && got > g0 && E0 * Math.max(0, 1 - g0 / LR) / (got - g0) <= .2 && streetAtNode(cur, lastLi)) { landed = true; break; } let best = null, bs = -2;
        for (const [src, arr, us] of [[0, drvLines, used], [1, PL, usedP]]) for (let li = 0; li < (src ? arr.length : n0); li++) { if (us.has(li)) continue; const L = arr[li]; if (L.length < 4) continue; const a = [L[0], L[1]], z = [L[L.length - 2], L[L.length - 1]];
          for (const [q, rev] of [[a, false], [z, true]]) { if (!nearP(q, cur)) continue; const nx = rev ? L[L.length - 4] - L[L.length - 2] : L[2] - L[0], nz = rev ? L[L.length - 3] - L[L.length - 1] : L[3] - L[1], c = (nx * ddx + nz * ddz) / ((Math.hypot(nx, nz) * Math.hypot(ddx, ddz)) || 1); if (c > bs) { bs = c; best = { li, rev, src }; } } }
        if (!best || bs < .3) { // nothing goes on here: at the tile edge hand the rest over to the neighbour
          if (moved || e.got === undefined) { const m = 14; if (cur[0] < tb[0] + m || cur[0] > tb[2] - m || cur[1] < tb[1] + m || cur[1] > tb[3] - m) if (!PENDR.some(q => q.from === tileKey && Math.hypot(q.p[0] - cur[0], q.p[1] - cur[1]) < 1)) PENDR.push({ p: cur, dx: ddx, dz: ddz, got, from: tileKey, E: e.E }); }
          break; }
        (best.src ? usedP : used).add(best.li); moved = true; const L0 = best.src ? PL[best.li] : drvLines[best.li], L = best.rev ? (() => { const r = []; for (let i = L0.length - 2; i >= 0; i -= 2) r.push(L0[i], L0[i + 1]); return r; })() : Array.from(L0);
        let len = 0; for (let i = 0; i + 3 < L.length; i += 2) len += Math.hypot(L[i + 2] - L[i], L[i + 3] - L[i + 1]);
        if (len < .05) continue; // (marked used above: never again)
        const E = E0 * Math.max(0, 1 - got / LR); drvLines.push(L); drvA.push(best.src ? 1.6 : drvA[best.li]); (drvLines.ramps = drvLines.ramps || [])[drvLines.length - 1] = { E, Lr: LR - got }; chainR.push([drvLines.length - 1, got]);
        lastLi = best.src ? -1 : best.li; got += len; cur = [L[L.length - 2], L[L.length - 1]]; ddx = L[L.length - 2] - L[L.length - 4]; ddz = L[L.length - 1] - L[L.length - 3]; }
      if (landed && got > g0 + .5) { const Es = E0 * Math.max(0, 1 - g0 / LR), D = got - g0; for (const [ri, gi] of chainR) drvLines.ramps[ri] = { E: Es * Math.max(0, 1 - (gi - g0) / D), Lr: D - (gi - g0) }; } } };
  bridgeG.tagNow = 0;
  if (TERRAIN_ON && (brLines.length || pathBr.length)) {
    const DLt = (() => { const c0 = mk(ext0)(0, 0), c1 = mk(ext0)(ext0, ext0); return dipsIn(Math.min(c0[0], c1[0]) - 200, Math.min(c0[1], c1[1]) - 200, Math.max(c0[0], c1[0]) + 200, Math.max(c0[1], c1[1]) + 200); })();
    const segX = (a, b, c, d) => { const ex = b[0] - a[0], ez = b[1] - a[1], fx = d[0] - c[0], fz = d[1] - c[1], den = ex * fz - ez * fx; if (Math.abs(den) < 1e-9) return null;
      const t = ((c[0] - a[0]) * fz - (c[1] - a[1]) * fx) / den, u = ((c[0] - a[0]) * ez - (c[1] - a[1]) * ex) / den; return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [a[0] + ex * t, a[1] + ez * t] : null; };
    /* Runde 83 (Bielefeld Ostwestfalendamm: the Haller Weg bridge and footbridges crossed the expressway at its own level): a bridge over a
       motorway or trunk road (Kraftfahrstrasse) is lifted whatever its own class and length - footbridges included (they were never lifted) */
    const LBB = new Map(), lbb = L => { let b = LBB.get(L); if (!b) { b = [Infinity, -Infinity, Infinity, -Infinity]; for (let i = 0; i < L.length; i += 2) { if (L[i] < b[0]) b[0] = L[i]; if (L[i] > b[1]) b[1] = L[i]; if (L[i + 1] < b[2]) b[2] = L[i + 1]; if (L[i + 1] > b[3]) b[3] = L[i + 1]; } LBB.set(L, b); } return b; },
      bbX = (L, M) => { const a = lbb(L), b = lbb(M); return a[0] <= b[1] && b[0] <= a[1] && a[2] <= b[3] && b[2] <= a[3]; }; /* Runde 461 (load time): two lines whose boxes do not meet cannot cross - skipped (was every segment pair: 2.4 s per 9 Köln tiles) */
    const FASTL = allLines.filter(o => /^(motorway|trunk)$/.test(o.cls)).map(o => o.line);
    const crossFast = L => { for (const M of FASTL) if (bbX(L, M)) for (let i = 0; i + 3 < L.length; i += 2) for (let j = 0; j + 3 < M.length; j += 2) if (segX([L[i], L[i + 1]], [L[i + 2], L[i + 3]], [M[j], M[j + 1]], [M[j + 2], M[j + 3]])) return true; return false; };
    for (const b of pathBr) if (crossFast(b.line)) brLines.push(Object.assign({ path: true }, b));
    const isRaised = new Array(brLines.length).fill(false);
    brLines.forEach((b, bi) => { const L = b.line; const hE = Math.min(hAt(L[0], L[1]), hAt(L[L.length - 2], L[L.length - 1]));
      const cum = [0]; for (let i = 0; i + 3 < L.length; i += 2) cum.push(cum[cum.length - 1] + Math.hypot(L[i + 2] - L[i], L[i + 3] - L[i + 1])); const tot = cum[cum.length - 1];
      if (b.layer >= 2 && tot >= 40) { const mx = L[Math.floor(L.length / 4) * 2], mz = L[Math.floor(L.length / 4) * 2 + 1]; if (hE - hAt(mx, mz) <= 3) { isRaised[bi] = true; (self.RAISEDWHY = self.RAISEDWHY || []).push(toLatLon(mx, mz).map(v => +v.toFixed(5)).concat(['layer' + b.layer])); } } // layer 2+: above something that is itself raised or a square (Hannover Raschplatzhochstrasse)
      for (const o of allLines) { if (isRaised[bi]) break; const M = o.line; if (!bbX(L, M)) continue;
        for (let i = 0; i + 3 < L.length && !isRaised[bi]; i += 2) for (let j = 0; j + 3 < M.length; j += 2) {
          const c = segX([L[i], L[i + 1]], [L[i + 2], L[i + 3]], [M[j], M[j + 1]], [M[j + 2], M[j + 3]]); if (!c) continue;
          { const sc = cum[i / 2] + Math.hypot(c[0] - L[i], c[1] - L[i + 1]); if (sc < 8 || tot - sc < 8) continue; } // at the abutment: a junction at the bridge end, nothing passes under (Ludwigshafen harbour bridge)
          { const sc = cum[i / 2] + Math.hypot(c[0] - L[i], c[1] - L[i + 1]), hl = hAt(L[0], L[1]) + (hAt(L[L.length - 2], L[L.length - 1]) - hAt(L[0], L[1])) * sc / tot; if (hl - hAt(c[0], c[1]) > 3) continue; } // a valley under a viaduct: room enough already (Runde 83: against the line between the ends, not the lower end - a bridge leaving a dam was lifted)
          if (dipAtList(DLt, c[0], c[1]) > 1) continue; // the street below was dug into a trough: the bridge stays where it is
          isRaised[bi] = true; if (!/^(path|track|bridleway)$/.test(o.cls)) b.road = true; if (/^(motorway|trunk)$/.test(o.cls)) b.overFast = true; (self.RAISEDWHY = self.RAISEDWHY || []).push(toLatLon(c[0], c[1]).map(v => +v.toFixed(5)).concat([o.cls])); break; } } });
    brLines.forEach((b, bi) => { if (!isRaised[bi] || b.overFast) return; const L = b.line, hE = Math.min(hAt(L[0], L[1]), hAt(L[L.length - 2], L[L.length - 1])); // a motorway/trunk road really passes under (same tests as above)
      const cum = [0]; for (let i = 0; i + 3 < L.length; i += 2) cum.push(cum[cum.length - 1] + Math.hypot(L[i + 2] - L[i], L[i + 3] - L[i + 1])); const tot = cum[cum.length - 1];
      for (const M of FASTL) if (bbX(L, M)) for (let i = 0; i + 3 < L.length && !b.overFast; i += 2) for (let j = 0; j + 3 < M.length; j += 2) { const c = segX([L[i], L[i + 1]], [L[i + 2], L[i + 3]], [M[j], M[j + 1]], [M[j + 2], M[j + 3]]); if (!c) continue;
        const sc = cum[i / 2] + Math.hypot(c[0] - L[i], c[1] - L[i + 1]); if (sc < 8 || tot - sc < 8) continue; if (hAt(L[0], L[1]) + (hAt(L[L.length - 2], L[L.length - 1]) - hAt(L[0], L[1])) * sc / tot - hAt(c[0], c[1]) > 3) continue; if (dipAtList(DLt, c[0], c[1]) > 1) continue; b.overFast = true; break; } });
    const near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1.5, ends = b => [[b.line[0], b.line[1]], [b.line[b.line.length - 2], b.line[b.line.length - 1]]];
    for (let changed = true; changed;) { changed = false; brLines.forEach((b, i) => { if (isRaised[i]) return; for (let j = 0; j < brLines.length; j++) if (isRaised[j] && ends(b).some(p => ends(brLines[j]).some(q => near(p, q)))) { isRaised[i] = true; changed = true; break; } }); }
    { /* systematic test (Runde 52): streets over railways and motorways in a cutting were humped (Hamburg Altmannbruecke, Berlin Kaiserdamm).
         Raised only: groups with a motorway/trunk (or their ramps) or 250 m and more of bridge; never over a lowered line (layer < 0) */
      const grp = new Array(brLines.length).fill(-1); let ng = 0;
      for (let i = 0; i < brLines.length; i++) { if (!isRaised[i] || grp[i] >= 0) continue; const st = [i]; grp[i] = ng;
        while (st.length) { const a = st.pop(); for (let j = 0; j < brLines.length; j++) if (isRaised[j] && grp[j] < 0 && ends(brLines[a]).some(p => ends(brLines[j]).some(q => near(p, q)))) { grp[j] = ng; st.push(j); } } ng++; }
      const lineLen = L => { let l = 0; for (let k = 0; k + 3 < L.length; k += 2) l += Math.hypot(L[k + 2] - L[k], L[k + 3] - L[k + 1]); return l; };
      for (let g = 0; g < ng; g++) { const mem = brLines.map((b, i) => [b, i]).filter(([, i]) => grp[i] === g); let len = 0, fast = false, low = false, road = false;
        let lay2 = false; const totLen = mem.reduce((a, [b]) => a + lineLen(b.line), 0); for (const [b] of mem) { len += lineLen(b.line); if (b.road) road = true; if (b.layer >= 2) lay2 = true; if (b.cls === 'motorway' || b.cls === 'trunk' || b.overFast) fast = true;
          const L = b.line; if (!(b.layer >= 2 && totLen >= 250)) for (const M of lowLines) { if (low) break; if (!bbX(L, M)) continue; for (let i = 0; i + 3 < L.length && !low; i += 2) for (let j = 0; j + 3 < M.length; j += 2) if (segX([L[i], L[i + 1]], [L[i + 2], L[i + 3]], [M[j], M[j + 1]], [M[j + 2], M[j + 3]])) { low = true; break; } } }
        if (lay2 && len >= 250) fast = true; /* layer 2+ only on long viaducts (Hannover Raschplatz ~1 km; Berlin Kaiserdamm is layer 2 over a U-Bahn bridge, short) */
        let wet = 0, nsm = 0; if (!road && len >= 250) for (const [b] of mem) sampleLine(b.line, 10, (x, z) => { nsm++; for (const pl of waterPolys) if (inPoly(x, z, pl[0])) { wet++; break; } });
        const overLand = nsm > 0 && wet / nsm < .3; /* a long viaduct over land (Hamburg B4 Hochstrasse runs along above the street) vs. a river bridge with a bank path under it (Dresden, Frankfurt) */
        if (low || !(fast || (len >= 250 && (road || overLand)))) for (const [, i] of mem) isRaised[i] = false; } } // a long river bridge over a bank path only: stays at street level (Frankfurt Floesserbruecke)
    /* Runde 79 (Bielefeld Ostring: the cycle path is mapped as its own bridge beside the road bridge - the road went up, the path stayed
       down and lay half inside the raised deck, a 4 m step): bridges that run alongside a raised one (>= 70 % of their length within
       its width + 6 m, roughly parallel) are lifted with it - sidewalks, cycle paths, separately mapped carriageways */
    { const rl = brLines.filter((b, i) => isRaised[i]); const along = b => { let n = 0, ok = 0; const L = b.line;
        sampleLineDir(L, 3, (x, z, dx, dz) => { n++; for (const r of rl) { const M = r.line; for (let j = 0; j + 3 < M.length; j += 2) { const ex = M[j + 2] - M[j], ez = M[j + 3] - M[j + 1], l2 = ex * ex + ez * ez; if (l2 < .01) continue;
          const u = Math.max(0, Math.min(1, ((x - M[j]) * ex + (z - M[j + 1]) * ez) / l2)); if (Math.hypot(M[j] + ex * u - x, M[j + 1] + ez * u - z) < r.w / 2 + 6 && Math.abs(ex * dx + ez * dz) / Math.sqrt(l2) > .8) { ok++; return; } } } });
        return n > 0 && ok / n >= .7; };
      if (rl.length) { brLines.forEach((b, i) => { if (!isRaised[i] && along(b)) isRaised[i] = true; }); for (const b of sideBr) if (along(b)) { brLines.push(Object.assign({ layer: 1, side: true }, b)); isRaised.push(true); } } }
    brLines.forEach((b, i) => { if (!isRaised[i]) return; raised.push(b); }); // Runde 83: the deck of a raised bridge is a spanning deck (below), 5.5 m above the line between its ends
    /* Runde 79: at a free end (abutment) the deck reaches 3 m onto the ramp - the 4 m height raster rounds the top of the ramp off there
       (a 1 m step when driving off the bridge) */
    /* Runde 84 (OWD: carriageway bridge and slip-road bridge merge at one node, both coming from behind - neither end got its ramp, a 4.7 m
       step): an end is inside the raised structure only if another raised line goes ON forward from it */
    const goesOn = (b, p, k) => { const L = b.line, ox = k ? L[L.length - 2] - L[L.length - 4] : L[0] - L[2], oz = k ? L[L.length - 1] - L[L.length - 3] : L[1] - L[3];
      return raised.some(o => { if (o === b) return false; const M = o.line; for (const [q, n] of [[[M[0], M[1]], [M[2], M[3]]], [[M[M.length - 2], M[M.length - 1]], [M[M.length - 4], M[M.length - 3]]]]) if (near(p, q) && ((n[0] - q[0]) * ox + (n[1] - q[1]) * oz) > 0) return true; return false; }); };
    /* Runde 426: with the laser terrain the ramp before a raised end is as high as the lines under the raised structure ask, less 6 % of the
       way to them (straight-line distance, never shorter than the real way); no line under it within 92 m: the full 5.5 m as before */
    const UNDR = LASER() ? allLines.filter(o => !o.tun && o.cls !== 'pier') : null;
    const CRR = UNDR ? (() => { const o = []; for (const b of raised) { const L = b.line, UN = UNDR.filter(U => boxMeet(lineBox(L), lineBox(U.line))); /* Runde 461: only lines whose box meets */ for (let i = 0; i + 3 < L.length; i += 2) for (const U of UN) { const M = U.line, cl = /^(motorway|trunk|rail|transit)$/.test(U.cls) ? 4.7 : /^(path|track|bridleway)$/.test(U.cls) ? 2.6 : 4.2;
      for (let j = 0; j + 3 < M.length; j += 2) { const c = segX([L[i], L[i + 1]], [L[i + 2], L[i + 3]], [M[j], M[j + 1]], [M[j + 2], M[j + 3]]); if (!c) continue; const mh = cl < 4.7 ? hoeheAt(c[0], c[1]) : null; o.push([c[0], c[1], hAt(c[0], c[1]) - dipAtList(DLt, c[0], c[1]) + (mh !== null ? mh + .2 : cl)]); } } } return o; })() : null;
    endLift426 = p => { if (!CRR) return RAISE; let nd = -Infinity; for (const [x, z, h] of CRR) { const d = Math.hypot(x - p[0], z - p[1]); if (d < 8 || d > 92) continue; nd = Math.max(nd, h - .06 * d); } return nd === -Infinity ? RAISE : Math.max(0, Math.min(RAISE, nd - hAt(p[0], p[1]))); };
    for (const b of raised) { const L = b.line; for (const k of [0, 1]) { const p = k ? [L[L.length - 2], L[L.length - 1]] : [L[0], L[1]], q = k ? [L[L.length - 4], L[L.length - 3]] : [L[2], L[3]];
      if (goesOn(b, p, k)) continue; const dx = p[0] - q[0], dz = p[1] - q[1], l = Math.hypot(dx, dz) || 1;
      elevSegs.push(p[0], p[1], p[0] + dx / l * 3, p[1] + dz / l * 3, b.w / 2 + 1.6, endLift426(p)); } } /* Runde 426: as high as its ramp */
    // embankment ramps on the roads that continue from a raised end (following connected lines, most aligned first, up to 92 m)
    const Lr = RAISE / .06, rEnds = []; for (const b of raised) for (const [p, k] of [[ends(b)[0], 0], [ends(b)[1], 1]]) { if (goesOn(b, p, k) || !ownP(p, -.5)) continue; /* Runde 329 (Bremen Hochstrasse Breitenweg at the Herdentor: a junction of the viaduct lies on a tile edge - the line cut there by the map tile looked like a free end and the streets below, cut at the same edge, were ramped 5.5 m up to the deck): only an end inside the tile's own square is an end; a ramp across the edge is handed over (PENDR) */ const L = b.line, i = k ? L.length - 4 : 2; rEnds.push({ p, dx: k ? L[L.length - 2] - L[L.length - 4] : L[0] - L[2], dz: k ? L[L.length - 1] - L[L.length - 3] : L[1] - L[3], E: endLift426(p) }); }
    /* Runde 79 (systematic test of motorway interchanges): at the end of a raised bridge often several roads go on (slip roads branch
       off); only the best aligned one got a ramp, the others dropped 5.5 m. Now every road leaving the end forwards starts a ramp chain */
    { const extra = []; for (const e of rEnds) { const firsts = [];
        for (let li = 0; li < drvLines.length; li++) { const L = drvLines[li]; for (const [q, rev] of [[[L[0], L[1]], false], [[L[L.length - 2], L[L.length - 1]], true]]) { if (!near(q, e.p)) continue;
          const nx = rev ? L[L.length - 4] - L[L.length - 2] : L[2] - L[0], nz = rev ? L[L.length - 3] - L[L.length - 1] : L[3] - L[1], c = (nx * e.dx + nz * e.dz) / ((Math.hypot(nx, nz) * Math.hypot(e.dx, e.dz)) || 1);
          if (c > .15 && !raised.some(b => b.line === L)) firsts.push([c, nx, nz]); } }
        firsts.sort((a, b) => b[0] - a[0]); for (const f of firsts.slice(1)) extra.push({ p: e.p, dx: f[1], dz: f[2], E: e.E }); }
      rEnds.push(...extra); }
    rampChains(rEnds);
    // piers under the raised decks
    /* Runde 446 (Nutzer, Köln Zoobrücke: thin posts in the Rhine under and beside the bridge, ending metres under the deck): these piers
       of fixed height (5.5 m deck of Runde 79) stood every 18 m along each raised line - the decks have long had their real height from the
       span net, which sets its own piers to the deck (Runde 347). The fixed piers are no longer built */
  }
  if (TERRAIN_ON) { const m = 16, inc = PENDR.filter(e => e.from !== tileKey && e.p[0] > tb[0] - m && e.p[0] < tb[2] + m && e.p[1] > tb[1] - m && e.p[1] < tb[3] + m);
    for (const e of inc) { // pick the ramp up on our own line where it passes the handed-over point (tiles overlap: line ends differ)
      const dl = Math.hypot(e.dx, e.dz) || 1; let best = null, bd = 6;
      for (let li = 0; li < drvLines.length; li++) { const L = drvLines[li]; for (let i = 0; i + 3 < L.length; i += 2) { const ex = L[i + 2] - L[i], ez = L[i + 3] - L[i + 1], l2 = ex * ex + ez * ez; if (l2 < .01) continue;
          const u = Math.max(0, Math.min(1, ((e.p[0] - L[i]) * ex + (e.p[1] - L[i + 1]) * ez) / l2)), d = Math.hypot(L[i] + ex * u - e.p[0], L[i + 1] + ez * u - e.p[1]), c = (ex * e.dx + ez * e.dz) / (Math.sqrt(l2) * dl);
          if (d < bd && Math.abs(c) > .5) { bd = d; best = { li, i, u, rev: c < 0 }; } } }
      if (!best) continue; const L0 = drvLines[best.li], px = L0[best.i] + (L0[best.i + 2] - L0[best.i]) * best.u, pz = L0[best.i + 1] + (L0[best.i + 3] - L0[best.i + 1]) * best.u, sub = [px, pz];
      if (!best.rev) for (let k = best.i + 2; k < L0.length; k += 2) sub.push(L0[k], L0[k + 1]); else for (let k = best.i; k >= 0; k -= 2) sub.push(L0[k], L0[k + 1]);
      if (sub.length < 4) continue; let len = 0; for (let k = 0; k + 3 < sub.length; k += 2) len += Math.hypot(sub[k + 2] - sub[k], sub[k + 3] - sub[k + 1]);
      drvLines.push(sub); drvA.push(drvA[best.li]); (drvLines.ramps = drvLines.ramps || [])[drvLines.length - 1] = { E: RAISE * Math.max(0, 1 - e.got / Lr0), Lr: Lr0 - e.got };
      if (e.got + len < Lr0) rampChains([{ p: [sub[sub.length - 2], sub[sub.length - 1]], dx: sub[sub.length - 2] - sub[sub.length - 4], dz: sub[sub.length - 1] - sub[sub.length - 3], got: e.got + len }]); } }
  /* Runde 83 (Ostwestfalendamm: on the dam the road dipped to street level at every underpass): a bridge follows the natural terrain only
     where the ground under it is not lower than the line between its two ends - over an underpass, a valley or a river the deck spans
     straight from abutment to abutment. Bridges of one chain (OSM splits them) count as one; lifted bridges keep their +5.5 m */
  const spanSegs = [], spanKind = [], spanPc = [], upRamps = [];
  /* Runde 421 (Nutzer, Muenster Stolbergstrasse: "von schraeg oben ein gezackter Schotterrand neben der Bruecke"): an open underpass cuts the
     embankment back to street half + 6.5 m (+ one 4 m raster cell where the cut steps up); the railway bridge over it is often shorter (14 m
     deck, its end 2.8 m from the street edge) - beside it the ballast and tracks fell into the cut in steps. A railway deck that crosses an
     open underpass now reaches on at its own height until it is clear of the cut, as the real abutments carry the track over the opening */
  if (TERRAIN_ON && LASER() && spanLines.length) { const UL = OPENU.map(([l, hw]) => [l, hw]);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const e of OPEN4.get((tx + dx) + '/' + (ty + dy)) || []) { if (ROAD[e.cls]) UL.push([e.o, (ROAD[e.cls][0] || 4) / 2]); for (const [p2, c2] of e.more) if (ROAD[c2]) UL.push([p2, (ROAD[c2][0] || 4) / 2]); }
    const dl = (px, pz, l) => { let m = Infinity; for (let i = 0; i + 3 < l.length; i += 2) { const fx = l[i + 2] - l[i], fz = l[i + 3] - l[i + 1], L2 = fx * fx + fz * fz, t = L2 ? Math.max(0, Math.min(1, ((px - l[i]) * fx + (pz - l[i + 1]) * fz) / L2)) : 0; m = Math.min(m, Math.hypot(px - l[i] - fx * t, pz - l[i + 1] - fz * t)); } return m; };
    const crosses = (a, b) => { for (let i = 0; i + 3 < a.length; i += 2) for (let j = 0; j + 3 < b.length; j += 2) { const ex = a[i + 2] - a[i], ez = a[i + 3] - a[i + 1], fx = b[j + 2] - b[j], fz = b[j + 3] - b[j + 1], den = ex * fz - ez * fx; if (Math.abs(den) < 1e-9) continue;
        const t = ((b[j] - a[i]) * fz - (b[j + 1] - a[i + 1]) * fx) / den, u = ((b[j] - a[i]) * ez - (b[j + 1] - a[i + 1]) * ex) / den; if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return true; } return false; };
    if (UL.length) for (const sp of spanLines) { if (!/^(rail|transit)$/.test(sp.cls) || sp.col === undefined) continue; const L = sp.line; if (L.length < 4) continue;
      const over = UL.filter(([l]) => crosses(L, l)); if (!over.length) continue;
      for (const k of [0, 1]) { const ex = k ? L[L.length - 2] : L[0], ez = k ? L[L.length - 1] : L[1], qx = k ? L[L.length - 4] : L[2], qz = k ? L[L.length - 3] : L[3], dd = Math.hypot(ex - qx, ez - qz); if (dd < .1) continue;
        const ux = (ex - qx) / dd, uz = (ez - qz) / dd, clear = (x, z) => over.every(([l, hw]) => dl(x, z, l) >= hw + OPW + DZC * .75);
        if (clear(ex, ez)) continue; let e = 0; while (e < 24 && !clear(ex + ux * e, ez + uz * e)) e += .5; if (e < .5) continue;
        const nx2 = ex + ux * e, nz2 = ez + uz * e, mx = (ex + nx2) / 2, mz = (ez + nz2) / 2;
        obox(bridgeG, mx, -1.1, mz, e + .05, 1.1, sp.w + 3, ux, uz, hex('#8e8b84')); ribbon(bridgeG, [ex - ux * .3, ez - uz * .3, nx2, nz2], sp.w, sp.y, sp.col);
        if (k) L.push(nx2, nz2); else L.unshift(nx2, nz2); } } }
  if (TERRAIN_ON && spanLines.length) { const rset = new Set(raised.map(b => b.line)), SL = spanLines, nr = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1.5;
    const E = SL.map(b => [[b.line[0], b.line[1]], [b.line[b.line.length - 2], b.line[b.line.length - 1]]]), dirOut = (i, k) => { const L = SL[i].line; return k ? [L[L.length - 2] - L[L.length - 4], L[L.length - 1] - L[L.length - 3]] : [L[0] - L[2], L[1] - L[3]]; },
      nb = (i, k) => { const o = [], a = dirOut(i, k); for (let j = 0; j < SL.length; j++) if (j !== i) for (const kk of [0, 1]) if (nr(E[i][k], E[j][kk])) { const b = dirOut(j, kk); if (-(a[0] * b[0] + a[1] * b[1]) / ((Math.hypot(a[0], a[1]) * Math.hypot(b[0], b[1])) || 1) > .3) o.push([j, kk]); } return o; }; // Runde 84: only a bridge that goes ON (not two that merge from behind, a V) continues the chain
    const used = new Set();
    const chainFrom = (i0, k0) => { const pts = [], ws = []; let i = i0, k = k0, up = false, rail = false, path = true, layer = 1, rf = false; // k: the end we enter by; up: a raised bridge in the chain
      while (i !== undefined && !used.has(i)) { used.add(i); layer = Math.max(layer, SL[i].layer || 1); if (rset.has(SL[i].line)) up = true; if (SL[i].rf) rf = true; if (/^(rail|transit)$/.test(SL[i].cls)) rail = true; if (!/^(path|track|bridleway)$/.test(SL[i].cls)) path = false; const L = SL[i].line, seq = []; if (k === 0) for (let q = 0; q < L.length; q += 2) seq.push([L[q], L[q + 1]]); else for (let q = L.length - 2; q >= 0; q -= 2) seq.push([L[q], L[q + 1]]);
        for (const p of (pts.length ? seq.slice(1) : seq)) { pts.push(p); ws.push(SL[i].w); }
        const out = nb(i, 1 - k); if (out.length !== 1 || nb(out[0][0], out[0][1]).length !== 1) break; [i, k] = out[0]; }
      return { pts, ws, up, rail, path, layer, rf }; };
    const chains = []; for (let i = 0; i < SL.length; i++) for (const k of [0, 1]) if (!used.has(i) && nb(i, k).length !== 1) chains.push(chainFrom(i, k));
    for (let i = 0; i < SL.length; i++) if (!used.has(i)) chains.push(chainFrom(i, 0));
    /* Runde 84 (Essen A40 in its cutting: the bridges over it lay down in the cutting - their mapped pieces end on the slopes): over a
       motorway, trunk road or railway the deck keeps 4.7 m above that line (its trough included), falling off at most 10 % towards the ends */
    const DLs = (() => { const c0 = mk(ext0)(0, 0), c1 = mk(ext0)(ext0, ext0); return dipsIn(Math.min(c0[0], c1[0]) - 200, Math.min(c0[1], c1[1]) - 200, Math.max(c0[0], c1[0]) + 200, Math.max(c0[1], c1[1]) + 200); })();
    const UNDER = allLines.filter(o => /^(motorway|trunk|rail|transit)$/.test(o.cls)).map(o => o.line);
    const sX = (a, b, c, d) => { const ex = b[0] - a[0], ez = b[1] - a[1], fx = d[0] - c[0], fz = d[1] - c[1], den = ex * fz - ez * fx; if (Math.abs(den) < 1e-9) return null;
      const t = ((c[0] - a[0]) * fz - (c[1] - a[1]) * fx) / den, u = ((c[0] - a[0]) * ez - (c[1] - a[1]) * ex) / den; return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null; };
    /* Runde 295 (bridge survey against Google Earth, 16 bridges: 11 river bridges lay 3-15 m too low, often only 1.5-4 m over the water -
       the deck only spanned between the ground heights of its ends): over water a bridge keeps a clearance that grows with the width of the
       water it crosses - 3 m + 3 % of that width, at most 14 m (a brook ~4 m, the Rhine 14 m) - as lift requirements like a road below,
       so the deck rises from its ends at most 10 % and arches over the water. For every bridge, road or rail. */
    const WRB = waterRings.map(r => { let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity; for (let i = 0; i < r.length; i += 2) { if (r[i] < x0) x0 = r[i]; if (r[i] > x1) x1 = r[i]; if (r[i + 1] < z0) z0 = r[i + 1]; if (r[i + 1] > z1) z1 = r[i + 1]; } return [x0, x1, z0, z1]; });
    const inWater = (x, z) => { for (let k = 0; k < waterRings.length; k++) { const b = WRB[k]; if (x < b[0] || x > b[1] || z < b[2] || z > b[3]) continue; if (inPoly(x, z, waterRings[k])) return true; } return false; };
    const wLow = (x, z) => { let lo = Infinity; for (let a = -24; a <= 24; a += 8) for (let b = -24; b <= 24; b += 8) if (inWater(x + a, z + b)) lo = Math.min(lo, hAt(x + a, z + b)); return lo === Infinity ? hAt(x, z) : lo; }; /* Runde 454: the lowest water ground within 24 m (was hWater) */
    for (const ch of chains) { const P0 = ch.pts; if (P0.length < 2 || !TERRAIN_ON) continue; const wq = []; let acc = 0;
      for (let i = 0; i + 1 < P0.length; i++) { const sl = Math.hypot(P0[i + 1][0] - P0[i][0], P0[i + 1][1] - P0[i][1]), n = Math.max(1, Math.ceil(sl / 6));
        for (let q = 0; q < n; q++) { const x = P0[i][0] + (P0[i + 1][0] - P0[i][0]) * (q + .5) / n, z = P0[i][1] + (P0[i + 1][1] - P0[i][1]) * (q + .5) / n; if (inWater(x, z)) wq.push([acc + sl * (q + .5) / n, x, z, sl / n]); }
        acc += sl; }
      if (wq.length) { const wl = wq.reduce((a, q) => a + q[3], 0); let C = Math.min(14, 3 + wl * .03); /* Runde 342: where the WSV gives the clearance of this bridge, at least that plus 1 m for the deck */ for (const q of wq) { const w = wsvAt(q[1], q[2], 60); if (w !== null) C = Math.max(C, w + 1); } ch.wreq = wq.map(([sv, x, z]) => [sv, wLow(x, z) - WL() + C]); } }
    for (const ch of chains) { const P0 = ch.pts; if (P0.length < 2) continue; const req = ch.wreq ? ch.wreq.slice() : []; let acc = 0; // railway bridges: the line below is dug in instead (Runde 83)
      if (!ch.rail) for (let i = 0; i + 1 < P0.length; i++) { const sl = Math.hypot(P0[i + 1][0] - P0[i][0], P0[i + 1][1] - P0[i][1]);
        for (const M of UNDER) for (let j = 0; j + 3 < M.length; j += 2) { const t = sX(P0[i], P0[i + 1], [M[j], M[j + 1]], [M[j + 2], M[j + 3]]); if (t === null) continue;
          const cx = P0[i][0] + (P0[i + 1][0] - P0[i][0]) * t, cz = P0[i][1] + (P0[i + 1][1] - P0[i][1]) * t; req.push([acc + sl * t, hAt(cx, cz) - dipAtList(DLs, cx, cz) + 4.7]); }
        acc += sl; }
      if (!req.length) continue; ch.req = req; // resample every 4 m so the deck can bend over the line below
      const pts = [P0[0]], ws = [ch.ws[0]]; for (let i = 0; i + 1 < P0.length; i++) { const sl = Math.hypot(P0[i + 1][0] - P0[i][0], P0[i + 1][1] - P0[i][1]), n = Math.max(1, Math.ceil(sl / 4)); for (let q = 1; q <= n; q++) { pts.push([P0[i][0] + (P0[i + 1][0] - P0[i][0]) * q / n, P0[i][1] + (P0[i + 1][1] - P0[i][1]) * q / n]); ws.push(ch.ws[i]); } }
      ch.pts = pts; ch.ws = ws; }
    for (const ch of chains) if (!ch.req && ch.pts.length > 1) { const P0 = ch.pts, pts = [P0[0]], ws = [ch.ws[0]]; for (let i = 0; i + 1 < P0.length; i++) { const sl = Math.hypot(P0[i + 1][0] - P0[i][0], P0[i + 1][1] - P0[i][1]), n = Math.max(1, Math.ceil(sl / 8)); for (let q = 1; q <= n; q++) { pts.push([P0[i][0] + (P0[i + 1][0] - P0[i][0]) * q / n, P0[i][1] + (P0[i + 1][1] - P0[i][1]) * q / n]); ws.push(ch.ws[i]); } } ch.pts = pts; ch.ws = ws; } // (short pieces: each one belongs to one tile)
    const ownSeg = (a, b) => ownP([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
    const cumOf = P => { const c = [0]; for (let i = 1; i < P.length; i++) c.push(c[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1])); return c; };
    const atS = (P, cm, sv) => { for (let i = 0; i + 1 < P.length; i++) if (cm[i + 1] >= sv || i + 2 === P.length) { const f = cm[i + 1] > cm[i] ? Math.min(1, Math.max(0, (sv - cm[i]) / (cm[i + 1] - cm[i]))) : 0; return [P[i][0] + (P[i + 1][0] - P[i][0]) * f, P[i][1] + (P[i + 1][1] - P[i][1]) * f]; } return P[0]; };
    /* upper convex hull of required heights (Runde 290): a deck never sags between bumps of the terrain below it */
    const hullOf = (cum, rq) => { const hull = []; for (let i = 0; i < rq.length; i++) { while (hull.length >= 2) { const a = hull[hull.length - 2], b = hull[hull.length - 1]; if ((cum[b] - cum[a]) * (rq[i] - rq[a]) - (rq[b] - rq[a]) * (cum[i] - cum[a]) >= 0) hull.pop(); else break; } hull.push(i); }
      const DH = new Float64Array(rq.length); if (hull.length === 1) DH[0] = rq[0]; for (let h = 0; h + 1 < hull.length; h++) { const a = hull[h], b = hull[h + 1]; for (let i = a; i <= b; i++) DH[i] = rq[a] + (rq[b] - rq[a]) * ((cum[i] - cum[a]) / ((cum[b] - cum[a]) || 1)); } return DH; };
    /* raised bridges (Runde 51/83): 5.5 m over the line between their ends, at least 4.7 m over the ground, each chain on its own as before;
       their end heights go into the registry - the net takes them where its lines join (Runde 298) */
    /* Runde 304 (Duesseldorf Rheinkniebruecke: the footways beside the carriageways lay 5 m above them - lifted with some raised road nearby
       (Runde 79) while the carriageway they run along is not raised): a raised footway running mostly (>= 70 %) beside a bridge carriageway
       that is not raised (within 10 m, same direction) belongs to that carriageway and joins the net */
    { const flat = chains.filter(c => !c.up && !c.path && Math.max(...c.ws) > 4 && c.pts.length > 1);
      for (const ch of chains) { if (!ch.up || !(ch.path || Math.max(...ch.ws) <= 4) || ch.pts.length < 2) continue; const P = ch.pts; let n = 0, ok = 0; /* footways and other narrow lines */
        for (let i = 0; i + 1 < P.length; i++) { const q = [(P[i][0] + P[i + 1][0]) / 2, (P[i][1] + P[i + 1][1]) / 2], dx = P[i + 1][0] - P[i][0], dz = P[i + 1][1] - P[i][1], L = Math.hypot(dx, dz) || 1; n++;
          let hit = false; for (const c of flat) { const Q = c.pts; for (let j = 0; j + 1 < Q.length && !hit; j++) { const ex = Q[j + 1][0] - Q[j][0], ez = Q[j + 1][1] - Q[j][1], M = Math.hypot(ex, ez) || 1; if (Math.abs((ex * dx + ez * dz) / (L * M)) < .8) continue; const u = Math.max(0, Math.min(1, ((q[0] - Q[j][0]) * ex + (q[1] - Q[j][1]) * ez) / (M * M))); if (Math.hypot(Q[j][0] + ex * u - q[0], Q[j][1] + ez * u - q[1]) < 10) hit = true; } if (hit) break; }
          if (hit) ok++; }
        if (n && ok / n >= .7) ch.up = false; } }
    const UPF = [];
    /* Runde 304 (Duesseldorf Rheinkniebruecke: carriageways and footways of one raised bridge lay 5 m apart - each raised chain was worked
       out on its own, 5.5 m over the line between ITS ends): raised bridges join the net too - their land ends lie 5.5 m above the ground
       (with the ramp on the road before them, Runde 84), and they keep at least 4.7 m over the ground all along */
    /* Runde 298 (Nutzer, Koeln Hohenzollernbruecke against Google Earth 3D: one level deck from the station's track field over the river;
       in the game the tracks dipped to the bank, the footways formed a lower deck of their own, and every tile saw the structure differently):
       ONE net of bridge lines for all tiles. Each tile cuts its bridge lines exactly at its edge and enters the pieces in the shared registry
       (ends, length, ground at the ends, whether an end lies on land, the least heights the lines need there - water, lines below). Every tile
       works out the same net from all pieces entered so far: ends of one layer and kind that meet (3 m) are one point, a footway ending
       alongside a carriageway or tracks (10 m, same direction) joins that point, a point stands on the ground only where nothing goes on beyond it (no line leaves it the other way; on land), the
       heights between are evened out by length, never below what the lines need. Each tile then draws its own pieces between those heights;
       neighbours that share a point are built once more. */
    if (TERRAIN_ON) {
      const landEnd = q => !inWater(q[0], q[1]) && (!WL() || hAt(q[0], q[1]) > wLow(q[0], q[1]) - WL() + .3);
      /* Runde 476: ends where a line on the ground goes on (an end of a ground line within 1.5 m) - such an end does not jump a gap to a deck point */
      const GEND = []; for (const o of allLines) { if (o.tun || !o.line || o.line.length < 4) continue; const l = o.line; GEND.push(l[0], l[1], l[l.length - 2], l[l.length - 1]); }
      const goesOnGround = q => { for (let i = 0; i < GEND.length; i += 2) if (Math.abs(GEND[i] - q[0]) < 1.5 && Math.abs(GEND[i + 1] - q[1]) < 1.5) return true; return false; };
      const onEdge = q => Math.min(Math.abs(q[0] - tb[0]), Math.abs(q[0] - tb[2]), Math.abs(q[1] - tb[1]), Math.abs(q[1] - tb[3])) < .5;
      const clip = (a, b) => { let t0 = 0, t1 = 1; const dx = b[0] - a[0], dz = b[1] - a[1];
        for (const [pp, qq] of [[-dx, a[0] - tb[0]], [dx, tb[2] - a[0]], [-dz, a[1] - tb[1]], [dz, tb[3] - a[1]]]) { if (Math.abs(pp) < 1e-12) { if (qq < 0) return null; continue; } const r = qq / pp; if (pp < 0) { if (r > t1) return null; if (r > t0) t0 = r; } else { if (r < t0) return null; if (r < t1) t1 = r; } }
        return t1 - t0 > 1e-9 ? [t0, t1] : null; };
      /* Runde 343 (Stuttgart, track field over the Wolframstraße tunnel: all 20 track decks stood 4.3 m over the tracks before and behind them):
         with the laser terrain a street in a tunnel (not an open underpass) asks no room of the deck - where it really runs open under it, the bare ground already
         shows the gap (and the deck ends stand on the embankments beside it); where the ground is closed over it, it runs in a tunnel */
      const UNDL = allLines.length ? allLines.filter(o => o.cls !== 'pier' && !o.cut /* Runde 427: a track in an open cutting (layer -1) lies below the street by its tag - under the deck the laser holds no ground of it, the street keeps its height and the track goes down under it (fit427) */ && !(o.tun && LASER() && !OPENU.some(([l]) => l.length === o.line.length && Math.abs(l[0] - o.line[0]) < .01 && Math.abs(l[1] - o.line[1]) < .01))).map(o => { const L = o.line; let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity; const cum = [0]; for (let i = 0; i < L.length; i += 2) { x0 = Math.min(x0, L[i]); x1 = Math.max(x1, L[i]); z0 = Math.min(z0, L[i + 1]); z1 = Math.max(z1, L[i + 1]); if (i + 3 < L.length) cum.push(cum[cum.length - 1] + Math.hypot(L[i + 2] - L[i], L[i + 3] - L[i + 1])); }
        return { L, cum, bb: [x0, x1, z0, z1], c: /^(motorway|trunk|rail|transit)$/.test(o.cls) ? 4.7 : /^(path|track|bridleway)$/.test(o.cls) ? 2.6 : 4.2 }; }) : null;
      /* Runde 345/346 (Dresden-Neustadt against Google Earth: tracks mapped as layer 2 without a bridge tag ran 3.4 m over their embankment and
         the tracks beside them, with a 17 % ramp beyond): the laser terrain is bare earth with the bridges cut out - an embankment is in it,
         a station substructure or viaduct is not (Köln Hbf, Runde 298). A raised line whose ground stands 1.5 m or more over the low ground
         beside it (lowest of 12 / 20 m either side) lies on its embankment: no 4.7 m over it. Elsewhere (flat ground, the gap of a street
         under it) it stays raised. Without the laser terrain as before. */
      const upReq = (P, i) => { const x = P[i][0], z = P[i][1], g = hAt(x, z); if (!LASER()) return g + 4.7; const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = -(b[1] - a[1]) / l, nz = (b[0] - a[0]) / l;
        let m = g; for (const o of [12, 20]) for (const sg of [-1, 1]) m = Math.min(m, hAt(x + nx * o * sg, z + nz * o * sg)); return g >= m + 1.5 ? g : g + 4.7; };
      const PCS = [];
      for (const ch of chains) { if (ch.pts.length < 2) continue; const P = ch.pts, cm = cumOf(P), rqP = (ch.req || []).map(([sv, h]) => atS(P, cm, sv).concat([h])); let cur = null;
        /* Runde 426 (Nutzer, Bielefeld Ostwestfalendamm, slip-road bridge over the Stapenhorststrasse: its end lay on the 5 m bank beside the
           expressway, the deck 11 m up, 5 m over the expressway, the slip road beyond on a 5 m embankment of its own): a raised line asked 4.7 m
           over the ground everywhere and at its land ends too, unless the ground there stands 1.5 m over the ground beside it - beside an
           expressway on the same bank it never does. The room is needed over what passes under it: with the laser terrain each land end of a
           raised line lies as high as the lines below it ask, less 6 % of the way to them (a ramp up at most as steep as the road ramps), and
           no point of the deck asks more than that slope from its land ends allows. Nothing under it in this tile: as before */
        if (ch.up && LASER() && UNDL) { const CR = []; for (let i = 0; i + 1 < P.length; i++) { const a = P[i], b = P[i + 1], sl = cm[i + 1] - cm[i], x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), z0 = Math.min(a[1], b[1]), z1 = Math.max(a[1], b[1]);
            for (const U of UNDL) { const bb = U.bb; if (bb[0] > x1 || bb[1] < x0 || bb[2] > z1 || bb[3] < z0) continue; const M = U.L;
              for (let j = 0; j + 3 < M.length; j += 2) { const t = sX(a, b, [M[j], M[j + 1]], [M[j + 2], M[j + 3]]); if (t === null) continue; const cx = a[0] + (b[0] - a[0]) * t, cz = a[1] + (b[1] - a[1]) * t, um = U.cum[j / 2] + Math.hypot(cx - M[j], cz - M[j + 1]);
                if (um < 4 || U.cum[U.cum.length - 1] - um < 4) continue; const sc = cm[i] + sl * t; if (sc < 3 || cm[cm.length - 1] - sc < 3) continue; const mh = U.c < 4.7 ? hoeheAt(cx, cz) : null; CR.push([sc, hAt(cx, cz) - dipAtList(DLs, cx, cz) + (mh !== null ? mh + .2 : U.c)]); } } }
          if (CR.length) { const T0 = cm[cm.length - 1], EL = []; for (const [ei, sv] of [[0, 0], [P.length - 1, T0]]) { const q = P[ei]; if (onEdge(q) || !landEnd(q)) continue; let nd = -Infinity; for (const [sc, h] of CR) nd = Math.max(nd, h - .06 * Math.abs(sc - sv)); EL.push([sv, hAt(q[0], q[1]) + (endLift426 ? Math.max(endLift426(q), Math.min(RAISE, nd - hAt(q[0], q[1]))) : Math.max(0, Math.min(RAISE, nd - hAt(q[0], q[1])))), q]); }
            ch.endLift = EL; for (const [sc, h] of CR) rqP.push(atS(P, cm, sc).concat([h]));
            for (let i = 0; i < P.length; i++) { let r = upReq(P, i); for (const [sv, he] of EL) r = Math.min(r, he + .06 * Math.abs(cm[i] - sv)); rqP.push([P[i][0], P[i][1], r]); } }
          else for (let i = 0; i < P.length; i++) rqP.push([P[i][0], P[i][1], upReq(P, i)]); }
        else if (ch.up) for (let i = 0; i < P.length; i++) rqP.push([P[i][0], P[i][1], upReq(P, i)]); /* raised: at least 4.7 m over the ground */
        const flush = () => { if (cur && cur.pts.length > 1) PCS.push(cur); cur = null; };
        for (let i = 0; i + 1 < P.length; i++) { const a = P[i], b = P[i + 1], c = clip(a, b); if (!c) { flush(); continue; }
          const A = [a[0] + (b[0] - a[0]) * c[0], a[1] + (b[1] - a[1]) * c[0]], B = [a[0] + (b[0] - a[0]) * c[1], a[1] + (b[1] - a[1]) * c[1]];
          if (!cur) cur = { pts: [A], ws: [ch.ws[i]], ly: ch.layer || 1, path: !!ch.path, rail: !!ch.rail, up: !!ch.up, rf: !!ch.rf, rqP, endLift: ch.endLift };
          cur.pts.push(B); cur.ws.push(ch.ws[i]); if (c[1] < 1 - 1e-9) flush(); }
        flush(); }
      /* Runde 478 (Köln Deutzer Brücke: the short bridge path to the stair tower starts on the bridge sidewalk, 3 m short of its end - it counted
         as a land end and was held to the ground under the deck): an end lying ON another deck piece of its layer (within its half width + 1 m,
         not at that piece's ends) is no land end */
      const onDeckOf = (q, me) => { for (const o of PCS) { if (o === me || o.ly !== me.ly) continue; const Q = o.pts, n = Q.length; if (Math.hypot(Q[0][0] - q[0], Q[0][1] - q[1]) < 2 || Math.hypot(Q[n - 1][0] - q[0], Q[n - 1][1] - q[1]) < 2) continue;
          for (let i = 0; i + 1 < n; i++) { const a = Q[i], b = Q[i + 1], ex = b[0] - a[0], ez = b[1] - a[1], L2 = ex * ex + ez * ez || 1, t = Math.max(0, Math.min(1, ((q[0] - a[0]) * ex + (q[1] - a[1]) * ez) / L2)); if (Math.hypot(q[0] - a[0] - ex * t, q[1] - a[1] - ez * t) < Math.max(o.ws[i] || 3, o.ws[i + 1] || 3) / 2 + 1) return true; } } return false; };
      for (const pc of PCS) { const P = pc.pts, cm = pc.cum = cumOf(P), T = pc.T = cm[cm.length - 1];
        /* Runde 481 (Ladezeit): the pieces of the line in an 8 m grid by their box grown by 2 m (only nearer than 2 m counts) - a required point asks
           the pieces of its cell, in the same order: the same nearest piece */
        const SGR = new Map(); for (let i = 0; i + 1 < P.length; i++) { for (let gx = Math.floor((Math.min(P[i][0], P[i + 1][0]) - 2) / 8); gx <= Math.floor((Math.max(P[i][0], P[i + 1][0]) + 2) / 8); gx++) for (let gz = Math.floor((Math.min(P[i][1], P[i + 1][1]) - 2) / 8); gz <= Math.floor((Math.max(P[i][1], P[i + 1][1]) + 2) / 8); gz++) { const k = gx * 100003 + gz; let l = SGR.get(k); if (!l) SGR.set(k, l = []); l.push(i); } }
        pc.rq = []; for (const [x, z, h] of pc.rqP) { let bs = null, bd = 4; for (const i of (SGR.get(Math.floor(x / 8) * 100003 + Math.floor(z / 8)) || [])) { const ex = P[i + 1][0] - P[i][0], ez = P[i + 1][1] - P[i][1], L2 = ex * ex + ez * ez || 1, u = Math.max(0, Math.min(1, ((x - P[i][0]) * ex + (z - P[i][1]) * ez) / L2)), d2 = (P[i][0] + ex * u - x) ** 2 + (P[i][1] + ez * u - z) ** 2; if (d2 < bd) { bd = d2; bs = cm[i] + Math.sqrt(L2) * u; } } if (bs !== null) pc.rq.push([bs, h]); }
        pc.need = sv => { let m = -Infinity; for (const [sc, hr] of pc.rq) m = Math.max(m, hr - .1 * Math.abs(sv - sc)); return m; };
        /* Runde 302 (Nutzer, Bremen against Google Earth: the bank path runs under the bridge right at its abutment, stairs lead up): a street or
           path that passes under a bridge line within 25 m of its land end (it goes on beyond the crossing on both sides, > 4 m) - the end lies at
           the height needed over it (2.6 m over paths, 4.2 m over streets, 4.7 m over motorways and tracks), the road before it gets a ramp up
           (as at raised bridges), and the deck keeps that room over it */
        const lift = [0, 0]; if (UNDL) for (const ei of [0, 1]) { const q = ei ? P[P.length - 1] : P[0]; if (onEdge(q) || !landEnd(q)) continue; let need = -Infinity;
          for (let i = 0; i + 1 < P.length; i++) { if ((ei ? T - cm[i + 1] : cm[i]) > 25) continue; const a = P[i], b = P[i + 1], sl = cm[i + 1] - cm[i], x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), z0 = Math.min(a[1], b[1]), z1 = Math.max(a[1], b[1]);
            for (const U of UNDL) { const bb = U.bb; if (bb[0] > x1 || bb[1] < x0 || bb[2] > z1 || bb[3] < z0) continue; const M = U.L;
              for (let j = 0; j + 3 < M.length; j += 2) { const t = sX(a, b, [M[j], M[j + 1]], [M[j + 2], M[j + 3]]); if (t === null) continue; const sc = cm[i] + sl * t; if ((ei ? T - sc : sc) > 25) continue;
                const cx = a[0] + (b[0] - a[0]) * t, cz = a[1] + (b[1] - a[1]) * t, um = U.cum[j / 2] + Math.hypot(cx - M[j], cz - M[j + 1]); if (um < 4 || U.cum[U.cum.length - 1] - um < 4) continue;
                if (pc.rail && LASER() && hAt(cx, cz) > hAt(q[0], q[1]) - 1.5) continue; /* Runde 345: closed ground under a track deck - the line runs covered and asks no room */
                const mh = U.c < 4.7 ? hoeheAt(cx, cz) : null, h = hAt(cx, cz) - dipAtList(DLs, cx, cz) + (mh !== null ? mh + .2 : U.c); /* Runde 342: a signposted height (OSM maxheight) instead of the rule value; signs stay ~0.2 m below the real clearance */ pc.rq.push([sc, h]); need = Math.max(need, h); } } }
          if (need > -Infinity) lift[ei] = Math.max(0, Math.min(6, need - hAt(q[0], q[1]))); }
        const upEnd = [false, false]; if (pc.up) for (const ei of [0, 1]) { const q = ei ? P[P.length - 1] : P[0]; if (onEdge(q) || !landEnd(q)) continue; const elc = pc.endLift && pc.endLift.find(e => Math.hypot(e[2][0] - q[0], e[2][1] - q[1]) < .5); /* Runde 426 */
          lift[ei] = Math.max(lift[ei], elc ? elc[1] - hAt(q[0], q[1]) : LASER() ? Math.max(0, Math.min(RAISE, upReq(P, ei ? P.length - 1 : 0) - hAt(q[0], q[1]))) : RAISE); upEnd[ei] = !raised.some(b => { const L = b.line; return nr(q, [L[0], L[1]]) || nr(q, [L[L.length - 2], L[L.length - 1]]); }); }
        if (lift[0] > .3 || lift[1] > .3) pc.need = sv => { let m = -Infinity; for (const [sc, hr] of pc.rq) m = Math.max(m, hr - .1 * Math.abs(sv - sc)); return m; };
        /* Runde 306 (Heidelberg Alte Bruecke against Google Earth: the end stood on the bank slope, 5 m below the bank road just beyond it -
           the deck dipped there): a land end stands on the top of the bank - the highest ground up to 8 m beyond it, along the line */
        const topAt = (q, d, l) => { let h = hAt(q[0], q[1]); if (!onEdge(q) && landEnd(q)) for (let k = 2; k <= 8; k += 2) h = Math.max(h, hAt(q[0] + d[0] / l * k, q[1] + d[1] / l * k)); return h; };
        const e0 = P[0], e1 = P[P.length - 1], n = P.length, d0 = [P[0][0] - P[1][0], P[0][1] - P[1][1]], d1 = [P[n - 1][0] - P[n - 2][0], P[n - 1][1] - P[n - 2][1]], l0 = Math.hypot(...d0) || 1, l1 = Math.hypot(...d1) || 1;
        pc.reg = { a: [e0[0], e0[1]], b: [e1[0], e1[1]], pts: P.map(q => [q[0], q[1]]), T, ly: pc.ly, dm: (pc.up || pc.rf) && LASER() ? [upReq(P, 0) < hAt(e0[0], e0[1]) + 1, upReq(P, n - 1) < hAt(e1[0], e1[1]) + 1] : null, path: pc.path, kd: pc.path ? 'p' : pc.rail ? 'r' : 'm', na: pc.need(0), nb: pc.need(T), ga: topAt(e0, d0, l0) + lift[0], gb: topAt(e1, d1, l1) + lift[1], /* Runde 451: the embankment anchors (R328) and OSM embankment tops (R330) are gone - not used on the laser terrain */ /* Runde 328: a track bridge on its embankment */
          la: !onEdge(e0) && landEnd(e0) && !onDeckOf(e0, pc) && !OMITE.some(q => Math.hypot(q[0] - e0[0], q[1] - e0[1]) < 3), lb: !onEdge(e1) && landEnd(e1) && !onDeckOf(e1, pc) && !OMITE.some(q => Math.hypot(q[0] - e1[0], q[1] - e1[1]) < 3), da: [d0[0] / l0, d0[1] / l0], db: [d1[0] / l1, d1[1] / l1], ea: onEdge(e0), eb: onEdge(e1), gca: goesOnGround(e0), gcb: goesOnGround(e1), twa: spirT.some(t => Math.hypot(t.x - e0[0], t.z - e0[1]) < t.r + 1.5), twb: spirT.some(t => Math.hypot(t.x - e1[0], t.z - e1[1]) < t.r + 1.5) };
        for (const [ei, q, d] of [[0, e0, pc.reg.da], [1, e1, pc.reg.db]]) if (lift[ei] > .3 && (!pc.up || upEnd[ei])) upRamps.push({ p: [q[0], q[1]], dx: d[0], dz: d[1], got: 0, E: lift[ei] }); }
      BRG.set(tileKey, { pcs: PCS.map(pc => pc.reg), upf: UPF });
      if (opt && opt.stuecke) return { stuecke: { pcs: PCS.map(pc => pc.reg), upf: UPF } }; /* Runde 340 */
      /* the net from every piece entered so far (the same order in every tile: the registry keeps its order) */
      /* kinds: tracks join tracks, carriageways join carriageways, footways join either (a road ending beside a tram that goes on stays a road end) */
      const NP = [], ND = [], NG = new Map(), nodeOf = (q, ly, kd, d, ex = -1, noGap = false) => { const gx = Math.floor(q[0] / 10), gz = Math.floor(q[1] / 10); let best = -1, bd = Infinity, alt = -1, ad = Infinity;
        for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) { const l = NG.get((gx + u) * 100003 + gz + v); if (l) for (const k of l) { const dq = Math.hypot(NP[k][0] - q[0], NP[k][1] - q[1]); if (NP[k][2] !== ly || dq >= 10 || k === ex) continue;
            if (NP[k][3] === kd && (dq < (kd === 'p' ? 4 : 3) /* Runde 478: footway ends meet within 4 m (the stair path at the Deutzer Brücke starts 3.2 m beside the sidewalk end) */ || (!noGap && dq < 8 && ND[k].some(x => x[0] * d[0] + x[1] * d[1] < -.5))) && dq < bd) { bd = dq; best = k; } /* lines of one kind: where they meet - or go on from each other across a small gap of the data (up to 8 m) */
            if ((kd === 'p' || NP[k][3] === 'p') && ND[k].some(x => x[0] * d[0] + x[1] * d[1] > .5) && dq < ad) { ad = dq; alt = k; } } } /* a footway joins a road or tracks only where it ends alongside (same direction) */
        if (best >= 0) { ND[best].push(d); return best; } if (alt >= 0) { ND[alt].push(d); return alt; } NP.push([q[0], q[1], ly, kd]); ND.push([d]); const key = gx * 100003 + gz; let l = NG.get(key); if (!l) NG.set(key, l = []); l.push(NP.length - 1); return NP.length - 1; };
      const BRGS = (opt && opt.komp ? [...opt.komp].map(([k, ix]) => { const R = k === tileKey ? BRG.get(k) : BRP.get(k); return R && { pcs: k === tileKey ? R.pcs : ix.map(i => R.pcs[i]).filter(Boolean), upf: R.upf }; }) : [...BRG.keys()].sort().map(k => BRG.get(k))).filter(Boolean); /* Runde 340: only its own bridge structures (komp: tile -> pieces joined to them, in key order) */ /* Runde 339: the net in a fixed order (by tile key), not in the order the tiles were built */
      /* Runde 475 (Nutzer, Köln Deutzer Brücke: die Wendeltreppe als flacher Ring auf Deckhöhe mit Wänden bis zum Boden): ends within 3 m join one
         point - the spiral stair's own two ends (2 m apart, one on the ground, one at the deck) became one point, one height for the whole loop.
         A line's two ends never join the same point (unless they are the same point) */
      const EA = []; for (const R of BRGS) if (R.pcs) for (const r of R.pcs) { /* Runde 476 (the spiral stair's foot hung on the footway end of the deck 6.6 m away - across the 8 m gap rule - and the stair climbed the wrong way):
         an end where a line goes on on the ground joins only what really meets it (3 m), never across a gap */
      const a = nodeOf(r.a, r.ly, r.kd, r.da, -1, !!r.gca); EA.push({ r, a, b: nodeOf(r.b, r.ly, r.kd, r.db, Math.hypot(r.a[0] - r.b[0], r.a[1] - r.b[1]) > .5 ? a : -1, !!r.gcb) }); }
      const ends = NP.map(() => []); for (const e of EA) { ends[e.a].push([e.r.da, e.r.la, e.r.ga, e.r.na, e.r.path, e.r.ea, !!(e.r.dm && e.r.dm[0])]); ends[e.b].push([e.r.db, e.r.lb, e.r.gb, e.r.nb, e.r.path, e.r.eb, !!(e.r.dm && e.r.dm[1])]); }
      const fix = NP.map(() => null), lo = NP.map(() => -Infinity), H = NP.map(() => 0);
      for (let k = 0; k < NP.length; k++) { const E = ends[k]; for (const x of E) lo[k] = Math.max(lo[k], x[3], x[5] ? -Infinity : x[2] - .3);
        const C = E.some(x => !x[4]) ? E.filter(x => !x[4]) : E, free = C.length > 0 && C.every(x => x[1]) && !C.some(x => C.some(y => x[0][0] * y[0][0] + x[0][1] * y[0][1] < -.5)); /* nothing goes on beyond it (no carriageway or track leaving the other way - footways count only where there is nothing else) */
        if (free) { const gs = E.filter(x => !x[4]).map(x => x[2]); fix[k] = Math.max(...(gs.length ? gs : E.map(x => x[2]))); H[k] = fix[k]; }
        else { const gs = E.filter(x => !x[5]).map(x => x[2]); H[k] = Math.max(lo[k], gs.length ? Math.max(...gs) : lo[k]); if (!isFinite(H[k])) H[k] = E.length ? E[0][2] : 0; } }
      /* Runde 346 (Dresden-Neustadt against Google Earth: a 1.3 km net of layer-2 tracks without bridge tags floated 2-3 m over its embankment -
         held up by one land end on higher ground, nothing pulled it down): on the laser terrain a point of raised lines without bridge tag
         where every line lies on its embankment (Runde 345) stands on the embankment top - held there like a land end */
      const onDam = new Set(); if (LASER()) for (let k = 0; k < NP.length; k++) { const E = ends[k]; if (E.length && E.every(x => x[6] && !x[4])) { if (fix[k] === null) { fix[k] = Math.max(...E.map(x => x[2])); H[k] = fix[k]; } onDam.add(k); } }
      for (const R of BRGS) if (R.upf) for (const [x, z, h, ly] of R.upf) for (let k = 0; k < NP.length; k++) if (NP[k][2] === ly && Math.hypot(NP[k][0] - x, NP[k][1] - z) < 8) { fix[k] = h; H[k] = h; } /* the end of a raised bridge (within the 8 m a point may lie off its line ends) */
      /* Runde 326 (Köln Hauptbahnhof, folds in the track field: one track ended as a bridge on the ground 6 m below its neighbours and pulled
         all of them down into a V): a track end on the ground with another track deck running on past it (6 m beside, not ending there too) lies inside a raised track field -
         not held to the ground; where a whole field lands on the ground all its tracks end there and stay held */
      { const unfix = []; for (let k = 0; k < NP.length; k++) { if (fix[k] === null || NP[k][3] !== 'r' || onDam.has(k)) continue; /* (not a point on its embankment, Runde 346) */ const x = NP[k][0], z = NP[k][1]; let on = false;
          for (const e of EA) { if (on) break; if (e.r.kd !== 'r' || e.a === k || e.b === k || !e.r.pts) continue; const Q = e.r.pts; let c = 0;
            for (let j = 0; j + 1 < Q.length && !on; j++) { const ex = Q[j + 1][0] - Q[j][0], ez = Q[j + 1][1] - Q[j][1], L = Math.hypot(ex, ez) || 1, u = Math.max(0, Math.min(1, ((x - Q[j][0]) * ex + (z - Q[j][1]) * ez) / (L * L))), sv = c + L * u;
              if (Math.hypot(Q[j][0] + ex * u - x, Q[j][1] + ez * u - z) < 6 && sv > 3 && sv < e.r.T - 3) on = true; c += L; } } /* another track runs on past it (not ending there too) */
          if (on) unfix.push(k); }
        for (const k of unfix) { fix[k] = null; H[k] = Math.max(lo[k], H[k]); } }
      /* Runde 443 (Nutzer, Bielefeld Herforder Strasse / Beckhausstrasse, against Google Earth: the single track crosses the junction on a steel
         arch bridge and runs on west on a brick viaduct about 6 m up; in the game the deck fell from its east end on the dam (5.3 m) to the
         street (0.3 m) at 7 % - its west end was held to the laser ground, which is the street under the arches, the viaduct being no bridge
         in the map). A track deck cannot fall faster than a train climbs: a held end of a track piece lies at least as high as its other end
         minus 4 % of the length (a few passes along chains); the line beyond it then runs down from there at the track grade (Runde 441) */
      for (let pass = 0; pass < 4; pass++) for (const e of EA) { if (e.r.kd !== 'r' || e.a === e.b) continue; const T = Math.max(1, e.r.T || 1);
        for (const [p, q] of [[e.a, e.b], [e.b, e.a]]) if (fix[p] !== null && !onDam.has(p) && H[p] < H[q] - .04 * T) { H[p] = fix[p] = H[q] - .04 * T; } }
      /* points of one layer side by side (within 12 m: the ends of parallel tracks at a bank) are tied together like a 20 m line (Runde 299) */
      const VE = []; for (let k = 0; k < NP.length; k++) { const gx = Math.floor(NP[k][0] / 10), gz = Math.floor(NP[k][1] / 10); for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) { const l = NG.get((gx + u) * 100003 + gz + v); if (l) for (const j of l) if (j > k && NP[j][2] === NP[k][2] && fix[j] === null && fix[k] === null && Math.hypot(NP[j][0] - NP[k][0], NP[j][1] - NP[k][1]) < 12) VE.push(k, j); /* not to a point on the ground */ } }
      for (let it = 0; it < 300; it++) { const S = new Float64Array(NP.length), W = new Float64Array(NP.length);
        for (const e of EA) { if (e.a === e.b) continue; const w = 1 / Math.max(1, e.r.T); S[e.a] += H[e.b] * w; W[e.a] += w; S[e.b] += H[e.a] * w; W[e.b] += w; }
        for (let v = 0; v < VE.length; v += 2) { const a = VE[v], b = VE[v + 1]; S[a] += H[b] / 20; W[a] += 1 / 20; S[b] += H[a] / 20; W[b] += 1 / 20; }
        for (let k = 0; k < NP.length; k++) if (fix[k] === null && W[k]) H[k] = Math.max(lo[k], S[k] / W[k]); }
      /* Runde 478: a deck end at a stair tower stays level with the other end of its piece (the tower takes the height, not a ramp) */
      for (const e of EA) { if (e.a === e.b) continue; if (e.r.twa && fix[e.a] === null) H[e.a] = Math.max(H[e.a], H[e.b]); if (e.r.twb && fix[e.b] === null) H[e.b] = Math.max(H[e.b], H[e.a]); }
      const byReg = new Map(EA.map(e => [e.r, e]));
      /* every tile that drew its pieces with other heights than the net now has (it was worked out without our pieces) is built once more */
      if (!(opt && opt.komp)) for (const e of EA) if (e.r.hu && Math.max(Math.abs(e.r.hu[0] - H[e.a]), Math.abs(e.r.hu[1] - H[e.b])) > .02) /* Runde 339: 2 cm (was 30 cm - a tile built before its neighbour kept its first heights) */ for (const [k, R] of BRG) if (k !== tileKey && R.pcs && R.pcs.includes(e.r)) brRebuild(tileKey, k);
      /* own pieces between the heights of their points */
      for (const pc of PCS) { const e = byReg.get(pc.reg), P = pc.pts, cm = pc.cum, T = pc.T; if (!e || T < .5) continue; const hA = H[e.a], hB = H[e.b], fA = fix[e.a] !== null, fB = fix[e.b] !== null, lin = sv => hA + (hB - hA) * sv / (T || 1); pc.reg.hu = [hA, hB];
        const g0 = P.map(q => hAt(q[0], q[1])), g = g0.map((_, i) => { const w = g0.slice(Math.max(0, i - 2), i + 3).sort((x, y) => x - y); return w[w.length >> 1]; }); /* median: single spikes of the height model (roofs) do not lift the deck */
        let sag = 0, lift = 0; for (let i = 0; i < P.length; i++) { sag = Math.max(sag, lin(cm[i]) - g0[i]); lift = Math.max(lift, pc.need(cm[i]) - lin(cm[i])); }
        if (fA && fB && sag < 1.5 && lift < .5) continue; // on the ground between two ground ends and nothing below needs room: nothing to span
        const DH = hullOf(cm, P.map((_, i) => Math.max(lin(cm[i]), g[i] - .3, Math.min(pc.need(cm[i]), lin(cm[i]) + (pc.path ? .3 : .1) * Math.min(fA ? cm[i] : Infinity, fB ? T - cm[i] : Infinity))))); /* Runde 303 (Frankfurt Eiserner Steg against Google Earth: a level deck, stairs at its ends): footbridges rise up to 30 % at their ends, roads 10 % */
        DH[0] = hA; DH[DH.length - 1] = hB;
        /* one surface: each line's deck reaches half way to the next line of the same layer (up to 10 m) - no strips between tracks and footways */
        const hw = P.map((q, i) => { let m = 10; for (const o of PCS) { if (o === pc || o.ly !== pc.ly || (o.reg.kd !== pc.reg.kd && o.reg.kd !== 'p' && pc.reg.kd !== 'p')) continue; /* towards lines of its kind and footways only (a tram deck did not reach over the road beside it) */ const bb = o.bb10 || (o.bb10 = (() => { let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; for (const v of o.pts) { a = Math.min(a, v[0]); b = Math.max(b, v[0]); c = Math.min(c, v[1]); d = Math.max(d, v[1]); } return [a - 10, b + 10, c - 10, d + 10]; })()); if (q[0] < bb[0] || q[0] > bb[1] || q[1] < bb[2] || q[1] > bb[3]) continue; /* Runde 481: a piece more than 10 m away cannot be nearer than 10 m */ const Q = o.pts; for (let j = 0; j + 1 < Q.length; j++) { const ex = Q[j + 1][0] - Q[j][0], ez = Q[j + 1][1] - Q[j][1], L2 = ex * ex + ez * ez || 1, u = Math.max(0, Math.min(1, ((q[0] - Q[j][0]) * ex + (q[1] - Q[j][1]) * ez) / L2)), dd = Math.hypot(Q[j][0] + ex * u - q[0], Q[j][1] + ez * u - q[1]); if (dd < m) m = dd; } }
          return Math.max(pc.ws[Math.min(i, pc.ws.length - 1)] / 2 + 1.6, m < 10 ? m / 2 + .5 : 0); });
        pc.DH = DH; pc.hw = hw; pc.g = g; pc.hA = hA; pc.hB = hB; pc.fA = fA; pc.fB = fB; }
      /* Runde 299 (Koeln Hohenzollernbruecke: the net joins lines only at their ends - side by side over the river the tracks lay 11 to 19 m
         high): lines of one layer running alongside (within 8 m, same direction) even out their decks across - the mean, not the highest
         (no spikes carried on) - a few times; the ends keep the heights of the net */
      const DR = PCS.filter(pc => pc.DH);
      /* Runde 427 (load time: 9 of 66 s here - ten passes, each point against every segment of every other deck): which segment of which deck
         lies beside a point depends on the lines only, not on the heights - it is found once (decks farther than 8 m by their bounds skipped),
         the ten passes only read the heights there */
      const BB8 = new Map(DR.map(o => { let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; for (const q of o.pts) { a = Math.min(a, q[0]); b = Math.max(b, q[0]); c = Math.min(c, q[1]); d = Math.max(d, q[1]); } return [o, [a - 8, b + 8, c - 8, d + 8]]; }));
      const atJ = (o, q, dx, dz) => { const B = BB8.get(o); if (q[0] < B[0] || q[0] > B[1] || q[1] < B[2] || q[1] > B[3]) return null; const Q = o.pts; let best = null, bd = 8; for (let j = 0; j + 1 < Q.length; j++) { const ex = Q[j + 1][0] - Q[j][0], ez = Q[j + 1][1] - Q[j][1], L = Math.hypot(ex, ez) || 1; if (Math.abs((ex * dx + ez * dz) / L) < .8) continue;
          const u = Math.max(0, Math.min(1, ((q[0] - Q[j][0]) * ex + (q[1] - Q[j][1]) * ez) / (L * L))), d = Math.hypot(Q[j][0] + ex * u - q[0], Q[j][1] + ez * u - q[1]); if (d < bd && u > 0 && u < 1) { bd = d; best = [j, u]; } } return best; };
      const at = (o, q, dx, dz) => { const m = atJ(o, q, dx, dz); return m ? o.DH[m[0]] + (o.DH[m[0] + 1] - o.DH[m[0]]) * m[1] : null; };
      const NBR = DR.map(pc => { const P = pc.pts, n = P.length; return P.map((_, i) => { if (i === 0 || i === n - 1) return null; const dx = P[i + 1][0] - P[i - 1][0], dz = P[i + 1][1] - P[i - 1][1], L = Math.hypot(dx, dz) || 1, r = [];
          for (const o of DR) { if (o === pc || o.ly !== pc.ly) continue; const m = atJ(o, P[i], dx / L, dz / L); if (m) r.push(o, m[0], m[1]); } return r; }); });
      for (let pass = 0; pass < 10; pass++) { const NV = DR.map((pc, k) => { const n = pc.pts.length; return pc.DH.map((h, i) => { if (i === 0 || i === n - 1) return h; let sm = h, c = 1;
          const r = NBR[k][i]; for (let q = 0; q < r.length; q += 3) { const o = r[q], j = r[q + 1], u = r[q + 2]; sm += o.DH[j] + (o.DH[j + 1] - o.DH[j]) * u; c++; }
          const w = Math.min(1, Math.min(pc.fA ? pc.cum[i] : Infinity, pc.fB ? pc.T - pc.cum[i] : Infinity) / 40); return Math.max(pc.g[i] - .3, h + w * (sm / c - h)); }); }); /* near a ground end only partly: its ramp stays */
        DR.forEach((pc, k) => { pc.DH = Float64Array.from(NV[k]); }); }
      /* Runde 299 (Nutzer, Bremen Wilhelm-Kaisen-Bruecke against Google Earth: the footways lie beside the carriageway at its level; in the game a
         footway sloped down on its own, a wedge beside the road): a footway running alongside a carriageway or tracks (within 8 m, same
         direction) takes their deck at every point, its ends included */
      /* Runde 325 (Köln Hauptbahnhof: the tracks of the field before the station lay 43-56 m high side by side, each on its own deck - tilted
         pieces cut through each other): tracks running alongside other tracks (within 8 m, same direction, same layer) take the highest of
         their decks where they differ by less than 3 m (more is a real ramp beside a viaduct) - one level track field */
      for (let it = 0; it < 2; it++) for (const pc of DR) { if (pc.reg.kd !== 'r') continue; const P = pc.pts, n = P.length;
        pc.DH = Float64Array.from(pc.DH.map((h, i) => { const a = P[Math.max(0, i - 1)], b = P[Math.min(n - 1, i + 1)], dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz) || 1; let m = h;
          for (const o of DR) { if (o === pc || o.ly !== pc.ly || o.reg.kd !== 'r') continue; const v = at(o, P[i], dx / L, dz / L); if (v !== null && v > m && v - h < 3) m = v; } return m; })); }
      for (const pc of DR) { if (pc.reg.kd !== 'p') continue; const P = pc.pts, n = P.length;
        pc.DH = Float64Array.from(pc.DH.map((h, i) => { const a = P[Math.max(0, i - 1)], b = P[Math.min(n - 1, i + 1)], dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz) || 1; let sm = 0, c = 0;
          for (const o of DR) { if (o === pc || o.ly !== pc.ly || o.reg.kd === 'p') continue; const v = at(o, P[i], dx / L, dz / L); if (v !== null) { sm += v; c++; } } return c ? sm / c : h; })); }
      /* Runde 347 (Nutzer: bridges over water and their substructure, against Google Earth - Heidelberg Alte Brücke stands on stone piers in
         the Neckar, the Köln Rhine bridges on piers at the banks and in the river; in the game every deck was a thin slab in the air): under
         a deck that stands 3 m or more over the ground or the river bed for 20 m or more, piers stand from the ground up to 1 m under the deck.
         Span grows with the height of the deck over the ground or water c (0.35 c², 20-120 m: Heidelberg ~9 m high - stone arches of ~30 m; the Köln Rhine bridges 12-17 m high - 55-100 m), the stretch shared out evenly; the places come from a grid along the bridge's direction, so the
         parallel lines of one bridge (carriageways, tracks, footways) get their piers side by side - one pier across the whole bridge.
         Never on a street, track or path on the ground under it, not within 6 m of a deck end. */
      { const PIERC = hex('#a8a59e'), gLines = drvLines.map((l, i) => [l, (drvA[i] || 3) + 1.5]).concat(RAILL.filter(l => !RAILBR.has(l)).map(l => [l, 3]));
        const onGround = (x, z) => gLines.some(([l, r]) => { for (let k = 0; k + 3 < l.length; k += 2) { const ex = l[k + 2] - l[k], ez = l[k + 3] - l[k + 1], L2 = ex * ex + ez * ez; if (L2 < .01) continue; const u = Math.max(0, Math.min(1, ((x - l[k]) * ex + (z - l[k + 1]) * ez) / L2)); if (Math.hypot(l[k] + ex * u - x, l[k + 1] + ez * u - z) < r) return true; } return false; });
        const BS = brStyles(DR, osm && osm.bauwerke); /* Runde 554 */
        for (const pc of DR) { const P = pc.pts, DH = pc.DH, hw = pc.hw, cm = pc.cum, T = pc.T; if (!T || T < 20) continue;
          const bs = BS.get(pc) || null, ST = bs ? bs.st : 0, MT = bs ? bs.mat : 0, MAS = (ST === 2 || ST === 7) && !brOverArch(ST, MT), LONG = brLong(ST, MT), PCOL = BR_MATC[MT] || PIERC;
          const S = []; for (let sv = 0; sv <= T; sv += 2) { let i = 0; while (i < P.length - 2 && cm[i + 1] < sv) i++; const t = (sv - cm[i]) / ((cm[i + 1] - cm[i]) || 1), x = P[i][0] + (P[i + 1][0] - P[i][0]) * t, z = P[i][1] + (P[i + 1][1] - P[i][1]) * t, h = DH[i] + (DH[i + 1] - DH[i]) * t; S.push([sv, x, z, h, hAt(x, z), i]); }
          pc.S = S; pc.stn = []; pc.pyl = []; pc.bs = bs;
          let r0 = -1; for (let k = 0; k <= S.length; k++) { const low = k < S.length && S[k][3] - S[k][4] >= 3; if (low && r0 < 0) r0 = k; if (low || r0 < 0) continue;
            const a = S[r0], b = S[k - 1], Lr = b[0] - a[0]; r0 = -1; if (Lr < 20) continue;
            const ux = (b[1] - a[1]) / (Lr || 1), uz = (b[2] - a[2]) / (Lr || 1), ul = Math.hypot(ux, uz) || 1, cs = S.slice(S.indexOf(a), S.indexOf(b) + 1).map(q => q[3] - q[4]).sort((u, v) => u - v), c = cs[cs.length >> 1];
            /* Runde 554: long-span structures (steel arch, tied arch, truss, suspension, cable-stayed) span as far as they can - up to 170 m, not 0.35 c² */
            const SPt = LONG ? Math.max(40, Lr / Math.ceil(Lr / 170)) : Math.max(20, Math.min(120, .35 * c * c)), SP = Math.max(20, Math.min(LONG ? 170 : 120, 5 * Math.round(Lr / Math.max(1, Math.round(Lr / SPt)) / 5)));
            const ia = S.indexOf(a), ib = S.indexOf(b), cand = [], mp = bs ? bs.sup.filter(u => u[1] !== 3 && u[0] > a[0] - 4 && u[0] < b[0] + 4) : [];
            if (mp.some(u => u[1] === 1)) { for (const u of mp) if (u[1] === 1) { const q = S[Math.max(ia, Math.min(ib, Math.round(u[0] / 2)))].slice(); q.len = u[2]; cand.push(q); } } /* mapped piers (bridge:support) where there are any */
            else { let cell = null; for (let j = ia; j <= ib; j++) { const q = S[j], cc = Math.floor((q[1] * ux + q[2] * uz) / ul / SP); if (cell === null) { cell = cc; continue; } if (cc === cell) continue; cell = cc; cand.push(q); } }
            let pyl = mp.filter(u => u[1] === 2).map(u => u[0]), W0 = null, W1 = null;
            /* Runde 554: the main span of a suspension or cable-stayed bridge crosses the water (the longest stretch where the ground lies within
               1.5 m of its lowest point): pylons at its edges - both for a suspension bridge, for a cable-stayed one a single pylon up to 380 m
               (on the bank with the longer land part behind it - the back span; Koeln Severinsbruecke), else both. Mapped pylons first. */
            if (ST === 5 || ST === 6 || ST === 8) { const gs = S.slice(ia, ib + 1), gm = Math.min(...gs.map(q => q[4])); let bi = -1, bl = 0, ci = -1;
              for (let j = 0; j <= gs.length; j++) { const wt = j < gs.length && gs[j][4] < gm + 1.5; if (wt && ci < 0) ci = j; if (!wt && ci >= 0) { if (j - ci > bl) { bl = j - ci; bi = ci; } ci = -1; } }
              if (bl * 2 >= 40) { W0 = gs[bi][0]; W1 = gs[bi + bl - 1][0]; } }
            if (!pyl.length && (ST === 5 || ST === 8) && Lr >= 60) pyl = W0 !== null ? [W0, W1] : [a[0] + .18 * Lr, b[0] - .18 * Lr];
            if (!pyl.length && ST === 6 && Lr >= 60) pyl = W0 !== null ? (W1 - W0 > 380 ? [W0, W1] : [W0 - a[0] > b[0] - W1 ? W0 : W1]) : Lr < 260 ? [a[0] + Lr / 2] : [a[0] + .27 * Lr, b[0] - .27 * Lr];
            pyl.sort((u, v) => u - v); const rc = pyl.length === 1 ? Lr * .45 : pyl.length ? (pyl[pyl.length - 1] - pyl[0]) * .5 : 0;
            const skip = sv => pyl.some(p => Math.abs(sv - p) < 8) || ((ST === 5 || ST === 8) && pyl.length > 1 ? sv > pyl[0] && sv < pyl[pyl.length - 1] : ST === 6 && (W0 !== null ? sv > W0 && sv < W1 : pyl.some(p => Math.abs(sv - p) < rc * .85)));
            const stns = [a[0], b[0]], pl = MAS ? Math.max(2.2, Math.min(6, SP * .12)) : 2.2;
            for (const q of cand) { if (skip(q[0]) || q[0] < 6 || q[0] > T - 6 || q[3] - q[4] < 3 || onGround(q[1], q[2]) || fpAt(q[1], q[2])) continue;
              const i = q[5], dx = P[i + 1][0] - P[i][0], dz = P[i + 1][1] - P[i][1], dl = Math.hypot(dx, dz) || 1, w = Math.max(2, 2 * (hw[Math.min(i, hw.length - 1)] || 3) - .4);
              obox(bridgeG, q[1], -(q[3] - q[4]) - 6, q[2], q.len > pl ? Math.min(30, q.len) : pl, q[3] - q[4] + 5, w, dx / dl, dz / dl, PCOL); stns.push(q[0]); }
            for (const p of pyl) stns.push(p); stns.sort((u, v) => u - v); pc.stn.push(stns); for (const p of pyl) pc.pyl.push([p, a[0], b[0], pyl.length, W0, W1]);
            if (MAS) brMasonry(bridgeG, pc, stns, pl, PCOL); } }
        try { brOver(bridgeG, DR, osm && osm.bauwerke); } catch (e) { post({ type: 'warn', msg: 'Brückenaufbau: ' + e.message }); } } /* Runde 554: structures above the deck, per group of parallel decks */ /* Runde 416 (Nutzer, Miltenberg Mainbruecke: "die Bruecke schwebt ueber den Pfeilern"): the pier stood on the drawn ground, its height counted from the raw terrain - where the ground lies lower (river bed, levelled meadow) it ended metres under the deck. Now with the deck (heights there count from the deck): its top 1 m under the deck, its foot 6 m under the raw terrain */
      /* Runde 478: stair towers - from the ground up to the deck end that meets them */
      for (const t of spirT) { let best = null, bd = t.r + 3; for (const pc of DR) for (const [q, h] of [[pc.pts[0], pc.hA], [pc.pts[pc.pts.length - 1], pc.hB]]) { const d = Math.hypot(q[0] - t.x, q[1] - t.z); if (d < bd && isFinite(h)) { bd = d; best = h; } }
        if (best === null) continue; const g = hAt(t.x, t.z), H = best - g; if (!(H > 1.5)) continue; const s = t.r * 2, TW = hex('#a7a296'), TD = hex('#8a857a');
        obox(ground, t.x, -.5, t.z, s, H + .5 - 1, s, 1, 0, TW); obox(ground, t.x, H - 1, t.z, s + .1, 1.05, s + .1, 1, 0, TD);
        for (let k = 1; k * 2.6 < H - 1; k++) obox(ground, t.x, k * 2.6, t.z, s + .04, .12, s + .04, 1, 0, TD); }
      for (const pc of DR) { const P = pc.pts, DH = pc.DH, hw = pc.hw;
        for (let i = 0; i + 1 < P.length; i++) { spanSegs.push(P[i][0], P[i][1], P[i + 1][0], P[i + 1][1], Math.max(hw[i], hw[i + 1]), DH[i], DH[i + 1]); spanKind.push(pc.reg.kd === 'm' ? 3 : pc.reg.kd === 'r' ? 2 : 1); spanPc.push(pc); } /* Runde 325: kind of line (3 carriageway, 2 track, 1 path) */
        /* at the tile edge the band of the road runs on a little: the same height there (a foreign deck, used where no own one lies) */
        for (const [q, d, h, w, ed] of [[P[0], pc.reg.da, pc.hA, hw[0], pc.reg.ea], [P[P.length - 1], pc.reg.db, pc.hB, hw[hw.length - 1], pc.reg.eb]]) if (ed) { spanSegs.push(q[0], q[1], q[0] + d[0] * 14, q[1] + d[1] * 14, -w, h, h); spanKind.push(0); spanPc.push(pc); } } }
  }
  if (opt && opt.stuecke) return { stuecke: { pcs: [], upf: [] } }; /* Runde 340: no bridge pieces in this tile */
  if (upRamps.length) rampChains(upRamps);
  if (self.RAISEDWHY && self.RAISEDWHY.length) { post({ type: 'info', msg: 'RAISED ' + JSON.stringify(self.RAISEDWHY) }); self.RAISEDWHY = []; }
  /* shared height raster for this tile (+-40 m), before houses, objects and sprites take their heights from it */
  bauP(0.37, 'Lege Dämme und Tunnel');
  /* Runde 336: the lines that get an embankment or a filled tunnel are sampled every 4 m - one helper for all four sources (325, 326, 328, 330) */
  const at4 = l => { const P = [l[0], l[1]]; for (let i = 0; i + 3 < l.length; i += 2) { const L = Math.hypot(l[i + 2] - l[i], l[i + 3] - l[i + 1]), n = Math.max(1, Math.ceil(L / 4)); for (let k = 1; k <= n; k++) P.push(l[i] + (l[i + 2] - l[i]) * k / n, l[i + 1] + (l[i + 3] - l[i + 1]) * k / n); } return P; };
  /* Runde 325: embankments under tracks on the ground beside raised track decks (see buildDZ) */
  const EMB = []; if (TERRAIN_ON && spanSegs.length) { const RS = []; for (let i = 0; i < spanSegs.length; i += 7) if (spanKind[i / 7] === 2) RS.push(i);
    const EG = new Map(); for (const i of RS) for (let gx = Math.floor((Math.min(spanSegs[i], spanSegs[i + 2]) - 10) / 24); gx <= Math.floor((Math.max(spanSegs[i], spanSegs[i + 2]) + 10) / 24); gx++) for (let gz = Math.floor((Math.min(spanSegs[i + 1], spanSegs[i + 3]) - 10) / 24); gz <= Math.floor((Math.max(spanSegs[i + 1], spanSegs[i + 3]) + 10) / 24); gz++) { const k = gx * 100003 + gz; let c = EG.get(k); if (!c) EG.set(k, c = []); c.push(i); }
    /* Runde 332 (Ludwigshafen Hauptbahnhof, a flyover: one track crosses the others on bridges, the lower tracks ran alongside it and were lifted
       3-4 m onto its deck - Google Earth: they stay on the ground): a track deck piece that crosses a track on the ground in plan is a flyover -
       no track beside it is lifted to it (Köln: the viaduct decks cross the river and streets, no tracks on the ground) */
    const FLY = new Set(); { const GL = allLines.filter(o => /^(rail|transit)$/.test(o.cls) && !o.tun).map(o => o.line);
      for (const i of RS) { const pc = spanPc[i / 7]; if (FLY.has(pc)) continue; const ax = spanSegs[i], az = spanSegs[i + 1], fx = spanSegs[i + 2] - ax, fz = spanSegs[i + 3] - az;
        for (const l of GL) { let hit = false; for (let k = 0; k + 3 < l.length; k += 2) { const ex = l[k + 2] - l[k], ez = l[k + 3] - l[k + 1], den = ex * fz - ez * fx; if (Math.abs(den) < 1e-9) continue; const t = ((ax - l[k]) * fz - (az - l[k + 1]) * fx) / den, u = ((ax - l[k]) * ez - (az - l[k + 1]) * ex) / den; if (t > .02 && t < .98 && u > .02 && u < .98) { hit = true; break; } } if (hit) { FLY.add(pc); break; } } } }
    if (RS.length) for (const o of allLines) { if (!/^(rail|transit)$/.test(o.cls) || o.line.length < 4) continue; const l = o.line, P = at4(l);
      const n = P.length / 2, tg = new Float64Array(n).fill(-Infinity), cum = new Float64Array(n); let hit = false;
      for (let k = 0; k < n; k++) { if (k) cum[k] = cum[k - 1] + Math.hypot(P[k * 2] - P[k * 2 - 2], P[k * 2 + 1] - P[k * 2 - 1]); const a = Math.max(0, k - 1), b = Math.min(n - 1, k + 1), dx = P[b * 2] - P[a * 2], dz = P[b * 2 + 1] - P[a * 2 + 1], Ld = Math.hypot(dx, dz) || 1, x = P[k * 2], z = P[k * 2 + 1];
        let bd = 10, bh = null; for (const i of (EG.get(Math.floor(x / 24) * 100003 + Math.floor(z / 24)) || [])) { if (FLY.has(spanPc[i / 7])) continue; const ex = spanSegs[i + 2] - spanSegs[i], ez = spanSegs[i + 3] - spanSegs[i + 1], L = Math.hypot(ex, ez) || 1; if (Math.abs((ex * dx + ez * dz) / (L * Ld)) < .8) continue;
          const q0 = ((x - spanSegs[i]) * ex + (z - spanSegs[i + 1]) * ez) / (L * L), e4 = 4 / L; if (q0 < -e4 || q0 > 1 + e4) continue; const q = Math.max(0, Math.min(1, q0)); const d = Math.hypot(spanSegs[i] + ex * q0 - x, spanSegs[i + 1] + ez * q0 - z); if (d < bd) { bd = d; bh = spanSegs[i + 5] + (spanSegs[i + 6] - spanSegs[i + 5]) * q; } } /* Runde 343 (Berlin Warschauer Straße, U-Bahn: the track beyond the viaduct end fell 3.5 m to the bare ground): also the track that goes on from a deck end (up to 4 m beyond it) takes its height */
        if (bh !== null && bh - hAt(x, z) > 1.5) { tg[k] = bh; hit = true; } }
      if (!hit) continue; const H = []; let any = false;
      /* between two decks the embankment runs straight from one to the other (Köln: falling 3 % from both it sagged 1.5 m between them - folds in
         the track field); beyond the last one it runs out at 3 % */
      const prv = new Int32Array(n).fill(-1), nxt = new Int32Array(n).fill(-1); for (let k = 0, l = -1; k < n; k++) { if (tg[k] > -Infinity) l = k; prv[k] = l; } for (let k = n - 1, l = -1; k >= 0; k--) { if (tg[k] > -Infinity) l = k; nxt[k] = l; }
      for (let k = 0; k < n; k++) { const a = prv[k], b = nxt[k]; let m; if (a >= 0 && b >= 0) m = a === b ? tg[a] : tg[a] + (tg[b] - tg[a]) * (cum[k] - cum[a]) / (cum[b] - cum[a]); else if (a >= 0) m = tg[a] - .03 * (cum[k] - cum[a]); else m = tg[b] - .03 * (cum[b] - cum[k]);
        const g = hAt(P[k * 2], P[k * 2 + 1]); if (m > g + .3) { H.push(m); any = true; } else H.push(null); }
      if (any) EMB.push({ src: 325, P, H, a: (o.w || 3) / 2 + 3 }); } } /* 3 m beside each track: neighbouring tracks (4-5 m apart) join one plateau, no trenches between them */
  /* Runde 330 (Bremen Mitte: building one tile took 17 s, 6 s of it here - every corner of every deck scanned all deck segments of the tile):
     the segments in a 32 m grid, each entered in every cell within its reach (half width + 16 m); a corner looks at its own cell only - the same result */
  const SGC = 32, SPG = new Map(), EVG = new Map(), NOI = [], sgAdd = (G, i, x0, z0, x1, z1, r) => { /* Runde 479: was named gAdd - it hid the global gAdd in the rest of buildMVT, so since Runde 330 no map footprint reached fpgrid (fpAt empty) */ for (let gx = Math.floor((Math.min(x0, x1) - r) / SGC); gx <= Math.floor((Math.max(x0, x1) + r) / SGC); gx++) for (let gz = Math.floor((Math.min(z0, z1) - r) / SGC); gz <= Math.floor((Math.max(z0, z1) + r) / SGC); gz++) { const k = gx * 100003 + gz; let c = G.get(k); if (!c) G.set(k, c = []); c.push(i); } };
  for (let i = 0; i < spanSegs.length; i += 7) sgAdd(SPG, i, spanSegs[i], spanSegs[i + 1], spanSegs[i + 2], spanSegs[i + 3], Math.abs(spanSegs[i + 4]) + 16.5);
  for (let i = 0; i < elevSegs.length; i += 6) sgAdd(EVG, i, elevSegs[i], elevSegs[i + 1], elevSegs[i + 2], elevSegs[i + 3], elevSegs[i + 4] + .5);
  const gCell = (G, x, z) => G.get(Math.floor(x / SGC) * 100003 + Math.floor(z / SGC)) || NOI;
  /* Runde 343 (Münster, Stolbergstraße under the tracks against Google Earth: the laser model is the bare ground - where a street passes
     under a railway embankment the structure is cut out, a gap of ~20 m and 4-5 m deep; the tracks fell into it and stood in steps): a
     railway runs on a steady line - its profile is closed over gaps up to 40 m (the lowest of the highest ground within 40 m before and
     behind), lightly smoothed (+-8 m); the track bed is laid to that profile along the whole line */
  /* Runde 426 (Köln Hauptbahnhof, tracks of the station field mapped with layer 1 and no bridge tag: in the game waves of +-1.3 m every 16 m along
     the embankment): a raised line without bridge tag goes to the bridge net - where the net finds nothing to span it stays on the ground, but
     it was not among the ground lines and got no track bed; it followed the 16 m ground grid over the narrow embankment crest. Such a line gets
     the track bed like any track on the ground, except where a deck of the net spans a gap (a deck within 3 m standing more than 1.5 m over the ground) */
  const RFL426 = TERRAIN_ON && LASER() ? spanLines.filter(o => o.rf && /^(rail|transit)$/.test(o.cls)).map(o => ({ line: o.line, cls: o.cls, w: o.w, rf426: true, sub: o.sub })) : [];
  const onDeck426 = (x, z) => { let m = null; for (const i of gCell(SPG, x, z)) { if (spanSegs[i + 4] < 0) continue; const ex = spanSegs[i + 2] - spanSegs[i], ez = spanSegs[i + 3] - spanSegs[i + 1], L2 = ex * ex + ez * ez || 1, q = Math.max(0, Math.min(1, ((x - spanSegs[i]) * ex + (z - spanSegs[i + 1]) * ez) / L2)); if (Math.hypot(spanSegs[i] + ex * q - x, spanSegs[i + 1] + ez * q - z) < 3) { const h = spanSegs[i + 5] + (spanSegs[i + 6] - spanSegs[i + 5]) * q; if (m === null || h > m) m = h; } } return m; };
  /* Runde 427: a deck crossing over (x,z) - not along the line (|cos| < .7), within its half width + 6 m */
  const overDeck427 = (x, z, ux, uz) => { for (const i of gCell(SPG, x, z)) { const hw = spanSegs[i + 4]; if (hw < 0) continue; const ex = spanSegs[i + 2] - spanSegs[i], ez = spanSegs[i + 3] - spanSegs[i + 1], L2 = ex * ex + ez * ez; if (L2 < 1e-6) continue; const L = Math.sqrt(L2);
      if (Math.abs((ex * ux + ez * uz) / L) > .7) continue; const q = Math.max(0, Math.min(1, ((x - spanSegs[i]) * ex + (z - spanSegs[i + 1]) * ez) / L2)); if (Math.hypot(spanSegs[i] + ex * q - x, spanSegs[i + 1] + ez * q - z) > hw + 6) continue;
      return true; } return false; }; /* under a bridge the laser is never the ground: the gap is filled between the abutments, often up to the deck itself (Hamburg Altmannbruecke) */
  const deckX427 = (x, z, ux, uz) => { let m = Infinity; for (const i of gCell(SPG, x, z)) { const hw = spanSegs[i + 4]; if (hw < 0) continue; const ex = spanSegs[i + 2] - spanSegs[i], ez = spanSegs[i + 3] - spanSegs[i + 1], L2 = ex * ex + ez * ez; if (L2 < 1e-6) continue;
      if (Math.abs((ex * ux + ez * uz) / Math.sqrt(L2)) > .7) continue; const q = ((x - spanSegs[i]) * ex + (z - spanSegs[i + 1]) * ez) / L2; if (q < 0 || q > 1) continue; if (Math.hypot(spanSegs[i] + ex * q - x, spanSegs[i + 1] + ez * q - z) > hw + 2) continue;
      m = Math.min(m, spanSegs[i + 5] + (spanSegs[i + 6] - spanSegs[i + 5]) * q); } return m; }; /* the lowest deck crossing over (x,z), on its width + 2 m */
    /* Runde 427 (Nutzer: "kann man Laser und die anderen Daten clever zusammenbringen" - Hamburg Hauptbahnhof against Google Earth: the tracks
       run level through the cutting under six street bridges; in the game they rose and fell 1-1.4 m under each of them): the laser model is the
       bare ground - under a bridge the structure is taken out and the gap filled between its abutments, a hump across the tracks; the map says
       where a bridge crosses. Each track gets one profile of its own along the line (its map pieces, split at every switch, joined end to end where they go straight on -
       a piece beginning inside a hump sees one side of it only; a branch takes the height of the track it leaves, fitted before it): as close to the laser as it can (penalised least squares on
       the 4 m points, bending penalised as a railway allows: waves shorter than ~150 m on railways, S-Bahn and U-Bahn, ~80 m on a tramway (it follows the street) are
       smoothed away, slopes stay - the hump under the Altmannbruecke, 3 m over 25 m, a 12 % climb, is no track), the points under a deck crossing over it
       (within its half width + 6 m) count for nothing - the profile runs through from both sides, and points that
       stay more than 1 m off it count less and less (robust, three rounds: a ditch, a wall, a hump no map knows). The bed is laid to that
       profile - also below the laser, where a hump stood */
  if (TERRAIN_ON && LASER()) { const TL = []; for (const o of RFL426.length ? allLines.concat(RFL426) : allLines) { const road = /^(motorway|trunk)$/.test(o.cls); if (!(road || /^(rail|transit)$/.test(o.cls)) || o.tun || o.line.length < 4) continue; const P = at4(o.line); if (P.length < 6) continue; TL.push({ o, P, road }); }
    /* Runde 488 (Nutzer, A33 bei Bielefeld-Ummeln: "eine total wellige Autobahn - Autobahnen dürfen nicht wellig sein"): the carriageway lay on the
       laser ground, which jumped 0.4-1.5 m within 4 m there (the model older than the road, or a ditch beside it). Motorways and trunk roads get the
       same profile as the tracks: their own group (pieces joined only among themselves), bends shorter than ~150 m smoothed, 5 m of room under a deck */
    const grp = t => t.road ? 'road' : t.o.sub === 'tram' ? 'tram' : 'rail';
    const EG = new Map(); TL.forEach((t, i) => { for (const e of [0, 1]) { const x = e ? t.P[t.P.length - 2] : t.P[0], z = e ? t.P[t.P.length - 1] : t.P[1], k = Math.floor(x / 3) * 100003 + Math.floor(z / 3); let l = EG.get(k); if (!l) EG.set(k, l = []); l.push([i, e]); } });
    const endP = (t, e) => e ? [t.P[t.P.length - 2], t.P[t.P.length - 1]] : [t.P[0], t.P[1]], tan = (t, e) => { const P = t.P, m = P.length; return e ? [P[m - 2] - P[m - 4], P[m - 1] - P[m - 3]] : [P[0] - P[2], P[1] - P[3]]; }; /* outward at end e */
    const used = new Uint8Array(TL.length), nextAt = (x, z, d, tr) => { let best = null, bs = -Infinity; const gx = Math.floor(x / 3), gz = Math.floor(z / 3), dl = Math.hypot(d[0], d[1]) || 1;
      for (let u = -5; u <= 5; u++) for (let v = -5; v <= 5; v++) for (const [i, e] of (EG.get((gx + u) * 100003 + gz + v) || [])) { if (used[i]) continue; const t = TL[i], q0 = endP(t, e), gl = Math.hypot(q0[0] - x, q0[1] - z); if (gl > 15) continue;
        if (gl > 1.5 && ((q0[0] - x) * d[0] + (q0[1] - z) * d[1]) / (gl * dl) < .97) continue; /* a gap (up to 15 m) lies straight ahead */
        const q = tan(t, e), c = -(q[0] * d[0] + q[1] * d[1]) / ((Math.hypot(q[0], q[1]) || 1) * dl); if (c > .85 && grp(t) === tr && c - gl * .01 > bs) { bs = c - gl * .01; best = [i, e]; } } return best; }; /* the next piece of the same track: going on straight, at its end or across a gap the map leaves (Hamburg: 10 m between two pieces of one track) */
    const FH = new Map(), fhAt = (x, z, g) => { let b = null, bd = 2.5; const gx = Math.floor(x / 2), gz = Math.floor(z / 2); for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) for (const q of (FH.get((gx + u) * 100003 + gz + v) || [])) { if (q[3] !== g) continue; const d = Math.hypot(q[0] - x, q[1] - z); if (d < bd) { bd = d; b = q[2]; } } return b; };
    const order = TL.map((_, i) => i).sort((a, b) => TL[b].P.length - TL[a].P.length); /* long tracks first: branches take their height at the switch */
    for (const s0 of order) { if (used[s0]) continue; used[s0] = 1; const parts = [[s0, false]];
      for (let gd = 0; gd < 300; gd++) { const [li, rv] = parts[parts.length - 1], t = TL[li], e = rv ? 0 : 1, q = endP(t, e), nx = nextAt(q[0], q[1], tan(t, e), grp(TL[s0])); if (!nx) break; used[nx[0]] = 1; parts.push([nx[0], nx[1] === 1]); }
      for (let gd = 0; gd < 300; gd++) { const [li, rv] = parts[0], t = TL[li], e = rv ? 1 : 0, q = endP(t, e), nx = nextAt(q[0], q[1], tan(t, e), grp(TL[s0])); if (!nx) break; used[nx[0]] = 1; parts.unshift([nx[0], nx[1] === 0]); }
      const P = [], map = []; for (const [li, rv] of parts) { const Q = TL[li].P, m = Q.length / 2, ix = new Int32Array(m); for (let j = 0; j < m; j++) { const jj = rv ? m - 1 - j : j, x = Q[jj * 2], z = Q[jj * 2 + 1];
          if (j === 0 && P.length) { const lx0 = P[P.length - 2], lz0 = P[P.length - 1], gl = Math.hypot(lx0 - x, lz0 - z); if (gl < 1.6) { ix[jj] = P.length / 2 - 1; continue; } for (let f = 1, m4 = Math.ceil(gl / 4); f < m4; f++) P.push(lx0 + (x - lx0) * f / m4, lz0 + (z - lz0) * f / m4); }
          ix[jj] = P.length / 2; P.push(x, z); } map.push([li, ix]); }
      const n = P.length / 2; if (n < 3) continue; const tram = TL[s0].o.sub === 'tram', G0 = grp(TL[s0]);
      const g = new Float64Array(n), cum = new Float64Array(n); for (let k = 0; k < n; k++) { g[k] = hAt(P[k * 2], P[k * 2 + 1]); if (k) cum[k] = cum[k - 1] + Math.hypot(P[k * 2] - P[k * 2 - 2], P[k * 2 + 1] - P[k * 2 - 1]); }
      const C = new Float64Array(n); for (let k = 0; k < n; k++) { let L = -Infinity, R = -Infinity; for (let j = k - 1; j >= 0 && cum[k] - cum[j] <= 40; j--) L = Math.max(L, g[j]); for (let j = k + 1; j < n && cum[j] - cum[k] <= 40; j++) R = Math.max(R, g[j]);
        C[k] = Math.max(g[k], Math.min(L, R)); } /* Runde 343: gaps up to 40 m closed (a line end - nothing on one side - closes nothing) */
      const W0 = new Float64Array(n), UB = new Float64Array(n).fill(Infinity); let anyU = false; for (let k = 0; k < n; k++) { const a = Math.max(0, k - 1), b = Math.min(n - 1, k + 1), ux0 = P[b * 2] - P[a * 2], uz0 = P[b * 2 + 1] - P[a * 2 + 1], ul = Math.hypot(ux0, uz0) || 1;
        W0[k] = overDeck427(P[k * 2], P[k * 2 + 1], ux0 / ul, uz0 / ul) ? 0 : 1; const dk = deckX427(P[k * 2], P[k * 2 + 1], ux0 / ul, uz0 / ul); if (dk < Infinity) { UB[k] = dk - (G0 === 'road' ? 5 : 6); anyU = true; } }
      const AN = new Float64Array(n).fill(NaN); let anyA = false; for (const k of [0, n - 1]) { const h = fhAt(P[k * 2], P[k * 2 + 1], G0); if (h !== null) { AN[k] = h; anyA = true; } }
      const FIT = fit427(C, W0, tram ? 100 : 1000, 1, anyU ? UB : null, anyA ? AN : null); /* under a deck crossing over: 6 m of room (overhead line) - the profile bends down to it in a long, even curve */
      for (let k = 0; k < n; k++) { const q = Math.floor(P[k * 2] / 2) * 100003 + Math.floor(P[k * 2 + 1] / 2); let l = FH.get(q); if (!l) FH.set(q, l = []); l.push([P[k * 2], P[k * 2 + 1], FIT[k], G0]); }
      for (const [li, ix] of map) { const { o, P: Q } = TL[li], H = []; let any = false; for (let k = 0; k < ix.length; k++) { const v = FIT[ix[k]], dk = o.rf426 ? onDeck426(Q[k * 2], Q[k * 2 + 1]) : null; if (dk !== null && dk - g[ix[k]] > 1.5) H.push(null); else { H.push(v); any = true; } }
        if (any) EMB.push({ src: 343, P: Q, H, a: (o.w || 3) / 2 + 3, fb: 6 }); } } }
  /* Runde 326 (Köln Hauptbahnhof: the streets under the station ran in open slots through the track field, the tracks sloped down into them -
     the height model is the bare ground, without the cover of a tunnel): over a tunnel the ground is closed - where the height model along
     a tunnel lies more than 1 m below the ground beside it (both sides, 6 m beyond its edge), it is filled up to that */
  if (TERRAIN_ON) for (const r of map.roads) { if (r.k !== 't') continue; const l = r.p, P = at4(l), hw = (r.w || 4) / 2;
    const n = P.length / 2, H = []; let any = false;
    for (let k = 0; k < n; k++) { const a = Math.max(0, k - 1), b = Math.min(n - 1, k + 1), dx = P[b * 2] - P[a * 2], dz = P[b * 2 + 1] - P[a * 2 + 1], Ld = Math.hypot(dx, dz) || 1, nx = -dz / Ld, nz = dx / Ld, x = P[k * 2], z = P[k * 2 + 1], o = hw + 6;
      const s1 = hAt(x + nx * o, z + nz * o), s2 = hAt(x - nx * o, z - nz * o), t = Math.min(s1, s2); if (t > hAt(x, z) + 1) { H.push(t); any = true; } else H.push(null); }
    if (any) EMB.push({ src: 326, P, H, a: hw + 1 }); }
  /* Runde 330 (Ludwigshafen Hochstrasse Nord over the tracks at the Hauptbahnhof against Google Earth: the tracks lie on the ground, the viaduct
     high over them; in the game the track embankment rose to 4.6 m under the deck - 1.6 m of room): a track embankment stays at least 6 m
     (overhead line) below a road or footway deck crossing over it */
  let deckOver = null; if (spanSegs.length) { const DG = new Map(); for (let i = 0; i < spanSegs.length; i += 7) { if (spanKind[i / 7] === 2 || spanSegs[i + 4] < 0) continue; const w = Math.abs(spanSegs[i + 4]) + 2;
      for (let gx = Math.floor((Math.min(spanSegs[i], spanSegs[i + 2]) - w) / 24); gx <= Math.floor((Math.max(spanSegs[i], spanSegs[i + 2]) + w) / 24); gx++) for (let gz = Math.floor((Math.min(spanSegs[i + 1], spanSegs[i + 3]) - w) / 24); gz <= Math.floor((Math.max(spanSegs[i + 1], spanSegs[i + 3]) + w) / 24); gz++) { const k = gx * 100003 + gz; let c = DG.get(k); if (!c) DG.set(k, c = []); c.push(i); } }
    if (DG.size) deckOver = (x, z) => { let m = Infinity; for (const i of (DG.get(Math.floor(x / 24) * 100003 + Math.floor(z / 24)) || [])) { const ex = spanSegs[i + 2] - spanSegs[i], ez = spanSegs[i + 3] - spanSegs[i + 1], L2 = ex * ex + ez * ez || 1, q = ((x - spanSegs[i]) * ex + (z - spanSegs[i + 1]) * ez) / L2; if (q < 0 || q > 1) continue; /* over the deck, not beyond its end (a ramp leads on from there) */
        if (Math.hypot(spanSegs[i] + ex * q - x, spanSegs[i + 1] + ez * q - z) > Math.abs(spanSegs[i + 4]) + 2) continue; m = Math.min(m, spanSegs[i + 5] + (spanSegs[i + 6] - spanSegs[i + 5]) * q); } return m; };
    if (deckOver) for (const E of EMB) if (!(E.src === 343 && LASER())) for (let k = 0; k < E.H.length; k++) { if (E.H[k] === null) continue; const x = E.P[k * 2], z = E.P[k * 2 + 1], d = deckOver(x, z); if (d === Infinity) continue; const v = Math.min(E.H[k], d - 6); E.H[k] = v > hAt(x, z) + .3 ? v : null; } } /* Runde 427: the track beds of Runde 343 take their room under decks in their own profile (fit427) - not here */
  /* Runde 343: no embankment (beside decks, along the track, over a tunnel) fills an open underpass - cut out cell by cell over the levelled
     street band only (street + one raster cell to the wall): the track embankment runs right up to the opening (a first try dropped whole embankment
     points within 16 m - the tracks beside the 14 m bridges fell onto the blurred ground, Nutzer: "Brüche in den Gleisen") */
  /* Runde 414 (Bielefeld Arndtstraße: the piece under the bridge is a way of its own, 14 m - the ways before and after it stayed buried
     in the track bed, a 5 m hump): the open stretch goes on into the street pieces that join its ends, up to the 30 m */
  /* Runde 414/415: the open underpasses of this tile and its neighbours (OPEN4, found before the build by detectDips) - after the streets are read (earlier, the raised-bridge ramps took them for approaches: a 6 m hump) */
  if (TERRAIN_ON && LASER()) { const L = layers.transportation, toL = L ? mk(L.extent || ext0) : null, SL = [];
    if (L) for (const rng of L.feats) { const f = readFeature(L, rng), cls = f.props.class; if (f.type !== 2 || f.props.brunnel || (+f.props.layer || 0) !== 0 || !ROAD[cls] || /^(rail|transit|pier)$/.test(cls)) continue; for (const line of geomLines(f, toL)) SL.push([line, cls]); }
    const isCov = (x, z) => COVU.some(c => { for (let j = 0; j + 3 < c.length; j += 2) { const fx = c[j + 2] - c[j], fz = c[j + 3] - c[j + 1], L2 = fx * fx + fz * fz, t = L2 ? Math.max(0, Math.min(1, ((x - c[j]) * fx + (z - c[j + 1]) * fz) / L2)) : 0; if (Math.hypot(x - c[j] - fx * t, z - c[j + 1] - fz * t) < 2) return true; } return false; });
    const uncov = o => { if (!COVU.length) return [o]; const runs = []; let run = []; for (let i = 0; i + 3 < o.length; i += 2) { const sl = Math.hypot(o[i + 2] - o[i], o[i + 3] - o[i + 1]), n = Math.max(1, Math.ceil(sl / 2)); for (let k = 0; k < n; k++) { const x = o[i] + (o[i + 2] - o[i]) * k / n, z = o[i + 1] + (o[i + 3] - o[i + 1]) * k / n; if (isCov(x, z)) { if (run.length >= 4) runs.push(run); run = []; } else run.push(x, z); } }
      if (!isCov(o[o.length - 2], o[o.length - 1])) run.push(o[o.length - 2], o[o.length - 1]); if (run.length >= 4) runs.push(run); return runs; }; /* covered stretches (Runde 345) stay out */
    const add = (o0, cls) => { for (const o of uncov(o0)) add1(o, cls); }, add1 = (o, cls) => { OPENU.push([o, (ROAD[cls][0] || 4) / 2, 1]); if (!/^(path|track|bridleway)$/.test(cls)) { drvLines.push(o); drvA.push(ROAD[cls][0] / 2 + OPW); (drvLines.force = drvLines.force || new Set()).add(drvLines.length - 1); (drvLines.solo = drvLines.solo || new Set()).add(drvLines.length - 1); } }; /* levelled on the fine raster like a tunnel-tagged open underpass (the 16 m ground triangles bridged the 15 m gap) */
    /* the rest of a stretch that leaves its tile: the street line of this tile through that point, onwards */
    const cont = ([ex, ez, need, dx, dz], cls) => { for (const [line, c2] of SL) for (let i = 0; i + 3 < line.length; i += 2) { const fx = line[i + 2] - line[i], fz = line[i + 3] - line[i + 1], L2 = fx * fx + fz * fz; if (!L2) continue; const t = Math.max(0, Math.min(1, ((ex - line[i]) * fx + (ez - line[i + 1]) * fz) / L2));
        if (Math.hypot(ex - line[i] - fx * t, ez - line[i + 1] - fz * t) > 1.5) continue; const fw = fx * dx + fz * dz > 0, o = [ex, ez]; let a = 0;
        const P = []; if (fw) { for (let k = i + 2; k < line.length; k += 2) P.push(line[k], line[k + 1]); } else { for (let k = i; k >= 0; k -= 2) P.push(line[k], line[k + 1]); }
        let px = ex, pz = ez; for (let k = 0; k < P.length && a < need; k += 2) { const sl = Math.hypot(P[k] - px, P[k + 1] - pz), tt = Math.min(1, (need - a) / (sl || 1)); o.push(px + (P[k] - px) * tt, pz + (P[k + 1] - pz) * tt); a += sl; px = P[k]; pz = P[k + 1]; }
        if (o.length >= 4) add(o, c2); return; } };
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const e of OPEN4.get((tx + dx) + '/' + (ty + dy)) || []) { add(e.o, e.cls); for (const [p, c2] of e.more) add(p, c2); for (const q of e.req) cont(q, e.cls); } }
  if (OPENU.length) EMB.cut = OPENU.map(([l, hw]) => [l, hw + OPW, hw, 1]); /* Runde 415: every open underpass - its walls hide the cut */
  /* a track bed keeps its core next to the opening only if its line ends there (it meets a deck); one that crosses the street on the ground
     is a track doubled from the neighbouring tile without its bridge flag - cut like any fill */
  if (OPENU.length) for (const E of EMB) { if (![325, 328, 330, 343].includes(E.src)) continue; const P = E.P; E.keep = !OPENU.some(([l]) => { for (let i = 0; i + 3 < l.length; i += 2) for (let k = 0; k + 3 < P.length; k += 2) { const ex = l[i + 2] - l[i], ez = l[i + 3] - l[i + 1], fx = P[k + 2] - P[k], fz = P[k + 3] - P[k + 1], den = ex * fz - ez * fx; if (Math.abs(den) < 1e-9) continue; const t = ((P[k] - l[i]) * fz - (P[k + 1] - l[i + 1]) * fx) / den, u = ((P[k] - l[i]) * ez - (P[k + 1] - l[i + 1]) * ex) / den; if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return true; } return false; }); } /* the 4 m raster ramps over one cell: cut one cell beyond the street edge, so the carriageway stays level up to the slope */
  if (OPENU.length) { const A = self.OPENUL || (self.OPENUL = []); for (const [l, hw, n414] of OPENU) if (A.length < 400) A.push([l.slice(), hw, n414 ? 1 : 0]); } /* list for the test tools (unterfuehrung.js OFFEN) */
  if (self.EMBDBG) { const [qx, qz] = self.EMBDBG; self.EMBLOG = (self.EMBLOG || []).concat(EMB.filter(E => { for (let k = 0; k < E.H.length; k++) if (E.H[k] !== null && Math.hypot(E.P[k * 2] - qx, E.P[k * 2 + 1] - qz) < 20) return true; return false; }).map(E => E.src)); } /* test hook (werkzeuge) */
  DZF = null; if (TERRAIN_ON && LEVEL_DZ) { const c0 = mk(ext0)(0, 0), c1 = mk(ext0)(ext0, ext0); DZF = buildDZ(drvLines, drvA, Math.min(c0[0], c1[0]) - 40, Math.min(c0[1], c1[1]) - 40, Math.max(c0[0], c1[0]) + 40, Math.max(c0[1], c1[1]) + 40, drvLines.ramps, EMB, deckOver); }
  // names
  const tunCells = new Set(); for (const r of map.roads) if (r.k === 't') sampleLine(r.p, 2, (x, z) => tunCells.add(Math.floor(x / 4) * 100003 + Math.floor(z / 4)));
  { const L = layers.transportation_name; if (L) { const toL = mk(L.extent || ext0);
    for (const rng of L.feats) {
      const f = readFeature(L, rng); const nm = f.props.name_de || f.props.name; if (!nm || (f.type !== 2 && f.type !== 3)) continue;
      /* Runde 137 (40 squares: "Rheinufertunnel", "Verteilerebene StadtBahn-Station" shown on the square above): tunnels, underground
         levels and indoor ways are not where the figure walks - their names are left out */
      if (f.props.brunnel === 'tunnel' || (+f.props.layer || 0) < 0 || (+f.props.level || 0) < 0 || f.props.indoor || f.props.subclass === 'corridor') continue;
      let id = nameIdx.get(nm); if (id === undefined) { id = names.length; names.push(nm); nameIdx.set(nm, id); }
      if (f.type === 3) { for (const poly of polygons(geomLines(f, toL))) { sqNames.push(id, poly[0].length / 2); for (const v of poly[0]) sqNames.push(v); } continue; } // a named square as an area
      if (f.props.subclass === 'pedestrian' || f.props.class === 'pedestrian') pedNames.add(id);
      for (const line of geomLines(f, toL)) sampleLine(line, 12, (x, z) => { if (!tunCells.has(Math.floor(x / 4) * 100003 + Math.floor(z / 4))) samples.push(x, z, id); }); // the name layer has no tunnel flag: points on a tunnel line are left out
    } } }
  const millsHere = []; /* Runde 245 */
  // buildings: first all footprints (needed for party walls and shops), then geometry
  bauP(0.4, 'Setze Grundrisse');
  { const L = layers.building; if (L) { const toL = mk(L.extent || ext0), tkey = tx + '/' + ty;
    const feats0 = L.feats.map(r => readFeature(L, r)).filter(f => f.type === 3), feats = feats0.filter(f => !f.props.hide_3d);
    /* Runde 479 (Bielefeld Niederwall: a 32 m office block mapped in OSM as parts - its outline is in the map tile with hide_3d; the LoD2 block
       rule saw open ground under 91 % of the LoD2 roof and replaced the right model by nothing - parts lay on the ground, no house): the hidden
       outline is a footprint for that rule (fpAt(..., true) only) */
    for (const f of feats0) if (f.props.hide_3d) for (const poly of polygons(geomLines(f, toL))) { const outer = Float32Array.from(poly[0]); gAdd(fpgrid, Object.assign({ p: outer, h: Math.max(2.5, +f.props.render_height || 6), minH: +f.props.render_min_height || 0, part: true, tile: tkey }, bbox(outer))); }
    const freq = new Map(); for (const f of feats) { const c = f.props.colour; if (c) freq.set(c, (freq.get(c) || 0) + 1); }
    let dflt = null; for (const [c, k] of freq) if (k > feats.length * 0.3) dflt = c;
    const items = []; fpItems = items;
    for (const f of feats) {
      const H = Math.max(2.5, +f.props.render_height || 6), minH = +f.props.render_min_height || 0;
      const wallTag0 = f.props.colour && f.props.colour !== dflt ? parseCol(f.props.colour) : null, wallTag = wallTag0 && liftWall(...wallTag0);
      for (const poly of polygons(geomLines(f, toL))) {
        const outer = Float32Array.from(poly[0]), bb = bbox(outer);
        /* Runde 535 (Nutzer: "teilweise werden Haltestellenhäuschen schon als Blöcke reingerendert"): a shelter mapped as a building (building=roof,
           amenity=shelter) came as a closed block beside the new shelter model. A small low building (under 8 m long, 30 m², 4 m high) within 8 m
           of a bus or tram stop is that shelter: no block - the stop gets the shelter model instead */
        { const w = bb.maxx - bb.minx, d = bb.maxz - bb.minz; if (H <= 4.5 && minH < 1 && Math.max(w, d) < 8 && w * d < 30) { const cx = (bb.minx + bb.maxx) / 2, cz = (bb.minz + bb.maxz) / 2;
          const st = osm.pts.find(q => (q.t === 4 || q.t === 5) && Math.hypot(q.x - cx, q.z - cz) < 8); if (st) { st.v = 1; continue; } } }
        const it = Object.assign({ p: outer, h: H, minH, tile: tkey, shop: false, poly, wallTag }, bb);
        { let cx = 0, cz = 0; const n = outer.length / 2; for (let i = 0; i < outer.length; i += 2) { cx += outer[i]; cz += outer[i + 1]; } if (H <= 6 && (bb.maxx - bb.minx) * (bb.maxz - bb.minz) > 300 && plazaPolys.some(q => inPoly(cx / n, cz / n, q))) it.sq = true; } /* Runde 318: a low, large map building in the middle of a square (see rescueFor) */
        if (minH < 2) gAdd(fpgrid, it);
        items.push(it);
      }
    }
    /* Runde 445: share of a footprint under bridge decks (points every 4 m or more, at most ~400) */
    const floorUnderDeck = it => { if (!spanSegs.length || !TERRAIN_ON) return false; const r = it.p, ar = (it.maxx - it.minx) * (it.maxz - it.minz), st = Math.max(4, Math.sqrt(ar / 400)); let n = 0, hit = 0;
      for (let x = it.minx + st / 2; x < it.maxx; x += st) for (let z = it.minz + st / 2; z < it.maxz; z += st) { if (!inPoly(x, z, r)) continue; n++;
        for (const s of gCell(SPG, x, z)) { if (spanSegs[s + 4] < 0) continue; const ex = spanSegs[s + 2] - spanSegs[s], ez = spanSegs[s + 3] - spanSegs[s + 1], L2 = ex * ex + ez * ez || 1, q = Math.max(0, Math.min(1, ((x - spanSegs[s]) * ex + (z - spanSegs[s + 1]) * ez) / L2));
          if (Math.hypot(x - spanSegs[s] - ex * q, z - spanSegs[s + 1] - ez * q) < spanSegs[s + 4] + 1) { hit++; break; } } }
      return n > 0 && hit * 4 >= n; };
    /* Runde 298: a building mostly under a bridge or viaduct deck is the body of that structure (station substructure under its tracks -
       Google Earth: the track field is its top): it reaches up to the deck and no further */
    if (spanSegs.length && TERRAIN_ON) for (const it of items) { if (it.minH >= 2 || (it.maxx - it.minx) * (it.maxz - it.minz) < 300) continue; const r = it.p; let cx = 0, cz = 0; for (let i = 0; i < r.length; i += 2) { cx += r[i]; cz += r[i + 1]; } cx /= r.length / 2; cz /= r.length / 2; let hit = 0, n = 0, dm = Infinity;
      for (let i = -2; i < r.length; i += 2) { const x = i < 0 ? cx : cx + (r[i] - cx) * .7, z = i < 0 ? cz : cz + (r[i + 1] - cz) * .7; n++;
        for (const s of gCell(SPG, x, z)) { if (spanSegs[s + 4] < 0) continue; /* Runde 330: grid */ const ex = spanSegs[s + 2] - spanSegs[s], ez = spanSegs[s + 3] - spanSegs[s + 1], L2 = ex * ex + ez * ez || 1, q = Math.max(0, Math.min(1, ((x - spanSegs[s]) * ex + (z - spanSegs[s + 1]) * ez) / L2));
          if (Math.hypot(x - spanSegs[s] - ex * q, z - spanSegs[s + 1] - ez * q) < spanSegs[s + 4] + 2) { hit++; dm = Math.min(dm, spanSegs[s + 5] + (spanSegs[s + 6] - spanSegs[s + 5]) * q - hAt(x, z)); break; } } }
      if (hit >= n * .6) { it.h = Math.max(.5, Math.min(it.h, dm - .25)); it.underDeck = true; } }
    /* Runde 206: Sonderbauten - houses whose centre lies in the ground rectangle of a landmark model get no mesh of their own
       (their outline still collides); the model itself is built by the tile that holds its centre */
    const sonderHere = []; if (WELT === 'heute' && self.SONDER && ground.tileBox) { const TB = ground.tileBox;
      for (const e of SONDER.list) { const m = merc(e.lat, e.lon), ax = lx(m.X), az = lz(m.Y), fr = SONDER.frame(e, ax, az); let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
        for (const [x, z] of fr.rect) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
        if (x1 < TB[0] || x0 > TB[2] || z1 < TB[1] || z0 > TB[3]) continue;
        for (const it of items) { let cx = 0, cz = 0; for (let i = 0; i < it.p.length; i += 2) { cx += it.p[i]; cz += it.p[i + 1]; } cx /= it.p.length / 2; cz /= it.p.length / 2; if (SONDER.inRect(cx, cz, fr.rect)) it.sonder = e.id; }
        if (ax >= TB[0] && ax < TB[2] && az >= TB[1] && az < TB[3]) sonderHere.push({ e, ax, az, rect: fr.rect }); } }
    nestedParts(items); // Runde 118: footprints lying inside another one (building parts) - walls on top of each other flickered
    groundFloating(items, map.roads);
    // shops, cafés, … inside a footprint -> shopfront on the ground floor
    const P = layers.poi; if (P) { const toP = mk(P.extent || ext0);
      for (const rng of P.feats) { const f = readFeature(P, rng); if (f.type !== 1) continue;
        if (!SHOPRX.test((f.props.class || '') + ' ' + (f.props.subclass || ''))) continue;
        for (const pt of pointsOf(f, toP)) { const b = fpAt(pt[0], pt[1]); if (b) b.shop = true; } } }
    if (WELT !== 'heute' && P) { const toP = mk(P.extent || ext0); for (const rng of P.feats) { const f = readFeature(P, rng); if (f.type !== 1) continue; for (const pt of pointsOf(f, toP)) { const b = fpAt(pt[0], pt[1]); if (b && !b.poi) b.poi = f.props.subclass || f.props.class; } } }
    // own OSM records: colours, material and year of construction attached to the footprint they fall into
    /* Runde 242: ruins mapped in OSM without a footprint in the base map (castle remains in the woods, wall squares): a small open wall
       square with a broken crown at the point, as ground geometry */
    for (const r of osm.blds) { if (r.btype !== 7 || fpAt(r.x, r.z)) continue; if (!inTB(r.x, r.z)) continue;
      const sd = hashStr('rq' + Math.round(r.x) + ',' + Math.round(r.z)), s2 = 4 + sd * 5, a = sd * 6.283, c = Math.cos(a), sn = Math.sin(a), sq = [];
      for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) sq.push(r.x + (u * c - v * sn) * s2, r.z + (u * sn + v * c) * s2);
      fallbackBuilding(ground, [sq], 2.5 + sd * 3, 0, stoneWall(sd, r.x, r.z), roofGuess(r.x, r.z, sd, 3), sd, 'yes', 8, { btype: 7 }); }
    for (const r of osm.blds) {
      const fp = fpNear(r.x, r.z); /* Runde 498: courtyard buildings, points just beside the outline */
      const hid = fpNear(r.x, r.z, true); /* Runde 498: a building drawn from its parts has its own outline hidden in the map tile - the record belongs to every part inside it */
      let fpB = null, hidB = null; if (!fp && !hid && (r.btype || r.year)) { hidB = fpBox(r.x, r.z, true); if (!hidB) fpB = fpBox(r.x, r.z, false); }
      for (const h of [hid, hidB, fpB]) if (h) { if (r.year && !h.year) h.year = r.year; if (r.btype && !h.btype) h.btype = r.mat === 6 ? 5 : r.btype; if (r.landmark) h.landmark = true; } // Runde 498
      if (hid) { if (r.year && !hid.year) hid.year = r.year; if (r.btype && !hid.btype) hid.btype = r.mat === 6 ? 5 : r.btype; if (r.landmark) hid.landmark = true; if (r.levels && !hid.levels) hid.levels = r.levels; } // parts take it over (inheritFp)
      if (!fp) { if (hid && (r.wall || r.roof)) gridAdd(Object.assign({ p: hid.p, wall: r.wall, roof: r.roof, brick: false, src: 3, tile: tkey }, bbox(hid.p))); continue; }
      if (r.year) fp.year = r.year;
      if (r.levels) fp.levels = r.levels;
      if (r.btype) fp.btype = r.btype; if (r.shape) fp.shape = r.shape; if (r.landmark) fp.landmark = true; if (r.mat === 6) fp.btype = 5; // glass facade wins over the building type (new Memorial Church: blue glass)
      if (r.util) fp.util = true;
      if (r.wall || r.roof || r.mat) {
        const brick = r.mat === 1 && !r.wall, wall = r.wall || (brick ? BRICK[Math.floor(hashStr('m' + r.x) * BRICK.length)] : r.mat === 3 ? stoneWall(hashStr('m' + r.x), r.x, r.z) : r.mat && MATCOL[r.mat] ? MATCOL[r.mat] : null);
        gridAdd(Object.assign({ p: fp.p, wall, roof: r.roof, brick, src: 3, tile: tkey }, bbox(fp.p)));
      }
    }
    // castle and fortress grounds (OSM historic=castle/fort): every building inside without an own type gets the castle facade,
    // no shopfronts and awnings (Sparrenburg Bielefeld: castle building with residential windows, kiosk with coloured awnings)
    for (const a of osm.areas || []) if (a.kind === 1) castleAreas.add(a);
    for (const a of osm.areas || []) if (a.kind === 1) for (const it of items) {
      if (it.btype || it.maxx < a.minx || it.minx > a.maxx || it.maxz < a.minz || it.minz > a.maxz) continue;
      let cx = 0, cz = 0; for (let i = 0; i < it.p.length; i += 2) { cx += it.p[i]; cz += it.p[i + 1]; } cx /= it.p.length / 2; cz /= it.p.length / 2;
      const same = Math.abs(it.minx - a.minx) < 3 && Math.abs(it.maxx - a.maxx) < 3 && Math.abs(it.minz - a.minz) < 3 && Math.abs(it.maxz - a.maxz) < 3; // Runde 498: the castle itself, U-shaped (middle in its courtyard)
      if (same || inPoly(cx, cz, a.ring)) { it.btype = 3; it.shop = false; }
    }
    // halls: large flat buildings, or buildings in industrial/commercial areas
    for (const it of items) {
      const ar = Math.abs(ringArea(it.p)); let cx = 0, cz = 0; for (let i = 0; i < it.p.length; i += 2) { cx += it.p[i]; cz += it.p[i + 1]; } cx /= it.p.length / 2; cz /= it.p.length / 2;
      const ind = hallPolys.some(q => inPoly(cx, cz, q)); // Runde 64: only industrial land - retail/commercial land is the shopping street in the old town (Bielefeld Breite Strasse)
      if (it.btype === 4 && ar > 250 && it.h < 25) it.hall = true; /* Runde 240: sports, riding, ice halls from OSM */
      if (!it.util && !it.landmark && !(it.year && it.year < 1950) && !it.btype && !(it.levels > 3) && ((ar > 1200 && it.h < 16) || (ind && ar > 250 && it.h < 22))) it.hall = true; // listed or old warehouses are no sheet-metal halls (Hamburg Speicherstadt)
    }
    /* Runde 245: point models - water towers and windmills take over the footprint at their point (or within 6 m, small ones only) */
    if (WELT === 'heute') for (const pt of osm.pts) { if (pt.t !== 9 && pt.t !== 10) continue; let best = null, bd = 6;
      for (const it of items) { if (pt.x < it.minx - 6 || pt.x > it.maxx + 6 || pt.z < it.minz - 6 || pt.z > it.maxz + 6) continue; const ar = Math.abs(ringArea(it.p)); if (ar > (pt.t === 9 ? 900 : 300)) continue;
        if (inPoly(pt.x, pt.z, it.p)) { best = it; break; } let cx = 0, cz = 0; for (let i = 0; i < it.p.length; i += 2) { cx += it.p[i]; cz += it.p[i + 1]; } const d = Math.hypot(cx / (it.p.length / 2) - pt.x, cz / (it.p.length / 2) - pt.z); if (d < bd) { bd = d; best = it; } }
      if (pt.t === 9) { if (best) { best.wt = pt.v || -1; MILLS.set('w' + Math.round(mX(pt.x)) + ',' + Math.round(mY(pt.z)), { X: mX(pt.x), Y: mY(pt.z) }); } continue; } /* Runde 246: water towers also push LoD2 aside (Juist: a smooth LoD2 cylinder without a head) */
      const big = !best && items.find(it => pt.x >= it.minx && pt.x <= it.maxx && pt.z >= it.minz && pt.z <= it.maxz && inPoly(pt.x, pt.z, it.p)); if (big) continue; // a mill point on a farm building: leave the building
      if (best) best.mill = pt.v; millsHere.push({ x: pt.x, z: pt.z, v: pt.v, fp: best }); MILLS.set(Math.round(mX(pt.x)) + ',' + Math.round(mY(pt.z)), { X: mX(pt.x), Y: mY(pt.z) }); }
    /* Runde 245 (SchücoArena: a closed grey block with house windows over the pitch): full-size pitches inside stadium areas are kept;
       the LoD2 pass measures the stands round them (the base map has no stand outlines, only LoD2 knows them) and builds the bowl */
    if (WELT === 'heute') { const pq = pitchPolys.slice(); for (const a of osm.areas || []) if (a.kind >= 16 && a.kind < 32) pq.push(a.ring);
      for (const q of pq) { const o = obb(q); if (!o || o.w < 85 || o.d < 50) continue;
        if (!stadPolys.some(sq => inPoly(o.cx, o.cz, sq)) && !(osm.areas || []).some(a2 => a2.kind === 7 && inPoly(o.cx, o.cz, a2.ring))) continue;
        const k = Math.round(mX(o.cx) / 20) + ',' + Math.round(mY(o.cz) / 20); if (!STADP.has(k)) { STADP.set(k, { X: mX(o.cx), Y: mY(o.cz), c: o.c, s: o.s, w: o.w, d: o.d }); STADV++; } } }
    if (WELT === 'heute' && LHS) for (const L of LHS) { const x = lx(L.X), z = lz(L.Y); let best = null, bd = 15; /* Runde 244: the footprint under the lighthouse point, or the nearest one within 15 m (under 400 m²), is drawn as the tower */
      for (const it of items) { if (x < it.minx - 15 || x > it.maxx + 15 || z < it.minz - 15 || z > it.maxz + 15 || Math.abs(ringArea(it.p)) >= 400) continue; if (inPoly(x, z, it.p)) { best = it; break; }
        let cx = 0, cz = 0; for (let i = 0; i < it.p.length; i += 2) { cx += it.p[i]; cz += it.p[i + 1]; } const d = Math.hypot(cx / (it.p.length / 2) - x, cz / (it.p.length / 2) - z); if (d < bd) { bd = d; best = it; } }
      if (best) best.lh = true; }
    /* Runde 555: a power tower is sometimes also mapped as a building (small footprint, 40-60 m high: drawn as a white house with windows next
       to the lattice tower) - a footprint under 250 m2 holding a vertex of a high-voltage line is left to the lattice tower */
    if (WELT === 'heute' && osm.bauwerke) for (const L of osm.bauwerke) { if (L.art !== 4 || L.a !== 1) continue; const q = L.pts;
      for (let k = 0; k < q.length; k += 2) for (const it of items) { if (q[k] < it.minx || q[k] > it.maxx || q[k + 1] < it.minz || q[k + 1] > it.maxz || Math.abs(ringArea(it.p)) >= 250) continue; if (inPoly(q[k], q[k + 1], it.p)) it.pyl = true; } }
    if (WELT !== 'heute') { const c0 = mk(ext0)(0, 0), c1 = mk(ext0)(ext0, ext0); weltBauten(items.filter(it => it.minH < 2), map.roads, collide, map, plazaPolys, [Math.min(c0[0], c1[0]), Math.min(c0[1], c1[1]), Math.max(c0[0], c1[0]), Math.max(c0[1], c1[1])], (x, z) => waterRings.some(q => inPoly(x, z, q))); gRemove(fpgrid, i => i.tile === tkey); fpItems = []; }
    else for (const it of items) {
      const { poly, p: outer, minH, wallTag } = it; let H = it.h;
      let cx = 0, cz = 0; for (let i = 0; i < outer.length; i += 2) { cx += outer[i]; cz += outer[i + 1]; } cx /= outer.length / 2; cz /= outer.length / 2;
      const seed = hashStr(cx.toFixed(1) + ',' + cz.toFixed(1)), area = Math.abs(ringArea(outer)), osrc = colourAt(cx, cz);
      const base = TERRAIN_ON ? baseOf(outer) : 0;
      // castle and fortress walls on a slope are retaining walls: they reach up to the highest ground under them plus a parapet
      // (Sparrenburg: bastions without height tag stood 5 m high at the foot of the hill, far below the courtyard)
      if (TERRAIN_ON && it.btype === 3 && minH < 2) { let top = -Infinity; for (let i = 0; i < outer.length; i += 2) top = Math.max(top, hAt(outer[i], outer[i + 1])); if (top + 1.5 > base + H) { H = top + 1.5 - base; it.h = H; } }
      /* Runde 479 (Nutzer: "unsichtbare Gebäude"; Köln Heumarkt: the figure stood on an invisible 114 x 106 m plate 5 m over the square): a low,
         large map building in the middle of a square is not drawn where LoD2 covers the area (Runde 318: it is the station under the square) -
         it has no walls to bump into and no floor either */
      const sqHid = it.sq && l2tiles.some(t => Math.abs(cx / O.c + O.X0 - t.cx) <= 500 && Math.abs(-cz / O.c + O.Y0 - t.cy) <= 500);
      if (minH < 2 && !sqHid) { collide.push(outer.length / 2, H + base, base, ...outer); if (!it.underDeck && !floorUnderDeck(it)) ground.flat(poly, .045, it.sonder ? PEDESTRIAN : FLOOR); } /* Runde 449 (Köln Domplatte: beige patches beside the cathedral): a house replaced by a landmark model (Runde 206) gets paving instead of a floor - the model is not its footprint, the floor lay bare on the square (and without it, meadow) */ // floor: visible when the house is cut open
      /* Runde 445 (Nutzer, Köln Hbf/Hohenzollernbrücke: beige and grey patches all over the track field): the station substructure under its
         track viaduct (Runde 298, underDeck) laid its floor on the laser ground - which there is the top of the viaduct, a few cm under the
         track decks: floor and decks crossed. The same with the station hall over the tracks (hall, 15 m high, 200 m wide): its floor lay
         on the tracks' viaduct (not underDeck: less than 60 % of its points under a deck). A building that is the body of a deck, or a quarter or
         more of whose footprint lies under decks, has no floor of its own - the floor only shows where a house is cut open */
      map.blds.push(outer);
      if (wallTag) gridAdd(Object.assign({ p: outer, wall: wallTag, roof: null, src: 1, tile: tkey }, bbox(outer)));
      // which LoD2 tile owns this footprint?
      const X = cx / O.c + O.X0, Y = -cz / O.c + O.Y0;
      let owner = 'none';
      for (const t of l2tiles) if (Math.abs(X - t.cx) <= 500 && Math.abs(Y - t.cy) <= 500) { owner = t.id; break; }
      let G = buckets.get(owner); if (!G) buckets.set(owner, G = new Geo(true));
      const era = it.hall ? 6 : (eraFromYear(it.year) || eraAt(cx, cz, seed) || eraGuess(H, area));
      let wall = (osrc && osrc.wall) || wallTag || (it.btype === 7 ? stoneWall(seed, cx, cz) : it.btype === 3 ? castleWall(era, seed, cx, cz, area) : it.btype === 1 || it.btype === 2 ? sacredWall(era, seed, cx, cz) : it.btype === 6 ? civicWall(era, seed, cx, cz) : wallFor(era, seed, cx, cz));
      if (osrc && osrc.wall) { wall = wall.slice(); wall.brick = !!osrc.brick; }
      const roof = (osrc && osrc.roof) || roofGuess(cx, cz, seed, H, it.btype);
      const from = G.p.length;
      fallbackBuilding(G, poly, H, minH, wall, roof, seed, 'yes', era + (it.shop ? 16 : 0) + (hashStr('v' + seed) < 0.5 ? 32 : 0) + (wall.brick ? 128 : 0) + (it.btype || 0) * 512, it);
      if (it.pillars && owner === 'none') { (map.stuetzen || (map.stuetzen = [])).push({ x: Math.round(cx), z: Math.round(cz), n: it.pillars.pts.length, minH: +minH.toFixed(1), h: +H.toFixed(1), ar: Math.round(area) }); const Pp = it.pillars, pc = [Math.min(1, wall[0] * 1.06), Math.min(1, wall[1] * 1.06), Math.min(1, wall[2] * 1.06)]; // Runde 204: the pillars under a raised part
        for (const [x, z] of Pp.pts) { const b0 = TERRAIN_ON ? hAt(x, z) : 0, top = base + minH + .2; obox2(ground, x, 0, z, Pp.sz, top - b0, Pp.sz, Pp.c, Pp.s, pc, false);
          const hs = Pp.sz / 2, ux = Pp.c * hs, uz = Pp.s * hs, vx = -Pp.s * hs, vz = Pp.c * hs; collide.push(4, top, b0, x - ux - vx, z - uz - vz, x + ux - vx, z + uz - vz, x + ux + vx, z + uz + vz, x - ux + vx, z - uz + vz); } }
      G.lift(from, base);
      if (it.sonder) { const v0 = from / 3; G.p.length = from; G.n.length = from; G.c.length = from; if (G.f) { G.f.length = v0 * 2; G.w.length = v0 * 3; G.b.length = v0; } } // Runde 206: the landmark model stands here instead
      it.poly = null; it.cx = cx; it.cz = cz; it.G = G; it.r0 = from; it.r1 = G.p.length;
    }
    for (const s of sonderHere) { let G = buckets.get('none'); if (!G) buckets.set('none', G = new Geo(true)); const from = G.p.length; // Runde 206: the landmark models of this tile
      let base = 0; if (TERRAIN_ON) { base = Infinity; for (const [x, z] of s.rect.concat([[s.ax, s.az]])) base = Math.min(base, hAt(x, z)); }
      const n = SONDER.emit(s.e, s.ax, s.az, G); G.lift(from, base); for (const q of SONDER.solids(s.e, s.ax, s.az)) (map.scol || (map.scol = [])).push(q.ring.length / 2, base + q.y1, base + Math.min(0, q.y0) - 1, ...q.ring); /* Runde 501: the model collides (own list: kept as walls in LoD2 areas) */ { const fr = SONDER.frame(s.e, s.ax, s.az); (map.scut || (map.scut = [])).push(4, base + fr.m.top, base, ...fr.rect.flat()); } /* the whole outline, only for the see-through cut */ (map.sonder || (map.sonder = [])).push({ id: s.e.id, name: s.e.name, x: Math.round(s.ax), z: Math.round(s.az), tris: n }); }
  } }
  // airports (Google Hamburg: runways, taxiways and aprons were missing, only grass): OpenMapTiles layer 'aeroway'
  { const L = layers.aeroway; if (L) { const toL = mk(L.extent || ext0), ASP = hex('#55585d'), CON = hex('#b4b2aa'), WHT = hex('#f0f0ea'), YEL = hex('#e2b93a'), aprons = [];
    const stripe = (line, off, wid, y, col, dash, gap) => { for (let i = 0; i + 3 < line.length; i += 2) { const x0 = line[i], z0 = line[i + 1], ex = line[i + 2] - x0, ez = line[i + 3] - z0, L2 = Math.hypot(ex, ez); if (L2 < .5) continue;
        const dx = ex / L2, dz = ez / L2, nx = -dz, nz = dx;
        for (let u = 0; u < L2; u += dash + gap) { const u1 = Math.min(L2, u + dash), ax = x0 + dx * u + nx * off, az = z0 + dz * u + nz * off, bx = x0 + dx * u1 + nx * off, bz = z0 + dz * u1 + nz * off;
          ground.quad([ax - nx * wid / 2, y, az - nz * wid / 2], [bx - nx * wid / 2, y, bz - nz * wid / 2], [bx + nx * wid / 2, y, bz + nz * wid / 2], [ax + nx * wid / 2, y, az + nz * wid / 2], col, 0, 1, 0); } } };
    /* Runde 278 (Nutzer: airliners on small airfields, e.g. Norderney): the longest runway decides the size of the airfield - from 1800 m
       (or a runway cut by the tile edge that is already 900 m long) an airport with 45 m runways, 22 m taxiways and airliners; below that
       a small airfield with 30 m runways, 10 m taxiways and small planes */
    let rwMax = 0, rwCut = false; { const c0 = mk(ext0)(0, 0), c1 = mk(ext0)(ext0, ext0), edge = (x, z) => Math.min(Math.abs(x - c0[0]), Math.abs(x - c1[0]), Math.abs(z - c0[1]), Math.abs(z - c1[1])) < 40;
      for (const rng of L.feats) { const f = readFeature(L, rng); if (f.props.class !== 'runway') continue;
        for (const line of geomLines(f, toL)) { let len = 0, x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
          for (let i = 0; i < line.length; i += 2) { if (i) len += Math.hypot(line[i] - line[i - 2], line[i + 1] - line[i - 1]); x0 = Math.min(x0, line[i]); x1 = Math.max(x1, line[i]); z0 = Math.min(z0, line[i + 1]); z1 = Math.max(z1, line[i + 1]);
            if (edge(line[i], line[i + 1])) rwCut = true; }
          rwMax = Math.max(rwMax, f.type === 3 ? Math.hypot(x1 - x0, z1 - z0) : len); } } }
    const bigAP = rwMax >= 1800 || (rwCut && rwMax >= 900), RWW = bigAP ? 45 : 30, TWW = bigAP ? 22 : 10;
    for (const rng of L.feats) { const f = readFeature(L, rng), cls = f.props.class;
      if (f.type === 3) { const col = cls === 'apron' || cls === 'helipad' ? CON : cls === 'runway' || cls === 'taxiway' ? ASP : null; if (!col) continue;
        for (const poly of polygons(geomLines(f, toL))) { ground.flat(poly, cls === 'apron' ? .026 : .027, col); if (cls === 'apron') aprons.push(poly[0]); } }
      else if (f.type === 2 && (cls === 'runway' || cls === 'taxiway')) for (const line of geomLines(f, toL)) {
        if (cls === 'runway') { ribbon(ground, line, RWW, .028, ASP); stripe(line, 0, .9, .031, WHT, 30, 20); stripe(line, RWW / 2 - 1.5, .9, .031, WHT, 1e9, 0); stripe(line, 1.5 - RWW / 2, .9, .031, WHT, 1e9, 0);
          for (const end of [0, 1]) { const i = end ? line.length - 4 : 0, dx0 = line[i + 2] - line[i], dz0 = line[i + 3] - line[i + 1], l0 = Math.hypot(dx0, dz0) || 1, dx = dx0 / l0, dz = dz0 / l0, sg = end ? -1 : 1;
            const px = end ? line[line.length - 2] : line[0], pz = end ? line[line.length - 1] : line[1];
            { const c0 = mk(ext0)(0, 0), c1 = mk(ext0)(ext0, ext0); if (Math.min(Math.abs(px - c0[0]), Math.abs(px - c1[0]), Math.abs(pz - c0[1]), Math.abs(pz - c1[1])) < 40) continue; } // a tile cut, not the runway end
            for (let k = -7; k <= 7; k++) { if (Math.abs(k) < 1 || Math.abs(k) * 2.6 > RWW / 2 - 3) continue; const o = k * 2.6, ax = px + dx * 6 * sg - dz * o, az = pz + dz * 6 * sg + dx * o; // threshold "piano keys"
              obox(ground, ax + dx * 15 * sg, .031, az + dz * 15 * sg, 30, .002, 1.6, dx, dz, WHT); } } }
        else { ribbon(ground, line, TWW, .0275, ASP); stripe(line, 0, .45, .0315, YEL, 1e9, 0); } }
    }
    // parked airliners on the aprons (not on taxiway lines), a few per tile
    let np = 0;
    for (const q of aprons) { let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity; for (let i = 0; i < q.length; i += 2) { x0 = Math.min(x0, q[i]); x1 = Math.max(x1, q[i]); z0 = Math.min(z0, q[i + 1]); z1 = Math.max(z1, q[i + 1]); }
      const G = bigAP ? 70 : 20, M0 = bigAP ? 30 : 10, R0 = bigAP ? 25 : 7; /* Runde 278: airliners (type 11) or small planes (type 12) */
      for (let x = x0 + M0; x < x1 - M0 * .66; x += G) for (let z = z0 + M0; z < z1 - M0 * .66; z += G) { if (np > 14 || !inPoly(x, z, q) || fpAt(x, z) || fpAt(x + R0, z) || fpAt(x - R0, z) || fpAt(x, z + R0) || fpAt(x, z - R0) || rnd() < .4) continue;
        cars.push(x, z, Math.floor(rnd() * 8) * Math.PI / 4, bigAP ? 11 : 12, bigAP || rnd() < .6 ? 3 : Math.floor(rnd() * 6), rnd()); np++; } } } }
  const stops = []; /* Runde 529: x, z, away from the road x, z, type, shelter per 6 */
  const roofs = []; /* Runde 528: platform roofs as volumes for the app (centre x, z, direction x, z, half length, half width, roof number per 7) - the whole roof goes when the figure stands under it */
  // street furniture from own OSM tiles
  for (const p of osm.pts) {
    if (p.t >= 9) continue; /* Runde 245: water towers, windmills, stations are drawn elsewhere */
    if ((WELT === 'west' || WELT === 'mittel') && p.t !== 1) continue; // Runde 93: no traffic lights, crossings, bus stops, lamps
    let { x, z } = p, sd = null; /* Runde 529: for stops - along the road (dx, dz) and away from it (nx, nz) */
    if (p.t >= 4 || p.t === 1) { // bus stops, lamps, benches, fountains - and trees (phone test Rheinstrasse: street trees stood in the lane;
      // our carriageway comes from generalised lines and standard widths, real kerb trees land on it) - moved to the kerb on their own side
      const r = roadAt(x, z);
      if (r) { const [rx, rz, dx, dz, w] = r, nx = -dz, nz = dx, side = (x - rx) * nx + (z - rz) * nz;
        if (Math.abs(side) < w / 2 + (p.t === 1 ? 0.8 : 0.4)) { const sg = side < 0 ? -1 : 1, off = w / 2 + (p.t === 4 ? 1.6 : p.t === 1 ? 1.3 : 0.9); x = rx + nx * off * sg; z = rz + nz * off * sg;
          const f = kerbFree(x, z, nx * sg, nz * sg); if (!f) continue; x = f[0]; z = f[1]; }
        if (p.t === 4 || p.t === 5) { const sg2 = (x - rx) * nx + (z - rz) * nz < 0 ? -1 : 1; sd = [dx, dz, nx * sg2, nz * sg2]; } }
    }
    /* Runde 314 (Nutzer, Heidelberg Alte Bruecke: "ein unsichtbarer Weg mit Laternen unter der Bruecke" - the lamps of the bridge stood on
       the river bed, 10 m below its deck): street furniture on a spanning deck stands on the deck (height above the ground there) */
    let dY = 0; if (p.t !== 1 && spanSegs.length) { let best = null; for (const i of gCell(SPG, x, z)) { /* Runde 461: the deck grid (was every deck segment for every point) */ const ex = spanSegs[i + 2] - spanSegs[i], ez = spanSegs[i + 3] - spanSegs[i + 1], L2 = ex * ex + ez * ez || 1, q = Math.max(0, Math.min(1, ((x - spanSegs[i]) * ex + (z - spanSegs[i + 1]) * ez) / L2));
        if (Math.hypot(x - spanSegs[i] - ex * q, z - spanSegs[i + 1] - ez * q) < Math.abs(spanSegs[i + 4]) + .5) { const h = spanSegs[i + 5] + (spanSegs[i + 6] - spanSegs[i + 5]) * q; if (best === null || h > best) best = h; } }
      if (best !== null && best - hAt(x, z) > .8) dY = best - hAt(x, z); }
    if (dY) { if (p.t === 6) { ground.box(x, dY, z, .16, 4.2, .16, POLE); glow.box(x, dY + 4.1, z, .55, .32, .55, LAMP); } else if (p.t === 7) { ground.box(x, dY + .38, z, 1.6, .1, .5, hex('#7a5a3a')); ground.box(x, dY, z, 1.4, .38, .3, hex('#3a3c40')); } continue; } /* other things (stops, lights, fountains) are not built on a deck */
    if (p.t === 1) { if (!fpAt(x, z)) tree(ground, x, z, p.v ? Math.min(2.4, Math.max(1, p.v / 7)) : 1.5 + rnd() * .7, rnd); }
    else if (p.t === 2) { // traffic light: pole, dark head, red/yellow/green
      // OSM puts signals as a node on the centre line of the road (phone test: pole in the middle of the street);
      // the poles go to the kerb on both sides, a little before the stop line
      const r = roadAt(x, z), spots = [];
      if (r) { const [rx, rz, dx, dz, w] = r, nx = -dz, nz = dx, off = w / 2 + 0.7;
        for (const sg of [1, -1]) { const f = kerbFree(rx + nx * off * sg - dx * 1.5 * sg, rz + nz * off * sg - dz * 1.5 * sg, nx * sg, nz * sg); if (f) spots.push(f); } }
      else if (!onRoad(x, z)) spots.push([x, z]);
      for (const [sx, sz] of spots) {
        if (fpAt(sx, sz)) continue;
        ground.box(sx, 0, sz, .14, 3.4, .14, POLE); ground.box(sx, 2.4, sz, .34, 1.0, .3, hex('#2a2c30'));
        glow.box(sx, 3.15, sz, .2, .2, .34, [1, .25, .2]); glow.box(sx, 2.85, sz, .2, .2, .34, [1, .8, .2]); glow.box(sx, 2.55, sz, .2, .2, .34, [.3, 1, .4]);
      }
    } else if (p.t === 3) { // pedestrian crossing across the nearest road
      const r = roadAt(x, z); if (!r) continue;
      const [rx, rz, dx, dz, w, y] = r, nx = -dz, nz = dx, hw = w / 2;
      if (p.v === 1) for (let k = -2; k <= 2; k++) { const cx = rx + dx * k * 1.0, cz = rz + dz * k * 1.0, sx = dx * .25, sz = dz * .25;
        ground.quad([cx - sx - nx * hw, .115, cz - sz - nz * hw], [cx + sx - nx * hw, .115, cz + sz - nz * hw], [cx + sx + nx * hw, .115, cz + sz + nz * hw], [cx - sx + nx * hw, .115, cz - sz + nz * hw], MARK, 0, 1, 0); }
      else for (const k of [-1.6, 1.6]) { const cx = rx + dx * k, cz = rz + dz * k, sx = dx * .1, sz = dz * .1;
        for (let t = -hw; t < hw; t += 1) ground.quad([cx - sx + nx * t, .115, cz - sz + nz * t], [cx + sx + nx * t, .115, cz + sz + nz * t], [cx + sx + nx * (t + .5), .115, cz + sz + nz * (t + .5)], [cx - sx + nx * (t + .5), .115, cz - sz + nz * (t + .5)], MARK, 0, 1, 0); }
    } else if (p.t === 4 || p.t === 5) { stopModel(p, x, z, sd); } else if (p.t === 6) { ground.box(x, 0, z, .16, 4.2, .16, POLE); glow.box(x, 4.1, z, .55, .32, .55, LAMP); }
    else if (p.t === 7) { if (!fpAt(x, z)) { ground.box(x, .38, z, 1.6, .1, .5, hex('#7a5a3a')); ground.box(x, 0, z, 1.4, .38, .3, hex('#3a3c40')); } }
    else if (p.t === 8) { ground.box(x, 0, z, 2.4, .5, 2.4, hex('#a9a59a')); ground.box(x, .5, z, 2.0, .02, 2.0, WATER); ground.box(x, .5, z, .3, 1.2, .3, hex('#a9a59a')); }
  }
  // Street View (Dresden Neustadt, Gründerzeit): in closed street fronts the pavement runs up to the facade, no grass strip;
  bauP(0.45, 'Parke Autos am Straßenrand');
  // residential streets are lined with parked cars. Both derived from the geometry only (works everywhere).
  const paved = new Set(), nearRoad = (x, z) => { const r = roadAt(x, z); return !!r && Math.hypot(r[0] - x, r[1] - z) < r[4] / 2 + 2.8; };
  /* Runde 361 (Nutzer, Ornbau Altstadt 5 against Google Earth: around the library and the town hall everything is paved up to the walls,
     the game had lawn between the street and the houses): a street without sidewalks (living street, minor, service, pedestrian) gets its
     front strip paved where houses stand along it - within 6 m of the edge (12 m between two rows of houses), on at least 3 of 5 samples (2.5 m apart) on that side.
     Gardens further back and single houses keep their lawn */
  { const PV = hex('#b4aea4'); for (let li = 0; li < PAVEL.length; li += 2) { const line = PAVEL[li], w = PAVEL[li + 1], S = [];
      sampleLineDir(line, 2.5, (x, z, dx, dz) => { const h = [0, 0]; for (let k = 0; k < 2; k++) { const sd = k ? 1 : -1, nx = -dz * sd, nz = dx * sd, d = firstBld(x, z, nx, nz, w / 2 + .25, w / 2 + 12, .5); if (d < Infinity) h[k] = d; } if (!(h[0] && h[1])) for (let k = 0; k < 2; k++) if (h[k] > w / 2 + 6) h[k] = 0; S.push([x, z, dx, dz, h]); }); /* within 12 m where houses stand on both sides (the street space between two rows), else within 6 m */
      for (let i = 0; i < S.length; i++) { const [x, z, dx, dz, h] = S[i]; for (let k = 0; k < 2; k++) { if (!h[k]) continue; let c = 0; for (let j = Math.max(0, i - 2); j <= Math.min(S.length - 1, i + 2); j++) if (S[j][4][k]) c++; if (c < 3) continue;
          const sd = k ? 1 : -1, nx = -dz * sd, nz = dx * sd, e0 = w / 2 - .1, h2 = h[k] + .3, a0 = x - dx * 1.3, b0 = z - dz * 1.3, a1 = x + dx * 1.3, b1 = z + dz * 1.3;
          for (let d = e0; d <= h2; d += 1.5) paved.add(rc(x + nx * d, z + nz * d));
          ground.quad([a0 + nx * e0, .03, b0 + nz * e0], [a1 + nx * e0, .03, b1 + nz * e0], [a1 + nx * h2, .03, b1 + nz * h2], [a0 + nx * h2, .03, b0 + nz * h2], PV, 0, 1, 0); } } } }
  /* Runde 137 (Google 3D/Street View, 40 squares: Domplatte Köln, Heumarkt, Münsterplatz Freiburg, Magdeburger Domplatz, ...):
     unmapped open ground fell back to the meadow, so paved squares became lawns. Rule: in a dense centre (buildings cover a third of the 50 m around, a fifth
     outside residential land), open ground that is reachable from a street or square within 70 m without crossing a building, and
     is not mapped as green, water or anything else, is paving. Enclosed courtyards (no street access) and suburbs stay green. */
  if (WELT === 'heute') {
    const C = 4, c0 = mk(ext0)(0, 0), c1 = mk(ext0)(ext0, ext0), X0 = Math.min(c0[0], c1[0]), Z0 = Math.min(c0[1], c1[1]), NX = Math.ceil(Math.abs(c1[0] - c0[0]) / C), NZ = Math.ceil(Math.abs(c1[1] - c0[1]) / C);
    const B = new Uint8Array(NX * NZ); for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) if (fpAt(X0 + (i + .5) * C, Z0 + (j + .5) * C)) B[j * NX + i] = 1;
    const S = new Uint32Array((NX + 1) * (NZ + 1)); for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) S[(j + 1) * (NX + 1) + i + 1] = B[j * NX + i] + S[j * (NX + 1) + i + 1] + S[(j + 1) * (NX + 1) + i] - S[j * (NX + 1) + i];
    const R = 12, dense = (i, j) => { const a = Math.max(0, i - R), b = Math.min(NX, i + R + 1), c = Math.max(0, j - R), d = Math.min(NZ, j + R + 1); const v = (S[d * (NX + 1) + b] - S[c * (NX + 1) + b] - S[d * (NX + 1) + a] + S[c * (NX + 1) + a]) / ((b - a) * (d - c)); return v >= .33 || (v >= .2 && !resAt(i, j)); };
    // residential land (front gardens, courtyards) needs a denser setting than centres, which are mapped as retail/commercial or not at all
    const RS = new Int8Array(NX * NZ).fill(-1), resAt = (i, j) => { const k = j * NX + i; if (RS[k] < 0) RS[k] = inResEarly(X0 + (i + .5) * C, Z0 + (j + .5) * C) ? 1 : 0; return RS[k] === 1; };
    const other = [...greenPolys.map(p => p[0]), ...waterPolys.map(p => p[0]), ...dryPolys.map(p => p[0])].map(r => Object.assign({ r }, bbox(r)));
    const mapped = (x, z) => { for (const o of other) if (x >= o.minx && x <= o.maxx && z >= o.minz && z <= o.maxz && inPoly(x, z, o.r)) return true; return false; };
    // a stand of trees (three or more within 10 m, from the tree map) is green ground, not a square: tree rows on squares are sparser
    const TC = new Uint8Array(NX * NZ); if (osm.trees) for (let t = 0; t < osm.trees.length; t += 2) { const ti = Math.floor((osm.trees[t] - X0) / C), tj = Math.floor((osm.trees[t + 1] - Z0) / C);
      for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) { const i = ti + a, j = tj + b; if (i >= 0 && j >= 0 && i < NX && j < NZ && TC[j * NX + i] < 255) TC[j * NX + i]++; } }
    const D = new Int16Array(NX * NZ).fill(-1), Q = [];
    for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) { const k = j * NX + i; if (B[k]) continue; const x = X0 + (i + .5) * C, z = Z0 + (j + .5) * C; if (roadGrid.has(rg(x, z)) && dense(i, j)) { D[k] = 0; Q.push(k); } }
    for (let q = 0; q < Q.length; q++) { const k = Q[q], i = k % NX, j = (k - i) / NX; if (D[k] >= 18) continue;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const a = i + di, b = j + dj; if (a < 0 || b < 0 || a >= NX || b >= NZ) continue; const n = b * NX + a; if (B[n] || D[n] >= 0 || TC[n] >= 3 || !dense(a, b)) continue; D[n] = D[k] + 1; Q.push(n); } }
    const PAVE = hex('#b4aea4'); let runs = 0;
    for (let j = 0; j < NZ && runs < 60000; j++) { let s0 = -1;
      for (let i = 0; i <= NX; i++) { let on = false; if (i < NX) { const k = j * NX + i; if (D[k] > 0) { const x = X0 + (i + .5) * C, z = Z0 + (j + .5) * C; on = !mapped(x, z); if (on) paved.add(rc(x, z)); } }
        if (on && s0 >= 0 && i - s0 >= 2) { const ax = X0 + s0 * C, bx = X0 + i * C, az = Z0 + j * C, bz = az + C; ground.quad([ax, .022, az], [bx, .022, az], [bx, .022, bz], [ax, .022, bz], PAVE, 0, 1, 0); runs++; s0 = i; } // short pieces: the ground is draped onto the terrain at its corners
        if (on && s0 < 0) s0 = i; else if (!on && s0 >= 0) { const ax = X0 + s0 * C, bx = X0 + i * C, az = Z0 + j * C, bz = az + C; ground.quad([ax, .022, az], [bx, .022, az], [bx, .022, bz], [ax, .022, bz], PAVE, 0, 1, 0); runs++; s0 = -1; } } }
  }
  // cumulative shares of car colours (cars.js CAR_COLOURS): black, silver, grey, white, dark blue, blue, red, green, beige, brown, yellow, orange
  const CARCOL = [.2, .38, .55, .72, .8, .86, .93, .96, .975, .99, .995, 1.01];
  {
    let ncars = 0; const carGrid = new Map(), TB = (() => { const c0 = mk(ext0)(0, 0), c1 = mk(ext0)(ext0, ext0); return [Math.min(c0[0], c1[0]), Math.max(c0[0], c1[0]), Math.min(c0[1], c1[1]), Math.max(c0[1], c1[1])]; })();
    for (let li = 0; li < walkLines.length; li += 3) {
      const line = walkLines[li], w = walkLines[li + 1], cls = walkLines[li + 2];
      let lineLen = 0; for (let i = 0; i + 3 < line.length; i += 2) lineLen += Math.hypot(line[i + 2] - line[i], line[i + 3] - line[i + 1]);
      let along = 0; const lastSlot = [-99, -99, -99];
      sampleLineDir(line, 2.5, (x, z, dx, dz) => {
        along += 2.5;
        for (const sd of [-1, 1]) {
          const nx = -dz * sd, nz = dx * sd, e0 = w / 2 + 2.2;
          let hit = firstBld(x, z, nx, nz, e0 + 0.5, Math.max(w / 2 + 9, 13.5) /* the facades stay where they are when the carriageway gets narrower (Runde 44) */, .75); if (hit === Infinity) hit = 0; /* Runde 361: LoD2 houses too (Ornbau Altstadt: lawn up to the town hall) */
          if (hit) { // pave the gap between sidewalk and building
            for (let d = e0; d <= hit + 1; d += 1.5) paved.add(rc(x + nx * d, z + nz * d));
            const a0 = x - dx * 1.4, b0 = z - dz * 1.4, a1 = x + dx * 1.4, b1 = z + dz * 1.4, h2 = hit + 0.3;
            ground.quad([a0 + nx * e0, .032, b0 + nz * e0], [a1 + nx * e0, .032, b1 + nz * e0], [a1 + nx * h2, .032, b1 + nz * h2], [a0 + nx * h2, .032, b0 + nz * h2], SIDEWALK, 0, 1, 0);
          }
          // parked cars: built-up streets (a house within reach), not near junctions, both sides of minor streets, one side of bigger ones
          if (ncars > 3000 || (cls !== 'minor' && sd < 0) || cls === 'primary' || along < 12 || along > lineLen - 12) continue;
          if (w < 5.5 || (w < 7.5 && sd < 0)) continue; // Runde 55: room for parked cars and a lane (OSM widths make many streets narrower: cars stood in the lane, the autopilot never got past)
          let house = hit; if (!house) for (let d = w / 2 + 9; d <= w / 2 + 24 && !house; d += 3) if (fpAt(x + nx * d, z + nz * d)) house = d;
          if (!house) continue; // only where houses line the street (Google 3D Hinterzarten: no parking along meadows)
          if (along < lastSlot[sd + 1]) continue; const slot = Math.round(along); // next free spot (Runde 54, phone test: cars bumper to bumper): set after the car is placed
          const hsh = hashStr(slot + ':' + li + ':' + sd + ':' + tx); if (hsh < (cls === 'minor' ? 0.35 : cls === 'tertiary' ? 0.6 : 0.8)) continue; // gaps; through roads are parked much less
          if (fpAt(x + nx * (w / 2 - 1), z + nz * (w / 2 - 1))) continue;
          { /* Runde 62 (phone: a van across the road): not on the carriageway of a street running another way (a line that runs on
               through a junction put cars into the crossing street) */ const px = x + nx * (w / 2 - 1.05), pz = z + nz * (w / 2 - 1.05), ix = Math.floor(px / 8), iz = Math.floor(pz / 8); let cross = false;
            for (let a = -1; a <= 1 && !cross; a++) for (let b = -1; b <= 1 && !cross; b++) for (const q of (rdir.get((ix + a) * 100003 + iz + b) || [])) {
              if (Math.abs(q[2] * dx + q[3] * dz) > .7) continue; const ex = px - q[0], ez = pz - q[1];
              if (Math.abs(ex * q[2] + ez * q[3]) < 1.3 && Math.abs(-ex * q[3] + ez * q[2]) < q[4] / 2 + 2.2) { cross = true; break; } }
            if (cross) continue; }
          // baked car sprites (cars.js): type and colour by rough German frequencies; cars face the driving direction of their side
          const off = w / 2 - 1.05, cx = x + nx * off, cz = z + nz * off, h1 = hashStr('t' + hsh), h2 = hashStr('k' + hsh);
          const type = h1 < .1 ? 0 : h1 < .36 ? 1 : h1 < .48 ? 2 : h1 < .66 ? 3 : h1 < .82 ? 4 : h1 < .93 ? 5 : h1 < .96 ? 6 : 7;
          let colour = CARCOL.findIndex(c => (h2 < c)); if (colour < 0) colour = 0;
          if (type === 6) colour = 12; else if ((type === 5 || type === 7) && h2 < .55) colour = 3; // taxis ivory, vans mostly white
          const head = Math.atan2(dx, dz) + (sd > 0 ? 0 : Math.PI) + (hashStr('r' + hsh) < .12 ? Math.PI : 0);
          if (type === 7 && Math.abs(off) < 2.2) continue; // delivery trucks only where there is room
          { const fx2 = Math.sin(head), fz2 = Math.cos(head), k0 = Math.floor(cx / 8), k1 = Math.floor(cz / 8); let clash = false;
            if (cx < TB[0] || cx >= TB[1] || cz < TB[2] || cz >= TB[3]) continue; // only inside this tile: the neighbour places the rest (doubles at tile edges)
            for (let a = -1; a <= 1 && !clash; a++) for (let b = -1; b <= 1 && !clash; b++) for (const q of (carGrid.get((k0 + a) * 100003 + k1 + b) || [])) { const ex = cx - q[0], ez = cz - q[1];
              if (Math.abs(ex * fz2 - ez * fx2) < 1.6 && Math.abs(ex * fx2 + ez * fz2) < 6) { clash = true; break; } }
            if (clash) continue; const kk = k0 * 100003 + k1; let l = carGrid.get(kk); if (!l) carGrid.set(kk, l = []); l.push([cx, cz]); } // same row, closer than 6 m (two map lines of one street)
          cars.push(cx, cz, head, type, colour, hsh); ncars++; lastSlot[sd + 1] = along + (type === 5 || type === 7 ? 8 : 6.5); // 6.5 m from car to car (4.2-4.5 m long), 8 m after vans and trucks
        }
      });
    }
  }
  if (osm.trees) for (let i = 0; i < osm.trees.length; i += 2) treeCand.push(osm.trees[i], osm.trees[i + 1], 1.25 + rnd() * 0.6); // trees where the tree map says so
  // low greenery (Street View checks: front gardens, hedges and shrubs were missing everywhere): only in residential areas
  const inRes = (x, z) => resPolys.some(q => inPoly(x, z, q));
  const SHRUB = ['#3f5f34', '#4a6a3a', '#56743c', '#3a5530'].map(hex);
  let nb = 0;
  for (let i = 0; i < hedgeCand.length && nb < 2500; i += 2) {
    const x = hedgeCand[i], z = hedgeCand[i + 1];
    if (hashStr(Math.floor(x / 14) + ',' + Math.floor(z / 14)) < 0.45) continue; // hedges come in pieces, with gaps for gates and drives
    if (paved.has(rc(x, z)) || nearRoad(x, z) || fpAt(x, z) || fpAt(x + 1.5, z) || fpAt(x - 1.5, z) || fpAt(x, z + 1.5) || fpAt(x, z - 1.5) || !inRes(x, z)) continue; // never on carriageway or sidewalk
    shrub(ground, x, z, 1.0 + rnd() * .35, 1.3 + rnd() * .5, SHRUB[Math.floor(rnd() * SHRUB.length)]); nb++;
  }
  for (const it of fpItems) { // a few bushes around detached and small multi-family houses
    if (nb > 4000 || it.hall || it.util) continue;
    const ar = Math.abs(ringArea(it.p)); if (ar > 900) continue;
    for (let k = 0; k < 3; k++) {
      const side = Math.floor(rnd() * 4), d = 1.8 + rnd() * 3;
      const x = side === 0 ? it.minx - d : side === 1 ? it.maxx + d : it.minx + rnd() * (it.maxx - it.minx);
      const z = side === 2 ? it.minz - d : side === 3 ? it.maxz + d : it.minz + rnd() * (it.maxz - it.minz);
      if (roadCells.has(rc(x, z)) || paved.has(rc(x, z)) || nearRoad(x, z) || fpAt(x, z) || !inRes(x, z)) continue;
      shrub(ground, x, z, 0.9 + rnd() * .6, 1.2 + rnd() * .9, SHRUB[Math.floor(rnd() * SHRUB.length)]); nb++;
    }
    // Google 3D (villages, suburbs): detached houses nearly always have a tree or two in the garden; the 10 m tree map misses most of them
    if (ar < 300 && rnd() < 0.65) {
      const a = rnd() * Math.PI * 2, d = Math.max(it.maxx - it.minx, it.maxz - it.minz) / 2 + 4 + rnd() * 5;
      const x = (it.minx + it.maxx) / 2 + Math.cos(a) * d, z = (it.minz + it.maxz) / 2 + Math.sin(a) * d;
      if (!nearRoad(x, z) && !paved.has(rc(x, z)) && inRes(x, z)) treeCand.push(x, z, 0.95 + rnd() * 0.5);
    }
  }
  // small things that make streets look lived-in (pixel-art references, Street View): bins and bikes in front of houses,
  // planters, cafe tables and more people in front of shops. Only rules on the geometry, so it works everywhere.
  { let np = 0, nppl = 0;
    const pushP = (x, z, w, h, t) => { ground.spr.push(x, z, w, h, t, sprY(x, z, hashStr('p' + x.toFixed(1) + ',' + z.toFixed(1)))); np++; };
    for (const it of fpItems) {
      if (np > 2500 || it.hall || it.util) continue;
      const ar = Math.abs(ringArea(it.p)); if (ar < 50 || ar > 1500) continue;
      const cx = (it.minx + it.maxx) / 2, cz = (it.minz + it.maxz) / 2, r = roadAt(cx, cz); if (!r) continue;
      let dx = r[0] - cx, dz = r[1] - cz; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
      let x = cx, z = cz, k = 0; while (fpAt(x, z) && k++ < 80) { x += dx * 0.5; z += dz * 0.5; }
      x += dx * 0.9; z += dz * 0.9; // just in front of the facade that faces the street
      if (Math.hypot(r[0] - x, r[1] - z) < r[4] / 2 + 0.8 || fpAt(x, z)) continue;
      const h = hashStr('pp' + cx.toFixed(1) + ',' + cz.toFixed(1)), sx = -dz, sz = dx; // sx, sz: along the facade
      if (it.shop) {
        if (h < .35) pushP(x + sx * 2, z + sz * 2, 2.6, 2.6, 25);
        if (h > .6) pushP(x - sx * 1.5, z - sz * 1.5, 1.1, 1.1, 24);
        if (h > .3 && h < .5) pushP(x + sx * 3.5, z + sz * 3.5, 1.8, 1.8, 17);
      } else if (inRes(x, z)) {
        if (h < .45) pushP(x + sx * (h * 6 - 1.5), z + sz * (h * 6 - 1.5), 2.0, 2.0, 16);
        else if (h < .6) pushP(x + sx * 1.5, z + sz * 1.5, 1.8, 1.8, 17);
        else if (h > .9) pushP(x - sx * 1.2, z - sz * 1.2, 1.0, 1.0, 24);
      }
    }
    for (let li = 0; li < walkLines.length && nppl < 500; li += 3) { // people on the pavement, more where there are shops
      const line = walkLines[li], w = walkLines[li + 1];
      sampleLineDir(line, 9, (x, z, dx, dz) => {
        for (const sd of [-1, 1]) {
          const ox = -dz * sd, oz = dx * sd, off = w / 2 + 1.1 + rnd() * 0.9, px = x + ox * off, pz = z + oz * off;
          let shop = false; for (let d = 2; d < 12 && !shop; d += 2.5) { const f = fpAt(px + ox * d, pz + oz * d); if (f) { shop = !!f.shop; break; } }
          if (rnd() > (shop ? 0.4 : 0.05) || fpAt(px, pz)) continue;
          pushP(px, pz, 1.9, 1.9, rnd() < .5 ? 18 : 20); nppl++;
        }
      });
    }
  }
  // building parts from OSM (Simple 3D Buildings): landmarks get their real towers, spires and domes
  const partsGeo = new Geo(true);
  { const c0 = mk(ext0)(0, 0), c1 = mk(ext0)(ext0, ext0), bx0 = Math.min(c0[0], c1[0]), bx1 = Math.max(c0[0], c1[0]), bz0 = Math.min(c0[1], c1[1]), bz1 = Math.max(c0[1], c1[1]);
    if (WELT === 'heute' && osm.parts && !osm.parts.nested) { osm.parts.nested = true; nestedParts(osm.parts.slice(), true); } // Runde 118: a part inside another part
    const sRects = WELT === 'heute' && self.SONDER ? SONDER.list.map(e => { const m = merc(e.lat, e.lon); return SONDER.frame(e, lx(m.X), lz(m.Y)).rect; }).filter(r => r.some(([x, z]) => x > bx0 - 400 && x < bx1 + 400 && z > bz0 - 400 && z < bz1 + 400)) : [];
    for (const pt of (WELT === 'heute' ? osm.parts : null) || []) { // other worlds: no OSM building parts (towers, church spires)
      if (pt.hid) continue;
      if (pt.x < bx0 || pt.x >= bx1 || pt.z < bz0 || pt.z >= bz1 || pt.h - pt.mh < 0.3) continue;
      if (sRects.length && sRects.some(r => SONDER.inRect(pt.x, pt.z, r))) continue; // Runde 206: a landmark model stands here
      if (LHS && LHS.some(L => { const d = Math.hypot(lx(L.X) - pt.x, lz(L.Y) - pt.z); return d < 7 || (d < 15 && pt.h > 20); })) continue;
      if (MILLS.size && [...MILLS.values()].some(m => Math.hypot(lx(m.X) - pt.x, lz(m.Y) - pt.z) < 7)) continue; /* Runde 246: parts of water towers and mills - the model stands here */ /* Runde 244: lighthouse parts (Westerhever, Norderney) - the tower model stands here */
      if (pt.mh >= 2 && !pt.fChk) { pt.fChk = 1; if (pt.p) floatFix(pt, [osm.parts, fpItems], map.roads); } // Runde 136: a raised part with nothing under it
      // building type: from the footprint, else from the nearest OSM building with a type (outlines of buildings in parts are
      // hidden in the map tiles, so the parts often have no footprint of their own)
      let fp = fpAt(pt.x, pt.z);
      if (!fp || !fp.btype) { let best = null, bd = 45; for (const r of osm.blds) if (r.btype) { const d = Math.hypot(r.x - pt.x, r.z - pt.z); if (d < bd) { bd = d; best = r; } } if (best) fp = { btype: best.mat === 6 ? 5 : best.btype, year: best.year }; }
      /* Runde 484: a part that lies wholly inside a LoD2 house and below its roof is a second model of the same house, hidden in it - not built */
      if (L2HS.size && pt.ring) { const top = (pt.lift !== undefined ? pt.lift : TERRAIN_ON ? hAt(pt.x, pt.z) : 0) + pt.h, R = pt.ring; let n = 0, inn = 0;
        const under = (x, z) => { for (const it of (L2HS.get(Math.floor(x / 8) * 100003 + Math.floor(z / 8)) || [])) if (it.top >= top - .3 && x >= it.a && x <= it.b && z >= it.c && z <= it.d && inPoly(x, z, it.p)) return true; return false; };
        for (let i = 0; i < R.length; i += 2) { const x = R[i] * .9 + pt.x * .1, z = R[i + 1] * .9 + pt.z * .1; n++; if (under(x, z)) inn++; } n++; if (under(pt.x, pt.z)) inn++;
        if (inn >= .9 * n) { PHID.n++; pt.l2hid = 1; continue; } }
      const from = partsGeo.p.length;
      partBuilding(partsGeo, pt, fp);
      if (TERRAIN_ON) partsGeo.lift(from, pt.lift !== undefined ? pt.lift : hAt(pt.x, pt.z));
    } }
  // sights (attractions, churches, monuments, castles, museums, town halls) with their names, for the info card in the game
  const sights = [];
  { const L = layers.poi; if (L) { const toP = mk(L.extent || ext0);
    for (const rng of L.feats) { const f = readFeature(L, rng); if (f.type !== 1) continue;
      const cls = (f.props.class || '') + ' ' + (f.props.subclass || ''), nm = f.props['name:de'] || f.props.name_de || f.props.name; if (!nm) continue;
      if (!/attraction|place_of_worship|monument|memorial|castle|museum|town_hall|theatre|viewpoint|ruins|fort|zoo|artwork|church|cathedral/.test(cls)) continue;
      for (const pt of pointsOf(f, toP)) if (!sights.some(q => q.name === nm && Math.hypot(q.x - pt[0], q.z - pt[1]) < 80)) sights.push({ name: nm, cls: (f.props.subclass || f.props.class || ''), x: pt[0], z: pt[1], rank: +f.props.rank || 99 });
    } } }
  /* Runde 245: windmills */
  if (WELT === 'heute') for (const m of (typeof millsHere !== 'undefined' ? millsHere : [])) { const fp = m.fp, ar = fp ? Math.abs(ringArea(fp.p)) : 0;
    let x = m.x, z = m.z; if (fp) { let sx = 0, sz = 0; for (let i = 0; i < fp.p.length; i += 2) { sx += fp.p[i]; sz += fp.p[i + 1]; } x = sx / (fp.p.length / 2); z = sz / (fp.p.length / 2); }
    const r = fp ? Math.max(2.5, Math.min(6.5, Math.sqrt(ar / Math.PI))) : 3.6, H = fp && fp.h > 6 && fp.h < 30 ? fp.h : 7 + r * 1.6, sd = hashStr('mi' + Math.round(x) + ',' + Math.round(z));
    millModel(ground, x, z, m.v || 1, r, H, sd); const yb = TERRAIN_ON ? dzLift(x, z, hAt(x, z)) : 0;
    if (!fp) { const Rr = []; for (let k = 0; k < 8; k++) Rr.push(x + Math.cos(k / 8 * 6.2832) * r, z + Math.sin(k / 8 * 6.2832) * r); collide.push(8, yb + H, yb - 1, ...Rr); } }
  /* Runde 554: wind turbines and towers, masts, silos, tanks from OSM (werkzeuge/bauwerke_kacheln.py) - the tile whose square holds the point */
  /* Runde 555 (Nutzer: "bei den Stromtrassen daran denken, dass auf Stromtrassen natuerlich keine Baeume stehen"): overhead power lines and
     the overhead wire of electrified railways from OSM (power=line/minor_line, electrified=contact_line). Their wires hang free over the
     ground - they go into their own geometry with absolute heights (wireG, appended after the ground is laid). Under a power line no tree
     stands: a cleared strip of 2 x 30 m (380 kV), 25 m (220 kV), 18 m (110 kV and unknown), 5 m (medium voltage) */
  const wireG = new Geo(), latG = new Geo(), BEA = [], PWC = new Map(), PWS = [], TWR = new Map(); const pwAt = (x, z) => { const c = PWC.get(Math.floor(x / 32) * 100003 + Math.floor(z / 32)); if (!c) return false;
    for (const i of c) { const ax = PWS[i], az = PWS[i + 1], ex = PWS[i + 2] - ax, ez = PWS[i + 3] - az, L2 = ex * ex + ez * ez || 1, u = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / L2)); if (Math.hypot(ax + ex * u - x, az + ez * u - z) < PWS[i + 4]) return true; } return false; };
  if (WELT === 'heute' && osm.bauwerke && osm.bauwerke.length) { const TB = ground.tileBox, gH = (x, z) => TERRAIN_ON ? dzLift(x, z, hAt(x, z)) : 0, seen = new Set(), WIRE = hex('#34373a');
    const absG = { quad: (a, b, c, d, ...r) => wireG.quad(a, b, c, d, ...r), tri: (...r) => wireG.tri(...r) }, own = (x, z) => x >= TB[0] && x < TB[2] && z >= TB[1] && z < TB[3];
    const wire = (ax, ay, az, bx, by, bz, sag, t) => { const n = sag > .2 ? Math.max(2, Math.min(4, Math.ceil(Math.hypot(bx - ax, bz - az) / 60))) : 1; let px = ax, py = ay, pz = az;
      for (let k = 1; k <= n; k++) { const u = k / n, x = ax + (bx - ax) * u, z = az + (bz - az) * u, y = ay + (by - ay) * u - sag * 4 * u * (1 - u); beam3(absG, px, py, pz, x, y, z, t, WIRE); px = x; py = y; pz = z; } };
    for (const it of osm.bauwerke) { if (it.art !== 4) continue; /* Runde 557 (Handy, Nutzer: "Stromleitung fast auf dem Kopf der Spielfigur"): on medium
      voltage lines OSM often has only every third or fourth pole - poles are added so no span is longer than 70 m */
      const p = it.a === 2 ? (q => { const o = [q[0], q[1]]; for (let k = 0; k + 3 < q.length; k += 2) { const L = Math.hypot(q[k + 2] - q[k], q[k + 3] - q[k + 1]), m = Math.ceil(L / 70); for (let i = 1; i <= m; i++) o.push(q[k] + (q[k + 2] - q[k]) * i / m, q[k + 1] + (q[k + 3] - q[k + 1]) * i / m); } return o; })(it.pts) : it.pts, kv = it.b, hw = it.a === 2 ? 5 : kv >= 300 ? 30 : kv >= 200 ? 25 : 18;
      for (let i = 0; i + 3 < p.length; i += 2) { const k = PWS.length; PWS.push(p[i], p[i + 1], p[i + 2], p[i + 3], hw);
        for (let gx = Math.floor((Math.min(p[i], p[i + 2]) - hw) / 32); gx <= Math.floor((Math.max(p[i], p[i + 2]) + hw) / 32); gx++) for (let gz = Math.floor((Math.min(p[i + 1], p[i + 3]) - hw) / 32); gz <= Math.floor((Math.max(p[i + 1], p[i + 3]) + hw) / 32); gz++) { const ck = gx * 100003 + gz; let c = PWC.get(ck); if (!c) PWC.set(ck, c = []); c.push(k); } }
      /* towers at the vertices (OSM maps each tower as a node of the line): lattice towers with two cross-arms (380/220/110 kV), wooden poles on
         medium voltage lines; wires from arm to arm with a sag of 3 % of the span. A tower or span is built by the tile that holds it */
      const big = it.a === 1, H = !big ? 10 : kv >= 300 ? 58 : kv >= 200 ? 48 : 36, LA = !big ? 1.2 : kv >= 300 ? 14 : kv >= 200 ? 11 : 7.5, LB = LA * .75, yA = big ? H * .66 : H - .4, yB = H * .82;
      const att = big ? [[-LA, yA - 2.5], [LA, yA - 2.5], [-LB, yB - 2.5], [LB, yB - 2.5], [0, H]] : [[-LA, yA], [0, yA + .3], [LA, yA]], n = p.length / 2;
      const dirAt = j => { const a = Math.max(0, j - 1), b = Math.min(n - 1, j + 1), dx = p[2 * b] - p[2 * a], dz = p[2 * b + 1] - p[2 * a + 1], L = Math.hypot(dx, dz) || 1; return [dx / L, dz / L]; };
      /* Runde 555 (Google Earth, substation Bielefeld-Schildesche: a forest of 36 m towers): a line ends at the gantry of a substation and runs
         inside it in short pieces - the end vertices and vertices with only spans under 60 m get a low portal (18 m), and a tower closer than
         15 m to one already placed is left out */
      const span = j => j < 0 || j >= n - 1 ? 0 : Math.hypot(p[2 * j + 2] - p[2 * j], p[2 * j + 3] - p[2 * j + 1]), portal = j => big && (((j === 0 || j === n - 1) && own(p[2 * j], p[2 * j + 1])) /* Runde 557: a piece end at the tile cut is no line end */ || Math.max(span(j - 1), span(j)) < 60);
      const HP = Math.min(H, 18), yOf = (j, y) => portal(j) ? (y - .5) * HP / H : y;
      for (let j = 0; j < n; j++) { const x = p[2 * j], z = p[2 * j + 1], key = 'm' + Math.round(x) + ',' + Math.round(z); if (!own(x, z) || seen.has(key)) continue; seen.add(key);
        const tk = Math.floor(x / 15) * 100003 + Math.floor(z / 15); let close = false; for (let a = -1; a <= 1 && !close; a++) for (let b = -1; b <= 1 && !close; b++) for (const q of TWR.get(tk + a * 100003 + b) || []) if (Math.hypot(q[0] - x, q[1] - z) < 15) { close = true; break; }
        if (close) continue; { let c = TWR.get(tk); if (!c) TWR.set(tk, c = []); c.push([x, z]); }
        if (portal(j)) { const [dx, dz] = dirAt(j), nx = -dz, nz = dx, y0 = gH(x, z), col = hex('#7f8789'), w = LA + 1; for (const sg of [-1, 1]) beam3(absG, x + nx * sg * w, y0 - .5, z + nz * sg * w, x + nx * sg * w, y0 + HP, z + nz * sg * w, .6, col);
          beam3(absG, x - nx * w, y0 + HP - .5, z - nz * w, x + nx * w, y0 + HP - .5, z + nz * w, .7, col); beam3(absG, x - nx * w, y0 + HP * .7, z - nz * w, x + nx * w, y0 + HP * .7, z + nz * w, .5, col); continue; }
        const [dx, dz] = dirAt(j), nx = -dz, nz = dx, y0 = gH(x, z), col = big ? hex('#7f8789') : hex('#6b5843');
        if (!big) { beam3(absG, x, y0 - .5, z, x, y0 + H, z, .3, col); beam3(absG, x - nx * LA * 1.2, y0 + yA - .15, z - nz * LA * 1.2, x + nx * LA * 1.2, y0 + yA - .15, z + nz * LA * 1.2, .15, col); continue; }
        const b0 = H * .09, C = (y, sx, sz) => { const f = 1 - .72 * y / H; return [x + (nx * sx + dx * sz) * b0 * f, y0 + y, z + (nz * sx + dz * sz) * b0 * f]; }, lev = 7;
        /* Runde 555 (Nutzer: "viel zu viele Dreiecke? ... mit einem Textur- oder Shader-Trick"): four corner posts, four plain side faces on which
           the ground shader draws the X bracing and cuts out the gaps (latG, aThin 0.5), concrete footings at each foot (Nutzer: "an jedem Fuss
           ein Fundament") - about 100 triangles instead of about 600 */
        const CR = [[1, 1], [1, -1], [-1, -1], [-1, 1]]; for (const [sx, sz] of CR) { const A = C(-.5, sx, sz), B = C(H * .97, sx, sz); beam3(absG, A[0], A[1], A[2], B[0], B[1], B[2], .45, col); const F = C(0, sx, sz); beam3(absG, F[0], y0 - .4, F[2], F[0], y0 + .5, F[2], 1.4, hex('#a8a49a')); }
        for (let q = 0; q < 4; q++) { const s1 = CR[q], s2 = CR[(q + 1) % 4], A = C(0, ...s1), B = C(0, ...s2), A2 = C(H * .97, ...s1), B2 = C(H * .97, ...s2), hx = (s1[0] + s2[0]) * nx + (s1[1] + s2[1]) * dx, hz = (s1[0] + s2[0]) * nz + (s1[1] + s2[1]) * dz;
          latG.quad(A, B, B2, A2, col, hx, 0, hz); latG.quad(A, A2, B2, B, col, hx, 0, hz); }
        for (const [L, y] of [[LA, yA], [LB, yB]]) { beam3(absG, x - nx * L, y0 + y, z - nz * L, x + nx * L, y0 + y, z + nz * L, .6, col);
          for (const sg of [-1, 1]) beam3(absG, x + nx * sg * L, y0 + y, z + nz * sg * L, x + nx * sg * L, y0 + y - 2.5, z + nz * sg * L, .3, hex('#c9c3b5')); } }
      for (let j = 0; j + 1 < n; j++) { const ax = p[2 * j], az = p[2 * j + 1], bx = p[2 * j + 2], bz = p[2 * j + 3], key = 's' + Math.round(ax) + ',' + Math.round(az) + ',' + Math.round(bx) + ',' + Math.round(bz), L = Math.hypot(bx - ax, bz - az);
        if (L < 5 || !own((ax + bx) / 2, (az + bz) / 2) || seen.has(key)) continue; seen.add(key); const [dax, daz] = dirAt(j), [dbx, dbz] = dirAt(j + 1), ya0 = gH(ax, az), yb0 = gH(bx, bz);
        const gm = gH((ax + bx) / 2, (az + bz) / 2), clr = big ? 12 : 6; /* Runde 557: the lowest point keeps 12 m (high voltage) / 6 m (medium) over the ground at mid-span */
        for (const [o, y] of att) { const y1 = ya0 + yOf(j, y), y2 = yb0 + yOf(j + 1, y); wire(ax - daz * o, y1, az + dax * o, bx - dbz * o, y2, bz + dbx * o, Math.max(0, Math.min(L * (big ? .03 : .02), 8, (y1 + y2) / 2 - gm - clr)), big ? .18 : .1); } } } /* Runde 557: thinner wires (0.3 m looked like ropes from below) */
    /* overhead wire of electrified tracks (not on bridges - the deck height is not known here): a mast every 60 m or less on the side of the track
       away from its neighbours (none where tracks lie on both sides within 6 m), a cantilever over the track, contact wire at 5.5 m and catenary at 6.8 m */
    const CT = osm.bauwerke.filter(i => i.art === 5), onBr = (x, z) => bridgeGrid.has(bk(Math.floor(x / 8), Math.floor(z / 8))), near = (x, z, self) => { for (const o of CT) { if (o === self) continue; const q = o.pts; for (let k = 0; k + 3 < q.length; k += 2) { const ex = q[k + 2] - q[k], ez = q[k + 3] - q[k + 1], L2 = ex * ex + ez * ez || 1, u = Math.max(0, Math.min(1, ((x - q[k]) * ex + (z - q[k + 1]) * ez) / L2)); if (Math.hypot(q[k] + ex * u - x, q[k + 1] + ez * u - z) < 2.2) return true; } } return false; };
    for (const it of CT) { const p = it.pts, tram = it.a === 2, MC = hex(tram ? '#5d6366' : '#8b9092');
      for (let i = 0; i + 3 < p.length; i += 2) { const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 3], L = Math.hypot(bx - ax, bz - az), key = 'c' + Math.round(ax) + ',' + Math.round(az) + ',' + Math.round(bx) + ',' + Math.round(bz);
        if (L < 1 || seen.has(key) || !own((ax + bx) / 2, (az + bz) / 2)) continue; seen.add(key); const dx = (bx - ax) / L, dz = (bz - az) / L, nx = -dz, nz = dx, m = Math.max(1, Math.ceil(L / (tram ? 35 : 60)));
        let prev = null; for (let k = 0; k <= m; k++) { const x = ax + (bx - ax) * k / m, z = az + (bz - az) * k / m, y0 = gH(x, z), br = onBr(x, z), cur = br ? null : [x, y0 + (tram ? 5.8 : 5.5), z];
          if (cur && prev) { wire(prev[0], prev[1], prev[2], cur[0], cur[1], cur[2], 0, .1); if (!tram) wire(prev[0], prev[1] + 1.3, prev[2], cur[0], cur[1] + 1.3, cur[2], .5, .1); }
          if (cur && k < m) { let sd = 0; for (const s of [1, -1]) if (!near(x + nx * s * 3.4, z + nz * s * 3.4, it)) { sd = s; break; }
            if (sd) { const mx = x + nx * sd * 3.2, mz = z + nz * sd * 3.2; beam3(absG, mx, y0 - .3, mz, mx, y0 + (tram ? 6.5 : 7.6), mz, .35, MC); beam3(absG, mx, y0 + (tram ? 6.1 : 6.9), mz, x, y0 + (tram ? 5.9 : 6.8), z, .14, MC); beam3(absG, mx, y0 + 5.7, mz, x, y0 + 5.6, z, .1, MC); } }
          prev = cur; } } } }
  if (WELT === 'heute' && osm.bauwerke && osm.bauwerke.length) { const TB = ground.tileBox;
    for (const it of osm.bauwerke) { if (it.art !== 2 && it.art !== 3) continue; const p = it.pts, m = it.ol ? p.length / 2 - 1 : p.length / 2; let x = 0, z = 0; for (let k = 0; k < m; k++) { x += p[2 * k]; z += p[2 * k + 1]; } x /= m; z /= m;
      if (x < TB[0] || x >= TB[2] || z < TB[1] || z >= TB[3]) continue; let r = 0; if (it.ol) for (let k = 0; k < m; k++) r = Math.max(r, Math.hypot(p[2 * k] - x, p[2 * k + 1] - z));
      const yb = TERRAIN_ON ? dzLift(x, z, hAt(x, z)) : 0, sd = hashStr('bw' + Math.round(x) + ',' + Math.round(z));
      if (it.art === 2) { const D = it.a || (it.b ? Math.min(160, it.b / 10 * .9) : 82), H = it.b ? it.b / 10 : Math.max(40, D * 1.15); windTurbine(pinG(ground, x, z), x, z, D, H, sd); /* Runde 555 (Nutzer: Positionslichter; AVV Kennzeichnung von Luftfahrthindernissen): over 100 m total height two red "Feuer W" on the
           nacelle (1 s on, 0.5 off, 1 s on, 1.5 off), over 150 m also a ring of steady obstruction lights on the tower; the lights of a wind farm
           start together on the full UTC second - here per 2 km cell: about 30 % dark (demand-controlled night marking, BNK, since 2025), about a
           quarter of the others off the UTC beat (older controls) - so farms blink in step and out of step against each other */
          if (H + D / 2 > 100) { const ph = hashStr('wp' + Math.floor(mX(x) / 2000) + ',' + Math.floor(mY(z) / 2000)), pa = ph < .3 ? -1 : ph < .78 ? 0 : (ph - .78) / .22 * 4;
            if (pa >= 0) { BEA.push(x + 1.2, yb + H + 2.6, z, 1, pa, x - 1.2, yb + H + 2.6, z, 1, pa); if (H + D / 2 > 150) for (let k = 0; k < 4; k++) { const rr = Math.max(2.2, D * .028 + 1); BEA.push(x + Math.cos(k * 1.5708) * rr, yb + H * .5, z + Math.sin(k * 1.5708) * rr, 0, 0); } } } const r0 = Math.max(1.6, D * .025 + .8), R = []; for (let k = 0; k < 8; k++) R.push(x + Math.cos(k / 8 * 6.2832) * r0, z + Math.sin(k / 8 * 6.2832) * r0); collide.push(8, yb + H, yb - 1, ...R); continue; }
      if (fpAt(x, z)) continue; /* a mapped building stands there already (drawn as a house) */
      const H = towerModel(pinG(ground, x, z), x, z, it.a, it.b / 10, r, sd); if (H) { if (H >= 100) { /* Runde 555: towers and chimneys from 100 m: red lights on top (over 150 m a flashing hazard light), steady levels every 45 m below */ BEA.push(x, yb + H + .6, z, H > 150 ? 2 : 0, 0); for (let y = H - 45; y > 40; y -= 45) for (let k = 0; k < 2; k++) BEA.push(x + (k ? 1 : -1) * Math.max(1.5, (r || 3) * .8), yb + y, z, 0, 0); } const r0 = Math.max(1.5, r || 3), R = []; for (let k = 0; k < 8; k++) R.push(x + Math.cos(k / 8 * 6.2832) * r0, z + Math.sin(k / 8 * 6.2832) * r0); collide.push(8, yb + H, yb - 1, ...R); } } }
  /* Runde 245: railway platforms (OSM): raised light grey strip; a roof on posts - over the whole length where covered, else over the
     middle of platforms near a station (half the length, at most 120 m), a small shelter on long platforms elsewhere */
  if (WELT === 'heute') { const stations = osm.pts.filter(p => p.t === 12), PLAT = hex('#b9b6ad'), PROOF = hex('#cfd2d4'), POST = hex('#7b8085');
    if (stations.length) for (const r of map.roads) { if (r.k !== 'r') continue; const p = r.p; for (let i = 0; i + 3 < p.length; i += 2) { const l = Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]); if (l < .1) continue;
      for (let t = 0; t < l; t += 6) { const x = p[i] + (p[i + 2] - p[i]) * t / l, z = p[i + 1] + (p[i + 3] - p[i + 1]) * t / l; if (!stations.some(sp => Math.abs(sp.x - x) < 400 && Math.abs(sp.z - z) < 400)) continue;
        const k = Math.round(mX(x) / 3) + ',' + Math.round(mY(z) / 3); if (!RAILP.has(k)) RAILP.set(k, { X: mX(x), Y: mY(z) }); } } } /* Runde 248 */
    /* Runde 249 (Hamburg Jungfernstieg: the platforms of the underground station stood on the square and out over the Alster): a platform
       is only built where a track on the surface runs beside it (half of its length or more) - platforms of underground stations,
       tunnels and stations under halls without mapped surface tracks are left out */
    const RS = []; for (const r of map.roads) if (r.k === 'r') for (let i = 0; i + 3 < r.p.length; i += 2) RS.push(r.p[i], r.p[i + 1], r.p[i + 2], r.p[i + 3]);
    const trackBeside = (line, w) => { let n = 0, ok = 0; const lim = (w / 2 + 4) ** 2;
      for (let i = 0; i + 3 < line.length; i += 2) { const l = Math.hypot(line[i + 2] - line[i], line[i + 3] - line[i + 1]); for (let t = 0; t <= l; t += 8) { const x = line[i] + (line[i + 2] - line[i]) * (l ? t / l : 0), z = line[i + 1] + (line[i + 3] - line[i + 1]) * (l ? t / l : 0); n++;
        for (let j = 0; j < RS.length; j += 4) { const ex = RS[j + 2] - RS[j], ez = RS[j + 3] - RS[j + 1], l2 = ex * ex + ez * ez || 1, u = Math.max(0, Math.min(1, ((x - RS[j]) * ex + (z - RS[j + 1]) * ez) / l2)); if ((RS[j] + ex * u - x) ** 2 + (RS[j + 1] + ez * u - z) ** 2 < lim) { ok++; break; } } } }
      return n > 0 && ok * 2 >= n; };
    for (const a of osm.areas || []) { if (a.kind < 3 || a.kind > 6) continue; let line, w;
      if (a.kind === 3 || a.kind === 5) { const o = obb(a.ring); if (!o || o.w < 15) continue; w = Math.min(12, Math.max(2.5, o.d)); line = [o.cx - o.c * o.w / 2, o.cz - o.s * o.w / 2, o.cx + o.c * o.w / 2, o.cz + o.s * o.w / 2]; if (!trackBeside(line, w)) continue; ground.flat([a.ring], .55, PLAT); }
      else { line = Array.from(a.ring); w = 4; if (!trackBeside(line, w)) continue; ribbon(ground, line, w, .55, PLAT); }
      let L = 0; const segL = []; for (let i = 0; i + 3 < line.length; i += 2) { const l = Math.hypot(line[i + 2] - line[i], line[i + 3] - line[i + 1]); segL.push(l); L += l; } if (L < 20) continue;
      for (let i = 0; i + 3 < line.length; i += 2) { const l = segL[i / 2]; for (let t = 0; t < l; t += 6) { const x = line[i] + (line[i + 2] - line[i]) * t / l, z = line[i + 1] + (line[i + 3] - line[i + 1]) * t / l, k = Math.round(mX(x) / 3) + ',' + Math.round(mY(z) / 3); if (!PLATP.has(k)) PLATP.set(k, { X: mX(x), Y: mY(z) }); } }
      /* Runde 247: a platform beside a railway in a trough sinks with it (lower level of a Kreuzbahnhof) - same depth, its own flat trough */
      { const bb = bbox(line), near = dipsIn(bb.minx - 12, bb.minz - 12, bb.maxx + 12, bb.maxz + 12); let D = 0;
        if (near.length) for (let i = 0; i + 3 < line.length; i += 2) { const ex = line[i + 2] - line[i], ez = line[i + 3] - line[i + 1], l = Math.hypot(ex, ez) || 1, nx = -ez / l, nz = ex / l;
          for (const t of [.1, .5, .9]) for (const sd of [-1, 1]) { const x = line[i] + ex * t + nx * sd * (w / 2 + 2), z = line[i + 1] + ez * t + nz * sd * (w / 2 + 2); D = Math.max(D, dipAtList(near, x, z)); } }
        if (D > 1.5) for (let i = 0; i + 3 < line.length; i += 2) { const ex = line[i + 2] - line[i], ez = line[i + 3] - line[i + 1], l = Math.hypot(ex, ez); if (l < 1) continue;
          addDip({ x: (line[i] + line[i + 2]) / 2, z: (line[i + 1] + line[i + 3]) / 2, ux: ex / l, uz: ez / l, hw: w / 2 + .6, F: l / 2 + .5, R: 2, D }); } }
      const at = t => { let r2 = t; for (let i = 0; i < segL.length; i++) { if (r2 <= segL[i] || i === segL.length - 1) { const f = segL[i] ? Math.min(1, r2 / segL[i]) : 0, j = i * 2; return [line[j] + (line[j + 2] - line[j]) * f, line[j + 1] + (line[j + 3] - line[j + 1]) * f, (line[j + 2] - line[j]) / (segL[i] || 1), (line[j + 3] - line[j + 1]) / (segL[i] || 1)]; } r2 -= segL[i]; } };
      const mid = at(L / 2), st = stations.find(sp => Math.hypot(sp.x - mid[0], sp.z - mid[1]) < 300 && !sp.v);
      let t0, t1; if (a.kind >= 5) { t0 = 0; t1 = L; } else if (st) { const len = Math.min(120, L * .5); t0 = L / 2 - len / 2; t1 = L / 2 + len / 2; } else if (L > 40) { t0 = L / 2 - 4; t1 = L / 2 + 4; } else continue;
      const rw = Math.min(7, w + .8), rid = ++ROOFID;
      /* Runde 545 (Nutzer, Bielefeld Hbf: "die Bahnsteigdächer werden nicht durchsichtig ... Dachblöcke dürfen sich nicht überlagern"): the same
         platform is often mapped twice (area and line); both got a roof, one over the other - only one could hide. A roof piece whose middle
         lies under a roof piece already built is left out (and its posts) */
      const underRoof = (x, z) => { for (let j = 0; j < roofs.length; j += 7) { if (roofs[j + 6] === rid) continue; const ux = x - roofs[j], uz = z - roofs[j + 1]; if (Math.abs(ux * roofs[j + 2] + uz * roofs[j + 3]) < roofs[j + 4] && Math.abs(-ux * roofs[j + 3] + uz * roofs[j + 2]) < roofs[j + 5]) return true; } return false; };
      for (let t = t0; t < t1 - .5; t += 6) { const e = Math.min(t1, t + 6), [x0, z0, dx, dz] = at(t), [x1, z1] = at(e), mx = (x0 + x1) / 2, mz = (z0 + z1) / 2, sl = Math.hypot(x1 - x0, z1 - z0); if (sl < .5 || underRoof(mx, mz)) continue;
        obox2(ground, mx, 3.7, mz, sl + .05, .28, rw, dx, dz, PROOF, true); roofs.push(+mx.toFixed(2), +mz.toFixed(2), +dx.toFixed(4), +dz.toFixed(4), +((sl + .05) / 2 + .3).toFixed(2), +(rw / 2 + .3).toFixed(2), rid); }
      for (let t = t0 + 2; t <= t1 - 2; t += 9) { const [x0, z0] = at(t); if (!roofs.some((v, j) => j % 7 === 6 && v === rid && Math.hypot(roofs[j - 6] - x0, roofs[j - 5] - z0) < roofs[j - 2] + .5)) continue; ground.box(x0, .55, z0, .22, 3.2, .22, POST); } } }
  /* Runde 243: hospitals, police and fire stations get a sign on the facade towards the street - hospital: white band with a red cross,
     police: blue band with a white line, fire brigade: red band with a white line. The map POI is matched to the building under it (or the
     nearest one within 25 m); the band sits at three quarters of the wall height, as ground geometry (lifted with the terrain). */
  const facs = [];
  if (WELT === 'heute') { const L = layers.poi; if (L) { const toP = mk(L.extent || ext0), done = new Set();
    for (const rng of L.feats) { const f = readFeature(L, rng); if (f.type !== 1) continue; const cls = (f.props.class || '') + ' ' + (f.props.subclass || '');
      const sub = f.props.subclass || f.props.class || '', kind = sub === 'hospital' ? 'H' : sub === 'police' ? 'P' : sub === 'fire_station' ? 'F' : null; if (!kind) continue; /* Runde 250: only the exact kinds - clinics and doctors' practices are no hospital */
      for (const [px, pz] of pointsOf(f, toP)) { if (!inTB(px, pz)) continue;
        let fp = fpAt(px, pz); if (!fp) { let bd = 25; for (let a = 0; a < 16 && !fp; a++) for (const d of [6, 12, 18, 24]) { const q = fpAt(px + Math.cos(a / 16 * 6.283) * d, pz + Math.sin(a / 16 * 6.283) * d); if (q && d < bd) { fp = q; bd = d; break; } } }
        if (!fp || done.has(fp) || !fp.p || fp.h < 4) continue; done.add(fp);
        const r = fp.p, sg = ringArea(r) > 0 ? 1 : -1; let best = null, bs = -1; const cand = [];
        const wideRoad = (cx, cz, nx, nz) => { for (let d = 2; d <= 35; d += 2) { const x = cx + nx * d, z = cz + nz * d, q = roadAt(x, z); if (q && q[4] >= 5 && Math.hypot(q[0] - x, q[1] - z) < q[4] / 2) return true; if (d > 3 && fpAt(x, z)) return false; } return false; };
        for (let i = 0; i < r.length; i += 2) { const j = (i + 2) % r.length, dx = r[j] - r[i], dz = r[j + 1] - r[i + 1], Lg = Math.hypot(dx, dz); if (Lg < 5) continue;
          const nx = dz / Lg * sg, nz = -dx / Lg * sg, mx = (r[i] + r[j]) / 2, mz = (r[i + 1] + r[j + 1]) / 2, sc = Lg * (wideRoad(mx, mz, nx, nz) ? 20 : farStreet(mx, mz, nx, nz) ? 6 : 1); /* Runde 250 (Earth: Stuttgart-Bad Cannstatt, Muenster, Dresden St. Joseph-Stift): a wall facing a real carriageway wins over a long garden side */
          const wl = { mx, mz, nx, nz, ux: dx / Lg, uz: dz / Lg, Lg }; if (sc > bs) { bs = sc; best = wl; } if (Lg >= 8 && sc > Lg) cand.push(wl); }
        if (!best) continue;
        /* Runde 250 (Nutzer: several signs where the building has several street sides): the main wall gets everything, up to two more walls
           facing other streets (8 m or longer, another direction) get the sign */
        const walls = [best]; cand.sort((a, b) => b.Lg - a.Lg); for (const c of cand) { if (walls.length >= 3) break; if (walls.every(w2 => w2.nx * c.nx + w2.nz * c.nz < .7)) walls.push(c); }
        for (let wi = 0; wi < walls.length; wi++) {
        const { mx, mz, nx, nz, ux, uz, Lg } = walls[wi], h = (fp.minH || 0) + Math.max(2.6, Math.min(fp.h - 1.4, fp.h * 0.75)), o = .3; /* (LoD2 walls often stand a little in front of the map outline - Stuttgart-Bad Cannstatt: the gates were inside) */
        const WHITE = hex('#f4f4f0'), RED = hex('#cf2b2b'), BLUE = hex('#2b4f9e'), GLASS = hex('#9db5c8'), GREY = hex('#b7bcc0'), DARK = hex('#5d6266');
        const at = (u, off) => [mx + ux * u + nx * off, mz + uz * u + nz * off];
        facs.push({ kind, wi, w: walls[wi], fh: fp.h, fm: fp.minH || 0 }); /* Runde 254: facade parts are built apart and snapped onto the drawn (LoD2) wall */
        const sw = Math.min(Lg * .8, kind === 'H' ? 9 : kind === 'P' ? 7 : 10), word = kind === 'H' ? 'NOTAUFNAHME' : kind === 'P' ? 'POLIZEI' : 'FEUERWEHR';
        /* Runde 250, street variant A: on the lane in front of that wall - fire station: yellow zig-zag (sign 299) and FEUERWEHR, police: bays
           with POLIZEI, hospital: red-edged bay with a white zig-zag and NOTAUFNAHME; no parked cars there */
        if (wi === 0) { let q = null; for (let d = 1; d <= 30 && !q; d += 1) { const x = mx + nx * d, z = mz + nz * d, r = roadAt(x, z); if (r && r[4] >= 5 && Math.hypot(r[0] - x, r[1] - z) < r[4] / 2) q = r; }
          if ((self.EMDBG = self.EMDBG || []).length < 2000) self.EMDBG.push([kind, q ? 1 : 0, +mX(mx).toFixed(0), +mY(mz).toFixed(0), +nx.toFixed(2), +nz.toFixed(2), walls.length]);
          if (q) { let dx = q[2], dz = q[3]; const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl; let px = -dz, pz = dx; if (px * -nx + pz * -nz < 0) { px = -px; pz = -pz; } // (px, pz): from the road centre towards the building
            const t0 = (mx - q[0]) * dx + (mz - q[1]) * dz, cx0 = q[0] + dx * t0, cz0 = q[1] + dz * t0, Lm = Math.min(Lg, kind === 'H' ? 14 : 24), lane = q[4] / 2, Y = .036;
            const P = (u, v) => [cx0 + dx * u + px * v, cz0 + dz * u + pz * v], line = (pts, w2, col) => ribbon(ground, pts.flat(), w2, Y, col);
            if (kind === 'F') { const zz = []; for (let u = -Lm / 2, k = 0; u <= Lm / 2 + .01; u += 2, k++) zz.push(P(u, lane - 1.0 - (k % 2 ? 1.6 : 0))); line(zz, .2, hex('#f2c230'));
              const [tx, tz] = P(0, lane - 3.4); pxFlat(ground, word, tx, tz, Y + .002, -pz, px, px, pz, Math.min(.32, (Lm - 2) / pxRuns(word).W), WHITE); }
            else if (kind === 'P') { const v0 = lane - .2, v1 = lane - 2.4, nb = Math.max(1, Math.floor(Lm / 5.5)), L2 = nb * 5.5;
              line([P(-L2 / 2, v0), P(-L2 / 2, v1), P(L2 / 2, v1), P(L2 / 2, v0)], .15, WHITE); for (let b = 1; b < nb; b++) line([P(-L2 / 2 + b * 5.5, v0), P(-L2 / 2 + b * 5.5, v1)], .15, WHITE);
              for (let b = 0; b < nb; b++) { const [tx, tz] = P(-L2 / 2 + (b + .5) * 5.5, (v0 + v1) / 2); pxFlat(ground, word, tx, tz, Y + .002, -pz, px, px, pz, .14, WHITE); } }
            else { const v0 = lane - .2, v1 = lane - 3.2; line([P(-Lm / 2, v0), P(-Lm / 2, v1), P(Lm / 2, v1), P(Lm / 2, v0), P(-Lm / 2, v0)], .25, RED);
              const zz = []; for (let u = -Lm / 2 + .5, k = 0; u <= -Lm / 2 + 5.5; u += 1.25, k++) zz.push(P(u, k % 2 ? v0 - .3 : v1 + .3)); line(zz, .15, WHITE);
              const [tx, tz] = P(2.2, (v0 + v1) / 2); pxFlat(ground, word, tx, tz, Y + .002, -pz, px, px, pz, Math.min(.16, (Lm - 7) / pxRuns(word).W), WHITE); }
            for (let i = cars.length - 6; i >= 0; i -= 6) { const u = (cars[i] - cx0) * dx + (cars[i + 1] - cz0) * dz, v = (cars[i] - cx0) * px + (cars[i + 1] - cz0) * pz; if (Math.abs(u) < Lm / 2 + 4 && v > -1 && v < lane + 3) cars.splice(i, 6); } } } } } } } }
  /* Runde 244: lighthouses - a tower (colours from OSM, otherwise red/white bands, white with a red top or brick on old ones) and a light
     record for the app (rotating beam, sector fans, real character). A small footprint at the spot is wrapped by the tower. */
  const lights = [];
  /* Runde 529 (Nutzer chose the stele and the shelter of the Blender drafts): every bus and tram stop gets an info point - where OSM says
     shelter=yes a glass shelter along the kerb (open towards the road, LED board under the front of the roof, H sign on its own post),
     otherwise a stele (post, H sign on top, small LED display at eye height towards the pavement). The shelter only where it fits (no
     building, no road under it), else the stele. The app gets each stop (position, direction) for the departures board */
  function stopModel(p, x, z, sd) {
    const tram = p.t === 5, y0 = tram ? .22 : 0, [dx, dz, nx, nz] = sd || [1, 0, 0, 1], FR = hex('#3a3f46'), GL = hex('#a9c4cf'), DK = hex('#15171b'), YE = hex('#f1c400'), GR = hex('#2f8a3a'), LED = [1, .62, .12];
    if (tram) obox2(ground, x, 0, z, 8, .22, 2.2, dx, dz, hex('#9a968c'));
    const sign = (sx, sz, h) => { ground.box(sx, y0, sz, .1, h, .1, POLE); obox2(ground, sx, y0 + h - .5, sz, .06, .55, .55, dx, dz, YE); obox2(ground, sx, y0 + h - .38, sz, .07, .3, .38, dx, dz, tram ? hex('#c8231e') : GR); };
    const cx = x + nx * .45, cz = z + nz * .45, L = 3.5, D = 1.5, H = 2.5, free = (qx, qz) => !fpAt(qx, qz) && !onRoad(qx, qz);
    /* Runde 533 (Nutzer: so viele Haeuschen auf einem Haufen): OSM maps a stop once per direction, line or platform - a cluster of
       shelters and steles. Only one shelter within 35 m, and no second stele or shelter within 15 m of a built one (the built one serves
       the departures board for all of them) */
    let near = 99, nearS = 99; for (let i = 0; i < stops.length; i += 6) { const d = Math.hypot(stops[i] - x, stops[i + 1] - z); if (d < near) near = d; if (stops[i + 5] === 1 && d < nearS) nearS = d; }
    if (near < 15) return;
    let shel = p.v === 1 && !!sd && nearS > 35; if (shel) for (const [u, v] of [[-L / 2, -D / 2], [L / 2, -D / 2], [L / 2, D / 2], [-L / 2, D / 2], [0, 0]]) if (!free(cx + dx * u + nx * v, cz + dz * u + nz * v)) { shel = false; break; }
    if (shel) {
      const at = (u, v) => [cx + dx * u + nx * v, cz + dz * u + nz * v];
      for (const u of [-L / 2 + .05, L / 2 - .05]) for (const v of [-D / 2 + .05, D / 2 - .05]) { const [qx, qz] = at(u, v); ground.box(qx, y0, qz, .08, H, .08, FR); }
      { const [qx, qz] = at(0, 0); obox2(ground, qx, y0 + H, qz, L + .2, .12, D + .2, dx, dz, FR); roofs.push(+qx.toFixed(2), +qz.toFixed(2), +dx.toFixed(4), +dz.toFixed(4), +(L / 2 + .4).toFixed(2), +(D / 2 + .4).toFixed(2), ++ROOFID); }
      /* Runde 532: glass is see-through - only its frame rails and a light band show (else the figure vanished behind the back wall) */
      for (const gy of [.1, 1.25, H - .25]) { const [qx, qz] = at(0, D / 2 - .05); obox2(ground, qx, y0 + gy, qz, L - .1, gy === 1.25 ? .06 : .05, .05, dx, dz, gy === 1.25 ? GL : FR);
        for (const u of [-L / 2 + .05, L / 2 - .05]) { const [rx, rz] = at(u, .2); obox2(ground, rx, y0 + gy, rz, .05, gy === 1.25 ? .06 : .05, D - .6, dx, dz, gy === 1.25 ? GL : FR); } }
      { const [qx, qz] = at(0, D / 2 - .4); obox2(ground, qx, y0 + .42, qz, L - .8, .06, .4, dx, dz, hex('#8a6a48')); obox2(ground, qx, y0, qz, .3, .42, .3, dx, dz, FR); }
      { const [qx, qz] = at(.6, -D / 2 + .15); obox2(ground, qx, y0 + 2.08, qz, 1.2, .3, .08, dx, dz, DK); for (const k of [0, 1]) for (const f of [-1, 1]) obox2(glow, qx + nx * f * .045, y0 + 2.13 + k * .11, qz + nz * f * .045, 1.05, .05, .01, dx, dz, LED); }
      { const [qx, qz] = at(L / 2 + .5, -D / 2 + .2); sign(qx, qz, 2.7); }
      const yb = TERRAIN_ON ? dzLift(cx, cz, hAt(cx, cz)) : 0, wall = (u0, v0, u1, v1) => { const R = []; for (const [u, v] of [[u0, v0], [u1, v0], [u1, v1], [u0, v1]]) R.push(...at(u, v)); collide.push(4, yb + y0 + H, yb - 1, ...R); };
      wall(-L / 2, D / 2 - .12, L / 2, D / 2 + .02); wall(-L / 2 - .02, -D / 2 + .3, -L / 2 + .1, D / 2); wall(L / 2 - .1, -D / 2 + .3, L / 2 + .02, D / 2);
    } else {
      /* Runde 530 (Nutzer: "die Stelen von allen Seiten deutlich erkennbar"): the H sign is a small block with the H on all four sides, the
         display shows on both faces, an orange band round the post glows (at night from every side) */
      ground.box(x, y0, z, .15, 2.45, .15, POLE);
      const hy = y0 + 2.05, HC = tram ? hex('#c8231e') : GR; obox2(ground, x, hy, z, .5, .55, .5, dx, dz, YE);
      for (const [ax, az, bx, bz] of [[dx, dz, nx, nz], [nx, nz, dx, dz]]) for (const f of [-1, 1]) { const fx = x + bx * f * .255, fz = z + bz * f * .255;
        obox2(ground, fx, hy + .07, fz, .4, .41, .01, ax, az, HC);
        for (const g of [-1, 1]) obox2(ground, fx + bx * f * .006 + ax * g * .1, hy + .14, fz + bz * f * .006 + az * g * .1, .06, .27, .01, ax, az, YE);
        obox2(ground, fx + bx * f * .006, hy + .245, fz + bz * f * .006, .14, .05, .01, ax, az, YE); }
      obox2(glow, x, y0 + 1.95, z, .17, .06, .17, dx, dz, LED);
      obox2(ground, x, y0 + 1.15, z, .4, .55, .14, dx, dz, DK);
      for (const f of [-1, 1]) for (let k = 0; k < 3; k++) obox2(glow, x + nx * f * .075, y0 + 1.25 + k * .14, z + nz * f * .075, .32, .05, .01, dx, dz, LED);
    }
    stops.push(+x.toFixed(2), +z.toFixed(2), +nx.toFixed(3), +nz.toFixed(3), p.t, shel ? 1 : 0); }
  if (WELT === 'heute' && LHS) {
    for (const L of LHS) { const x = lx(L.X), z = lz(L.Y); if (!inTB(x, z)) continue;
      let fp = lhFp(x, z), fa = 0, x0 = x, z0 = z; const big = fp ? null : fpAt(x, z), onRoof = !!big, base = onRoof ? (big.h || 0) : 0;
      if (fp) { fa = Math.abs(ringArea(fp.p)); let sx = 0, sz = 0; for (let i = 0; i < fp.p.length; i += 2) { sx += fp.p[i]; sz += fp.p[i + 1]; } x0 = sx / (fp.p.length / 2); z0 = sz / (fp.p.length / 2); }
      const H = onRoof ? Math.min(L.H, 12) : fp ? Math.max(L.H, Math.min(70, (fp.h || 0) - 3)) : L.H;
      const r0 = Math.max(H > 25 ? 3 + H * .045 : 1.2 + H * .09, fa ? Math.min(9, Math.sqrt(fa / Math.PI)) : 0);
      const RED = '#c8302a', WH = '#f2f0ea', s = L.s; let cols = L.cols.length ? L.cols : null;
      if (!cols) cols = L.st && s < .5 ? ['#9c4a32'] : s < .55 ? (H > 20 ? [RED, WH, RED, WH, RED, WH] : [RED, WH, RED, WH]) : s < .8 ? [WH, WH, WH, RED] : ['#a9a49a'];
      const cap = hex(cols.includes(RED) || s > .7 ? '#a8281f' : '#2f4a3e');
      const yl = lhTower(ground, x0, z0, base, H, r0, cols.map(hex), cap);
      const yb = TERRAIN_ON ? dzLift(x0, z0, hAt(x0, z0)) : 0;
      if (!fp && !onRoof) { const R = []; for (let k = 0; k < 8; k++) R.push(x0 + Math.cos(k / 8 * 6.2832) * r0, z0 + Math.sin(k / 8 * 6.2832) * r0); collide.push(8, yb + H, yb - 1, ...R); }
      lights.push({ x: x0, z: z0, y: yb + yl, H, ch: L.ch, per: L.per, grp: L.grp, rng: L.rng, sec: L.sec, s }); } }
  // petrol stations (map POI 'fuel'): canopy on pillars, pump islands, price pylon at the road – recognisable at a glance
  { const L = layers.poi; if (L) { const toP = mk(L.extent || ext0), done = [];
    for (const rng of L.feats) { const f = readFeature(L, rng); if (f.type !== 1 || f.props.class !== 'fuel') continue;
      /* Runde 204 (phone: e-charging points stood there as petrol stations): the map puts charging stations in the class 'fuel'
         too (subclass charging_station) - they get one or two slim charging posts at the kerb, no canopy, no pumps */
      if (f.props.subclass === 'charging_station') { for (const pt of pointsOf(f, toP)) { if (fpAt(pt[0], pt[1]) || done.some(q => Math.hypot(q[0] - pt[0], q[1] - pt[1]) < 6)) continue; done.push([pt[0], pt[1]]);
          const r = roadAt(pt[0], pt[1]); let dx = 1, dz = 0; if (r) { dx = r[2]; dz = r[3]; } const n = hashStr('ev' + pt[0].toFixed(0)) < .5 ? 1 : 2, Wc = hex('#eef0ee'), Gc = hex('#2f9a4a'), Dc = hex('#3a3c40');
          for (let k = 0; k < n; k++) { const x = pt[0] + dx * (k - (n - 1) / 2) * 2.4, z = pt[1] + dz * (k - (n - 1) / 2) * 2.4;
            obox2(ground, x, 0, z, .42, 1.45, .3, dx, dz, Wc); obox2(ground, x, 1.2, z, .44, .22, .32, dx, dz, Gc); obox2(ground, x, .75, z, .2, .2, .34, dx, dz, Dc); } // post, green light band, socket
          sights.push({ name: 'Ladesäule', cls: 'charging', x: pt[0], z: pt[1], rank: 99, quiet: true }); } continue; }
      for (const pt of pointsOf(f, toP)) {
        if (done.some(q => Math.hypot(q[0] - pt[0], q[1] - pt[1]) < 40)) continue;
        const r = roadAt(pt[0], pt[1]); let dx = 1, dz = 0, nx = 0, nz = 1;
        if (r) { dx = r[2]; dz = r[3]; nx = r[0] - pt[0]; nz = r[1] - pt[1]; const l = Math.hypot(nx, nz) || 1; nx /= l; nz /= l; }
        let x = pt[0], z = pt[1], k = 0; while (fpAt(x, z) && k++ < 40) { x += nx * 1; z += nz * 1; } // the point is often the shop: canopy in front of it
        x += nx * 6; z += nz * 6;
        if (r && Math.hypot(r[0] - x, r[1] - z) < r[4] / 2 + 6) { x -= nx * 4; z -= nz * 4; }
        if (fpAt(x, z)) continue; done.push([x, z]);
        const brand = [hex('#d2232a'), hex('#1f5fbf'), hex('#f2b705'), hex('#1b8a3a'), hex('#e35d10')][Math.floor(hashStr('fuel' + x.toFixed(0)) * 5)], W = hex('#f1f0ec'), G = hex('#8d8f93'), D = hex('#3a3c40');
        const pv = (u, v) => [x + dx * u + nx * v, z + dz * u + nz * v];
        { const c = [pv(-11, -8), pv(11, -8), pv(11, 8), pv(-11, 8)]; ground.quad([c[0][0], .04, c[0][1]], [c[1][0], .04, c[1][1]], [c[2][0], .04, c[2][1]], [c[3][0], .04, c[3][1]], hex('#a9a7a1'), 0, 1, 0); } // forecourt
        obox(ground, x, 4.6, z, 16, .55, 10, dx, dz, W); obox(ground, x, 4.45, z, 16.3, .25, 10.3, dx, dz, brand);                        // canopy with brand stripe
        for (const [u, v] of [[-6, -3.5], [6, -3.5], [-6, 3.5], [6, 3.5]]) { const q = pv(u, v); obox(ground, q[0], 0, q[1], .45, 4.5, .45, dx, dz, G); } // pillars
        for (const u of [-4, 0, 4]) { const q = pv(u, 0); obox(ground, q[0], 0, q[1], 1.6, .2, .9, dx, dz, G); obox(ground, q[0], .2, q[1], .7, 1.5, .45, dx, dz, W); obox(ground, q[0], 1.45, q[1], .72, .3, .47, dx, dz, brand); }
        const s0 = pv(-9, 7.5); obox(ground, s0[0], 0, s0[1], .5, 6.2, .5, dx, dz, D); obox(ground, s0[0], 4.2, s0[1], 1.8, 2.2, .35, dx, dz, brand); obox(ground, s0[0], 3.0, s0[1], 1.6, 1.1, .38, dx, dz, W); // price pylon
        sights.push({ name: f.props.name || 'Tankstelle', cls: 'fuel', x, z, rank: 99, quiet: true });
      } } } }
  // playgrounds: swings and slides (sprites); sports pitches: white lines, goals on large pitches
  /* Runde 196 (phone: the climbing frame / swing looked wrong from every side): the same playground often comes twice (two map layers,
     or a polygon over the tile edge) and each copy set its own swing - two frames 0.4-2.5 m apart, turned differently, read as one
     tangled frame. Now every playground item keeps 4 m from the others, and stands only inside its own tile. */
  const pgAt = [];
  for (const q of playPolys) {
    let ax = Infinity, bx = -Infinity, az = Infinity, bz = -Infinity; for (let i = 0; i < q.length; i += 2) { ax = Math.min(ax, q[i]); bx = Math.max(bx, q[i]); az = Math.min(az, q[i + 1]); bz = Math.max(bz, q[i + 1]); }
    const n = Math.min(4, 1 + Math.floor(Math.abs(ringArea(q)) / 250));
    for (let i = 0, tries = 0; i < n && tries < 20; tries++) { const x = ax + rnd() * (bx - ax), z = az + rnd() * (bz - az); if (!inPoly(x, z, q) || fpAt(x, z)) continue;
      if (!inTB(x, z)) continue; if (pgAt.some(o => (o[0] - x) ** 2 + (o[1] - z) ** 2 < 16)) continue; pgAt.push([x, z]);
      const t = i % 2 ? 27 : 26; ground.spr.push(x, z, 3.2, 3.2, t, sprY(x, z, hashStr('pg' + x.toFixed(1)))); i++; }
  }
  /* Runde 204/209: fantasy cemeteries - the inside of a cemetery is filled with made-up graves: rows of plots in the cemetery's own
     direction (oriented box), blocks of 10 x 6 plots with gravel paths and low hedges between them. A grave is a stone curb with a
     bed (two flat faces, no box), a headstone (upright, stepped, pointed, lying plate, wooden or stone cross, now and then a stele or
     a figure), flowers, a small shrub, grave lights that glow at night. Family vaults and mausoleums (gable or pyramid roof, plinth,
     dark door) stand on block corners; a big cemetery without any building in it gets a small chapel with a ridge turret.
     Never on a mapped path or under a building, only inside the own tile; at most 450 graves per cemetery and 520 per tile
     (big cemeteries: whole blocks at random, the rest stays lawn and trees). About 9 faces a grave. Every cemetery goes into
     map.friedhoefe (centre, ring, size, graves, chapel) - for riddles later. Same seed, same cemetery. */
  bauP(0.5, 'Gestalte Plätze und Gärten');
  /* Runde 215 (Sennefriedhof ~100 ha: only a small island of graves): ordinary graves are no ground geometry any more but a compact list
     (map.graves: x, y, z, ux, uz, width, curb, bed, kind, stone w, stone h, stone colour) that the app draws as instances in 32 m blocks -
     beds near (45 m), stones further (85 m), nothing beyond. So a big cemetery can be filled: up to 30 000 graves per tile. Vaults,
     chapel, paths and hedges stay geometry; plants and lights stay sprites (fewer per grave). */
  const GR = [], HG = [], pack = c => (Math.round(c[0] * 255) << 16) + (Math.round(c[1] * 255) << 8) + Math.round(c[2] * 255);
  { const CAP = 20000; let used = 0; map.friedhoefe = [];
    const GRAN = ['#7d7f84', '#5d6066', '#9a9ca0', '#3a3b40', '#b8a789', '#2a2b30', '#d9d7d0', '#8a8274', '#6e5a4e'].map(hex), BED = ['#4f7a3a', '#5f8a40', '#6a8f45', '#6b4e36', '#a9a69c', '#3f6a34', '#7a9a50'].map(hex),
      CURB = ['#9a9890', '#b4b0a6', '#7c7a74', '#c8c2b4'].map(hex), FL = ['#c43a3a', '#e8c24a', '#e6e2da', '#b04ab0', '#e88a3a', '#d65a8a'].map(hex), WOOD = hex('#6b4a2e'), LIGHTC = [1, .3, .16], LBODY = hex('#5a2422'),
      GRAVEL = hex('#c2baa8'), HEDGE = hex('#3d5f34'), SHRUB = ['#2f5a34', '#3f6e3a', '#4c7a3e'].map(hex), ROOFD = hex('#4a5058'), CH_W = ['#e8e2d4', '#cdbb94', '#b88a6a'].map(hex), DOOR = hex('#3a2a20'), WIN = hex('#3d4a66'), FIG = hex('#e2e0da');
    const lid = (x, y, z, len, wid, ux, uz, col) => { const hx = ux * len / 2, hz = uz * len / 2, bx = -uz * wid / 2, bz = ux * wid / 2; ground.quad([x - hx - bx, y, z - hz - bz], [x - hx + bx, y, z - hz + bz], [x + hx + bx, y, z + hz + bz], [x + hx - bx, y, z + hz - bz], col, 0, 1, 0); };
    const box = (x, y, z, len, h, wid, ux, uz, col, top) => obox2(ground, x, y, z, len, h, wid, ux, uz, col, top);
    const cap = (x, y, z, len, wid, h, ux, uz, col) => { const hx = ux * len / 2, hz = uz * len / 2, bx = -uz * wid / 2, bz = ux * wid / 2, c = [[x - hx - bx, z - hz - bz], [x + hx - bx, z + hz - bz], [x + hx + bx, z + hz + bz], [x - hx + bx, z - hz + bz]];
      for (let k = 0; k < 4; k++) { const a = c[k], b = c[(k + 1) % 4]; ground.tri(a[0], y, a[1], b[0], y, b[1], x, y + h, z, col, (a[0] + b[0]) / 2 - x, .5, (a[1] + b[1]) / 2 - z); } }; // pyramid cap
    const ridge = (x, y, z, len, wid, h, ux, uz, col) => { const hx = ux * len / 2, hz = uz * len / 2, bx = -uz * wid / 2, bz = ux * wid / 2; // gable roof, ridge along u
      const A = [x - hx - bx, y, z - hz - bz], B2 = [x + hx - bx, y, z + hz - bz], C2 = [x + hx + bx, y, z + hz + bz], D = [x - hx + bx, y, z - hz + bz], E = [x - hx, y + h, z - hz], F = [x + hx, y + h, z + hz];
      ground.quad(A, B2, F, E, col, -bx, .6, -bz); ground.quad(D, C2, F, E, col, bx, .6, bz);
      ground.tri(A[0], A[1], A[2], D[0], D[1], D[2], E[0], E[1], E[2], col, -hx, 0, -hz); ground.tri(B2[0], B2[1], B2[2], C2[0], C2[1], C2[2], F[0], F[1], F[2], col, hx, 0, hz); };
    for (const q of cemPolys) { if (used >= CAP) break; const ar = Math.abs(ringArea(q)); if (ar < 250) continue; const o = obb(q); if (!o) continue; const bb = bbox(q);
      let st = Math.floor(hashStr('fh' + o.cx.toFixed(0) + ',' + o.cz.toFixed(0)) * 2147483645) + 1; const R = () => (st = st * 16807 % 2147483647) / 2147483647, pick = a => a[(R() * a.length) | 0];
      const rc2 = new Set(), ck = (x, z) => Math.floor(x / 2) * 100003 + Math.floor(z / 2);
      for (const r of map.roads) { const p = r.p; for (let i = 0; i + 3 < p.length; i += 2) { if (Math.max(p[i], p[i + 2]) < bb.minx - 3 || Math.min(p[i], p[i + 2]) > bb.maxx + 3 || Math.max(p[i + 1], p[i + 3]) < bb.minz - 3 || Math.min(p[i + 1], p[i + 3]) > bb.maxz + 3) continue;
        const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1], L = Math.hypot(dx, dz) || 1; for (let t = 0; t <= L; t += 1) rc2.add(ck(p[i] + dx * t / L, p[i + 1] + dz * t / L)); } }
      const nearRoad = (x, z) => { for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) if (rc2.has(ck(x + a * 2, z + b * 2))) return true; return false; };
      const inside = (x, z) => inTB(x, z) && inPoly(x, z, q) && !fpAt(x, z);
      const PW = 3.9, RW = 8.0, BU = 8, BV = 5, /* Runde 217/218: graves at the scale of the figure; 221: rows 8 m apart (room for a hedge between) */ bw = BU * PW + 5, bd = BV * RW + 6, ux = o.c, uz = o.s, vx = -o.s, vz = o.c, W2 = (u, v) => [o.cx + u * ux + v * vx, o.cz + u * uz + v * vz];
      /* Runde 221: solid things on the cemetery (hedges, vaults, mausoleums) collide like walls: an oriented rectangle in the collide list */
      const solid = (x, z, len, wid, h, au, av, low) => { const y = TERRAIN_ON ? dzLift(x, z, hAt(x, z)) : 0, ring = [];
        for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) ring.push(x + au[0] * a * len / 2 + av[0] * b * wid / 2, z + au[1] * a * len / 2 + av[1] * b * wid / 2);
        collide.push(4, y + (low ? Math.min(h, 2.9) : h), low ? y : y - 1, ...ring); return ring; }; // low: hedges stay below 3 m in the list (no crates on top)
      /* Runde 221 (Ohlsdorf on Google Maps: grave fields cut into strips by parallel hedges, hedge rooms with openings): a hedge from
         (u0, v0) to (u1, v1) in cemetery coordinates, cut into pieces of at most 6 m (each on its own ground height), drawn by the app as
         instanced boxes with a leaf shader, solid for the figure. Only inside the cemetery, never on a road. */
      let HK = 0; // Runde 223: kind of hedge (0 hornbeam, 1 yew, 2 thuja, 3 copper beech, 4 privet, 5 hornbeam in autumn)
      const hedge = (u0, v0, u1, v1, h, th) => { const L = Math.hypot(u1 - u0, v1 - v0); if (L < 1) return; const n = Math.ceil(L / 6);
        /* Runde 225 (phone test: hedges open at the joints): the pieces overlap by 30 cm, one height for the whole hedge, and only the real
           ends of a hedge (start, end, beside a gap) get the ragged end in the shader (flag: 1 = start side, 2 = end side) */
        const hh = h + R() * .15, ok = [];
        for (let i = 0; i < n; i++) { const a = (i + .5) / n, [x, z] = W2(u0 + (u1 - u0) * a, v0 + (v1 - v0) * a), du = (u1 - u0) / L, dv = (v1 - v0) / L, hx = du * ux + dv * vx, hz = du * uz + dv * vz, l = L / n;
          ok.push(inside(x, z) && !nearRoad(x, z) && inside(x + hx * l / 2, z + hz * l / 2) && inside(x - hx * l / 2, z - hz * l / 2) ? [x, z, hx, hz, l] : null); }
        for (let i = 0; i < n; i++) { const p = ok[i]; if (!p) continue; const [x, z, hx, hz, l] = p, ends = (i === 0 || !ok[i - 1] ? 1 : 0) | (i === n - 1 || !ok[i + 1] ? 2 : 0);
          const L2 = l + (ends & 1 ? 0 : .3) + (ends & 2 ? 0 : .3), sh = ((ends & 2 ? 0 : .15) - (ends & 1 ? 0 : .15)), xc = x + hx * sh, zc = z + hz * sh;
          HG.push(xc, TERRAIN_ON ? dzLift(x, z, hAt(x, z)) : 0, zc, hx, hz, L2, th, hh, HK, ends); solid(xc, zc, L2, th, h, [hx, hz], [-hz, hx], 1); roadCells.add(rc(x, z)); } };
      const side = (u0, v0, u1, v1, h, th) => { if (R() < .15) return; const L = Math.hypot(u1 - u0, v1 - v0), g0 = .2 + R() * .6, gw = 3.2 / L; // one opening of 3.2 m somewhere along it
        hedge(u0, v0, u0 + (u1 - u0) * g0, v0 + (v1 - v0) * g0, h, th); hedge(u0 + (u1 - u0) * (g0 + gw), v0 + (v1 - v0) * (g0 + gw), u1, v1, h, th); };
      // a chapel for big cemeteries with no building at all inside (otherwise the mapped chapel or hall is there already)
      let chapel = null;
      if (ar > 6000) { let any = false; for (let u = -o.w / 2; u < o.w / 2 && !any; u += 8) for (let v = -o.d / 2; v < o.d / 2 && !any; v += 8) { const [x, z] = W2(u, v); if (inPoly(x, z, q) && fpAt(x, z)) any = true; }
        const [x, z] = W2(0, 0);
        if (!any && inside(x, z) && inside(...W2(6, 9)) && inside(...W2(-6, -9)) && !nearRoad(x, z)) {
          const wc = pick(CH_W); box(x, 0, z, 7, 6, 12, ux, uz, wc); ridge(x, 6, z, 12.4, 7.6, 4.5, vx, vz, ROOFD);
          const [tx, tz] = W2(0, -6.6); box(tx, 0, tz, 3, 11, 3, ux, uz, wc); cap(tx, 11, tz, 3.4, 3.4, 5, ux, uz, ROOFD);
          const [dx2, dz2] = W2(0, -8.15); box(dx2, 0, dz2, 1.4, 2.4, .1, ux, uz, DOOR);
          for (const sg of [-1, 1]) for (const v of [-2, 2]) { const [wx, wz] = W2(sg * 3.55, v); box(wx, 2.2, wz, .1, 2.2, .9, ux, uz, WIN); }
          chapel = { x: Math.round(x), z: Math.round(z) }; } }
      const blocks = []; for (let bu = -o.w / 2 + 2; bu + bw / 2 < o.w / 2 + bw / 2; bu += bw) for (let bv = -o.d / 2 + 2; bv < o.d / 2 - 2; bv += bd) blocks.push([bu, bv, R() + ((Math.round((bu + o.w) / bw) % 2) + 2 * (Math.round((bv + o.d) / bd) % 2)) * (R() < .85 ? 1 : 0)]); // spread: one of every 2x2 blocks first, all over the cemetery
      blocks.sort((a, b) => a[2] - b[2]); let n = 0;
      /* Runde 217: single graves spread over the whole cemetery (not whole fields here and there): every plot gets a grave with the same
         chance, so the cap is used evenly; each block its own density (55-100 %) for natural gaps */
      const dens = Math.min(1, (CAP - used) / Math.max(1, blocks.length * BU * BV * .8));
      let nSpec = 0; const maxSpec = 1 + Math.floor(ar / 40000);
      for (const [bu, bv] of blocks) { if (used >= CAP) break; let placed = 0; const bd2 = dens * (.55 + R() * .45);
        /* Runde 221: now and then a big special mausoleum in the middle of a grave field (temple with columns, domed house, obelisk,
           gothic tomb chapel), at most one per 4 ha; solid, on the minimap */
        let spec = null; { const [cx, cz] = W2(bu + BU * PW / 2, bv + BV * RW / 2);
          if (nSpec < maxSpec && ar > 5000 && R() < .1 && [[-9, -9], [9, -9], [9, 9], [-9, 9], [0, 0]].every(([a, b]) => { const [x, z] = W2(bu + BU * PW / 2 + a, bv + BV * RW / 2 + b); return inside(x, z) && !nearRoad(x, z); })) {
            nSpec++; spec = { x: cx, z: cz }; const t = (R() * 4) | 0, M = pick([hex('#d8d2c4'), hex('#c9c2b0'), hex('#9a9ca0'), hex('#b8a789')]), MD = hex('#6e6a62'), at = (du, dv) => [cx + du * ux + dv * vx, cz + du * uz + dv * vz];
            if (t === 0) { box(cx, 0, cz, 10, .9, 13, ux, uz, MD); const [ax, az] = at(0, 1.4); box(ax, .9, az, 7, 5.6, 8.6, ux, uz, M);
              for (const du of [-3.3, -1.1, 1.1, 3.3]) { const [px, pz] = at(du, -4.6); box(px, .9, pz, .75, 5.6, .75, ux, uz, M); }
              const [ex, ez] = at(0, -.6); box(ex, 6.5, ez, 8.6, .7, 12.4, ux, uz, M); ridge(ex, 7.2, ez, 12.6, 8.8, 2.4, vx, vz, M);
              const [dx3, dz3] = at(0, -2.95); box(dx3, .9, dz3, 1.6, 3.2, .1, ux, uz, DOOR); map.blds.push(Float32Array.from(solid(cx, cz, 10, 13, 9.6, [ux, uz], [vx, vz]))); }
            else if (t === 1) { box(cx, 0, cz, 10, .8, 10, ux, uz, MD); box(cx, .8, cz, 7.4, 6, 7.4, ux, uz, M); box(cx, 6.8, cz, 8, .5, 8, ux, uz, MD);
              let y = 7.3; for (const [s, h] of [[6.4, 1.1], [5.2, 1], [3.8, .9], [2.2, .8], [.6, 1.6]]) { box(cx, y, cz, s, h, s, ux, uz, s < 1 ? MD : M); y += h; }
              const [dx3, dz3] = at(0, -3.75); box(dx3, .8, dz3, 1.6, 3.4, .1, ux, uz, DOOR); map.blds.push(Float32Array.from(solid(cx, cz, 10, 10, 12, [ux, uz], [vx, vz]))); }
            else if (t === 2) { box(cx, 0, cz, 6.4, 1.2, 6.4, ux, uz, MD); box(cx, 1.2, cz, 4.4, 1.2, 4.4, ux, uz, M); box(cx, 2.4, cz, 1.8, 11, 1.8, ux, uz, M); cap(cx, 13.4, cz, 1.8, 1.8, 1.6, ux, uz, M);
              map.blds.push(Float32Array.from(solid(cx, cz, 6.4, 6.4, 15, [ux, uz], [vx, vz]))); }
            else { const C = pick(CH_W); box(cx, 0, cz, 7, .6, 9.4, ux, uz, MD); box(cx, .6, cz, 6, 6.4, 8.4, ux, uz, C); ridge(cx, 7, cz, 8.8, 6.4, 4.6, vx, vz, ROOFD);
              const [tx, tz] = at(0, -4.9); box(tx, 0, tz, 2.6, 9.5, 2.6, ux, uz, C); cap(tx, 9.5, tz, 2.9, 2.9, 5.5, ux, uz, ROOFD); const [dx3, dz3] = at(0, -6.25); box(dx3, .2, dz3, 1.3, 2.8, .1, ux, uz, DOOR);
              for (const sg of [-1, 1]) { const [wx, wz] = at(sg * 3.05, 1); box(wx, 2.2, wz, .1, 3, 1.1, ux, uz, WIN); }
              map.blds.push(Float32Array.from(solid(cx, cz, 7, 9.4, 11, [ux, uz], [vx, vz]))); map.blds.push(Float32Array.from(solid(tx, tz, 2.6, 2.6, 15, [ux, uz], [vx, vz]))); }
            for (let a = -6; a <= 6; a += 2) for (let b = -7; b <= 7; b += 2) { const [x, z] = at(a, b); roadCells.add(rc(x, z)); } } }
        /* Runde 222: graves not all the same way - each field its own orientation: as laid out, turned round (head the other side), or
           turned by 90 degrees (then 3 rows of 10 across the field); hedge strips only where the rows run along them */
        const turn = R() < .3, flip = R() < .5, gu = turn ? [vx, vz] : [ux, uz], gs = flip ? -1 : 1, GU = turn ? Math.floor(BU * PW / RW) : BU, GV = turn ? Math.floor(BV * RW / PW) : BV;
        for (let j = 0; j < GV; j++) for (let k = 0; k < GU; k++) { const u = bu + (k + .5) * (turn ? RW : PW), v = bv + (j + .5) * (turn ? PW : RW), [x, z] = W2(u, v);
          const ux = gu[0] * gs, uz = gu[1] * gs, vx = -uz, vz = ux; // this grave's axes (width / length)
          if (chapel && Math.hypot(x - chapel.x, z - chapel.z) < 16) continue;
          if (spec && Math.hypot(x - spec.x, z - spec.z) < 11) continue;
          if (R() > bd2) continue;
          if (!inside(x + vx * 3, z + vz * 3) || !inside(x - vx * 3, z - vz * 3) || nearRoad(x, z)) continue;
          const r = R(), hx = x - vx * 2.4, hz = z - vz * 2.4; // head end of the plot
          if ((k === 0 || k === GU - 1) && (j === 0 || j === GV - 1) && r < .22) { // family vault / mausoleum on a block corner
            const c = pick(GRAN), H = 4.6 + R() * 2; box(x, 0, z, 3.8, .6, 6.2, ux, uz, pick(CURB)); box(x, .6, z, 3.4, H, 5.4, ux, uz, c);
            if (R() < .5) ridge(x, .6 + H, z, 5.8, 3.8, 1.8, vx, vz, c); else cap(x, .6 + H, z, 3.8, 5.8, 2.6, ux, uz, ROOFD);
            box(x - vx * 2.72, .6, z - vz * 2.72, 1.4, 3.0, .08, ux, uz, DOOR); roadCells.add(rc(x, z)); map.blds.push(Float32Array.from(solid(x, z, 3.8, 6.2, .6 + H, [ux, uz], [vx, vz]))); n++; used++; placed++; continue; }
          const dbl = R() < .14, w = dbl ? 3.4 : 2.2, y0 = .03;
          { const t = R(), kind = t < .34 ? 0 : t < .5 ? 1 : t < .62 ? 2 : t < .8 ? 3 : t < .95 ? 4 : t < .985 ? 5 : 6, c = kind === 3 && R() < .55 ? WOOD : pick(GRAN);
            GR.push(x, TERRAIN_ON ? dzLift(x, z, hAt(x, z)) : 0, z, ux, uz, w, pack(pick(CURB)), pack(pick(BED)), kind, Math.min(w, 1.2 + R() * 1.1), 1.6 + R() * 1.6, pack(c)); } // the app builds it
          /* Runde 210: planting and grave lights as sprites (one quad each, drawn with all the other sprites of the tile) */
          const sp = (sx, sz, w, h, t) => ground.spr.push(sx, sz, w, h, t, sprY(sx, sz, R()));
          if (R() < .35) { const np = 1 + ((R() * 3) | 0), kind = [43, 45, 46, 47][(R() * 4) | 0]; // Runde 211/215: single plants on some beds
            for (let q2 = 0; q2 < np; q2++) { const pu = (R() - .5) * (w - .5), pv = -.3 + R() * 2.2, s2 = .7 + R() * .4; sp(x + ux * pu + vx * pv, z + uz * pu + vz * pv, s2, s2 * (.8 + R() * .3), R() < .7 ? kind : [43, 45, 46, 47][(R() * 4) | 0]); } }
          if (R() < .12) sp(hx + vx * .75 - ux * w * .35, hz + vz * .75 - uz * w * .35, 1.0, 1.3 + R() * .4, 44); // small evergreen beside the stone
          if (R() < .15) sp(hx + vx * .7 + ux * .6, hz + vz * .7 + uz * .6, .4, .6, 42);  // grave light (flame glows at night)
          if (R() < .3) roadCells.add(rc(x, z)); n++; used++; placed++; } // Runde 215: forest cemeteries keep most of their trees between the graves
        if (placed > 2) { // gravel path and a low hedge along the block
          const [px, pz] = W2(bu + BU * PW / 2, bv - 3.1); if (inside(px, pz)) lid(px, .05, pz, BU * PW + 5, 3.6, ux, uz, GRAVEL);
          /* Runde 221: hedges - strips (front + between rows 2|3 and 4|5, open at both ends), a room (four sides, each with an opening),
             a low hedge along the path, or none. Mostly taller than the figure; never closed all round. */
          { const r = R(); HK = r < .3 ? 0 : r < .55 ? 1 : r < .75 ? 2 : r < .81 ? 3 : r < .93 ? 4 : 5; }
          const s = R(), tall = R() < .8, H = tall ? 2.3 + R() * .7 : 1.2 + R() * .3, th = tall ? .9 : .6, U1 = bu + BU * PW, V1 = bv + BV * RW;
          if (s < .42 && !spec && !turn) { hedge(bu - .4 - (R() < .45 ? 2.6 : 0), bv - .6, U1 + .4 + (R() < .45 ? 2.6 : 0), bv - .6, H, th); /* Runde 225: may run on across the walkway and meet the neighbour's */ for (const j of [2, 4]) if (R() < .85) hedge(bu - .4, bv + j * RW, U1 + .4, bv + j * RW, H, th); }
          else if (s < .74) { const e = th / 2; /* Runde 228: corners closed - the long sides run to the outer face of the cross sides, these to the middle of the long ones (a 35 cm slit before) */ side(bu - 1.2 - e, bv - .6, U1 + 1.2 + e, bv - .6, H, th); side(bu - 1.2 - e, V1 + .6, U1 + 1.2 + e, V1 + .6, H, th); side(bu - 1.2, bv - .6, bu - 1.2, V1 + .6, H, th); side(U1 + 1.2, bv - .6, U1 + 1.2, V1 + .6, H, th); }
          else if (s < .88) hedge(bu - .4, bv - .6, U1 + .4, bv - .6, 1.1, .6); } }
      map.friedhoefe.push({ x: o.cx, z: o.cz, ar: Math.round(ar), graves: n, chapel, ring: Array.from(q, v => Math.round(v * 10) / 10) }); } }
  if (GR.length) map.graves = Float32Array.from(GR); if (HG.length) map.hedges = Float32Array.from(HG); // Runde 221
  /* Runde 213 (foliage video: patches of one kind + scaled/fewer): loose clusters of wild flowers and grass on parks, meadows and lawns
     (a cluster centre every ~15-40 m, 4-12 plants of one kind within 2.5 m around it), and flower strips along field edges (poppy /
     cornflower / grass on the inner 2.5 m of farmland). Single plant sprites 43/45/46/47; the sprite shader thins them out with
     distance (none beyond 80 m). Hard cap per tile 650; never on roads, paths, buildings, only inside the own tile. */
  { const CAPM = 650; let nm = 0;
    const h2 = (a, b) => { let x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return x - Math.floor(x); };
    const ok = (x, z, q) => inTB(x, z) && inPoly(x, z, q) && !fpAt(x, z) && !roadCells.has(rc(x, z));
    const plant = (x, z, kind) => { const s = (kind === 46 ? .75 : .8) + h2(x, z) * .45; /* Runde 214: oversized like the other props, else invisible at pixel size 2 */ ground.spr.push(x, z, s, s * (.85 + h2(z, x) * .3), kind, sprY(x, z, h2(x * 3, z))); nm++; };
    for (const q of meadowPolys) { if (nm >= CAPM) break; const bb = bbox(q), ar = Math.abs(ringArea(q)); if (ar < 120) continue;
      let nc = Math.max(1, Math.round(ar / (h2(bb.minx, bb.minz) < .5 ? 300 : 700)));                       // some parks lusher than others
      for (let c = 0; c < nc * 3 && nm < CAPM; c++) { const cx = bb.minx + h2(c, bb.minx) * (bb.maxx - bb.minx), cz = bb.minz + h2(bb.minz, c + .5) * (bb.maxz - bb.minz);
        if (!ok(cx, cz, q)) continue; const r = h2(cx, cz), kind = r < .35 ? 46 : r < .58 ? 43 : r < .8 ? 45 : 47, n = 4 + ((h2(cz, cx) * 9) | 0);
        for (let i = 0; i < n && nm < CAPM; i++) { const a = h2(i, cx) * 6.283, d = Math.sqrt(h2(cz, i)) * 2.5, x = cx + Math.cos(a) * d, z = cz + Math.sin(a) * d; if (ok(x, z, q)) plant(x, z, h2(x, i) < .85 ? kind : 46); }
        if (--nc <= 0) break; } }
    for (const q of fieldPolys) { if (nm >= CAPM) break; let cx0 = 0, cz0 = 0; for (let i = 0; i < q.length; i += 2) { cx0 += q[i]; cz0 += q[i + 1]; } cx0 /= q.length / 2; cz0 /= q.length / 2;
      for (let i = 0; i + 3 < q.length && nm < CAPM; i += 2) { const ax = q[i], az = q[i + 1], ex = q[i + 2] - ax, ez = q[i + 3] - az, L = Math.hypot(ex, ez); if (L < 4) continue;
        let nx = -ez / L, nz = ex / L; if (nx * (cx0 - ax) + nz * (cz0 - az) < 0) { nx = -nx; nz = -nz; }                 // inward
        for (let t = 1.5; t < L - 1 && nm < CAPM; t += 2.2 + h2(ax + t, az) * 4) { if (h2(t, ax) < .45) continue;             // a strip with gaps
          const d = .6 + h2(az, t) * 1.9, x = ax + ex / L * t + nx * d, z = az + ez / L * t + nz * d, r = h2(x * .2, z * .2); if (!ok(x, z, q)) continue;
          plant(x, z, r < .4 ? 43 : r < .65 ? 46 : r < .85 ? 45 : 47); } } } }
  /* Runde 238 (99 sports grounds vs. aerial views): lines thick enough to be seen (35 cm), centre circle and penalty boxes on full-size
     pitches; an oval pitch outline (rounded ends) or a mapped track is a running track - red tartan ring; floodlight masts on many club
     pitches; stands by size (one main stand from 1 ha, four sides as an open bowl with a roof ring from 3 ha), never on a building. */
  const RED = hex('#b4523e');
  /* Runde 240: pitches and tracks from OSM - surface colour (artificial turf, clay/tennis, sand, tartan, hard court, cinder), floodlight
     where lit=yes; running tracks as red rings */
  const SURFC = [null, hex('#4f9a4a'), hex('#b5603e'), hex('#cdb48a'), hex('#b4523e'), hex('#7c7f83'), hex('#a07a5a'), null], osmPitch = [];
  if (WELT === 'heute') for (const a of (osm && osm.areas) || []) {
    if (a.kind === 2) trackPolys.push(Array.from(a.ring)); // plain array: the ring is closed with concat below (a Float32Array has none - tiles failed)
    else if (a.kind >= 16 && a.kind < 32) osmPitch.push(a); }
  /* Runde 279 (Nutzer: two surfaces flickered on one ground - a red and a green pitch lay over each other at the same height): the
     surfaces are drawn largest first, each one that overlaps an earlier one 2 mm higher (at most 8 mm, the lines at 3 cm stay on top) */
  { const drawn = []; for (const a of [...osmPitch].sort((p, q) => Math.abs(ringArea(q.ring)) - Math.abs(ringArea(p.ring)))) { const c = SURFC[a.kind & 7]; if (!c || Math.abs(ringArea(a.ring)) <= 30) continue;
      const lv = drawn.reduce((m, d) => a.maxx > d.a.minx && a.minx < d.a.maxx && a.maxz > d.a.minz && a.minz < d.a.maxz ? Math.max(m, d.lv + 1) : m, 0);
      ground.flat([a.ring], .021 + Math.min(4, lv) * .002, c) /* above the map's pitch layer: no green flecks */; drawn.push({ a, lv }); } }
  const CINDER = hex('#a8835f'), stadA = stadPolys.map(q => Object.assign({ ring: q }, bbox(q))).concat(((osm && osm.areas) || []).filter(a => a.kind === 7)), surfAt = (x, z) => { const a = osmPitch.find(a2 => x >= a2.minx && x <= a2.maxx && z >= a2.minz && z <= a2.maxz && inPoly(x, z, a2.ring)); return a ? a.kind & 7 : 0; },
    bigStad = (x, z) => { const sf = surfAt(x, z); if (sf === 6) return false; if (sf === 4) return true; return stadA.some(a => x >= a.minx - 40 && x <= a.maxx + 40 && z >= a.minz - 40 && z <= a.maxz + 40); }; /* Runde 246 (20 grounds): tartan in and next to stadium areas or where OSM says so, cinder elsewhere and where OSM says cinder */ // Runde 241: cinder tracks outside big stadiums
  for (const q0 of trackPolys) { const q = Array.from(q0), tb = bbox(q); if (Math.max(tb.maxx - tb.minx, tb.maxz - tb.minz) < 80 || ringLen(q) < 250) continue; /* Runde 246: no ring round a small hard court */ ribbon(ground, q.concat([q[0], q[1]]), 6.5, .02, bigStad((tb.minx + tb.maxx) / 2, (tb.minz + tb.maxz) / 2) ? RED : CINDER); }
  /* Runde 279 (Nutzer: double lines): the same field mapped twice (centres within 15 % of the length, size within 25 %) gets its
     markings, goals and masts only once - from the larger outline; fields of other sizes inside a sports ground stay */
  const fieldsDone = [];
  /* Runde 281 (Nutzer: still double lines - a pitch on the border of two map tiles): the base map cuts a pitch at the tile edge, and each
     tile drew a frame of lines round its own piece. A cut pitch takes the whole outline from our OSM data where there is one, and only the
     tile holding the centre of the field draws it */
  const pc0 = mk(ext0)(0, 0), pc1 = mk(ext0)(ext0, ext0), pX0 = Math.min(pc0[0], pc1[0]), pX1 = Math.max(pc0[0], pc1[0]), pZ0 = Math.min(pc0[1], pc1[1]), pZ1 = Math.max(pc0[1], pc1[1]);
  const pitchFull = WELT === 'heute' ? ((osm && (osm.near || osm.areas)) || []).filter(a => a.kind >= 16 && a.kind < 32) : [];
  for (const q0 of [...pitchPolys].sort((p, r) => Math.abs(ringArea(r)) - Math.abs(ringArea(p)))) {
    let q = q0, cut = false; for (let i = 0; i < q0.length && !cut; i += 2) cut = q0[i] < pX0 - 1 || q0[i] > pX1 + 1 || q0[i + 1] < pZ0 - 1 || q0[i + 1] > pZ1 + 1;
    if (cut) { const o0 = obb(q0); const full = o0 && pitchFull.find(a => o0.cx >= a.minx && o0.cx <= a.maxx && o0.cz >= a.minz && o0.cz <= a.maxz && inPoly(o0.cx, o0.cz, a.ring)); if (!full) continue; q = full.ring; /* Runde 282 (still double): without the whole outline no tile can tell where the field really is - surface yes, lines no */
      const o1 = obb(q); if (!o1 || o1.cx < pX0 || o1.cx >= pX1 || o1.cz < pZ0 || o1.cz >= pZ1) continue; }
    const o = obb(q); if (!o || o.w < 12 || o.d < 8) continue;
    /* Runde 282 (Gadderbaum: two frames, two centre circles): a pitch outline holding a whole other field (at least 40 m long, its centre
       inside, less than 80 % of the area) is the sports ground round it, not a field - no markings, goals or masts of its own */
    { const aq = Math.abs(ringArea(q)); if (pitchPolys.some(r => { if (r === q0 || r === q) return false; const ar = Math.abs(ringArea(r)); if (ar >= aq * .8) return false; const orr = obb(r); return orr && orr.w >= 40 && inPoly(orr.cx, orr.cz, q); })) continue; }
    if (fieldsDone.some(f => Math.hypot(f.cx - o.cx, f.cz - o.cz) < Math.max(6, .15 * f.w) && Math.abs(f.w - o.w) < .25 * f.w && Math.abs(f.d - o.d) < .25 * f.d)) continue; fieldsDone.push(o);
    const ar = Math.abs(ringArea(q)), oval = WELT === 'heute' && o.w > 80 && ar / o.a > 0.72 && ar / o.a < 0.93 && !trackPolys.some(t => inPoly(o.cx, o.cz, t));
    const ins = oval ? 7.5 : 1, L2 = o.w / 2 - ins - (oval ? o.d * 0.25 : 0), D2 = o.d / 2 - ins, P2 = (u, v) => [o.cx + u * o.c - v * o.s, o.cz + u * o.s + v * o.c], Wt = hex('#f2f2ee');
    if (oval) ribbon(ground, Array.from(q).concat([q[0], q[1]]).map((v, i) => i % 2 ? v + (o.cz - v) * (3.6 / (o.d / 2)) : v + (o.cx - v) * (3.6 / (o.w / 2))), 6.5, .02, bigStad(o.cx, o.cz) ? RED : CINDER);
    /* Runde 246 (5 of 20 grounds: a real track the map does not have): a full-size pitch inside a stadium area without a mapped track gets a
       running track round it - straights along the long sides, half circles behind the goals - if the whole ring fits into the stadium area */
    if (WELT === 'heute' && !oval && o.w >= 90 && o.d >= 50 && !trackPolys.some(t => inPoly(o.cx, o.cz, t))) { const st = stadA.find(a => inPoly(o.cx, o.cz, a.ring));
      if (st) { const Rr = o.d / 2 + 5, S = Math.max(8, o.w / 2 - Rr + 10), ring = [];
        for (let k = 0; k <= 12; k++) { const a = -Math.PI / 2 + k / 12 * Math.PI; ring.push(...P2(S + Math.cos(a) * Rr, Math.sin(a) * Rr)); }
        for (let k = 0; k <= 12; k++) { const a = Math.PI / 2 + k / 12 * Math.PI; ring.push(...P2(-S + Math.cos(a) * Rr, Math.sin(a) * Rr)); }
        ring.push(ring[0], ring[1]); let fits = true; for (let i = 0; i < ring.length && fits; i += 2) fits = inPoly(ring[i], ring[i + 1], st.ring) && !fpAt(ring[i], ring[i + 1]);
        if (fits) ribbon(ground, ring, 6.5, .02, bigStad(o.cx, o.cz) ? RED : CINDER); } }
    const line = (u0, v0, u1, v1) => { const a = P2(u0, v0), b = P2(u1, v1); ribbon(ground, [a[0], a[1], b[0], b[1]], 0.35, .03, Wt); };
    line(-L2, -D2, L2, -D2); line(-L2, D2, L2, D2); line(-L2, -D2, -L2, D2); line(L2, -D2, L2, D2); line(0, -D2, 0, D2);
    if (L2 > 30) { const cr = Math.min(9.15, D2 * 0.3), ring = []; for (let k = 0; k <= 16; k++) { const a = k / 16 * Math.PI * 2, p = P2(Math.cos(a) * cr, Math.sin(a) * cr); ring.push(p[0], p[1]); } ribbon(ground, ring, 0.35, .03, Wt);
      const bd = Math.min(20, D2 * 0.6), bl = Math.min(16.5, L2 * 0.3); for (const sg of [-1, 1]) { line(sg * L2, -bd, sg * (L2 - bl), -bd); line(sg * (L2 - bl), -bd, sg * (L2 - bl), bd); line(sg * (L2 - bl), bd, sg * L2, bd); } }
    const op = osmPitch.find(a => o.cx >= a.minx && o.cx <= a.maxx && o.cz >= a.minz && o.cz <= a.maxz && inPoly(o.cx, o.cz, a.ring));
    if (WELT === 'heute' && o.w > 40 && (op ? (op.kind & 8) : o.w > 55 && hashStr('fl' + Math.round(o.cx) + ',' + Math.round(o.cz)) < 0.4)) for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { // floodlight masts at the corners
      const [mx, mz] = P2(su * (o.w / 2 + 1.5), sv * (o.d / 2 + 1.5)); if (fpAt(mx, mz)) continue; ground.box(mx, 0, mz, .22, 17, .22, hex('#8c9096')); obox2(ground, mx, 17, mz, 1.6, .9, .35, o.c, o.s, hex('#e8e8e0'), true); /* Runde 246: slimmer masts */ }
    if (o.w > 40) for (const sg of [-1, 1]) { // football goals at both ends
      const a = P2(sg * L2, -3.6), b = P2(sg * L2, 3.6), m = P2(sg * L2, 0), ux = o.c, uz = o.s;
      ground.box(a[0], 0, a[1], .14, 2.4, .14, Wt); ground.box(b[0], 0, b[1], .14, 2.4, .14, Wt); obox(ground, m[0], 2.3, m[1], .14, .14, 7.3, ux, uz, Wt);
    }
  }
  if (WELT === 'heute') for (const q of stadPolys) { // stands
    const o = obb(q), ar = Math.abs(ringArea(q)); if (!o || ar < 20000 || o.w < 80) continue; /* Runde 241: invented stands on 7 of 20 grounds - only big stadium areas */
    { let built = 0; for (let k = 0; k < 8; k++) { const a2 = k / 8 * Math.PI * 2, uu = Math.cos(a2) * o.w * .42, vv = Math.sin(a2) * o.d * .42; if (fpAt(o.cx + uu * o.c - vv * o.s, o.cz + uu * o.s + vv * o.c)) built++; } if (built >= 2) continue; } // real stands already there (MHPArena: one floated inside)
    const CON = hex('#a7a49c'), SEAT = [hex('#3f5f8f'), hex('#a03a32'), hex('#6d6f72')][Math.floor(hashStr('st' + Math.round(o.cx)) * 3)], ROOFS2 = hex('#d9dbdc');
    // a stand: centre (u, v) in stadium coordinates, length along the side, depth outwards (nu, nv), three tiers stepping back, roof slab
    const stand = (u, v, len, dep, h, alongV, nu, nv) => { const ax = alongV ? -o.s : o.c, az = alongV ? o.c : o.s, W = (uu, vv) => [o.cx + uu * o.c - vv * o.s, o.cz + uu * o.s + vv * o.c];
      const [x0, z0] = W(u, v); if (fpAt(x0, z0)) return;
      for (const [a1, b1] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { const [cx1, cz1] = W(u + (alongV ? b1 * (dep / 2 + 1) : a1 * len / 2), v + (alongV ? a1 * len / 2 : b1 * (dep / 2 + 1))); if (!inPoly(cx1, cz1, q) || roadCells.has(rc(cx1, cz1)) || waterRings.some(wr => inPoly(cx1, cz1, wr))) return; } // wholly inside, never over road or water
      for (let k = 0; k < 3; k++) { const dk = dep * (1 - k / 3), sh = (dep - dk) / 2, [x, z] = W(u + nu * sh, v + nv * sh); obox2(ground, x, h * k / 3, z, len, h / 3, dk, ax, az, k ? SEAT : CON, true); }
      const [rx, rz] = W(u + nu * 0.5, v + nv * 0.5); obox2(ground, rx, h + 3.2, rz, len, .4, dep + 2, ax, az, ROOFS2, true); };
    const big = ar > 40000, L = o.w / 2 - 6, Dd = o.d / 2 - 6;
    stand(0, Dd, o.w * 0.6, 10, 7, false, 0, 1); // main stand on one long side
    if (big) { stand(0, -Dd, o.w * 0.6, 10, 7, false, 0, -1); stand(L, 0, o.d * 0.55, 9, 6, true, 1, 0); stand(-L, 0, o.d * 0.55, 9, 6, true, -1, 0); } }
  // squares and pedestrian zones (Breitscheidplatz …): more people, café tables along the shops, planters
  for (let k = 0; k < plazaPolys.length; k++) {
    const q = plazaPolys[k]; let ax = Infinity, bx = -Infinity, az = Infinity, bz = -Infinity; for (let i = 0; i < q.length; i += 2) { ax = Math.min(ax, q[i]); bx = Math.max(bx, q[i]); az = Math.min(az, q[i + 1]); bz = Math.max(bz, q[i + 1]); }
    const area = Math.abs(ringArea(q)), n = Math.min(60, Math.floor(area / 140));
    for (let i = 0, tries = 0; i < n && tries < n * 4; tries++) {
      const x = ax + rnd() * (bx - ax), z = az + rnd() * (bz - az); if (!inPoly(x, z, q) || fpAt(x, z)) continue;
      const sd = hashStr('pl' + x.toFixed(1) + z.toFixed(1)), near = fpAt(x + 4, z) || fpAt(x - 4, z) || fpAt(x, z + 4) || fpAt(x, z - 4);
      const t = near && near.shop && sd < 0.45 ? 25 : sd < 0.12 ? 24 : (sd < 0.56 ? 18 : 20);
      ground.spr.push(x, z, t === 25 ? 2.6 : t === 24 ? 1.1 : 1.9, t === 25 ? 2.6 : t === 24 ? 1.1 : 1.9, t, sprY(x, z, sd)); i++;
    }
  }
  /* Runde 248: outdoor pools (one rule for all of them). A pool area without mapped water gets a 50 m basin (or smaller to fit); every pool
     gets a light tiled deck, big rectangular ones lane lines; the area is closed by a fence (or a wall, by hash) that collides, with an
     opening wherever a road or path crosses it and at least three openings in all (evenly spread when the map has fewer) */
  if (WPA.length) { const c0 = mk(ext0)(0, 0), c1 = mk(ext0)(ext0, ext0), tx0 = Math.min(c0[0], c1[0]), tx1 = Math.max(c0[0], c1[0]), tz0 = Math.min(c0[1], c1[1]), tz1 = Math.max(c0[1], c1[1]);
    const inT = (x, z) => x >= tx0 && x < tx1 && z >= tz0 && z < tz1, DECK = hex('#dcdad2'), LANE = hex('#3d88ad'), FEN = hex('#8a958f'), FPOST = hex('#4a524e');
    const yAt = (x, z) => TERRAIN_ON ? dzLift(x, z, hAt(x, z)) : 0;
    for (const a of WPA) { let ax = 0, az = 0; const n = a.ring.length / 2; for (let i = 0; i < a.ring.length; i += 2) { ax += a.ring[i]; az += a.ring[i + 1]; } ax /= n; az /= n;
      const own = inT(ax, az); // things of the whole area (invented basin) only in the tile that holds its middle
      if (own && ![...poolRings].some(r => inWPA(r) === a)) { const o = obb(a.ring);
        if (o && o.w >= 30 && o.d >= 22) { const L = Math.min(POOLM.basinL, o.w * .5), W = Math.min(POOLM.basinW, o.d * .45);
          for (const [fu, fv] of [[0, 0], [.2, 0], [-.2, 0], [0, .2], [0, -.2], [.25, .25], [-.25, -.25]]) { const cx = o.cx + o.c * o.w * fu - o.s * o.d * fv, cz = o.cz + o.s * o.w * fu + o.c * o.d * fv;
            const ring = []; for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) ring.push(cx + o.c * u * L / 2 - o.s * v * W / 2, cz + o.s * u * L / 2 + o.c * v * W / 2);
            let ok = true; for (let i = 0; i < 8 && ok; i += 2) for (const t of [0, .5]) { const px = ring[i] * (1 - t) + cx * t, pz = ring[i + 1] * (1 - t) + cz * t; if (!inPoly(px, pz, a.ring) || fpAt(px, pz)) ok = false; }
            if (!ok || fpAt(cx, cz)) continue; const r = Float32Array.from(ring); if (WL() > 0) { waterG.flat([r], POOLF, FREIC); poolG.flat([r], POOLY, FREIC); } else waterG.flat([r], .02, FREIC); map.areas.push({ k: 'w', rings: [r] }); waterRings.push(r); { const pq = [r]; pq.wk = 64; waterPolys.push(pq); } poolRings.add(r); freiRings.add(r); break; } } }
      /* fence along the outline: 2.5 m pieces; gaps at roads/paths, in houses (the entrance building is the border there) and on water */
      const R0 = Array.from(a.ring); if (R0[0] !== R0[R0.length - 2] || R0[1] !== R0[R0.length - 1]) R0.push(R0[0], R0[1]);
      const per = []; let P = 0; for (let i = 0; i + 3 < R0.length; i += 2) { const l = Math.hypot(R0[i + 2] - R0[i], R0[i + 3] - R0[i + 1]); if (l < .05) continue; const dx = (R0[i + 2] - R0[i]) / l, dz = (R0[i + 3] - R0[i + 1]) / l;
        for (let t = 0; t < l; t += 2.5) { const e = Math.min(l, t + 2.5); if (e - t < .3) continue;
          const mx = R0[i] + dx * (t + e) / 2, mz = R0[i + 1] + dz * (t + e) / 2, rd = roadAt(mx, mz); per.push({ mx, mz, dx, dz, l: e - t, s: P + (t + e) / 2, gap: !!(rd && Math.hypot(rd[0] - mx, rd[1] - mz) < rd[4] / 2 + 1.5) || !!fpAt(mx, mz) }); } P += l; }
      if (P < 40) continue;
      let runs = 0; for (let i = 0; i < per.length; i++) if (per[i].gap && !(i ? per[i - 1].gap : per[per.length - 1].gap)) runs++;
      if (runs < 3) { const h0 = hashStr('fb' + Math.round(ax) + ',' + Math.round(az)), want = 3 - runs; for (let k = 0; k < want; k++) { const sc = ((h0 + k / want) % 1) * P; for (const q of per) if (Math.abs(q.s - sc) < 2.6) q.gap = true; } }
      const wall = hashStr('fw' + Math.round(ax) + ',' + Math.round(az)) < .3, WALLC = hex(hashStr('fc' + Math.round(ax)) < .5 ? '#c9bfae' : '#a8664c');
      for (let i = 0; i < per.length; i++) { const q = per[i]; if (q.gap || !inT(q.mx, q.mz) || waterRings.some(r => inPoly(q.mx, q.mz, r))) continue; const y = yAt(q.mx, q.mz), H = wall ? 2.1 : 1.9;
        obox2(ground, q.mx, 0, q.mz, q.l + .04, H, wall ? .3 : .07, q.dx, q.dz, wall ? WALLC : FEN, wall);
        if (!wall) { const px = q.mx - q.dx * q.l / 2, pz = q.mz - q.dz * q.l / 2; ground.box(px, 0, pz, .12, 2.0, .12, FPOST); }
        const ring = []; for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) ring.push(q.mx + q.dx * u * q.l / 2 - q.dz * v * .2, q.mz + q.dz * u * q.l / 2 + q.dx * v * .2);
        collide.push(4, y + H, y - 1, ...ring); } }
    /* Runde 259 (Nutzer: basin walls looked odd - an earth bank): basins of outdoor pools get tiled walls from the deck down to below the
       water (0.5 m inside the outline - the earth bank slopes into the basin - light tiles, a white coping covers the strip) */
    for (const r of freiRings) { const n = r.length / 2, sg = ringArea(r) > 0 ? 1 : -1, wb = POOLF, WALLT = hex('#50b880'), COP = hex('#f2f4f2');
      for (let i = 0; i < n; i++) { const j = (i + 1) % n, ax = r[i * 2], az = r[i * 2 + 1], bx = r[j * 2], bz = r[j * 2 + 1], L = Math.hypot(bx - ax, bz - az); if (L < .05) continue;
        const ux0 = -(bz - az) / L * sg, uz0 = (bx - ax) / L * sg, P = (d, y, x0, z0) => [x0 + ux0 * d, y, z0 + uz0 * d];
        /* Runde 261 (Nutzer: the rims stuck out over the water and hid the tiles): like a real pool - deck and white coping only outside the
           basin outline, from its edge a vertical tiled wall straight down below the water line. The wall is part of the water mesh (outdoor-pool
           colour with the wall code in blue), so the water shader tiles it like the floor. */
        const an = ((Math.atan2(bz - az, bx - ax) % Math.PI) + Math.PI) % Math.PI, WC = [WALLT[0], WALLT[1], Math.round((.05 + .6 * an / Math.PI) * 255) / 255]; /* Runde 263: the wall direction in blue - the shader lays square tiles along it */
        waterG.quad(P(0, wb, ax, az), P(0, wb, bx, bz), P(0, POOLM.copeY, bx, bz), P(0, POOLM.copeY, ax, az), WC, 0, 1, 0); } /* (lit from above: light tiles, not grey) */
      /* Runde 262 (Nutzer: rim not clean - gaps at the corners): coping and deck as strips along every edge plus a wedge at every corner
         (works for L-shaped basins too); the deck narrows where another basin lies close */
      const r0 = r.length > 4 && r[0] === r[r.length - 2] && r[1] === r[r.length - 1] ? r.slice(0, -2) : r, m0 = r0.length / 2, NO = [];
      const other = (x, z) => [...freiRings].some(q => q !== r && inPoly(x, z, q));
      for (let i = 0; i < m0; i++) { const j = (i + 1) % m0, ax = r0[i * 2], az = r0[i * 2 + 1], bx = r0[j * 2], bz = r0[j * 2 + 1], L = Math.hypot(bx - ax, bz - az) || 1; NO.push((bz - az) / L * sg, -(bx - ax) / L * sg); }
      const tri = (a, b, c, col) => { ground.quad(a, b, c, c, col, 0, 1, 0); ground.quad(c, b, a, a, col, 0, 1, 0); }, band = (a, b, c, d2, col) => { ground.quad(a, b, c, d2, col, 0, 1, 0); ground.quad(d2, c, b, a, col, 0, 1, 0); };
      for (let i = 0; i < m0; i++) { const j = (i + 1) % m0, ax = r0[i * 2], az = r0[i * 2 + 1], bx = r0[j * 2], bz = r0[j * 2 + 1], ox = NO[i * 2], oz = NO[i * 2 + 1], mx = (ax + bx) / 2, mz = (az + bz) / 2;
        const dw = !other(mx + ox * POOLM.deck, mz + oz * POOLM.deck) && !other(mx + ox * 1.6, mz + oz * 1.6) ? POOLM.deck : !other(mx + ox * POOLM.deckMid, mz + oz * POOLM.deckMid) ? POOLM.deckMid : POOLM.cope;
        const C0 = POOLM.cope, CY = POOLM.copeY, DY = POOLM.deckY;
        band([ax, CY, az], [bx, CY, bz], [bx + ox * C0, CY, bz + oz * C0], [ax + ox * C0, CY, az + oz * C0], COP);
        if (dw > C0) band([ax + ox * C0, DY, az + oz * C0], [bx + ox * C0, DY, bz + oz * C0], [bx + ox * dw, DY, bz + oz * dw], [ax + ox * dw, DY, az + oz * dw], DECK);
        const px = NO[((i + m0 - 1) % m0) * 2], pz = NO[((i + m0 - 1) % m0) * 2 + 1]; /* corner wedge between the previous edge and this one */
        tri([ax, CY, az], [ax + px * C0, CY, az + pz * C0], [ax + ox * C0, CY, az + oz * C0], COP);
        if (dw > C0) band([ax + px * C0, DY, az + pz * C0], [ax + px * dw, DY, az + pz * dw], [ax + ox * dw, DY, az + oz * dw], [ax + ox * C0, DY, az + oz * C0], DECK); } }
    /* deck and lanes for every pool in this tile */
    for (const r of poolRings) { const R1 = Array.from(r); if (R1[0] !== R1[R1.length - 2] || R1[1] !== R1[R1.length - 1]) R1.push(R1[0], R1[1]); if (!freiRings.has(r)) ribbon(ground, R1, POOLM.garden, POOLM.deckY, DECK); /* outdoor pools: deck drawn outside above (Runde 261) */
      const o = obb(r); if (o && o.w >= 20 && o.d >= 8 && Math.abs(ringArea(r)) > o.w * o.d * .85) { const nl = Math.min(8, Math.floor(o.d / 2.5) - 1);
        for (let k = 1; k <= nl; k++) { const v = -o.d / 2 + k * o.d / (nl + 1), x0 = o.cx - o.c * (o.w / 2 - 2) - o.s * v, z0 = o.cz - o.s * (o.w / 2 - 2) + o.c * v, x1 = o.cx + o.c * (o.w / 2 - 2) - o.s * v, z1 = o.cz + o.s * (o.w / 2 - 2) + o.c * v;
          if (freiRings.has(r) && WL() > 0) ribbon(waterG, [x0, z0, x1, z1], .3, POOLF + .01, LANEF); /* lane lines on the floor */ else ribbon(waterG, [x0, z0, x1, z1], .25, .024 - WL(), LANE); } } } }
  // Street View (Moritzburg, lake shores): banks of lakes and ponds are lined with shrubs and trees, not bare.
  // Only real shores count (tile-cut edges of water polygons are skipped); never on roads, sidewalks or in houses.
  { const c0 = mk(ext0)(0, 0), c1 = mk(ext0)(ext0, ext0), bx0 = Math.min(c0[0], c1[0]) + 3, bx1 = Math.max(c0[0], c1[0]) - 3, bz0 = Math.min(c0[1], c1[1]) + 3, bz1 = Math.max(c0[1], c1[1]) - 3;
    let ns = 0;
    for (const ring of waterRings) {
      const ar = Math.abs(ringArea(ring)); if (ar < 150 || poolRings.has(ring)) continue; // tiny pools and outdoor pools (Runde 248): no bank vegetation
      for (let i = 0; i + 3 < ring.length && ns < 3000; i += 2) {
        const ax = ring[i], az = ring[i + 1], ex = ring[i + 2] - ax, ez = ring[i + 3] - az, L = Math.hypot(ex, ez); if (L < 0.5) continue;
        for (let u = rnd() * 3; u < L; u += 3.2) {
          const px = ax + ex * u / L, pz = az + ez * u / L; if (px < bx0 || px > bx1 || pz < bz0 || pz > bz1) continue;
          let nx = -ez / L, nz = ex / L; if (inPoly(px + nx * 2.5, pz + nz * 2.5, ring)) { nx = -nx; nz = -nz; } // point to the land side
          const d = 1.2 + rnd() * 2.2, x = px + nx * d, z = pz + nz * d;
          if (hashStr(Math.floor(x / 18) + '/' + Math.floor(z / 18)) < 0.2) continue; // open spots (jetties, beaches)
          const rd = roadAt(x, z); if (rd && Math.hypot(rd[0] - x, rd[1] - z) < rd[4] / 2 + 2.8) continue;
          if (paved.has(rc(x, z)) || fpAt(x, z) || fpAt(x + nx * 4, z + nz * 4)) continue;
          if (rnd() < 0.22) tree(ground, x + nx * 1.5, z + nz * 1.5, 1.1 + rnd() * 0.6, rnd);
          else shrub(ground, x, z, 1.0 + rnd() * .5, 1.2 + rnd() * .9, SHRUB[Math.floor(rnd() * SHRUB.length)]);
          ns++;
        }
      }
    }
  }
  for (let i = 0, nbk = 0; i < bankCand.length && nbk < 2500; i += 2) { // bushes and trees along streams
    const x = bankCand[i] + (rnd() - .5), z = bankCand[i + 1] + (rnd() - .5);
    if (hashStr(Math.floor(x / 16) + '|' + Math.floor(z / 16)) < 0.25 || nearRoad(x, z) || paved.has(rc(x, z)) || fpAt(x, z)) continue;
    if (rnd() < 0.25) treeCand.push(x, z, 1.1 + rnd() * .6); else shrub(ground, x, z, .9 + rnd() * .5, 1.1 + rnd() * .8, SHRUB[Math.floor(rnd() * SHRUB.length)]);
    nbk++;
  }
  bauP(0.5, 'Pflanze Bäume');
  // Google 3D (Black Forest, Harz …): forests in Central Europe are mostly dark conifers; parks, gardens and streets mostly broadleaf.
  // Which forest is which is not in the free data, so forests get ~60 % conifers (German forest statistics), elsewhere ~8 %.
  const forestCells = new Map(), fk = (x, z) => Math.floor(x / 20) * 100003 + Math.floor(z / 20);
  for (const ring of forestRings) {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < ring.length; i += 2) { x0 = Math.min(x0, ring[i]); x1 = Math.max(x1, ring[i]); z0 = Math.min(z0, ring[i + 1]); z1 = Math.max(z1, ring[i + 1]); }
    // big forests (> 20 ha) are mostly managed conifer forest; small woods in and around towns (Großer Garten Dresden) mostly broadleaf
    const share = Math.abs(ringArea(ring)) > 200000 ? 0.6 : 0.2;
    const inPark = (x, z) => parkRings.some(q => inPoly(x, z, q)); // woods inside city parks are planted broadleaf
    for (let x = Math.floor(x0 / 20) * 20 + 10; x < x1; x += 20) for (let z = Math.floor(z0 / 20) * 20 + 10; z < z1; z += 20) if (inPoly(x, z, ring)) forestCells.set(fk(x, z), inPark(x, z) ? 0.1 : Math.max(share, forestCells.get(fk(x, z)) || 0));
  }
  if (MED) { // Runde 165: the land between the settlements is wood, with clearings (smooth noise on a 160 m grid)
    const vn = MED.vn, P = MED.ponds, [bx0, bz0, bx1, bz1] = MED.box;
    for (let x = bx0 + 4; x < bx1; x += 9) for (let z = bz0 + 4; z < bz1; z += 9) { const jx = x + (rnd() - .5) * 7, jz = z + (rnd() - .5) * 7;
      if (vn(jx, jz) < .42 || MED.townD(jx, jz) < 1.2 || MED.near(jx, jz, 55)) continue; let wet = false; for (let k = 0; k < P.length; k += 3) if (Math.abs(P[k] - jx) < P[k + 2] && Math.abs(P[k + 1] - jz) < P[k + 2]) wet = true; if (wet) continue;
      treeCand.push(jx, jz, 1.2 + rnd() * .8); }
    for (const h of HAMLETS) BURG_CLR.push(h.x, h.z); }
  // keep phones fast: at most ~18000 sprite trees per tile; thinned trees get larger crowns to keep the canopy closed
  const step = Math.max(1, Math.ceil(treeCand.length / 3 / 18000)), grow = Math.sqrt(step); // sprites: 4 vertices per tree
  const pitchBB = pitchPolys.map(q => Object.assign({ ring: q }, bbox(q))).concat(osmPitch), onPitch = (x, z) => pitchBB.some(a => x >= a.minx && x <= a.maxx && z >= a.minz && z <= a.maxz && inPoly(x, z, a.ring)); /* Runde 246: no trees on pitches */
  for (let i = 0; i < treeCand.length; i += 3 * step) {
    const x = treeCand[i], z = treeCand[i + 1];
    if (onPitch(x, z) || pwAt(x, z)) continue; /* Runde 555: no trees under power lines */
    if (roadCells.has(rc(x, z)) || fpAt(x, z) || fpAt(x + 2.5, z) || fpAt(x - 2.5, z) || fpAt(x, z + 2.5) || fpAt(x, z - 2.5)) continue;
    const ts = Math.min(3, treeCand[i + 2] * grow);
    // the dark shadow under each crown (Google 3D Großer Garten: closed canopy) is drawn by the sprite shader, see sprites.js
    tree(ground, x, z, ts, rnd, rnd() < (forestCells.get(fk(x, z)) || 0.08));
  }
  // water mask (phone test: trees and bushes in the middle of lakes and rivers): the 10 m tree map, scattering and bank
  // planting don't know the exact shore, so every tree, bush and prop is checked once more against lakes (islands kept) and rivers
  { const wb = waterPolys.map(pl => { let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; const r = pl[0];
      for (let i = 0; i < r.length; i += 2) { a = Math.min(a, r[i]); b = Math.max(b, r[i]); c = Math.min(c, r[i + 1]); d = Math.max(d, r[i + 1]); } return [a, b, c, d]; });
    const lineCells = new Map(), lk = (x, z) => Math.floor(x / 10) * 100003 + Math.floor(z / 10);
    for (let k = 0; k < waterLines.length; k += 2) { const line = waterLines[k], w = waterLines[k + 1];
      for (let i = 0; i + 3 < line.length; i += 2) { const seg = [line[i], line[i + 1], line[i + 2], line[i + 3], w / 2 + 0.6];
        const n = Math.ceil(Math.hypot(line[i + 2] - line[i], line[i + 3] - line[i + 1]) / 5) + 1;
        for (let j = 0; j <= n; j++) { const x = line[i] + (line[i + 2] - line[i]) * j / n, z = line[i + 1] + (line[i + 3] - line[i + 1]) * j / n;
          for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const key = (Math.floor(x / 10) + a) * 100003 + Math.floor(z / 10) + b; let arr = lineCells.get(key); if (!arr) lineCells.set(key, arr = []); if (arr[arr.length - 1] !== seg) arr.push(seg); } } } }
    const wet = (x, z) => {
      for (let i = 0; i < waterPolys.length; i++) { const bb = wb[i]; if (x < bb[0] || x > bb[1] || z < bb[2] || z > bb[3]) continue;
        const pl = waterPolys[i]; if (inPoly(x, z, pl[0])) { let island = false; for (let h = 1; h < pl.length; h++) if (inPoly(x, z, pl[h])) { island = true; break; } if (!island) return true; } }
      const segs = lineCells.get(lk(x, z));
      if (segs) for (const [ax, az, bx, bz, r] of segs) { const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
        if ((ax + dx * t - x) ** 2 + (az + dz * t - z) ** 2 < r * r) return true; }
      return false;
    };
    if (waterPolys.length || waterLines.length) { const S = ground.spr, out = []; for (let i = 0; i < S.length; i += 6) if (!wet(S[i], S[i + 1])) for (let k = 0; k < 6; k++) out.push(S[i + k]); ground.spr = out; }
    if (poolRings.size) { const PB = [...poolRings].map(r => [r, bbox(r)]), near = (x, z) => PB.some(([r, b]) => { const m = POOLM.tree + .5; if (x < b.minx - m || x > b.maxx + m || z < b.minz - m || z > b.maxz + m) return false; if (inPoly(x, z, r)) return true;
        for (let i = 0; i < r.length; i += 2) { const j = (i + 2) % r.length, ex = r[j] - r[i], ez = r[j + 1] - r[i + 1], l2 = ex * ex + ez * ez || 1, t = Math.max(0, Math.min(1, ((x - r[i]) * ex + (z - r[i + 1]) * ez) / l2)); if ((r[i] + ex * t - x) ** 2 + (r[i + 1] + ez * t - z) ** 2 < POOLM.tree * POOLM.tree) return true; } return false; });
      const S = ground.spr, out = []; for (let i = 0; i < S.length; i += 6) if (!near(S[i], S[i + 1])) for (let k = 0; k < 6; k++) out.push(S[i + k]); ground.spr = out; } /* Runde 248: no trees or shrubs on the pool deck */
  }
  bauP(0.51, 'Fülle Wasser');
  const wfield = ground.wfSnap = waterPolys.length || waterLines.length ? waterField(waterPolys, waterLines, mk(ext0), { green: greenPolys, urban: resPolys.concat(indPolys, plazaPolys).map(p => [p]), blds: fpItems.map(it => [it.p]), paved: (x, z) => paved.has(rc(x, z)) || nearRoad(x, z), dryLines, dryPolys, bridgeDry, bridgeOut: BROUT.map(b => [b[4]]), frei: [...freiRings], bedG }, ground) : null;
  /* Runde 335: one lookup into the 2 m water raster (value > 0: water; deeper values further from the bank) - was written out six times */
  const wfD = (x, z) => { const f = wfield; if (!f) return 0; const gx = Math.floor((x - f.x0) / f.c), gz = Math.floor((z - f.z0) / f.c); return gx >= 0 && gz >= 0 && gx < f.w && gz < f.h ? f.data[(gz * f.w + gx) * 2] : 0; };
  const hWT = (x, z) => lvField(wfield, x, z); /* Runde 454: the level raster of the water field */
  bauP(0.57, 'Säe Wiesen');
  if (TERRAIN_ON) meadow(ground, mk(ext0), wfield); // base ground of the tile, cut out where the (lowered) water is
  /* Runde 267 (Nutzer, Bethel: a tree on the water): a tree or bush whose spot lies in a water cell of the 2 m raster stood at land height over the
     lowered water (the map outline of the pond and the raster shore differ by up to a cell) - such plants go */
  if (wfield && TERRAIN_ON) { const f = wfield, S = ground.spr, out = [], wc = (x, z) => wfD(x, z) > 0;
    /* Runde 269 (still one at the Gadderbaum pond): also within 1.2 m of a water cell - the smoothed bank ends there and the tree stood over the water */
    for (let i = 0; i < S.length; i += 6) { const x = S[i], z = S[i + 1]; if (wc(x, z) || wc(x + 1.2, z) || wc(x - 1.2, z) || wc(x, z + 1.2) || wc(x, z - 1.2)) continue; for (let k = 0; k < 6; k++) out.push(S[i + k]); } ground.spr = out; }
  // land areas lying on open water (tidal flats, reed, beaches in the river - phone test Hamburg: boats in a meadow) sink to the water
  // level with the water, so they never cover it; streets, paths, piers and bridges keep their height (checked per drape piece)
  if (wfield && wfield.loops) { // shore outline for the area layers (park, lawn, forest...): cut exactly there, nothing of them on the water
    const f = wfield, grid = new Map(), K = 24;
    for (const { ring: r } of f.loops) for (let a = 0, n = r.length / 2; a < n; a++) { const b = (a + 1) % n, ax = r[a * 2], az = r[a * 2 + 1], bx = r[b * 2], bz = r[b * 2 + 1];
      for (let i = Math.floor(Math.min(ax, bx) / K); i <= Math.floor(Math.max(ax, bx) / K); i++) for (let j = Math.floor(Math.min(az, bz) / K); j <= Math.floor(Math.max(az, bz) / K); j++) { const k = i * 100003 + j; let l = grid.get(k); if (!l) grid.set(k, l = []); l.push(ax, az, bx, bz); } }
    ground.shore = { grid, K, nw: f.nw, wet: (x, z) => { const n = nwTest(f.nw, x, z); return n !== null ? n : wfD(x, z) > 0; } }; }
  if (wfield && WL() > 0) { const f = wfield; ground.sinkAt = (x, z) => wfD(x, z) > 4 ? Math.max(0, Math.min(12, hAt(x, z) - lvField(f, x, z) + WL() + .05)) /* Runde 454 */ : 0; ground.sinkAt.depth = WL() + .05; }
  if (wfield) { const f = wfield; for (let z = 0; z < f.h; z += 2) for (let x = 0; x < f.w; x += 2) if (f.m[z * f.w + x] & 1) wetCells.add(wk(f.x0 + (x + .5) * f.c, f.z0 + (z + .5) * f.c)); delete wfield.m; }
  // boats: along both sides of jetties and at quays with open water in front (harbours, marinas, city rivers)
  { const BCOL = [3, 3, 3, 3, 4, 6, 1, 12]; let nb = 0;
    const PL = [...poolRings], nearPool = (x, z) => PL.some(r => nearRing(x, z, r, POOLM.boat)), boatType = r => r < .45 ? 8 : r < .85 ? 9 : 10, isWater = (x, z) => wfD(x, z) > 6;
    const isWet = (x, z) => wfD(x, z) > 0;
    const onDeck = (px, pz) => { for (let q = 0; q < pierLines.length; q += 2) { const l = pierLines[q], ww = pierLines[q + 1];
        if (!(ww > 0)) { if (inPoly(px, pz, l)) return true; continue; }
        for (let i = 0; i + 3 < l.length; i += 2) { const ax = l[i], az = l[i + 1], ex = l[i + 2] - ax, ez = l[i + 3] - az, qq = Math.max(0, Math.min(1, ((px - ax) * ex + (pz - az) * ez) / (ex * ex + ez * ez || 1))); if (Math.hypot(ax + ex * qq - px, az + ez * qq - pz) < ww / 2 + .1) return true; } }
      return false; };
    for (let k = 0; k < pierLines.length; k += 2) { const line = pierLines[k], w = pierLines[k + 1] || 2.4;
      const big = w < 0; sampleLineDir(line, big ? 22 : 5.2, (x, z, dx, dz) => { for (const sd of [-1, 1]) { if (nb > 700 || rnd() < (big ? .55 : .15)) continue; /* marinas: boats side by side (Google Greetsiel) */ const t = big ? (rnd() < .7 ? 10 : 8) : rnd() < .6 ? 8 : 9, o = (pierLines[k + 1] > 0 ? w / 2 : 0) + (t === 8 ? 1.6 : t === 10 ? 2.6 : 1.9), bx = x - dz * o * sd, bz = z + dx * o * sd;
        if (!isWater(bx, bz) || nearPool(bx, bz)) continue; /* Runde 259: no boats in pools */
        { // the whole hull on open water: off every deck (lines and areas, also the other arms of a T- or E-shaped jetty) and clear of
          // the boats already moored (phone test: boats lying across the jetty and in each other)
          const L2 = t === 8 ? 2.8 : t === 10 ? 7 : 3.8, ex = dx * L2, ez = dz * L2, o2 = t === 8 ? .8 : t === 10 ? 1.6 : 1.0; let bad = false;
          for (const [px, pz] of [[bx, bz], [bx + ex, bz + ez], [bx - ex, bz - ez], [bx + dz * o2, bz - dx * o2], [bx - dz * o2, bz + dx * o2], [bx + ex * .5 + dz * o2, bz + ez * .5 - dx * o2], [bx - ex * .5 - dz * o2, bz - ez * .5 + dx * o2]])
            if (!isWet(px, pz) || onDeck(px, pz)) { bad = true; break; }
          if (!bad) for (let q = cars.length - 6; q >= 0; q -= 6) { if (cars[q + 3] < 8) continue; const lq = cars[q + 3] === 10 ? 7 : 3.4; if (Math.hypot(cars[q] - bx, cars[q + 1] - bz) < (L2 + lq) * .55 + 1.2) { bad = true; break; } }
          if (bad) continue; }
        cars.push(bx, bz, Math.atan2(dx, dz) + (rnd() < .5 ? Math.PI : 0), t, BCOL[Math.floor(rnd() * BCOL.length)], rnd()); nb++; } }); }
    if (wfield) { const f = wfield;
      for (let z = 1; z < f.h - 1; z++) for (let x = 1; x < f.w - 1; x++) { const i = z * f.w + x; if (f.data[i * 2] !== 0 || f.data[i * 2 + 1] !== 255) continue; // hard shore cell (land)
        if (hashStr('bq' + Math.floor(x / 9) + '/' + Math.floor(z / 9)) > .1 || nb > 400) continue;
        for (const [ux, uz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const j = (z + uz * 4) * f.w + x + ux * 4, j2 = (z + uz * 8) * f.w + x + ux * 8;
          if (z + uz * 8 < 0 || z + uz * 8 >= f.h || x + ux * 8 < 0 || x + ux * 8 >= f.w || f.data[j * 2] < 12 || f.data[j2 * 2] < 28) continue;
          const t = boatType(hashStr('bt' + i)), off = t === 10 ? 4 : 2.6, wx = f.x0 + (x + .5) * f.c + ux * off, wz = f.z0 + (z + .5) * f.c + uz * off; if (nearPool(wx, wz)) continue; /* Runde 259; Runde 262: also beside the basin (Gadderbaum: boats at its edge) */
          if (cars.length) { let close = false; for (let q = cars.length - 6; q >= Math.max(0, cars.length - 60); q -= 6) if (cars[q + 3] >= 8 && Math.hypot(cars[q] - wx, cars[q + 1] - wz) < 14) { close = true; break; } if (close) break; }
          cars.push(wx, wz, Math.atan2(uz, -ux) * 0 + (ux !== 0 ? 0 : Math.PI / 2), t, t === 10 ? 3 : BCOL[Math.floor(hashStr('bc' + i) * BCOL.length)], hashStr('bs' + i)); nb++; break; } } } }
  bauP(0.57, 'Spanne Brückendecks');
  { // underpass troughs of this tile and its neighbours (found before the build, see detectDips)
    const c0 = mk(ext0)(0, 0), c1 = mk(ext0)(ext0, ext0), bx0 = Math.min(c0[0], c1[0]) - 80, bx1 = Math.max(c0[0], c1[0]) + 80, bz0 = Math.min(c0[1], c1[1]) - 80, bz1 = Math.max(c0[1], c1[1]) + 80;
    ground.dips = glow.dips = dipsIn(bx0, bz0, bx1, bz1); ground.walls = true; if (OPENU.length && LASER()) ground.uw = OPENU.map(([l, hw]) => [l, hw]); /* Runde 415: walls of the open underpasses */
    // tunnel mouths (Runde 79): a dark opening in a concrete frame where a one-sided trough meets the ground
    for (const d of ground.dips) { if (!(d.F < 0) || d.x < bx0 || d.x > bx1 || d.z < bz0 || d.z > bz1) continue;
      const fr = hex('#9c9a94'), H = 5.2; // Runde 80: a frame - the tunnel tube behind it is drawn and driven by the game
      if (d.lz) { obox(ground, d.x + d.ux * .5, H, d.z + d.uz * .5, 1.0, 1.2, d.hw * 2 + 1.2, d.ux, d.uz, fr); for (const sd of [-1, 1]) obox(ground, d.x + d.ux * .5 - d.uz * sd * (d.hw + .3), -.2, d.z + d.uz * .5 + d.ux * sd * (d.hw + .3), 1.0, H + .2, .6, d.ux, d.uz, fr); continue; } /* Runde 426: on the laser ground the mouth stands on the ramp the laser shows */
      obox(ground, d.x + d.ux * .5, -d.D + H, d.z + d.uz * .5, 1.0, d.D - H + .05, d.hw * 2 + 1.2, d.ux, d.uz, fr); // header above the opening
      for (const sd of [-1, 1]) obox(ground, d.x + d.ux * .5 - d.uz * sd * (d.hw + .3), -d.D - .2, d.z + d.uz * .5 + d.ux * sd * (d.hw + .3), 1.0, d.D + .2, .6, d.ux, d.uz, fr); } }
  if (STS.lines) post({ type: 'info', msg: 'STRBREITE ' + JSON.stringify(STS) });
  /* Runde 325 (Nutzer, Lübeck Holstenbrücke: the bridge's surface lay at another angle than its other parts and cut the carriageway): the lines
     of one bridge (carriageway, cycle path, footways) each had their own deck profile; the outline of the whole bridge (man_made=bridge) took
     one here, another there. Inside an outline every deck follows its main line (the widest): each end takes the main deck's height across
     from it - one plane for the whole bridge */
  const ENDC = new Map(); if (brRings.length) for (let j = 0; j < spanSegs.length; j += 7) if ((spanKind[j / 7] || 0) > 0) for (const k of [Math.round(spanSegs[j] * 2) + ',' + Math.round(spanSegs[j + 1] * 2), Math.round(spanSegs[j + 2] * 2) + ',' + Math.round(spanSegs[j + 3] * 2)]) ENDC.set(k, (ENDC.get(k) || 0) + 1);
  let DSG = null; /* Runde 481: street pieces in a grid, built when the first bridge outline asks */
  if (brRings.length && spanSegs.length) for (const r of brRings) { let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; for (let i = 0; i < r.length; i += 2) { a = Math.min(a, r[i]); b = Math.max(b, r[i]); c = Math.min(c, r[i + 1]); d = Math.max(d, r[i + 1]); }
    const inS = []; for (let i = 0; i < spanSegs.length; i += 7) { const mx = (spanSegs[i] + spanSegs[i + 2]) / 2, mz = (spanSegs[i + 1] + spanSegs[i + 3]) / 2; if (mx >= a && mx <= b && mz >= c && mz <= d && inPoly(mx, mz, r)) inS.push(i); }
    if (!inS.length) continue; let kMax = 0; for (const i of inS) kMax = Math.max(kMax, spanKind[i / 7] || 0); /* the main line: carriageway before track before path */
    /* Runde 426 (Nutzer, Bielefeld Arndtstrasse: grey wedges up to 12 m over the railway bridge): the expressway deck crossing high over the
       outline of the railway bridge was taken for its main line - the outline lay at the expressway's height and fell to the ground beyond it.
       A kind of deck that covers less of the outline (length x width) than another and lies more than 3 m above or below it crosses over or
       under the bridge: it is no part of it (neither main line nor levelled to it) */
    { const AK = new Map(), HK = new Map(); for (const i of inS) { const k = spanKind[i / 7] || 0, L = Math.hypot(spanSegs[i + 2] - spanSegs[i], spanSegs[i + 3] - spanSegs[i + 1]), w = L * Math.abs(spanSegs[i + 4]); AK.set(k, (AK.get(k) || 0) + w); const hk = HK.get(k) || [0, 0]; hk[0] += w * (spanSegs[i + 5] + spanSegs[i + 6]) / 2; hk[1] += w; HK.set(k, hk); }
      let kDom = kMax; for (const [k, v] of AK) if (k > 0 && v > (AK.get(kDom) || 0)) kDom = k;
      if (kDom !== kMax) { const hOf = k => { const v = HK.get(k); return v && v[1] ? v[0] / v[1] : 0; }; const hd = hOf(kDom);
        const off = new Set(); for (const [k] of AK) if (k > 0 && k !== kDom && Math.abs(hOf(k) - hd) > 3) off.add(k);
        if (off.has(kMax)) { for (let q = inS.length - 1; q >= 0; q--) if (off.has(spanKind[inS[q] / 7] || 0)) inS.splice(q, 1); kMax = 0; for (const i of inS) kMax = Math.max(kMax, spanKind[i / 7] || 0); } } }
    const main = inS.filter(i => (spanKind[i / 7] || 0) === kMax);
    /* beyond the free ends of the main line the outline lies on the ground (under the road there), not on the end height of the deck (an end cut at the tile edge is not free: the bridge goes on in the next tile) */
    const freeEnd = (x, z, self) => Math.min(Math.abs(x - tb[0]), Math.abs(x - tb[2]), Math.abs(z - tb[1]), Math.abs(z - tb[3])) > .5 && (ENDC.get(Math.round(x * 2) + ',' + Math.round(z * 2)) || 0) <= 1; /* free: no other deck piece at all goes on there (Köln: a track going on outside the outline) */
    /* Runde 481 (Ladezeit: ~0.17 s of a Köln tile - every piece in a big station outline asked every main piece): the nearest main piece is
       searched in a 16 m grid, ring by ring until no farther cell can hold a nearer one; equal distances go to the earlier piece as before */
    const MG = new Map(), MC = 16; main.forEach((i, mi) => { for (let gx = Math.floor(Math.min(spanSegs[i], spanSegs[i + 2]) / MC); gx <= Math.floor(Math.max(spanSegs[i], spanSegs[i + 2]) / MC); gx++) for (let gz = Math.floor(Math.min(spanSegs[i + 1], spanSegs[i + 3]) / MC); gz <= Math.floor(Math.max(spanSegs[i + 1], spanSegs[i + 3]) / MC); gz++) { const k = gx * 100003 + gz; let l = MG.get(k); if (!l) MG.set(k, l = []); l.push(mi); } });
    const mainSet = new Set(main), mSeen = new Int32Array(main.length); let mStamp = 0;
    const mainH = (x, z) => { let bm = -1, bd = Infinity, bq0 = 0, bq = 0, seen = 0; mStamp++; const cx = Math.floor(x / MC), cz = Math.floor(z / MC);
      for (let r = 0; seen < main.length; r++) { for (let gx = cx - r; gx <= cx + r; gx++) for (let gz = cz - r; gz <= cz + r; gz++) { if (Math.max(Math.abs(gx - cx), Math.abs(gz - cz)) !== r) continue; const l = MG.get(gx * 100003 + gz); if (!l) continue;
          for (const mi of l) { if (mSeen[mi] === mStamp) continue; mSeen[mi] = mStamp; seen++; const i = main[mi], ex = spanSegs[i + 2] - spanSegs[i], ez = spanSegs[i + 3] - spanSegs[i + 1], L2 = ex * ex + ez * ez || 1, q0 = ((x - spanSegs[i]) * ex + (z - spanSegs[i + 1]) * ez) / L2, q = Math.max(0, Math.min(1, q0)), dd = Math.hypot(spanSegs[i] + ex * q - x, spanSegs[i + 1] + ez * q - z);
            if (dd < bd || (dd === bd && mi < bm)) { bd = dd; bm = mi; bq0 = q0; bq = q; } } }
        if (bm >= 0 && bd < r * MC) break; }
      if (bm < 0) return null; const i = main[bm], best = spanSegs[i + 5] + (spanSegs[i + 6] - spanSegs[i + 5]) * bq, out = (bq0 < 0 && freeEnd(spanSegs[i], spanSegs[i + 1], i)) || (bq0 > 1 && freeEnd(spanSegs[i + 2], spanSegs[i + 3], i));
      return out && hAt(x, z) > best - 2 ? null : best; }; /* beyond a free end on low ground (> 2 m below the end: Köln Rhine bank) the outline keeps the end height */
    for (const i of inS) { if (mainSet.has(i)) continue; const h0 = mainH(spanSegs[i], spanSegs[i + 1]), h1 = mainH(spanSegs[i + 2], spanSegs[i + 3]); if (h0 !== null) spanSegs[i + 5] = h0; if (h1 !== null) spanSegs[i + 6] = h1; }
    /* Runde 328 (Bielefeld Ostwestfalendamm at Brackwede: the outline of the viaduct covers both carriageways, but where it begins only one of them
       is on the bridge yet - the other runs on the ground inside the outline, and the outline hung over it as a slab at deck height): along a
       street on the ground that runs alongside the main line (same direction) the outline lies on the ground; streets crossing under keep the deck */
    /* Runde 481 (Ladezeit: ~0.18 s of a Köln tile - every bridge outline went through every street piece): the street pieces in a 32 m grid
       (once per tile); an outline takes the pieces of the cells its box covers, in the order of the lines - the same pieces, the same order */
    if (!DSG) { DSG = new Map(); for (let li = 0; li < drvLines.length; li++) { const l = drvLines[li], hw = (drvA[li] || 3) + 1; for (let k = 0; k + 3 < l.length; k += 2) for (let gx = Math.floor((Math.min(l[k], l[k + 2]) - hw) / 32); gx <= Math.floor((Math.max(l[k], l[k + 2]) + hw) / 32); gx++) for (let gz = Math.floor((Math.min(l[k + 1], l[k + 3]) - hw) / 32); gz <= Math.floor((Math.max(l[k + 1], l[k + 3]) + hw) / 32); gz++) { const q = gx * 100003 + gz; let v = DSG.get(q); if (!v) DSG.set(q, v = []); v.push(li * 1048576 + k); } } }
    const DSC = new Set(); for (let gx = Math.floor(a / 32); gx <= Math.floor(b / 32); gx++) for (let gz = Math.floor(c / 32); gz <= Math.floor(d / 32); gz++) for (const q of (DSG.get(gx * 100003 + gz) || [])) DSC.add(q);
    const par = []; for (const code of [...DSC].sort((p, q) => p - q)) { const li = Math.floor(code / 1048576), k = code - li * 1048576, l = drvLines[li], hw = (drvA[li] || 3) + 1; { const x0 = l[k], z0 = l[k + 1], x1 = l[k + 2], z1 = l[k + 3]; if (Math.max(x0, x1) < a - hw || Math.min(x0, x1) > b + hw || Math.max(z0, z1) < c - hw || Math.min(z0, z1) > d + hw) continue;
        const ex = x1 - x0, ez = z1 - z0, sl = Math.hypot(ex, ez); if (sl < .5) continue; const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
        if (main.some(i => { const fx = spanSegs[i + 2] - spanSegs[i], fz = spanSegs[i + 3] - spanSegs[i + 1], fl = Math.hypot(fx, fz) || 1; if (Math.abs((ex * fx + ez * fz) / (sl * fl)) < .85) return false; const q = Math.max(0, Math.min(1, ((mx - spanSegs[i]) * fx + (mz - spanSegs[i + 1]) * fz) / (fl * fl))); return Math.hypot(spanSegs[i] + fx * q - mx, spanSegs[i + 1] + fz * q - mz) < 40; })) par.push(x0, z0, x1, z1, hw); } }
    OUTL.push({ r, bb: [a, b, c, d], mainH, par, ins: inS.slice() }); }
  /* Runde 430: the deck height under bridge spans, built once (the grid and the street ribbons need it before the grid is thinned) */
  const deckAt = spanSegs.length ? (() => { const SG = new Map(), C = 8;
    for (let i = 0; i < spanSegs.length; i += 7) { const r = Math.abs(spanSegs[i + 4]); for (let gx = Math.floor((Math.min(spanSegs[i], spanSegs[i + 2]) - r) / C); gx <= Math.floor((Math.max(spanSegs[i], spanSegs[i + 2]) + r) / C); gx++) for (let gz = Math.floor((Math.min(spanSegs[i + 1], spanSegs[i + 3]) - r) / C); gz <= Math.floor((Math.max(spanSegs[i + 1], spanSegs[i + 3]) + r) / C); gz++) { const k = gx * 100003 + gz; let l = SG.get(k); if (!l) SG.set(k, l = []); l.push(i); } }
    return (x, z) => { const l = SG.get(Math.floor(x / C) * 100003 + Math.floor(z / C)); if (!l) return null; let best = null;
      for (const i of l) { const ex = spanSegs[i + 2] - spanSegs[i], ez = spanSegs[i + 3] - spanSegs[i + 1], L2 = ex * ex + ez * ez || 1, q = Math.max(0, Math.min(1, ((x - spanSegs[i]) * ex + (z - spanSegs[i + 1]) * ez) / L2));
        if (Math.hypot(x - spanSegs[i] - ex * q, z - spanSegs[i + 1] - ez * q) < Math.abs(spanSegs[i + 4]) - 1.6) { const h = spanSegs[i + 5] + (spanSegs[i + 6] - spanSegs[i + 5]) * q; if (best === null || h < best) best = h; } } return best; }; })() : null;
  /* Runde 433: the deck a line on a bridge belongs to - the deck whose centre line runs through the point (within 1.5 m; of several the
     nearest), so a line never takes the deck of a bridge crossing over or under it */
  const deckOwn = spanSegs.length ? (() => { const SG = new Map(), C = 8;
    for (let i = 0; i < spanSegs.length; i += 7) for (let gx = Math.floor((Math.min(spanSegs[i], spanSegs[i + 2]) - 2) / C); gx <= Math.floor((Math.max(spanSegs[i], spanSegs[i + 2]) + 2) / C); gx++) for (let gz = Math.floor((Math.min(spanSegs[i + 1], spanSegs[i + 3]) - 2) / C); gz <= Math.floor((Math.max(spanSegs[i + 1], spanSegs[i + 3]) + 2) / C); gz++) { const k = gx * 100003 + gz; let l = SG.get(k); if (!l) SG.set(k, l = []); l.push(i); }
    return (x, z) => { const l = SG.get(Math.floor(x / C) * 100003 + Math.floor(z / C)); if (!l) return null; let best = null, bd = 1.5;
      for (const i of l) { const ex = spanSegs[i + 2] - spanSegs[i], ez = spanSegs[i + 3] - spanSegs[i + 1], L2 = ex * ex + ez * ez || 1, q = Math.max(0, Math.min(1, ((x - spanSegs[i]) * ex + (z - spanSegs[i + 1]) * ez) / L2)), d = Math.hypot(x - spanSegs[i] - ex * q, z - spanSegs[i + 1] - ez * q) + (spanSegs[i + 4] < 0 ? .5 : 0);
        if (d < bd) { bd = d; best = spanSegs[i + 5] + (spanSegs[i + 6] - spanSegs[i + 5]) * q; } } return best; }; })() : null;
  /* Runde 434: the ends of decks (a point of the span net no other piece continues from; [x, z, deck height, lift of a line on it]) */
  const deckEnds = []; if (spanSegs.length) { const cnt = new Map(), key = (x, z) => Math.round(x * 2) + ',' + Math.round(z * 2);
    for (let i = 0; i < spanSegs.length; i += 7) for (const e of [0, 1]) { const k = key(spanSegs[i + e * 2], spanSegs[i + 1 + e * 2]); cnt.set(k, (cnt.get(k) || 0) + 1); }
    for (let i = 0; i < spanSegs.length; i += 7) { if (spanSegs[i + 4] < 0) continue; for (const e of [0, 1]) { const x = spanSegs[i + e * 2], z = spanSegs[i + 1 + e * 2]; if (cnt.get(key(x, z)) === 1) { const ox = x - spanSegs[i + (1 - e) * 2], oz = z - spanSegs[i + 1 + (1 - e) * 2], ol = Math.hypot(ox, oz) || 1; deckEnds.push([x, z, spanSegs[i + 5 + e], spanKind[i / 7] === 2 ? .2 : .06, ox / ol, oz / ol, spanSegs[i + 4]]); } } } }
  /* Runde 442 (Nutzer, Unterführung Stapenhorststraße: "Fehler unter der Unterführung"): the walls of an open underpass and their grass top
     (Runde 415) ran on to where the levelled strip ends - under the rail bridge that was across the other carriageway, and the top lay
     1.1-1.4 m over it. A wall and its top end before any other street (2 m wide or more; a wall of a footway beside the road stood on the
     road) and at the edge of this tile (the neighbour's streets are unknown here) */
  if (ground.walls && ground.uw && ground.ribs) { const SG = new Map(), C2 = 16;
    for (const r of ground.ribs) { if (r[4] === 1 || r[1] < 2) continue; const L = r[0], hw = r[1] / 2; for (let i = 0; i + 3 < L.length; i += 2) { const sg = [L[i], L[i + 1], L[i + 2], L[i + 3], hw];
        for (let a = Math.floor((Math.min(L[i], L[i + 2]) - hw) / C2); a <= Math.floor((Math.max(L[i], L[i + 2]) + hw) / C2); a++) for (let b = Math.floor((Math.min(L[i + 1], L[i + 3]) - hw) / C2); b <= Math.floor((Math.max(L[i + 1], L[i + 3]) + hw) / C2); b++) { const k = a * 100003 + b; let l = SG.get(k); if (!l) SG.set(k, l = []); l.push(sg); } } }
    ground.streetAcross = (x, z) => { const l = SG.get(Math.floor(x / C2) * 100003 + Math.floor(z / C2)); if (!l) return false;
      for (const [ax, az, bx, bz, hw] of l) { const fx = bx - ax, fz = bz - az, L2 = fx * fx + fz * fz; if (!L2) continue; const t = Math.max(0, Math.min(1, ((x - ax) * fx + (z - az) * fz) / L2));
        if (Math.hypot(ax + fx * t - x, az + fz * t - z) <= hw + .3) return true; } return false; }; }
  bauP(0.6, 'Rastere den Boden'); RASP = bauP; /* the grid ground reports its own steps (Runde 480) */
  const RAS = rasterGround(ground, hAt, deckAt, deckOwn, deckEnds); /* Runde 429; null without terrain */
  if (!RAS && ground.ribs) { for (const r of ground.ribs) { if (r[4]) dashes(ground, r[0], r[2]); else ribbon(ground, r[0], r[1], r[2], r[3]); } ground.ribs = null; }
  /* Runde 445 (Köln Hbf, viaduct of the Hohenzollernbrücke): where the laser ground reaches up to a track deck (less than 1.5 m below it) the
     ground is the top of the viaduct - between the decks it showed as meadow (no railway area mapped there). Under such deck pieces and 3 m
     beside them the ground takes the colour of railway land; streets and areas above it keep theirs */
  if (TERRAIN_ON) { const RLC = hex('#a39e8e'); for (let i = 0; i < spanSegs.length; i += 7) { if (spanKind[i / 7] !== 2 || spanSegs[i + 4] <= 0) continue;
      const x0 = spanSegs[i], z0 = spanSegs[i + 1], L = Math.hypot(spanSegs[i + 2] - x0, spanSegs[i + 3] - z0); if (L < .5) continue; const ux = (spanSegs[i + 2] - x0) / L, uz = (spanSegs[i + 3] - z0) / L, w = spanSegs[i + 4] + 3, m = Math.max(1, Math.ceil(L / 4));
      for (let k = 0; k < m; k++) { const a = L * k / m, b = L * (k + 1) / m, cx = x0 + ux * (a + b) / 2, cz = z0 + uz * (a + b) / 2, dh = spanSegs[i + 5] + (spanSegs[i + 6] - spanSegs[i + 5]) * ((a + b) / 2 / L);
        if (dh - hAt(cx, cz) > 1.5) continue; const ax = x0 + ux * a, az = z0 + uz * a, bx = x0 + ux * b, bz = z0 + uz * b;
        ground.flat([[ax - uz * w, az + ux * w, bx - uz * w, bz + ux * w, bx + uz * w, bz - ux * w, ax + uz * w, az - ux * w]], .0045, RLC); } } }
  if (!RAS && ground.bribs) { const t0 = bridgeG.tagNow; for (const r of ground.bribs) { bridgeG.tagNow = r[7]; if (r[4]) dashes(bridgeG, r[0], r[2]); else ribbon(bridgeG, r[0], r[1], r[2], r[3]); } bridgeG.tagNow = t0; ground.bribs = null; } /* Runde 430: no grid - the ribbons as before */
  RASP = () => {}; bauP(0.9, 'Lege den Boden aufs Gelände');
  ground.drape(hAt); const gJob = null, gTail = []; /* Runde 460: the drape helpers of Runde 338 are gone - with the grid ground little is left to lay */ /* Runde 429: with the grid little is left to lay - the helpers' transfer would cost more */ /* Runde 338: laid by the helper workers (or here); what needs the laid ground waits in finG */
  /* Runde 288 (Nutzer, Munich Corneliusbruecke: a pale patch on the road where it becomes a bridge): the levelled street ends in a round
     cap of the height raster that reached 10 m onto the bridge and lifted the bank there to street height - 0.6 m above the deck, which runs
     straight down from the abutment. Rule: no ground under a spanning deck lies higher than 12 cm below it (ground layer only). */
  const deckClamp = () => {
  if (deckAt && ground.gf) {
    const Pp = ground.p, gf = ground.gf; for (let t = 0; t < gf.length; t++) { if (gf[t] !== 1) continue; for (let k = 0; k < 3; k++) { const o = t * 9 + k * 3, d = deckAt(Pp[o], Pp[o + 2]); if (d !== null && Pp[o + 1] > d - .12) Pp[o + 1] = d - .12; } } }
  };
  bauP(0.94, 'Färbe den Boden');
  glow.forceS = ground.S; glow.drape(hAt); waterG.noShade = true; waterG.forceS = ground.S; waterG.drape(hWT); poolG.noShade = true; poolG.forceS = ground.S; poolG.drape(hAt); bedG.noShade = true; bedG.forceS = ground.S; bedG.drape(hWT); // everything on the ground's terrain grid: a pond on its own (coarser) grid lay above the meadow on slopes (phone test, Hohenschwangau)
  /* Runde 325 (Nutzer, Köln Hohenzollernbrücke: "alles durcheinander" - every track had its own deck, tilted a little against the next one;
     at the switches the slabs crossed at angles and between them the street below showed): a track deck takes at each point the mean of the
     track decks there (fully on their band, less up to 6 m beside it; not one more than 3 m apart: a crossing on two levels) - one smooth plane; gaps under 6 m between parallel
     track decks get a deck slab */
  const RSG = []; for (let i = 0; i < spanSegs.length; i += 7) if (spanKind[i / 7] === 2 && spanSegs[i + 4] > 0) RSG.push(i);
  const RGI = new Map(), RGC = 24; for (const i of RSG) { const e = spanSegs[i + 4] + 6; for (let gx = Math.floor((Math.min(spanSegs[i], spanSegs[i + 2]) - e) / RGC); gx <= Math.floor((Math.max(spanSegs[i], spanSegs[i + 2]) + e) / RGC); gx++) for (let gz = Math.floor((Math.min(spanSegs[i + 1], spanSegs[i + 3]) - e) / RGC); gz <= Math.floor((Math.max(spanSegs[i + 1], spanSegs[i + 3]) + e) / RGC); gz++) { const k = gx * 100003 + gz; let c = RGI.get(k); if (!c) RGI.set(k, c = []); c.push(i); } }
  const RSGat = (x, z) => RGI.get(Math.floor(x / RGC) * 100003 + Math.floor(z / RGC)) || []; /* track decks near a point (grid of 24 m) */
  const railMax = (x, z, base) => { if (!RSG.length) return base; let m = base; for (const i of RSGat(x, z)) { const ex = spanSegs[i + 2] - spanSegs[i], ez = spanSegs[i + 3] - spanSegs[i + 1], L2 = ex * ex + ez * ez || 1, q = Math.max(0, Math.min(1, ((x - spanSegs[i]) * ex + (z - spanSegs[i + 1]) * ez) / L2)), o = Math.hypot(x - spanSegs[i] - ex * q, z - spanSegs[i + 1] - ez * q) - spanSegs[i + 4]; if (o > 6) continue; const h = spanSegs[i + 5] + (spanSegs[i + 6] - spanSegs[i + 5]) * q; if (h <= base || h - base >= 3) continue; const c = base + (h - base) * (o <= 0 ? 1 : 1 - o / 6); if (c > m) m = c; } return m; }; /* Runde 326: only lifts towards higher track decks beside (fully on their band, less up to 6 m) - a track ending on the ground no longer pulls its neighbours down (Köln: folds) */
  if (RSG.length > 1) { const SLAB = hex('#8a877f'); for (const i of RSG) { const x0 = spanSegs[i], z0 = spanSegs[i + 1], x1 = spanSegs[i + 2], z1 = spanSegs[i + 3], L = Math.hypot(x1 - x0, z1 - z0); if (L < 1) continue; const ux = (x1 - x0) / L, uz = (z1 - z0) / L, nx = -uz, nz = ux, mx = (x0 + x1) / 2, mz = (z0 + z1) / 2, hw = spanSegs[i + 4];
      for (const sd of [-1, 1]) { let best = null; for (const j of RSGat(mx, mz)) { if (j === i) continue; const ex = spanSegs[j + 2] - spanSegs[j], ez = spanSegs[j + 3] - spanSegs[j + 1], M = Math.hypot(ex, ez) || 1; if (Math.abs((ex * ux + ez * uz) / M) < .95) continue;
          const q = ((mx - spanSegs[j]) * ex + (mz - spanSegs[j + 1]) * ez) / (M * M); if (q < 0 || q > 1) continue; const px = spanSegs[j] + ex * q, pz = spanSegs[j + 1] + ez * q, lat = ((px - mx) * nx + (pz - mz) * nz) * sd; const gap = lat - hw - spanSegs[j + 4];
          if (lat > 0 && gap > .1 && gap < 6 && (!best || gap < best)) best = gap; }
        if (best) { const a = (hw - .05) * sd, b = (hw + best + .05) * sd; bridgeG.tagNow = 2; bridgeG.flat([[x0 + nx * a, z0 + nz * a, x1 + nx * a, z1 + nz * a, x1 + nx * b, z1 + nz * b, x0 + nx * b, z0 + nz * b]], -.02, SLAB); } } } }
  bridgeG.tagNow = 0;
  if (elevSegs.length || spanSegs.length) bridgeG.elev = (x, z) => { const T = bridgeG._tHz ? bridgeG._tHz(x, z) : hAt(x, z);
    for (const i of gCell(EVG, x, z)) { const ex = elevSegs[i + 2] - elevSegs[i], ez = elevSegs[i + 3] - elevSegs[i + 1], L2 = ex * ex + ez * ez || 1, q = Math.max(0, Math.min(1, ((x - elevSegs[i]) * ex + (z - elevSegs[i + 1]) * ez) / L2)); if (Math.hypot(x - elevSegs[i] - ex * q, z - elevSegs[i + 1] - ez * q) < elevSegs[i + 4]) return hAt(x, z) + elevSegs[i + 5] - T; } // Runde 79: the deck is natural terrain + 5.5 m - ramps, troughs and dams of the roads below no longer make it wavy
    /* Runde 426 (Nutzer, Bielefeld Arndtstrasse: grey wedges up to 12 m on the railway bridge): where the expressway deck crosses over the track
       decks, a corner of the track slab took the nearest centre line - the expressway's, 6 m higher. A piece of a bridge takes a deck of its own
       kind (track, carriageway, path) where one holds the point; only otherwise any */
    const KD = DRAPE_TAG === 2 ? 'r' : DRAPE_TAG === 3 ? 'm' : DRAPE_TAG === 1 ? 'p' : null; let kb = null, kdd = Infinity;
    let sb = null, sdd = Infinity, nb = null, nbo = Infinity; for (const i of gCell(SPG, x, z)) { const ex = spanSegs[i + 2] - spanSegs[i], ez = spanSegs[i + 3] - spanSegs[i + 1], L2 = ex * ex + ez * ez || 1, q = Math.max(0, Math.min(1, ((x - spanSegs[i]) * ex + (z - spanSegs[i + 1]) * ez) / L2)), d = Math.hypot(x - spanSegs[i] - ex * q, z - spanSegs[i + 1] - ez * q), dd = d + (spanSegs[i + 4] < 0 ? 1000 : 0); if (d < Math.abs(spanSegs[i + 4]) && dd < sdd) { sdd = dd; sb = spanSegs[i + 5] + (spanSegs[i + 6] - spanSegs[i + 5]) * q; } if (KD && d < Math.abs(spanSegs[i + 4]) && dd < kdd && spanPc[i / 7] && spanPc[i / 7].reg && spanPc[i / 7].reg.kd === KD) { kdd = dd; kb = spanSegs[i + 5] + (spanSegs[i + 6] - spanSegs[i + 5]) * q; } const o = d - Math.abs(spanSegs[i + 4]); if (o >= 0 && o < 16 && o < nbo) { nbo = o; nb = spanSegs[i + 5] + (spanSegs[i + 6] - spanSegs[i + 5]) * q; } } if (kb !== null) sb = kb; if (sb !== null) return railMax(x, z, sb) - T; // Runde 83: spanning deck, the nearest one (parallel bridges overlap)
    if (nb !== null && hAt(x, z) < nb - 1) return railMax(x, z, nb) - T; /* Runde 325 (Dresden Augustusbrücke: a deck piece past the tile edge fell 7 m to the river bed - a 60 degree wedge under the deck): a corner just beside the decks (16 m: pieces reaching over the tile edge) keeps the nearest deck where the ground lies lower */
    /* Runde 426 (Köln Hauptbahnhof: tracks mapped with layer 1 that the bridge net leaves on the ground were drawn dashed): a piece of the bridge
       geometry with no deck under it lies on the ground as the ground is drawn (useDZ: the bridge geometry is laid on the 4 m raster like the
       ground - before, its bed was raised by the raster and the track lay on the 16 m ground under it), without the 20 cm / 6 cm a line on a
       deck stands over its slab (on the ground its ballast lay over the track beside it) */
    return DRAPE_TAG === 2 ? -.2 : DRAPE_TAG ? -.06 : 0; };
  /* Runde 426 (Nutzer, Bielefeld Arndtstrasse: grey slabs and wedges up to 12 m over the railway bridge): the neighbouring tile drew the bridge
     20 m past its own square (its map piece reaches over the edge) on decks it does not own - its idea of them stood 8 m higher. A tile draws
     its bridges over its own square only, cut at the edge like the ground; the owner draws the rest */
  bridgeG.tileBox = ground.tileBox; bridgeG.clipAll = true; bridgeG.useDZ = true;
  bridgeG.noDip = true; bridgeG.forceS = ground.S; /* Runde 325: decks take their own heights (elev) - corners every 8 m follow a curved deck closer */ bridgeG.drape(hAt); // bridges keep the terrain height; appended to the ground mesh
  /* Runde 294 (Nutzer, Cologne: the posts of a jetty hung in the air - the water lies lower since Runde 292): jetties on the water level */
  /* Runde 299 (Nutzer, Bremen Wilhelm-Kaisen-Bruecke against Google Earth: the walking area of the bridge, wider than the bands of its lines,
     fell back to the ground beyond them - a wedge sloping to the water): every point of it takes the nearest deck within 60 m */
  if (brAreaG.p.length) { const hDeck = (x, z) => { const C = []; let bd = 60; for (let i = 0; i < spanSegs.length; i += 7) { const ex = spanSegs[i + 2] - spanSegs[i], ez = spanSegs[i + 3] - spanSegs[i + 1], L2 = ex * ex + ez * ez || 1, q = Math.max(0, Math.min(1, ((x - spanSegs[i]) * ex + (z - spanSegs[i + 1]) * ez) / L2)), d = Math.hypot(spanSegs[i] + ex * q - x, spanSegs[i + 1] + ez * q - z); if (d < 60) { C.push([d, spanSegs[i + 5] + (spanSegs[i + 6] - spanSegs[i + 5]) * q, d < Math.abs(spanSegs[i + 4]) + 1]); bd = Math.min(bd, d); } }
      /* Runde 314 (Nutzer, Heidelberg Alte Bruecke: "das große helle Teil" - the bridge's walking area lay 1-1.5 m below its deck and sloped down to the
         bank road: the lowest of the nearly nearest decks was a lower end piece): the deck whose width holds the point, of several the one with the
         nearest centre line (the walkway beside the road keeps its own deck); beside the decks (up to 12 m) the nearest one; only farther the
         lowest nearly nearest one */
      const ins = C.filter(c => c[2]); if (ins.length) { ins.sort((a, b) => a[0] - b[0]); return ins[0][1]; }
      if (bd < 12) return C.find(c => c[0] === bd)[1]; /* beside the deck (the area wider than the deck of its line): the nearest deck, not a low end piece nearby */
      const near = C.filter(c => c[0] < bd + 4); return near.length ? Math.min(...near.map(c => c[1])) : hAt(x, z); }; /* of decks nearly as near, the lowest (the walkway beside the road, not the tram deck beside it) */
    /* Runde 325 (Nutzer, Lübeck Holstenbrücke: the bridge area "liegt in einem anderen Winkel"): a deck area takes its height at each of its own
       corners - draped like ground it took it only at the 16 m grid corners, and a corner beside the bridge over the water tilted it up to 46 degrees */
    brAreaG.noDip = true; brAreaG.tileBox = ground.tileBox; brAreaG.elev = (x, z) => hDeck(x, z) - brAreaG._tHz(x, z); brAreaG.forceS = ground.S; brAreaG.drape(hAt); noSteep426(brAreaG); gTail.push(() => { ground.p = ground.p.concat(brAreaG.p); ground.n = ground.n.concat(brAreaG.n); ground.c = ground.c.concat(brAreaG.c); if (ground.gf) ground.gf = ground.gf.concat(new Array(brAreaG.p.length / 9).fill(0)); }); }
  /* Runde 325: the outline of a whole bridge on the deck of its main line (across from it; beyond its ends the height at the end) - one plane
     with the lines on it, just below them */
  if (brOutG.p.length) { const hOut = (x, z) => { for (const o of OUTL) if (x >= o.bb[0] - 1 && x <= o.bb[1] + 1 && z >= o.bb[2] - 1 && z <= o.bb[3] + 1 && (inPoly(x, z, o.r) || nearRing(x, z, o.r, 1.5))) { const P = o.par; let onRoad = false; for (let k = 0; k < P.length && !onRoad; k += 5) { const ex = P[k + 2] - P[k], ez = P[k + 3] - P[k + 1], q = Math.max(0, Math.min(1, ((x - P[k]) * ex + (z - P[k + 1]) * ez) / (ex * ex + ez * ez || 1))); if (Math.hypot(P[k] + ex * q - x, P[k + 1] + ez * q - z) < P[k + 4]) onRoad = true; } if (onRoad) break; const h = o.mainH(x, z); if (h !== null) { let lo = h; for (const i of o.ins) { const w = spanSegs[i + 4]; if (w <= 0) continue; const ex = spanSegs[i + 2] - spanSegs[i], ez = spanSegs[i + 3] - spanSegs[i + 1], q = Math.max(0, Math.min(1, ((x - spanSegs[i]) * ex + (z - spanSegs[i + 1]) * ez) / (ex * ex + ez * ez || 1))); if (Math.hypot(spanSegs[i] + ex * q - x, spanSegs[i + 1] + ez * q - z) < w + 12) lo = Math.min(lo, spanSegs[i + 5] + (spanSegs[i + 6] - spanSegs[i + 5]) * q - .08); } return Math.min(h, lo); } } /* Runde 445 (Nutzer, Köln Zoobrücke: dark wedges in the grey of the bridge): the plane of the main line lay up to 0.6 m over the other carriageway, whose deck runs at its own height - the outline never lies above a deck of its bridge within 12 m of it (the lowest wins, 8 cm under it: the outline is laid on an 8-16 m grid and
       must stay under the lower carriageway between its corners too) */ return hAt(x, z) - .6; }; /* off the deck (beyond the ends of its main line, on land): under the ground, hidden by road and square */
    brOutG.noDip = true; brOutG.tileBox = ground.tileBox; /* Runde 325: ends at the tile edge like the ground (Dresden: the neighbour's outline lay 2 cm over this tile's road) */ brOutG.elev = (x, z) => hOut(x, z) - brOutG._tHz(x, z); brOutG.forceS = ground.S; brOutG.drape(hAt); noSteep426(brOutG); gTail.push(() => { ground.p = ground.p.concat(brOutG.p); ground.n = ground.n.concat(brOutG.n); ground.c = ground.c.concat(brOutG.c); if (ground.gf) ground.gf = ground.gf.concat(new Array(brOutG.p.length / 9).fill(0)); }); }
  if (pierG.p.length) { pierG.forceS = ground.S; pierG.drape(hWT); gTail.push(() => { ground.p = ground.p.concat(pierG.p); ground.n = ground.n.concat(pierG.n); ground.c = ground.c.concat(pierG.c); if (ground.gf && pierG.gf) ground.gf = ground.gf.concat(pierG.gf); }); }
  if (latG.p.length) gTail.push(() => { const t0 = ground.p.length / 9, nt = latG.p.length / 9; ground.p = ground.p.concat(latG.p); ground.n = ground.n.concat(latG.n); ground.c = ground.c.concat(latG.c); if (ground.gf) ground.gf = ground.gf.concat(new Array(nt).fill(0));
    if (!ground.th) ground.th = []; if (!ground.lt) ground.lt = []; for (let t = 0; t < nt; t++) { ground.th.push(t0 + t); ground.lt.push(t0 + t); } }); /* Runde 555: lattice faces - thin group (left out far away), shader bracing */
  if (wireG.p.length) gTail.push(() => { ground.p = ground.p.concat(wireG.p); ground.n = ground.n.concat(wireG.n); ground.c = ground.c.concat(wireG.c); if (ground.gf) ground.gf = ground.gf.concat(new Array(wireG.p.length / 9).fill(0)); }); /* Runde 555: wires and masts, absolute heights */
  if (bridgeG.p.length) gTail.push(() => { ground.p = ground.p.concat(bridgeG.p); ground.n = ground.n.concat(bridgeG.n); ground.c = ground.c.concat(bridgeG.c); if (ground.gf && bridgeG.gf) ground.gf = ground.gf.concat(bridgeG.gf); });
  const detOut = (G, n) => { if (!G.dt) return null; const d = new Uint8Array(n); for (const t of G.dt) if (t < n) d[t] = 1; if (G.th) for (const t of G.th) if (t < n) d[t] = 2; return d; }; /* 1 small, 2 thin (Runde 286) */
  partsGeo.drapeSkip = true;
  // life: ducks in small groups on open water, pigeons circling over the houses, gulls over the water (all animated in the shader)
  if (wfield) { const f = wfield; let groups = 0;
    for (let tries = 0; tries < 400 && groups < 30; tries++) { const gx = Math.floor(rnd() * f.w), gz = Math.floor(rnd() * f.h), dv = f.data[(gz * f.w + gx) * 2]; if (dv < 12 || dv > 120) continue;
      const cx = f.x0 + (gx + .5) * f.c, cz = f.z0 + (gz + .5) * f.c, n = 2 + Math.floor(rnd() * 3);
      for (let k = 0; k < n; k++) { const x = cx + (rnd() - .5) * 5, z = cz + (rnd() - .5) * 5; ground.spr.push(x, z, 1.9, 1.9, 28, Math.floor((hWT(x, z) - WL() + .3) * 4) + rnd() * .999); } /* Runde 460: on the level raster (the land beside it lay up to 4 m higher in Hamburg) */
      groups++; }
    for (let k = 0, g2 = 0; k < 200 && g2 < 6; k++) { const gx = Math.floor(rnd() * f.w), gz = Math.floor(rnd() * f.h); if (f.data[(gz * f.w + gx) * 2] < 20) continue;
      const x = f.x0 + (gx + .5) * f.c, z = f.z0 + (gz + .5) * f.c; ground.spr.push(x, z, 2.8, 2.8, 38, Math.floor((hAt(x, z) + 10 + rnd() * 12) * 4) + rnd() * .999); g2++; } }
  { const c0 = mk(ext0)(0, 0), c1 = mk(ext0)(ext0, ext0);
    for (let k = 0; k < 10; k++) { const x = c0[0] + rnd() * (c1[0] - c0[0]), z = c0[1] + rnd() * (c1[1] - c0[1]); ground.spr.push(x, z, 2, 2, 30, Math.floor((hAt(x, z) + 14 + rnd() * 14) * 4) + rnd() * .999); } }
  // reflections (video "pixel art water": flip the image and lay it on the water): every tree or bush standing at the bank gets a
  // mirrored copy lying flat on the water in front of it; direction to the water is stored (0-7) so the shader only shows it when
  // the water lies between the tree and the camera. A few hundred extra sprites per tile, no second render pass.
  if (BURG_CLR.length) { const S = ground.spr, out = []; for (let i = 0; i < S.length; i += 6) { let ok = true; for (let k = 0; k < BURG_CLR.length; k += 2) if (Math.abs(S[i] - BURG_CLR[k]) < 26 && Math.abs(S[i + 1] - BURG_CLR[k + 1]) < 26) ok = false; if (ok) for (let k = 0; k < 6; k++) out.push(S[i + k]); } ground.spr = out; } // Runde 154: the castle stands in a clearing
  const refl = [];
  if (wfield) { const f = wfield, wat = (x, z) => wfD(x, z) > 4;
    const S = ground.spr;
    for (let i = 0; i < S.length && refl.length < 4000 * 6; i += 6) { if (S[i + 4] >= 16 || S[i + 3] < 3 || S[i + 4] === 6 || S[i + 4] === 7 || S[i + 4] === 14) continue; const x = S[i], z = S[i + 1]; /* trees only: bushes barely show */
      for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4, dx = Math.cos(a), dz = Math.sin(a);
        let d0 = 0; for (let d = 1.5; d <= 12; d += 1.5) if (wat(x + dx * d, z + dz * d)) { d0 = d; break; }
        if (!d0) continue;
        /* the mirror image lies on the water up to 1.3 x tree height (perspective) - only where the water really reaches that far and is wide enough (narrow streams, ditches: none) */
        const L = Math.max(8, S[i + 3] * 1.3), sx = -dz, sz = dx; let ok = true;
        for (let d = 2; d <= L && ok; d += 2) { const px = x + dx * (d0 + d), pz = z + dz * (d0 + d), w = S[i + 2] * .4; ok = wat(px, pz) && wat(px + sx * w, pz + sz * w) && wat(px - sx * w, pz - sz * w); }
        if (!ok) continue;
        const rx = x + dx * d0, rz = z + dz * d0, sd = S[i + 5] % 1;
        refl.push(rx, rz, S[i + 2], -(S[i + 3] + 100 * k), S[i + 4], Math.floor(((wfield ? hWT(rx, rz) : hAt(rx, rz)) - WL() + .65) * 4) + sd); /* Runde 460: level raster */ /* base rounded to 25 cm: always just above the water surface; one copy per direction with water, the shader shows the one facing the camera */ } } }
  bauP(0.95, 'Verbinde Wege');
  const dipsOut = []; for (const d of (ground.dips || [])) dipsOut.push(d.x, d.z, d.ux, d.uz, d.hw, d.F, d.R, d.D);
  const dzOut = DZF ? { x0: DZF.gx0 * DZC, z0: DZF.gz0 * DZC, nx: DZF.nx, nz: DZF.nz, c: DZC, W: DZF.W, WT: DZF.WT } : null; DZF = null;
  /* Runde 248 (Bielefeld Nikolaus-Duerkopp-Strasse: a building bridges the street, which is mapped as an ordinary street under it): where a
     street or path runs through a building outline for a short stretch (2-40 m) and goes on outside on both sides, the building has a
     passage there */
  if (WELT === 'heute') for (const r of map.roads) { if (r.k === 't' || r.k === 'r') continue; const p = r.p, hw = (r.w || 4) / 2 + .6; let run = null, seenOut = false;
    const close = (x, z) => { if (run && seenOut) { const L = Math.hypot(x - run[0], z - run[1]); if (L >= 2 && L <= 40) passSegs.push(run[0], run[1], x, z, hw); } run = null; };
    for (let i = 0; i + 3 < p.length; i += 2) { const l = Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]); if (l < .05) continue;
      for (let t = 0; t <= l; t += 2) { const x = p[i] + (p[i + 2] - p[i]) * t / l, z = p[i + 1] + (p[i + 3] - p[i + 1]) * t / l, inB = !!fpAt(x, z);
        if (inB) { if (!run) run = [x, z]; } else { if (run) close(x, z); seenOut = true; } } }
    run = null; }
  /* Runde 252 (Nutzer: police, hospital, fire brigade, station, stadium ... as a map layer like the castles): one list per map tile -
     [kind, x, z, name]; kinds P police, H hospital, F fire station, B railway station, S stadium, W outdoor pool */
  const einr = [];
  if (WELT === 'heute') { const L = layers.poi, TB = ground.tileBox, seen = [], inT = inTB;
    const add = (k, x, z, nm) => { if (!inT(x, z)) return; if (seen.some(q => q[0] === k && Math.abs(q[1] - x) < 60 && Math.abs(q[2] - z) < 60)) return; seen.push([k, x, z]); einr.push([k, Math.round(x * 10) / 10, Math.round(z * 10) / 10, nm || '']); };
    if (L) { const toP = mk(L.extent || ext0); for (const rng of L.feats) { const f = readFeature(L, rng); if (f.type !== 1) continue; const cls = f.props.class || '', sub = f.props.subclass || cls, nm = f.props.name || f.props['name:de'] || '';
        const k = sub === 'police' ? 'P' : sub === 'hospital' ? 'H' : sub === 'fire_station' ? 'F' : (cls === 'railway' && /^(station|halt)$/.test(sub)) ? 'B' : sub === 'stadium' ? 'S' : sub === 'water_park' ? 'W' : sub === 'lighthouse' ? 'L' : null; if (!k) continue;
        for (const [x, z] of pointsOf(f, toP)) add(k, x, z, nm); } }
    if (LHS) for (const Lh of LHS) add('L', lx(Lh.X), lz(Lh.Y), ''); /* Runde 253: lighthouses (own list; names from the map where it has one) */
    for (const a of (osm && osm.areas) || []) { if (a.kind !== 7 && a.kind !== 8) continue; let x = 0, z = 0; const n = a.ring.length / 2; for (let i = 0; i < a.ring.length; i += 2) { x += a.ring[i]; z += a.ring[i + 1]; } add(a.kind === 7 ? 'S' : 'W', x / n, z / n, ''); } }
  const finG = () => { deckClamp(); for (const f of gTail) f(); const r = Object.assign(ground.out(), { det: detOut(ground, ground.p.length / 9), lat: ground.lt || null }); return RAS ? RAS.merge(r) : r; }; /* Runde 338: the laid ground, then the bridge pieces; Runde 429: + the grid */
  return { bea: BEA.length ? new Float32Array(BEA) : null, pools: [...poolRings].map(r => Array.from(r, v => Math.round(v * 10) / 10)), poolF: [...poolRings].map(r => freiRings.has(r) ? 1 : 0), facs, einr, roofs, stops, pass: new Float32Array(passSegs), span: new Float32Array(spanSegs), ramp: RAS && RAS.RS ? RAS.RS : null, elev: new Float32Array(elevSegs), dz: dzOut, waterS: waterG.S || 16, rails: new Float32Array(railSegs), dips: new Float32Array(dipsOut), refl: new Float32Array(refl), water: waterG.p.length ? Object.assign(waterG.out(), { field: wfield }) : null, poolw: poolG.p.length ? poolG.out() : null, bedg: bedG.p.length ? bedG.out() : null, welt: WOUT, items: fpItems, parts: partsGeo.p.length ? partsGeo.out() : null, sights, lights, cars: new Float32Array(WELT === 'west' || WELT === 'mittel' ? [] : cars), spr: new Float32Array(ground.spr), gtex: RAS ? { img: RAS.img, pal: RAS.pal, W: RAS.W, H: RAS.H, px: RAS.px, x0: RAS.x0, z0: RAS.z0 } : null, ground: gJob ? null : finG(), groundJob: gJob ? gJob.then(finG) : null, glow: Object.assign(glow.out(), { det: detOut(glow, glow.p.length / 9) }), buckets, collide: new Float32Array(collide), names, samples: new Float32Array(samples), sqNames: new Float32Array(sqNames), pedNames: [...pedNames], spawn: new Float32Array(spawn), start: new Float32Array(start), map };
}
/* Runde 204: an oriented box whose sides face outwards (obox below winds them inwards - seen from outside they were culled) and with a lid */
/* Runde 286 (smoother far view): a thin face - one side of a long box under 0.2 m thick (rail, wire, post, lath, kerb side). Its short
   edge stands at a right angle on the next one (box faces are rectangles; slivers of big triangulated roofs are not), and it is long.
   Far away such a face is narrower than half a render block and only flickers; the far blocks leave it out (see chunkify / chunkCull). */
function thinTri(a, b, c) {
  const e = [[a, b], [b, c], [c, a]].map(([p, q]) => [q[0] - p[0], q[1] - p[1], q[2] - p[2]]), L = e.map(v => Math.hypot(v[0], v[1], v[2]));
  let s = 0; for (let i = 1; i < 3; i++) if (L[i] < L[s]) s = i; const lmax = Math.max(L[0], L[1], L[2]); if (L[s] >= .2 || lmax < 4 * L[s]) return false;
  for (const o of [(s + 1) % 3, (s + 2) % 3]) { const u = e[s], v = e[o]; if (L[o] < lmax * .5) continue; if (Math.abs(u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (L[s] * L[o] + 1e-9) < .1) return true; }
  return false; }
/* Runde 554 (Nutzer: Schildescher Viadukt, Koeln - "Gibt es einen Trick, mit dem man bessere Daten zu solchen Bauwerken bekommt?"): bridges
   by their OSM bridge:structure and material (werkzeuge/bauwerke_kacheln.py, art 1) and mapped piers/pylons (bridge:support, art 8).
   General rules only: Bauart 1 beam, 2 arch, 3 tied arch, 4 truss, 5 suspension, 6 cable-stayed, 7 humpback, 8 simple suspension;
   material 1 stone, 2 brick, 3 concrete, 4 steel, 5 wood. A deck takes the structure that most of its points lie in (outline) or beside
   (a parallel bridge line within its half width + 4 m). */
const BR_MATC = [null, hex('#ad9f86'), hex('#9a5d48'), hex('#aaa79f'), null, hex('#7d6a52')], BR_STEEL = hex('#6d7b78'), BR_CABLE = hex('#3d4144');
const brOverArch = (st, mt) => st === 3 || (st === 2 && mt === 4); /* an arch above the deck: tied arches and steel arches; stone, brick, concrete arches carry the deck from below */
const brLong = (st, mt) => brOverArch(st, mt) || st === 4 || st === 5 || st === 6 || st === 8;
function brStyles(DR, BW) {
  const out = new Map(); if (!BW || !BW.length) return out;
  const B1 = [], SUP = []; for (const it of BW) { if (it.art !== 1 && it.art !== 8) continue; const p = it.pts; let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity;
    for (let i = 0; i < p.length; i += 2) { a = Math.min(a, p[i]); b = Math.max(b, p[i]); c = Math.min(c, p[i + 1]); d = Math.max(d, p[i + 1]); } (it.art === 1 ? B1 : SUP).push([it, a, b, c, d]); }
  if (!B1.length && !SUP.length) return out;
  for (const pc of DR) { const P = pc.pts, cm = pc.cum, T = pc.T; if (!T || T < 20) continue;
    let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; for (const q of P) { a = Math.min(a, q[0]); b = Math.max(b, q[0]); c = Math.min(c, q[1]); d = Math.max(d, q[1]); }
    const hw = Math.max(1.5, ...pc.hw), box = e => e[1] < b + 20 && e[2] > a - 20 && e[3] < d + 20 && e[4] > c - 20, near = B1.filter(box), sup = SUP.filter(box), votes = new Map(), olv = new Map(); let n = 0;
    if (near.length) for (let i = 0; i + 1 < P.length; i++) { const x0 = P[i][0], z0 = P[i][1], ex = P[i + 1][0] - x0, ez = P[i + 1][1] - z0, L = Math.hypot(ex, ez); if (L < .5) continue;
      for (let t = L / 2 % 6; t < L; t += 6) { const x = x0 + ex * t / L, z = z0 + ez * t / L; n++;
        let hb = null, hsc = -1; for (const [it] of near) { let hit = false; const p = it.pts;
          if (it.ol) hit = inPoly(x, z, p);
          else for (let k = 0; k + 3 < p.length && !hit; k += 2) { const fx = p[k + 2] - p[k], fz = p[k + 3] - p[k + 1], F2 = fx * fx + fz * fz; if (F2 < .01 || Math.abs(fx * ex + fz * ez) / (Math.sqrt(F2) * L) < .8) continue;
            const u = Math.max(0, Math.min(1, ((x - p[k]) * fx + (z - p[k + 1]) * fz) / F2)); if (Math.hypot(p[k] + fx * u - x, p[k + 1] + fz * u - z) < hw + 4) hit = true; }
          if (hit) { const sc = ((it.b & 255) ? 2 : 0) + (it.a ? 1 : 0); if (sc > hsc) { hsc = sc; hb = it; } } } /* several outlines over one point (the whole bridge and its parts): the one that says most */
        if (hb) { const key = hb.a * 256 + (hb.b & 255); votes.set(key, (votes.get(key) || 0) + 1); if (hb.ol) olv.set(hb, (olv.get(hb) || 0) + 1); } } }
    let best = null, bv = 0; for (const [k, v] of votes) if (v > bv) { bv = v; best = k; }
    const st = best !== null && bv >= Math.max(2, n * .4) ? { st: best >> 8, mat: best & 255 } : { st: 0, mat: 0 }; st.sup = [];
    { let ob = 0; for (const [o, v] of olv) if (v > ob) { ob = v; st.ol = o; } } /* the outline this deck lies in: decks in different outlines are separate superstructures */
    for (const [it] of sup) { const p = it.pts, m = it.ol ? p.length / 2 - 1 : p.length / 2; let x = 0, z = 0; for (let k = 0; k < m; k++) { x += p[2 * k]; z += p[2 * k + 1]; } x /= m; z /= m;
      let bd = Infinity, bsv = 0, bx = 0, bz = 0; for (let i = 0; i + 1 < P.length; i++) { const ex = P[i + 1][0] - P[i][0], ez = P[i + 1][1] - P[i][1], L2 = ex * ex + ez * ez || 1, u = Math.max(0, Math.min(1, ((x - P[i][0]) * ex + (z - P[i][1]) * ez) / L2)), dd = Math.hypot(P[i][0] + ex * u - x, P[i][1] + ez * u - z); if (dd < bd) { bd = dd; bsv = cm[i] + u * Math.sqrt(L2); bx = P[i][0] + ex * u; bz = P[i][1] + ez * u; } }
      if (!(bd < hw + (it.ol ? 12 : 8) || (it.ol && inPoly(bx, bz, p)))) continue;
      let len = 0; if (it.ol) { const k = Math.max(0, Math.min(P.length - 2, P.findIndex((q, i) => i + 1 < P.length && cm[i + 1] >= bsv))), ex = P[k + 1][0] - P[k][0], ez = P[k + 1][1] - P[k][1], el = Math.hypot(ex, ez) || 1; let lo = Infinity, hi = -Infinity;
        for (let j = 0; j < m; j++) { const v = ((p[2 * j] - x) * ex + (p[2 * j + 1] - z) * ez) / el; lo = Math.min(lo, v); hi = Math.max(hi, v); } len = hi - lo; }
      st.sup.push([bsv, it.a, len]); } /* the length of a mapped pier along the deck (its outline) */ /* a pier outline across several decks belongs to every deck that runs through it */
    st.sup.sort((u, v) => u[0] - v[0]); if (st.st || st.mat || st.sup.length) out.set(pc, st); }
  return out; }
function beam3(G, ax, ay, az, bx, by, bz, t, col) { // a square beam of thickness t between two points (any slope)
  const dx = bx - ax, dy = by - ay, dz = bz - az; if (Math.hypot(dx, dy, dz) < .05) return;
  let sx = -dz, sz = dx, sl = Math.hypot(sx, sz); if (sl < 1e-6) { sx = 1; sz = 0; sl = 1; } sx *= t / 2 / sl; sz *= t / 2 / sl;
  let ux = dy * sz, uy = dz * sx - dx * sz, uz = -dy * sx; const ul = Math.hypot(ux, uy, uz) || 1; ux *= t / 2 / ul; uy *= t / 2 / ul; uz *= t / 2 / ul;
  const C = (px, py, pz, i, j) => [px + sx * i + ux * j, py + uy * j, pz + sz * i + uz * j];
  for (const [i0, j0, i1, j1, hx, hy, hz] of [[1, 1, 1, -1, sx, 0, sz], [1, -1, -1, -1, -ux, -uy, -uz], [-1, -1, -1, 1, -sx, 0, -sz], [-1, 1, 1, 1, ux, uy, uz]])
    G.quad(C(ax, ay, az, i0, j0), C(bx, by, bz, i0, j0), C(bx, by, bz, i1, j1), C(ax, ay, az, i1, j1), col, hx, hy, hz); }
const brPT = (pc, s, o) => { const S = pc.S, n = S.length, k = Math.max(0, Math.min(n - 1, Math.round(s / 2))), A = S[Math.max(0, k - 1)], B = S[Math.min(n - 1, k + 1)], dx = B[1] - A[1], dz = B[2] - A[2], L = Math.hypot(dx, dz) || 1;
  const t = s - S[k][0], x = S[k][1] + dx / L * t, z = S[k][2] + dz / L * t; return [x - dz / L * o, z + dx / L * o, dx / L, dz / L, S[k][3] - S[k][4]]; };
/* stone, brick and concrete arches carry the deck from below: between two supports the spandrel is filled down to an arch whose crown lies
   1.2 m under the deck and whose rise is the clearance there (at most half the opening) */
function brMasonry(G, pc, stns, pl, col) { const hw = Math.max(1.5, ...pc.hw);
  for (let i = 0; i + 1 < stns.length; i++) { const s0 = stns[i] + (i ? pl / 2 : 0), s1 = stns[i + 1] - (i + 2 < stns.length ? pl / 2 : 0), L = s1 - s0; if (L < 4) continue;
    const cl = brPT(pc, (s0 + s1) / 2, 0)[4], R = Math.min(L / 2, Math.max(1, cl - 1.7)), ys = -1.2 - R, n = Math.max(4, Math.ceil(L / 1.5));
    for (let k = 0; k < n; k++) { const u = (k + .5) / n, y = ys + R * Math.sqrt(Math.max(0, 1 - (2 * u - 1) ** 2)), [x, z, dx, dz, c] = brPT(pc, s0 + L * u, 0), bot = Math.max(y, -c - .5);
      if (bot < -.1) obox(G, x, bot, z, L / n + .05, -.05 - bot, 2 * hw + .2, dx, dz, col); } } }
/* above the deck, for a group of parallel decks with the same structure: planes at the outer edges of each band of decks lying side by side
   (gaps over 3 m: separate superstructures), spans between the supports of the longest deck. Steel arches rise 0.13 of the span (Hohenzollernbruecke against Google Earth: 0.16 stood too high) (lattice of
   two chords), trusses 0.13 (4-16 m), suspension pylons 0.11 of the main span over the deck with a main cable sagging to 1.5 m, cable-stayed
   pylons 0.22 of the span between two pylons (0.4 of the arm for a single one) with fans of stays every 12 m */
function brOver(G, DR, BW) {
  const L = DR.filter(pc => pc.bs && pc.S && brLong(pc.bs.st, pc.bs.mat)); if (!L.length) return;
  /* decks of one bridge: same structure, parallel, within 30 m across, and touching or overlapping along (pieces of one line, joined end to end) */
  const ext = (o, q) => { let lo = Infinity, hi = -Infinity; for (const sv of [0, o.T]) { const p = brPT(o, sv, 0), v = (p[0] - q[0]) * q[2] + (p[1] - q[1]) * q[3]; lo = Math.min(lo, v); hi = Math.max(hi, v); } return [lo, hi]; };
  const same = (pc, o) => { for (const a of [pc.pts[0], pc.pts[pc.pts.length - 1]]) for (const b of [o.pts[0], o.pts[o.pts.length - 1]]) if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 12) return true; /* joined end to end (also where the line bends away, Koeln-Deutz) */
    const m = brPT(pc, pc.T / 2, 0), q = brPT(o, o.T / 2, 0); if (Math.abs(q[2] * m[2] + q[3] * m[3]) < .9 || Math.abs((m[0] - q[0]) * -q[3] + (m[1] - q[1]) * q[2]) > 30) return false; const A = ext(pc, q), B = ext(o, q); return A[0] < B[1] + 20 && B[0] < A[1] + 20; };
  const grp = []; for (const pc of L) { const hits = grp.filter(g => g.st === pc.bs.st && g.pcs.some(o => same(pc, o))); let g = hits[0];
    if (!g) grp.push(g = { st: pc.bs.st, mat: pc.bs.mat, pcs: [] }); for (const h of hits.slice(1)) { g.pcs.push(...h.pcs); grp.splice(grp.indexOf(h), 1); } g.pcs.push(pc); }
  const t0 = G.tagNow;
  for (const g of grp) { const ref = g.pcs.reduce((u, v) => v.T > u.T ? v : u); let m = brPT(ref, ref.T / 2, 0), OST = null;
    /* Runde 554 (Nutzer, Hohenzollernbruecke: a joint in the middle span - the bridge lies on two map tiles and each one knew only its half of
       the decks): where the bridge has a mapped outline, its axis, its ends and the mapped piers in it come from the outline - the same in every tile */
    const ols = [...new Set(g.pcs.map(o => o.bs.ol).filter(Boolean))];
    if (ols.length) { let sx = 0, sz = 0, n = 0; for (const o of ols) { const p = o.pts; for (let i = 0; i + 2 < p.length; i += 2) { sx += p[i]; sz += p[i + 1]; n++; } } const cx = sx / n, cz = sz / n; let A = 0, B = 0, C = 0;
      for (const o of ols) { const p = o.pts; for (let i = 0; i + 2 < p.length; i += 2) { const x = p[i] - cx, z = p[i + 1] - cz; A += x * x; B += x * z; C += z * z; } }
      const th = .5 * Math.atan2(2 * B, A - C); let dx = Math.cos(th), dz = Math.sin(th); if (dx * m[2] + dz * m[3] < 0) { dx = -dx; dz = -dz; } m = [cx, cz, dx, dz];
      let lo = Infinity, hi = -Infinity, wl = Infinity, wh = -Infinity; for (const o of ols) { const p = o.pts; for (let i = 0; i < p.length; i += 2) { const t = (p[i] - cx) * dx + (p[i + 1] - cz) * dz, w = -(p[i] - cx) * dz + (p[i + 1] - cz) * dx; lo = Math.min(lo, t); hi = Math.max(hi, t); wl = Math.min(wl, w); wh = Math.max(wh, w); } }
      const pr = []; for (const it of BW || []) { if (it.art !== 8 || it.a !== 1) continue; const p = it.pts, k = it.ol ? p.length / 2 - 1 : p.length / 2; let x = 0, z = 0; for (let j = 0; j < k; j++) { x += p[2 * j]; z += p[2 * j + 1]; } x /= k; z /= k;
        const t = (x - cx) * dx + (z - cz) * dz, w = -(x - cx) * dz + (z - cz) * dx; if (t > lo + 6 && t < hi - 6 && w > wl - 10 && w < wh + 10) pr.push(t); }
      pr.sort((u, v) => u - v); const cl = []; for (const v of pr) { const c = cl[cl.length - 1]; if (c && v - c[c.length - 1] < 12) c.push(v); else cl.push([v]); }
      OST = cl.length ? [lo, ...cl.map(c => c.reduce((u, v) => u + v, 0) / c.length), hi] : (nf => Array.from({ length: nf + 1 }, (_, i) => lo + (hi - lo) * i / nf))(Math.max(1, Math.ceil((hi - lo) / 170))); }
    const nx = -m[3], nz = m[2], iv = [];
    G.tagNow = ref.reg.kd === 'r' ? 2 : ref.reg.kd === 'm' ? 3 : 1;
    for (const o of g.pcs) { let bd = Infinity, off = 0, w = 1.5; for (let i = 0; i < o.S.length; i += 2) { const q = o.S[i], d = Math.hypot(q[1] - m[0], q[2] - m[1]); if (d < bd) { bd = d; off = (q[1] - m[0]) * nx + (q[2] - m[1]) * nz; w = o.hw[Math.min(q[5], o.hw.length - 1)] || 1.5; } } iv.push([off - w, off + w, o.bs.ol || null]); }
    iv.sort((u, v) => u[0] - v[0]); const bands = []; for (const v of iv) { const B = bands[bands.length - 1]; if (B && v[0] < B[1] + 3 && B[2] === v[2]) B[1] = Math.max(B[1], v[1]); else bands.push(v.slice()); }
    const planes = []; for (const B of bands) planes.push([B[0] - .4, B[1] + .4]);
    const col = g.mat && g.mat !== 4 ? (BR_MATC[g.mat] || BR_STEEL) : BR_STEEL;
    /* the supports of the whole group on one straight axis through the middle of the longest deck (Nutzer, Hohenzollernbruecke: "einer zu viel" -
       the deck line is split in two pieces and the joint counted as a support): piers of all decks (merged within 12 m), and the real ends of
       the bridge (the outermost run ends) - a joint between two pieces of one line is no support */
    const ax = (t, o) => [m[0] + m[2] * t - m[3] * o, m[1] + m[3] * t + m[2] * o], prj = (pc, s) => { const q = brPT(pc, s, 0); return (q[0] - m[0]) * m[2] + (q[1] - m[1]) * m[3]; };
    let GST = []; { const pr = [], en = []; for (const o of g.pcs) for (const st of o.stn) { const k = q => o.S[Math.max(0, Math.min(o.S.length - 1, Math.round(q / 2)))];
        for (let i = 0; i < st.length; i++) { const v = prj(o, st[i]); if (i > 0 && i < st.length - 1) pr.push(v); else en.push(v); } }
      if (en.length >= 2) { const lo0 = Math.min(...en), hi0 = Math.max(...en); pr.sort((u, v) => u - v); const cl = []; for (const v of pr) { if (v <= lo0 + 6 || v >= hi0 - 6) continue; const c = cl[cl.length - 1]; if (c && v - c[c.length - 1] < 12) c.push(v); else cl.push([v]); }
        GST = [lo0, ...cl.map(c => c.reduce((u, v) => u + v, 0) / c.length), hi0]; } }
    if (OST) GST = OST;
    if (brOverArch(g.st, g.mat) || g.st === 4) for (const stns of [GST]) for (let i = 0; i + 1 < stns.length; i++) { const s0 = stns[i], s1 = stns[i + 1], Ls = s1 - s0; if (Ls < 25) continue;
      if (g.st === 4) { const H = Math.max(4, Math.min(16, Ls * .13)), t = Math.max(.3, Math.min(.8, Ls * .006)), n = Math.max(2, Math.round(Ls / H));
        for (const [lo, hi] of planes) { let prev = null; for (let k = 0; k <= n; k++) { const s = s0 + Ls * k / n, A = ax(s, lo), Bq = ax(s, hi);
            for (const [q, pq] of [[A, prev && prev[0]], [Bq, prev && prev[1]]]) { beam3(G, q[0], 0, q[1], q[0], H, q[1], t, col); if (pq) { beam3(G, pq[0], 0, pq[1], q[0], 0, q[1], t, col); beam3(G, pq[0], H, pq[1], q[0], H, q[1], t, col); if (k % 2) beam3(G, pq[0], 0, pq[1], q[0], H, q[1], t * .8, col); else beam3(G, pq[0], H, pq[1], q[0], 0, q[1], t * .8, col); } }
            if (hi - lo < 24) beam3(G, A[0], H, A[1], Bq[0], H, Bq[1], t * .8, col); prev = [A, Bq]; } } }
      else { const R = Math.max(4, Math.min(28, Ls * .13)), d = Math.max(.6, Math.min(5, Ls * .03)), t = Math.max(.35, Math.min(1.2, Ls * .008)), n = Math.max(8, Math.round(Ls / 8));
        for (const [lo, hi] of planes) { let prev = null; for (let k = 0; k <= n; k++) { const u = k / n, f = 4 * u * (1 - u), yl = R * f, yu = yl + d * Math.sqrt(f), s = s0 + Ls * u, A = ax(s, lo), Bq = ax(s, hi);
            for (const [q, pq] of [[A, prev && prev[0]], [Bq, prev && prev[1]]]) { if (pq) { beam3(G, pq[0], pq[2], pq[1], q[0], yl, q[1], t, col); beam3(G, pq[0], pq[3], pq[1], q[0], yu, q[1], t, col); }
              if (k > 0 && k < n) { beam3(G, q[0], 0, q[1], q[0], yl, q[1], Math.max(.25, t * .4), col); if (d > 1) beam3(G, q[0], yl, q[1], q[0], yu, q[1], t * .6, col); } }
            if (f > .75 && k % 2 === 0 && hi - lo < 24) beam3(G, A[0], yu, A[1], Bq[0], yu, Bq[1], t * .7, col);
            prev = [[A[0], A[1], yl, yu], [Bq[0], Bq[1], yl, yu]]; } } } }
    if (g.st === 5 || g.st === 8 || g.st === 6) { const P = ref.pyl; if (!P.length) continue; const lo = planes[0][0], hi = planes[planes.length - 1][1], ct = (lo + hi) / 2, pcol = g.mat === 4 ? BR_STEEL : BR_MATC[3];
      for (const [p, a, b, np, W0, W1] of P) { const others = P.filter(q => q[0] !== p).map(q => q[0]), main = others.length ? Math.min(...others.map(q => Math.abs(q - p))) : W0 !== null ? W1 - W0 : Math.max(p - a, b - p),
          H = g.st === 6 ? Math.max(15, Math.min(110, others.length ? .22 * main : .26 * main)) : Math.max(g.st === 8 ? 6 : 12, Math.min(90, .11 * main)), A = brPT(ref, p, lo - 1.4), Bq = brPT(ref, p, hi + 1.4), C = brPT(ref, p, ct), cl = A[4] + 6,
          wside = W0 !== null ? ((W0 + W1) / 2 > p ? 1 : -1) : 0;
        if (g.st === 6) { beam3(G, A[0], -cl, A[1], C[0], H, C[1], 2.4, pcol); beam3(G, Bq[0], -cl, Bq[1], C[0], H, C[1], 2.4, pcol); beam3(G, A[0], -1.5, A[1], Bq[0], -1.5, Bq[1], 1.6, pcol); /* A-pylon */
          for (const sg of [-1, 1]) { const reach = Math.min(sg < 0 ? p - a : b - p, others.length ? main / 2 : wside ? (sg === wside ? main * .95 : main * .5) : 1e9, 3.2 * H); for (let r = 14, j = 0; r <= reach; r += 12, j++) { const top = H * (.97 - Math.min(.3, j * .03));
              for (const o of [lo, hi]) { const D = brPT(ref, p + sg * r, o); beam3(G, C[0], top, C[1], D[0], .3, D[1], .3, BR_CABLE); } } } }
        else { for (const q of [A, Bq]) beam3(G, q[0], -cl, q[1], q[0], H + 1, q[1], 2.2, pcol); beam3(G, A[0], H, A[1], Bq[0], H, Bq[1], 1.8, pcol); beam3(G, A[0], -1.5, A[1], Bq[0], -1.5, Bq[1], 1.4, pcol); } }
      if (g.st !== 6) { const ps = P.map(q => q[0]).sort((u, v) => u - v), a = P[0][1], b = P[0][2], H = Math.max(g.st === 8 ? 6 : 12, Math.min(90, .11 * (ps.length > 1 ? ps[ps.length - 1] - ps[0] : b - a)));
        const yAt = s => { if (ps.length > 1 && s >= ps[0] && s <= ps[ps.length - 1]) { const u = (s - ps[0]) / (ps[ps.length - 1] - ps[0]); return 1.5 + (H - 1.5) * (2 * u - 1) ** 2; } const e = s < ps[0] ? a : b, p = s < ps[0] ? ps[0] : ps[ps.length - 1], u = Math.abs(s - e) / (Math.abs(p - e) || 1); return .5 + (H - .5) * u * u; };
        for (const o of [lo, hi]) { let prev = null; for (let s = a; s <= b + .01; s += 10) { const q = brPT(ref, s, o), y = yAt(s); if (prev) beam3(G, prev[0], prev[2], prev[1], q[0], y, q[1], .5, BR_CABLE); if (y > 1.2) beam3(G, q[0], 0, q[1], q[0], y, q[1], .2, BR_CABLE); prev = [q[0], q[1], y]; } } } } }
  G.tagNow = t0; }
function obox2(G, x, y, z, len, h, wid, dx, dz, col, lid) {
  const ax = dx * len / 2, az = dz * len / 2, bx = -dz * wid / 2, bz = dx * wid / 2, y1 = y + h;
  const c = [[x - ax - bx, z - az - bz], [x + ax - bx, z + az - bz], [x + ax + bx, z + az + bz], [x - ax + bx, z - az + bz]];
  for (let k = 0; k < 4; k++) { const p = c[k], q = c[(k + 1) % 4], mx = (p[0] + q[0]) / 2 - x, mz = (p[1] + q[1]) / 2 - z;
    G.quad([q[0], y, q[1]], [p[0], y, p[1]], [p[0], y1, p[1]], [q[0], y1, q[1]], col, mx, 0, mz); }
  if (lid !== false) G.quad([c[0][0], y1, c[0][1]], [c[3][0], y1, c[3][1]], [c[2][0], y1, c[2][1]], [c[1][0], y1, c[1][1]], col, 0, 1, 0); }
function obox(G, x, y, z, len, h, wid, dx, dz, col) { // box oriented along (dx, dz)
  const ax = dx * len / 2, az = dz * len / 2, bx = -dz * wid / 2, bz = dx * wid / 2, y1 = y + h;
  const c = [[x - ax - bx, z - az - bz], [x + ax - bx, z + az - bz], [x + ax + bx, z + az + bz], [x - ax + bx, z - az + bz]];
  for (let k = 0; k < 4; k++) { const p = c[k], q = c[(k + 1) % 4], mx = (p[0] + q[0]) / 2 - x, mz = (p[1] + q[1]) / 2 - z;
    G.quad([p[0], y, p[1]], [q[0], y, q[1]], [q[0], y1, q[1]], [p[0], y1, p[1]], col, mx, 0, mz); }
  G.quad([c[0][0], y1, c[0][1]], [c[1][0], y1, c[1][1]], [c[2][0], y1, c[2][1]], [c[3][0], y1, c[3][1]], col, 0, 1, 0);
}
function jitter(c, s) { const j = 0.95 + s * 0.1; return [Math.min(1, c[0] * j), Math.min(1, c[1] * j), Math.min(1, c[2] * j)]; }
// with G.spr set (map tiles), trees and bushes become pixel sprites (4 vertices each, see sprites.js); otherwise low-poly geometry
// a house stands on the lowest terrain point of its footprint (the uphill side disappears in the slope, nothing floats)
function baseOf(p) { let m = Infinity; const st = Math.max(2, Math.floor(p.length / 24) * 2); for (let i = 0; i < p.length; i += st) m = Math.min(m, dzLift(p[i], p[i + 1], hAt(p[i], p[i + 1]))); return isFinite(m) ? m : 0; }
const sprY = (x, z, sd) => Math.floor(dzLift(x, z, hAt(x, z)) * 4) + sd * 0.999; // base height (in quarter metres) + seed, see sprites.js
function shrub(G, x, z, r, h, col) {
  if (WELT === 'cyber' || WELT === 'west') return;
  if (G.spr) { const sd = hashStr('s' + Math.round(x * 10) + ',' + Math.round(z * 10)); G.spr.push(x, z, 2.3 * r, Math.max(1, h * .95), sd < .15 ? 7 : sd < .5 ? 14 : 6, sprY(x, z, sd)); return; }
  G.crown(x, -h * 0.4, z, r, h * 1.3, col);
}
function tree(G, x, z, s, rnd, conifer) {
  if (WELT === 'cyber') return;
  if (WELT === 'west') { if (WOUT && rnd() < .3) { const r = rnd(); WOUT.push({ v: r < .2 ? 'w_kaktus_b' : r < .4 ? 'w_kaktus_a' : r < .55 ? 'w_kaktus_c' : r < .7 ? 'w_fels_a' : r < .8 ? 'w_fels_b' : 'w_strauch', x, y: weltBase(x, z), z, ry: rnd() * 6.283, sx: s, sy: s, sz: s, t: '' }); } return; }
  if (G.spr) {
    const r = rnd(), sd = rnd();
    // sprite sorts (see sprites.js): [type, width, height] per size unit, picked by weight
    const T = conifer ? [[4, 3.6, 7.8, 60], [5, 4.4, 7.6, 25], [15, 3.6, 7.2, 15]]
      : [[0, 5.0, 6.4, 18], [1, 4.0, 7.0, 13], [2, 5.4, 6.4, 13], [3, 3.6, 6.6, 8], [8, 5.2, 6.6, 10], [9, 5.0, 6.4, 7], [10, 6.0, 6.8, 9], [11, 2.8, 5.0, 6], [12, 5.2, 6.6, 10], [13, 2.8, 7.6, 6]];
    let tot = 0; for (const t of T) tot += t[3]; let q = r * tot, pick = T[0]; for (const t of T) { q -= t[3]; if (q < 0) { pick = t; break; } }
    G.spr.push(x, z, pick[1] * s, pick[2] * s, pick[0], sprY(x, z, sd));
    return;
  }
  if (conifer) { // spruce/pine: slim dark cone in two tiers
    const c = CONIFER[Math.floor(rnd() * CONIFER.length)];
    G.box(x, 0, z, .35 * s, 1.6 * s, .35 * s, TRUNK);
    G.crown(x, 1.0 * s, z, 1.55 * s, 4.6 * s, c); G.crown(x, 3.6 * s, z, 1.05 * s, 3.6 * s, c);
    return;
  }
  G.box(x, 0, z, .45 * s, 2.6 * s, .45 * s, TRUNK);
  const leaf = LEAF[Math.floor(rnd() * LEAF.length)];
  if (rnd() < .3) G.crown(x, 1.6 * s, z, 1.9 * s, 6 * s, leaf);
  else G.crown(x, 2.0 * s, z, 2.4 * s, 4.2 * s, leaf);
}
function offsetLine(l, d) { // polyline moved sideways by d along the ribbon normal (-dz, dx), corners on the bisector
  const out = []; const n = l.length / 2;
  for (let i = 0; i < n; i++) { let nx = 0, nz = 0;
    for (const j of [i - 1, i]) { if (j < 0 || j + 1 >= n) continue; const dx = l[j * 2 + 2] - l[j * 2], dz = l[j * 2 + 3] - l[j * 2 + 1], L = Math.hypot(dx, dz) || 1; nx += -dz / L; nz += dx / L; }
    const L = Math.hypot(nx, nz) || 1; nx /= L; nz /= L; let k = 1; if (i > 0 && i + 1 < n) { const dx = l[i * 2] - l[i * 2 - 2], dz = l[i * 2 + 1] - l[i * 2 - 1], Lq = Math.hypot(dx, dz) || 1; k = 1 / Math.max(.5, Math.abs((-dz / Lq) * nx + (dx / Lq) * nz)); }
    out.push(l[i * 2] + nx * d * k, l[i * 2 + 1] + nz * d * k); }
  return out; }
/* Runde 250: pixel letters (5 rows) for signs on facades and words on the road - each lit run of a row is one box/quad */
const PXF = { F: ['1111', '1000', '1110', '1000', '1000'], E: ['1111', '1000', '1110', '1000', '1111'], U: ['1001', '1001', '1001', '1001', '0110'], R: ['1110', '1001', '1110', '1010', '1001'],
  W: ['10001', '10001', '10101', '10101', '01010'], H: ['1001', '1001', '1111', '1001', '1001'], P: ['1110', '1001', '1110', '1000', '1000'], O: ['0110', '1001', '1001', '1001', '0110'],
  L: ['1000', '1000', '1000', '1000', '1111'], I: ['111', '010', '010', '010', '111'], Z: ['1111', '0001', '0110', '1000', '1111'], N: ['1001', '1101', '1011', '1001', '1001'],
  T: ['11111', '00100', '00100', '00100', '00100'], A: ['0110', '1001', '1111', '1001', '1001'], M: ['10001', '11011', '10101', '10001', '10001'] };
function pxRuns(str) { const runs = []; let x0 = 0; for (const ch of str) { const g = PXF[ch]; if (!g) { x0 += 3; continue; }
    for (let r = 0; r < 5; r++) { const row = g[r]; let c = 0; while (c < row.length) { if (row[c] === '1') { let e = c; while (e < row.length && row[e] === '1') e++; runs.push([x0 + c, r, e - c]); c = e; } else c++; } }
    x0 += g[0].length + 1; } return { runs, W: x0 - 1 }; }
/* upright text on a wall: centre (x, z), baseline-to-top centred at height yc, along (ux, uz), out of the wall (nx, nz) */
function pxWall(G, str, x, yc, z, ux, uz, nx, nz, pw, col) { const { runs, W } = pxRuns(str);
  for (const [c, r, n] of runs) { const u = (c + n / 2 - W / 2) * pw, y = yc + (2.5 - r - 1) * pw; obox2(G, x + ux * u + nx * .05, y, z + uz * u + nz * .05, n * pw, pw, .06, ux, uz, col, true); } }
/* text lying on the road: centre (x, z), reading along (ux, uz), letters "up" towards (vx, vz) */
function pxFlat(G, str, x, z, y, ux, uz, vx, vz, pw, col) { const { runs, W } = pxRuns(str);
  for (const [c, r, n] of runs) { const u0 = (c - W / 2) * pw, u1 = (c + n - W / 2) * pw, v0 = (2.5 - r - 1) * pw, v1 = v0 + pw, P = (u, v) => [x + ux * u + vx * v, y, z + uz * u + vz * v];
    const a = P(u0, v0), b = P(u1, v0), c2 = P(u1, v1), d = P(u0, v1); G.quad(a, d, c2, b, col, 0, 1, 0); G.quad(a, b, c2, d, col, 0, 1, 0); } }
/* Runde 254 (Nutzer, Nuernberg Feuerwache 5: gates and signs stood in the air - they followed the map outline, the drawn LoD2 wall stands
   metres away): the facade parts of fire stations, police and hospitals are a mesh of their own per map tile; each wall is moved along its
   normal onto the nearest drawn LoD2 wall (ray 5 m in, 6 m out), and the mesh is built again whenever LoD2 tiles arrive */
const FACS = new Map();
function lodWalls(rec) { if (rec.wallG || !rec.data || !rec.data.idx) return rec.wallG; const d = rec.data, P = d.pos, I = d.idx, G = new Map();
  for (let i = 0; i < I.length; i += 3) { const a = I[i], b = I[i + 1], c = I[i + 2]; if (d.kind[a] !== 0) continue; const q = [[P[a * 3], P[a * 3 + 2]], [P[b * 3], P[b * 3 + 2]], [P[c * 3], P[c * 3 + 2]]];
    let best = null, bl = 0; for (const [u, v] of [[0, 1], [1, 2], [0, 2]]) { const l = Math.hypot(q[u][0] - q[v][0], q[u][1] - q[v][1]); if (l > bl) { bl = l; best = [q[u], q[v]]; } } if (bl < .5) continue;
    const s4 = [best[0][0], best[0][1], best[1][0], best[1][1]];
    for (let x = Math.floor(Math.min(s4[0], s4[2]) / 8); x <= Math.floor(Math.max(s4[0], s4[2]) / 8); x++) for (let z = Math.floor(Math.min(s4[1], s4[3]) / 8); z <= Math.floor(Math.max(s4[1], s4[3]) / 8); z++) { const k = x * 100003 + z; let l = G.get(k); if (!l) G.set(k, l = []); l.push(s4); } }
  return rec.wallG = G; }
function facSnap(mx, mz, nx, nz) { const ax = mx - nx * 9, az = mz - nz * 9; let best = null;
  { let roof = false; /* only where a LoD2 roof lies over the inside - a building drawn from the map keeps its own wall (Kassel-Wolfsanger);
       Runde 257: looked for at several depths up to 8 m behind the map outline (Nuernberg: the LoD2 wall stands further back than 2.5 m) */
    for (const dd of [-1, 1, 2.5, 4, 6, 8]) { const ix = mx - nx * dd, iz = mz - nz * dd, k = Math.floor(ix / 16) * 100003 + Math.floor(iz / 16);
      for (const rec of lod2.values()) { const l = rec.coverG && rec.coverG.get(k); if (l) for (let i = 0; i < l.length && !roof; i += 2) roof = inTri(ix, iz, l[i], l[i + 1]); if (roof) break; } if (roof) break; }
    if (!roof) return 0; }
  for (const rec of lod2.values()) { const G = lodWalls(rec); if (!G || !G.size) continue; const seen = new Set();
    for (let t = 0; t <= 15; t += 2) { const k = Math.floor((ax + nx * t) / 8) * 100003 + Math.floor((az + nz * t) / 8), l = G.get(k); if (!l) continue;
      for (const sg of l) { if (seen.has(sg)) continue; seen.add(sg); const fx = sg[2] - sg[0], fz = sg[3] - sg[1], fl = Math.hypot(fx, fz) || 1; if (Math.abs((fx * nx + fz * nz) / fl) > .4) continue;
        const den = nx * fz - nz * fx; if (Math.abs(den) < 1e-6) continue; const tt = ((sg[0] - ax) * fz - (sg[1] - az) * fx) / den, uu = ((sg[0] - ax) * nz - (sg[1] - az) * nx) / den;
        if (tt < 0 || tt > 15 || uu < -.02 || uu > 1.02) continue; if (best === null || Math.abs(tt - 9) < Math.abs(best - 9)) best = tt; } } }
  return best === null ? 0 : best - 9; } /* (ray 9 m in, 6 m out) */
function facadeGeo(G, kind, W0, wi, fh, fm, S) {
  const sn = facSnap(W0.mx, W0.mz, W0.nx, W0.nz), W = Object.assign({}, W0, { mx: W0.mx + W0.nx * sn, mz: W0.mz + W0.nz * sn });
  const { mx, mz, nx, nz, ux, uz, Lg } = W, fp = { h: fh, minH: fm }, h = fm + Math.max(2.6, Math.min(fh - 1.4, fh * 0.75)), o = .3;
  const WHITE = hex('#f4f4f0'), RED = hex('#cf2b2b'), BLUE = hex('#2b4f9e'), GLASS = hex('#9db5c8'), GREY = hex('#b7bcc0'), DARK = hex('#5d6266');
  const at = (u, off) => [mx + ux * u + nx * off, mz + uz * u + nz * off];
        /* Runde 250 (Nutzer: signs a little above head height, marked towards the street): sign band at 2.6-3.4 m (fire station: above the
           gates at 3.5-4.3 m), pixel lettering, below it the typical front - fire station: red roll gates, police: glass entrance with canopy,
           hospital: canopy over the emergency entrance (the red cross stays high up) */
        if (kind === 'H' && wi === 0) { obox2(G, mx + nx * o, h - 1.6, mz + nz * o, 3.4, 3.2, .12, ux, uz, RED, true); obox2(G, mx + nx * (o + .08), h - 1.4, mz + nz * (o + .08), 3.0, 2.8, .08, ux, uz, WHITE, true);
          obox2(G, mx + nx * (o + .14), h - 1.2, mz + nz * (o + .14), .8, 2.4, .08, ux, uz, RED, true); obox2(G, mx + nx * (o + .14), h - .4, mz + nz * (o + .14), 2.4, .8, .08, ux, uz, RED, true); }
        const sw = Math.min(Lg * .8, kind === 'H' ? 9 : kind === 'P' ? 7 : 10), word = kind === 'H' ? 'NOTAUFNAHME' : kind === 'P' ? 'POLIZEI' : 'FEUERWEHR', y0 = kind === 'F' && wi === 0 ? 3.5 : 2.6, sh = .8;
        if (wi > 0) { }
        else if (kind === 'F') { const ng = Math.max(1, Math.min(4, Math.floor(Lg * .85 / 5))), gw = 4;
          for (let g = 0; g < ng; g++) { const u = (g - (ng - 1) / 2) * 5, [gx, gz] = at(u, o);
            obox2(G, gx - nx * .275, 0, gz - nz * .275, gw, 3.3, .65, ux, uz, hex('#c9302c'), true); /* Runde 256 (Nutzer: gates not at the wall - 'extrude to the wall'): parts reach 0.35 m behind the (snapped) wall - Runde 257: 2.5 m could come out on the far side of thin buildings */ obox2(G, gx + nx * .06, 2.6, gz + nz * .06, gw * .8, .35, .04, ux, uz, GLASS, true);
            for (let k = 1; k <= 5; k++) obox2(G, gx + nx * .06, k * .42, gz + nz * .06, gw, .05, .04, ux, uz, hex('#7a1d1a'), true); } }
        else if (kind === 'P') { const [gx, gz] = at(0, o); obox2(G, gx - nx * .27, 0, gz - nz * .27, 2.4, 2.4, .62, ux, uz, GLASS, true); obox2(G, gx + nx * .05, 0, gz + nz * .05, .12, 2.4, .04, ux, uz, DARK, true);
          const [cx, cz] = at(0, .8); obox2(G, cx, 2.42, cz, 4, .14, 1.9, ux, uz, GREY, true); }
        else if (kind === 'H') { const [gx, gz] = at(0, o); obox2(G, gx - nx * .27, 0, gz - nz * .27, 3.2, 2.3, .62, ux, uz, GLASS, true); obox2(G, gx + nx * .05, 0, gz + nz * .05, .12, 2.3, .04, ux, uz, DARK, true);
          const [cx, cz] = at(0, 1.25); obox2(G, cx, 2.35, cz, Math.min(Lg * .8, 10), .16, 2.9, ux, uz, GREY, true);
          for (const sd of [-1, 1]) { const [px, pz] = at(sd * (Math.min(Lg * .8, 10) / 2 - .3), 2.5); obox2(G, px, 0, pz, .15, 2.35, .15, ux, uz, DARK, true); } }
        { const [sx, sz] = at(0, o + (kind === 'H' ? .02 : 0)); obox2(G, sx - nx * .265, y0, sz - nz * .265, sw, sh, .65, ux, uz, kind === 'P' ? BLUE : kind === 'H' ? RED : WHITE, true);
          S.push([kind + ':' + word, sx + nx * .075, y0 + sh / 2, sz + nz * .075, sw, sh, nx, nz]); /* Runde 255 (Nutzer: lettering not pixel-like - the shader makes the pixels): drawn by the app as a texture */
          /* Runde 251 (Nutzer: readable from the 3rd person view): beside the sign a short blade sign sticks out into the street, symbol on both
             faces - fire station: white flame on red, police: white star on blue, hospital: red cross on white; 1.4 m panel from 2.6 m (fire station 3.5 m) on an arm, 1.7 m out */
          { let bu = sw / 2 + 1.0; if (bu > Lg / 2 - .4) bu = -bu; if (Math.abs(bu) <= Lg / 2 - .4) { const [bx, bz] = at(bu, o), by = Math.max(2.6, y0), bg = kind === 'F' ? hex('#c9302c') : kind === 'P' ? BLUE : WHITE, fg = kind === 'H' ? RED : WHITE;
              const SYM = kind === 'F' ? ['00100', '01100', '01110', '11111', '01110'] : kind === 'P' ? ['00100', '11111', '01110', '01010', '10001'] : ['00100', '00100', '11111', '00100', '00100'];
              obox2(G, bx + nx * .6, by + 1.45, bz + nz * .6, 2.2, .08, .08, nx, nz, DARK, true); const cx = bx + nx * 1.0, cz = bz + nz * 1.0;
              obox2(G, cx, by, cz, 1.4, 1.4, .1, nx, nz, bg, true); if (kind === 'H') obox2(G, cx, by - .03, cz, 1.46, 1.46, .08, nx, nz, RED, true);
              for (const sd of [-1, 1]) S.push(['sym:' + kind, cx + ux * sd * .065, by + .7, cz + uz * sd * .065, 1.3, 1.3, ux * sd, uz * sd]); } } }
}
function postFac(key) { const L = FACS.get(key); if (!L || !L.length) return; const G = new Geo(true), signs = [];
  for (const f of L) { const from = G.p.length, base = TERRAIN_ON ? dzLift(f.w.mx, f.w.mz, hAt(f.w.mx, f.w.mz)) : 0, S = []; facadeGeo(G, f.kind, f.w, f.wi, f.fh, f.fm, S); G.lift(from, base); for (const q of S) { q[2] += base; signs.push(q); } }
  post({ type: 'signs', key: 'm:' + key + ':fac', list: signs }); /* Runde 255 */
  if (!G.p.length) return; const o = G.out(); post({ type: 'bld', key: 'm:' + key + ':fac', pos: o.pos, nor: o.nor, col: o.col, fac: o.fac, wal: o.wal, base: o.base }, [o.pos.buffer, o.nor.buffer, o.col.buffer, o.fac.buffer, o.wal.buffer, o.base.buffer]); }
function refreshFacs() { for (const k of FACS.keys()) postFac(k); }
function ribbon(G, l, w, y, col) { // l: polyline [x, z, …]
  const h = w / 2;
  for (let i = 0; i + 3 < l.length; i += 2) {
    const ax = l[i], az = l[i + 1], bx = l[i + 2], bz = l[i + 3], dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz); if (L < 0.01) continue;
    const nx = -dz / L * h, nz = dx / L * h;
    G.quad([ax + nx, y, az + nz], [bx + nx, y, bz + nz], [bx - nx, y, bz - nz], [ax - nx, y, az - nz], col, 0, 1, 0);
  }
  if (w >= 3) for (let i = 0; i < l.length; i += 2) { // joints
    const x = l[i], z = l[i + 1];
    for (let k = 0; k < 6; k++) { const a = k / 6 * Math.PI * 2, b = (k + 1) / 6 * Math.PI * 2; G.tri(x, y, z, x + Math.cos(a) * h, y, z + Math.sin(a) * h, x + Math.cos(b) * h, y, z + Math.sin(b) * h, col, 0, 1, 0); }
  }
}
function dashes(G, l, y) {
  let acc = 0;
  for (let i = 0; i + 3 < l.length; i += 2) {
    const ax = l[i], az = l[i + 1], dx = l[i + 2] - ax, dz = l[i + 3] - az, L = Math.hypot(dx, dz); if (L < 0.01) continue;
    const ux = dx / L, uz = dz / L, nx = -uz * .08, nz = ux * .08;
    for (let t = (6 - acc % 6) % 6; t + 2.5 < L; t += 6) {
      const sx = ax + ux * t, sz = az + uz * t, ex = sx + ux * 2.5, ez = sz + uz * 2.5;
      G.quad([sx + nx, y, sz + nz], [ex + nx, y, ez + nz], [ex - nx, y, ez - nz], [sx - nx, y, sz - nz], MARK, 0, 1, 0);
    }
    acc += L;
  }
}
function sampleLineDir(l, step, cb) { // like sampleLine, but also hands over the unit direction
  let acc = step / 2;
  for (let i = 0; i + 3 < l.length; i += 2) {
    const ax = l[i], az = l[i + 1], dx = l[i + 2] - ax, dz = l[i + 3] - az, L = Math.hypot(dx, dz);
    while (acc < L) { cb(ax + dx * acc / L, az + dz * acc / L, dx / L, dz / L); acc += step; }
    acc -= L;
  }
}
function sampleLine(l, step, cb) {
  let acc = step / 2;
  for (let i = 0; i + 3 < l.length; i += 2) {
    const ax = l[i], az = l[i + 1], dx = l[i + 2] - ax, dz = l[i + 3] - az, L = Math.hypot(dx, dz);
    while (acc < L) { cb(ax + dx * acc / L, az + dz * acc / L); acc += step; }
    acc -= L;
  }
}

/* ------------------------------------------------------------ LoD2 tile -> geometry */
function parseB3dm(buf, tile) {
  const dv = new DataView(buf);
  const ftj = dv.getUint32(12, true), ftb = dv.getUint32(16, true), btj = dv.getUint32(20, true), btb = dv.getUint32(24, true);
  let o = 28 + ftj + ftb;
  let ids = null; try { ids = JSON.parse(td.decode(new Uint8Array(buf, o, btj))).gml_id; } catch (e) { }
  o += btj + btb;
  const g0 = o, jl = dv.getUint32(g0 + 12, true);
  const gj = JSON.parse(td.decode(new Uint8Array(buf, g0 + 20, jl)));
  const bin = g0 + 20 + jl + 8;
  const read = (i) => {
    const a = gj.accessors[i], bv = gj.bufferViews[a.bufferView], comps = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type];
    const cs = { 5126: 4, 5123: 2, 5125: 4, 5121: 1 }[a.componentType], stride = bv.byteStride || cs * comps, base = bin + (bv.byteOffset || 0) + (a.byteOffset || 0);
    const out = a.componentType === 5126 ? new Float32Array(a.count * comps) : new Uint32Array(a.count * comps);
    for (let k = 0; k < a.count; k++) for (let c = 0; c < comps; c++) {
      const off = base + k * stride + c * cs;
      out[k * comps + c] = a.componentType === 5126 ? dv.getFloat32(off, true) : a.componentType === 5123 ? dv.getUint16(off, true) : a.componentType === 5125 ? dv.getUint32(off, true) : dv.getUint8(off);
    }
    return out;
  };
  const prims = gj.meshes[0].primitives;
  const parts = prims.map(pr => {
    const mat = gj.materials && gj.materials[pr.material], bc = mat && mat.pbrMetallicRoughness && mat.pbrMetallicRoughness.baseColorFactor;
    const roof = bc ? (bc[0] > bc[1] + 0.2) : false; // reddish material = roof surfaces
    return { pos: read(pr.attributes.POSITION), nor: read(pr.attributes.NORMAL), bid: read(pr.attributes._BATCHID), idx: read(pr.indices), roof };
  });
  let nv = 0, ni = 0; for (const p of parts) { nv += p.pos.length / 3; ni += p.idx.length; }
  const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), bid = new Uint16Array(nv), kind = new Uint8Array(nv), idx = new Uint32Array(ni);
  const col = tile.col, c = O.c;
  let v = 0, ii = 0;
  for (const p of parts) {
    const n = p.pos.length / 3;
    for (let k = 0; k < n; k++) {
      const X = col.ox + p.pos[k * 3], Y = col.oy - p.pos[k * 3 + 2], H = p.pos[k * 3 + 1] + col.oz;
      pos[(v + k) * 3] = (X - O.X0) * c; pos[(v + k) * 3 + 1] = H; pos[(v + k) * 3 + 2] = -(Y - O.Y0) * c;
      let nx = p.nor[k * 3] / c, ny = p.nor[k * 3 + 1], nz = p.nor[k * 3 + 2] / c; const l = Math.hypot(nx, ny, nz) || 1;
      nor[(v + k) * 3] = nx / l; nor[(v + k) * 3 + 1] = ny / l; nor[(v + k) * 3 + 2] = nz / l;
      bid[v + k] = p.bid[k];
      kind[v + k] = p.roof ? (ny / l > 0.97 ? 2 : 1) : 0; // 0 wall, 1 pitched roof, 2 flat roof
    }
    for (let k = 0; k < p.idx.length; k++) idx[ii + k] = p.idx[k] + v;
    v += n; ii += p.idx.length;
  }
  // per-batch centroid (footprint) and identity
  let mb = 0; for (let k = 0; k < nv; k++) if (bid[k] > mb) mb = bid[k];
  const nb = Math.max(mb + 1, (ids && ids.length) || 0);
  const sx = new Float64Array(nb), sz = new Float64Array(nb), cnt = new Uint32Array(nb);
  for (let k = 0; k < nv; k++) { const b = bid[k]; sx[b] += pos[k * 3]; sz[b] += pos[k * 3 + 2]; cnt[b]++; }
  const cent = new Float32Array(nb * 2), seed = new Float32Array(nb), top = new Float32Array(nb);
  for (let k = 0; k < nv; k++) { const y = pos[k * 3 + 1]; if (y > top[bid[k]]) top[bid[k]] = y; }
  for (let b = 0; b < nb; b++) { cent[b * 2] = cnt[b] ? sx[b] / cnt[b] : 0; cent[b * 2 + 1] = cnt[b] ? sz[b] / cnt[b] : 0; seed[b] = hashStr(ids && ids[b] ? ids[b] : String(b + tile.id)); }
  /* Runde 498 (Earth-Gegenprobe: Schloss Charlottenburg als weißer Wohnblock): the vertex mean of a U- or L-shaped building lies in its courtyard - outside the
     building, so no OSM outline was found there (no castle style, no year, no material). Such buildings take the middle of their largest roof triangle instead */
  { const inR = new Uint8Array(nb), bestA = new Float32Array(nb), bx = new Float32Array(nb), bz = new Float32Array(nb);
    for (let i = 0; i < idx.length; i += 3) { const a = idx[i], b2 = idx[i + 1], c = idx[i + 2], b = bid[a]; if (kind[a] === 0) continue;
      const ax = pos[a * 3], az = pos[a * 3 + 2], ux = pos[b2 * 3] - ax, uz = pos[b2 * 3 + 2] - az, vx = pos[c * 3] - ax, vz = pos[c * 3 + 2] - az, d = ux * vz - uz * vx;
      if (Math.abs(d) < 1e-6) continue; const A = Math.abs(d) / 2;
      if (A > bestA[b]) { bestA[b] = A; bx[b] = ax + (ux + vx) / 3; bz[b] = az + (uz + vz) / 3; }
      if (!inR[b]) { const px = cent[b * 2] - ax, pz = cent[b * 2 + 1] - az, s1 = (px * vz - pz * vx) / d, s2 = (ux * pz - uz * px) / d; if (s1 >= 0 && s2 >= 0 && s1 + s2 <= 1) inR[b] = 1; } }
    for (let b = 0; b < nb; b++) if (!inR[b] && bestA[b] > 0) { cent[b * 2] = bx[b]; cent[b * 2 + 1] = bz[b]; } }
  // several batches (wall surfaces, roof surfaces) belong to the same building: group them by gml_id
  const grp = new Uint32Array(nb), gIndex = new Map();
  for (let b = 0; b < nb; b++) { const id = ids && ids[b] ? ids[b] : 'b' + b; let g = gIndex.get(id); if (g === undefined) { g = gIndex.size; gIndex.set(id, g); } grp[b] = g; }
  return { pos, nor, idx, bid, kind, cent, seed, top, nb, grp, ng: gIndex.size, roofM: null, roofT: null };
}
/* per-building traits -> vertex colour + facade code (aFac: x = era + 8*party wall + 16*shop, y = roof type) */
/* Runde 362 (Nutzer, Ornbau Stadtmauer: "hat keine wirkliche Dicke" und "Fenster - ist das korrekt?"): LoD2 carries town walls as buildings
   with a footprint of about half a metre, drawn as a paper-thin house front with windows. OSM has only barrier=city_wall lines without
   width. A LoD2 group whose walls (perimeter = wall area / height) enclose a band under 2 m wide (width = 2 x ground area / perimeter),
   at least 60 m round (towers and gables stay houses) is a wall: every vertex is pushed out along the wall normals at its ground position until the
   band is 1.6 m wide, and colourLod2 draws it in grey stone without windows, a roofed wall walk with tiles (wallG) */
function thickWalls(d) { if (!d || !d.ng || !d.idx || !d.kind) return; const P = d.pos, I = d.idx, N = d.nor, ng = d.ng;
  const roofA = new Float64Array(ng), upA = new Float64Array(ng), slopeA = new Float64Array(ng), wallA = new Float64Array(ng), lo = new Float32Array(ng).fill(1e9), hi = new Float32Array(ng).fill(-1e9);
  for (let k = 0; k < P.length / 3; k++) { const g = d.grp[d.bid[k]], y = P[k * 3 + 1]; if (y < lo[g]) lo[g] = y; if (y > hi[g]) hi[g] = y; }
  for (let i = 0; i < I.length; i += 3) { const a = I[i], b = I[i + 1], c = I[i + 2], g = d.grp[d.bid[a]]; const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2], vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz); if (l < 1e-6) continue; if (ny > 0) { upA[g] += ny / 2; } if (d.kind[a] === 2 || Math.abs(ny) / l > .7) { roofA[g] += Math.abs(ny) / 2; if (Math.abs(ny) / l < .95) slopeA[g] += Math.abs(ny) / 2; } else if (Math.abs(ny) / l < .3) wallA[g] += l / 2; } /* ground area = every roof face projected (steep gables too: Rothenburg houses passed as walls) */
  /* columns: vertices at the same ground position; a wall's height is the median column (a wall running down a slope has a huge hi - lo) */
  const cols = new Map(), ck = (g, x, z) => g + ':' + Math.round(x * 2) + ',' + Math.round(z * 2);
  for (let k = 0; k < P.length / 3; k++) { const g = d.grp[d.bid[k]], kk = ck(g, P[k * 3], P[k * 3 + 2]), y = P[k * 3 + 1], c = cols.get(kk); if (c) { if (y < c[0]) c[0] = y; if (y > c[1]) c[1] = y; } else cols.set(kk, [y, y, g]); }
  const spans = new Map(); for (const c of cols.values()) { if (c[1] - c[0] < .5) continue; let a = spans.get(c[2]); if (!a) spans.set(c[2], a = []); a.push(c[1] - c[0]); }
  const wallG = new Uint8Array(ng), off = new Float32Array(ng); let nw = 0;
  const hr = new Float32Array(ng);
  for (let g = 0; g < ng; g++) { const a = spans.get(g); if (!a || a.length < 6 || !roofA[g]) continue; a.sort((u, v) => u - v); const H = a[a.length >> 1], lowH = a[Math.floor(a.length * .1)]; if (H < 2) continue;
    const per = wallA[g] / H, fp = Math.max(roofA[g], upA[g]), wid = 2 * fp / per; /* v1006 (Nutzer, Ornbau: "merkwürdige Struktur"): ~50 ordinary houses passed as walls - their steep roof faces
      were not counted, the ground area came out 6-30 m2 for a 15 x 15 m house. The ground area is now everything facing up (projected) */
    if (per >= 60 && wid < 2 && wid > .05) { wallG[g] = 1; hr[g] = Math.max(2, Math.min(H, lowH, 9)); off[g] = Math.max(.15, Math.min(.75, (1.6 - wid) / 2)); nw++; } }
  if (!nw) return; d.wallG = wallG; for (let g = 0; g < ng; g++) if (wallG[g] && slopeA[g] > roofA[g] / 2) wallG[g] = 2; /* 2: a roofed wall walk (tiles) */
  /* every wall vertex keeps its height above its own column foot: loadLod2 stands the wall on the terrain point by point */
  /* LoD2 extrudes a wall from one flat foot (its lowest point) up to a top that follows the slope, so the foot says nothing: each column
     gets the wall's height above our terrain - the low tenth of its columns (where foot and ground meet), at most 9 m (town walls are 6-9 m, Rothenburg 7 m), the walk on top keeps its shape */
  const vb = new Float32Array(P.length / 3).fill(NaN); for (let k = 0; k < P.length / 3; k++) { const g = d.grp[d.bid[k]]; if (!wallG[g]) continue; const c = cols.get(ck(g, P[k * 3], P[k * 3 + 2])); if (!c) continue;
    const y = P[k * 3 + 1]; vb[k] = y - c[0] < .3 ? 0 : Math.max(0, hr[g] - (c[1] - y)); } d.wallFoot = vb;
  const key = (g, x, z) => g + ':' + Math.round(x * 10) + ',' + Math.round(z * 10), acc = new Map();
  for (let k = 0; k < P.length / 3; k++) { const g = d.grp[d.bid[k]]; if (!wallG[g]) continue; const nx = N[k * 3], ny = N[k * 3 + 1], nz = N[k * 3 + 2]; if (Math.abs(ny) > .3) continue; const h = Math.hypot(nx, nz); if (h < .5) continue;
    const kk = key(g, P[k * 3], P[k * 3 + 2]); let e = acc.get(kk); if (!e) acc.set(kk, e = []); if (!e.some(q => q[0] * nx / h + q[1] * nz / h > .98)) e.push([nx / h, nz / h]); }
  const near = (g, x, z) => { let e = acc.get(key(g, x, z)); if (e) return e; for (const dx of [-1, 0, 1]) for (const dz of [-1, 0, 1]) { e = acc.get(g + ':' + (Math.round(x * 10) + dx) + ',' + (Math.round(z * 10) + dz)); if (e) return e; } return null; };
  for (let k = 0; k < P.length / 3; k++) { const g = d.grp[d.bid[k]]; if (!wallG[g]) continue; const e = near(g, P[k * 3], P[k * 3 + 2]); if (!e) continue;
    let mx = 0, mz = 0; for (const q of e) { mx += q[0]; mz += q[1]; } const ml = Math.hypot(mx, mz); if (ml < .2) continue; mx /= ml; mz /= ml; const cs = Math.max(.5, mx * e[0][0] + mz * e[0][1]), o = off[g] / cs;
    P[k * 3] += mx * o; P[k * 3 + 2] += mz * o; } }
function colourLod2(t) {
  const n = t.pos.length / 3, col = new Float32Array(n * 3), fac = new Float32Array(n * 2);
  const gT = new Uint8Array(t.nb), wallC = [], roofC = [], flatC = [], code = new Float32Array(t.nb), rT = new Uint8Array(t.nb), own = [], lvls = new Uint8Array(t.nb);
  // hydraulic structures (Edersee dam: a 48 m wall drawn in a house colour): a building whose ground outline stands for a good
  // part in or right at the water is a dam, weir, lock or quay structure -> grey stone/concrete, no windows
  const wetG = new Uint8Array(t.ng || 0);
  if (wetCells.size && t.ng) { const an = new Uint32Array(t.ng), wn = new Uint32Array(t.ng), P = t.pos;
    for (let k = 0; k < P.length / 3; k += 2) { if (P[k * 3 + 1] > 1.5) continue; const g = t.grp[t.bid[k]], x = P[k * 3], z = P[k * 3 + 2]; an[g]++;
      let w = false; for (const [u, v] of [[0, 0], [4, 0], [-4, 0], [0, 4], [0, -4]]) if (wetCells.has(wk(x + u, z + v))) { w = true; break; } if (w) wn[g]++; }
    for (let g = 0; g < t.ng; g++) if (an[g] >= 6 && wn[g] / an[g] > .6) wetG[g] = 1;
    // dams: long thin structures (> 60 m, length >= 4x width) with water within 12 m on part of the outline
    const sx = new Float64Array(t.ng), sz = new Float64Array(t.ng), sxx = new Float64Array(t.ng), szz = new Float64Array(t.ng), sxz = new Float64Array(t.ng), cn = new Uint32Array(t.ng), nw = new Uint32Array(t.ng);
    for (let k = 0; k < P.length / 3; k += 2) { if (P[k * 3 + 1] > 1.5) continue; const g = t.grp[t.bid[k]], x = P[k * 3], z = P[k * 3 + 2];
      cn[g]++; sx[g] += x; sz[g] += z; sxx[g] += x * x; szz[g] += z * z; sxz[g] += x * z;
      for (const [u, v] of [[12, 0], [-12, 0], [0, 12], [0, -12], [8, 8], [-8, -8], [8, -8], [-8, 8]]) if (wetCells.has(wk(x + u, z + v))) { nw[g]++; break; } }
    for (let g = 0; g < t.ng; g++) { if (wetG[g] || cn[g] < 8) continue; const n = cn[g], mx = sx[g] / n, mz = sz[g] / n, a = sxx[g] / n - mx * mx, c = szz[g] / n - mz * mz, b = sxz[g] / n - mx * mz;
      const tr = (a + c) / 2, dd = Math.sqrt(Math.max(0, tr * tr - (a * c - b * b))), l1 = tr + dd, l2 = Math.max(1e-3, tr - dd); // spread along the main axes
      const len = Math.sqrt(12 * l1), wid = Math.sqrt(12 * l2);
      if (len > 60 && len > 4 * wid && nw[g] / n > .3) wetG[g] = 1; } }
  const hasFp = new Uint8Array(t.ng || 0); if (t.ng) for (let b = 0; b < t.nb; b++) if (fpAt(t.cent[b * 2], t.cent[b * 2 + 1])) hasFp[t.grp[b]] = 1; // any part inside an OSM building outline
  /* Runde 333 (Dortmund Nordstadt against Google Earth: big logistics halls drawn with rows of windows like housing blocks - the hall facade
     came only from the map outline, which was not a hall there): a LoD2 group with >= 2500 m2 of roof, >= 60 % of it flat (rows of skylights), under 22 m, is a hall (60 %: rows of skylights) */
  const roofA = new Float32Array(t.ng || 0), flatA = new Float32Array(t.ng || 0); if (t.ng && t.idx && t.kind) { const P = t.pos, I = t.idx;
    for (let i = 0; i < I.length; i += 3) { const a = I[i], b2 = I[i + 1], c = I[i + 2]; if (t.kind[a] !== 2) continue; const ux = P[b2 * 3] - P[a * 3], uy = P[b2 * 3 + 1] - P[a * 3 + 1], uz = P[b2 * 3 + 2] - P[a * 3 + 2], vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz); if (l < 1e-6) continue; const g = t.grp[t.bid[a]], ar = Math.abs(ny) / 2; roofA[g] += ar; if (Math.abs(ny) / l > .97) flatA[g] += ar; } }
  let gM = null; if (t.roofM) { gM = new Int32Array(t.ng || 1).fill(-1); for (let b = 0; b < t.nb; b++) if (t.roofM[b * 3] >= 0 && gM[t.grp[b]] < 0) gM[t.grp[b]] = b; }
  for (let b = 0; b < t.nb; b++) {
    const s = t.seed[b], cx = t.cent[b * 2], cz = t.cent[b * 2 + 1], src = colourAt(cx, cz), fp = inheritFp(fpAt(cx, cz), cx, cz);
    own[b] = fp;
    const gg = t.grp[b], lodHall = flatA[gg] >= .6 * roofA[gg] && ((roofA[gg] >= 2500 && t.top[b] < 22) || (roofA[gg] >= 1200 && t.top[b] < 16)) && /* like the map rule: > 1200 m2 under 16 m */ !(fp && ((fp.year && fp.year < 1950) || fp.btype || fp.levels > 3 || fp.landmark || fp.util));
    const era = (fp && fp.hall || lodHall) && t.top[b] < 22 ? 6 : eraFromYear(fp && fp.year) || eraAt(cx, cz, s) || eraGuess(t.top[b], fp ? (fp.maxx - fp.minx) * (fp.maxz - fp.minz) : 200);
    code[b] = era + (fp && fp.shop ? 16 : 0) + (hashStr('v' + s) < 0.5 ? 32 : 0) + ((fp && fp.btype) || 0) * 512; // building type -> facade style (church, tower, castle, hall, glass, civic)
    const fArea = fp ? Math.abs(ringArea(fp.p)) : 999;
    if ((fp && fp.util) || (t.top[b] < 4.5 && fArea < 60)) code[b] += 8; // shed, garage, tiny annex: no windows (drawn like a party wall)
    lvls[b] = (fp && fp.levels) || 0;
    const mb = t.roofM && t.roofM[b * 3] >= 0 ? b : gM ? gM[t.grp[b]] : -1; /* Runde 498: a roof part without its own measurement takes the one of its building */
    const m = mb >= 0 ? [t.roofM[mb * 3], t.roofM[mb * 3 + 1], t.roofM[mb * 3 + 2]] : null;
    wallC[b] = src && src.wall ? src.wall : fp && fp.btype === 3 ? castleWall(era, s, cx, cz, 700) : fp && (fp.btype === 1 || fp.btype === 2) ? sacredWall(era, s, cx, cz) : fp && fp.btype === 6 ? civicWall(era, s, cx, cz) : wallFor(era, s, cx, cz);
    if (src && src.wall ? src.brick : wallC[b].brick) code[b] += 128;
    roofC[b] = m || (src && src.roof) || roofGuess(cx, cz, s, t.top[b], fp && fp.btype);
    flatC[b] = m || (src && src.roof) || ((fp && fp.hall) || lodHall ? hex('#c3c6c8') : FLATROOF); /* Runde 241: halls from LoD2 get a light roof too */
    rT[b] = t.roofT ? t.roofT[b] : 255;
    if (t.wallG && t.wallG[t.grp[b]]) { wallC[b] = jitter(hex('#a1988a'), s); code[b] = (code[b] & ~128) | 8; roofC[b] = flatC[b] = t.wallG[t.grp[b]] === 2 ? jitter(hex('#a8553c'), s) : jitter(hex('#8e877c'), s); } /* Runde 362: town walls in stone, no windows */
    if (wetG[t.grp[b]] && !hasFp[t.grp[b]] && t.top[b] > 3) { /* no OSM building on it: dams are man_made=dam, warehouses on a canal are buildings (Speicherstadt) */ wallC[b] = jitter(hex('#8f8d86'), s); code[b] = (code[b] & ~128) | 8; roofC[b] = flatC[b] = hex('#8a8880'); } // water structure: grey, no windows
    if (!m && !(src && src.roof)) { const g = flatGuess(era, fp && fp.util, s); if (g) { flatC[b] = g[0]; gT[b] = g[1]; } }
  }
  // party walls: a wall with another building right behind it gets no windows
  const party = new Uint8Array(n), P = t.pos, N = t.nor, I = t.idx;
  for (let i = 0; i < I.length; i += 3) {
    const a = I[i], b = I[i + 1], c = I[i + 2]; if (t.kind[a] !== 0) continue;
    const nx = N[a * 3], nz = N[a * 3 + 2], l = Math.hypot(nx, nz); if (l < 0.5) continue;
    const mx = (P[a * 3] + P[b * 3] + P[c * 3]) / 3 + nx / l * 0.8, my = (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3, mz = (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3 + nz / l * 0.8;
    const nb = fpAt(mx, mz, own[t.bid[a]]);
    /* Runde 496 (Nutzer: bei manchen Gebaeuden fehlen Texturen, Ebertstrasse): a footprint that also covers the inside of the wall encloses this building (outline around parts, overlapping site polygon) - that is no neighbour.
       (A lower neighbour still makes a party wall: real fire walls stay blank above lower houses too.) */
    if (nb && nb.h > Math.min(my, 3) && !inPoly(mx - nx / l * 1.6, mz - nz / l * 1.6, nb.p)) { party[a] = party[b] = party[c] = 1; }
  }
  // eave height per building (lowest point of the pitched roof), and the extent of every wall face along the wall,
  // so the shader can spread whole windows evenly over each wall and stop at the eave
  // eave = lowest point of the pitched roof of the whole building (all its batches)
  // (low roofs of the same building, e.g. entrance canopies or garages, must not pull the eave down: only roof points above half the height count)
  const gTop = new Float32Array(t.ng), gEave = new Float32Array(t.ng).fill(Infinity);
  for (let k = 0; k < n; k++) { const g = t.grp[t.bid[k]], y = P[k * 3 + 1]; if (y > gTop[g]) gTop[g] = y; }
  for (let k = 0; k < n; k++) { const g = t.grp[t.bid[k]], y = P[k * 3 + 1]; if (t.kind[k] === 1 && y >= gTop[g] * 0.5 && y < gEave[g]) gEave[g] = y; }
  const eaveOf = b => { const g = t.grp[b]; return isFinite(gEave[g]) ? gEave[g] : gTop[g]; };
  const faceOf = new Array(n), faces = new Map();
  for (let i = 0; i < I.length; i += 3) {
    const a = I[i]; if (t.kind[a] !== 0) continue;
    const nx = N[a * 3], nz = N[a * 3 + 2], l = Math.hypot(nx, nz); if (l < 0.3) continue;
    const ux = nx / l, uz = nz / l, tgx = -uz, tgz = ux;
    const key = t.grp[t.bid[a]] + '|' + Math.round(Math.atan2(uz, ux) * 12) + '|' + Math.round((ux * P[a * 3] + uz * P[a * 3 + 2]) / 0.6);
    let f = faces.get(key); if (!f) faces.set(key, f = { lo: Infinity, hi: -Infinity, top: -Infinity, tgx, tgz, ux, uz, sx: 0, sz: 0, k: 0 });
    for (const v of [a, I[i + 1], I[i + 2]]) { const tt = P[v * 3] * f.tgx + P[v * 3 + 2] * f.tgz; if (tt < f.lo) f.lo = tt; if (tt > f.hi) f.hi = tt; if (P[v * 3 + 1] > f.top) f.top = P[v * 3 + 1]; f.sx += P[v * 3]; f.sz += P[v * 3 + 2]; f.k++; faceOf[v] = f; }
  }
  for (const f of faces.values()) f.street = facesStreet(f.sx / f.k, f.sz / f.k, f.ux, f.uz);
  const wal = new Float32Array(n * 3);
  for (let k = 0; k < n; k++) {
    const b = t.bid[k], kd = t.kind[k], c = kd === 0 ? wallC[b] : kd === 2 ? flatC[b] : roofC[b];
    col[k * 3] = c[0]; col[k * 3 + 1] = c[1]; col[k * 3 + 2] = c[2];
    if (kd === 0) {
      const f = faceOf[k], e = eaveOf(b), gable = f && f.top > e + 1.0; // the wall reaches up into a gable -> side wall of a pitched roof
      // aFac.y packs: eave height (m) + 500 if the roof is pitched (knee wall under the roof) + storeys from OSM * 1000
      const pitched = isFinite(gEave[t.grp[b]]);
      fac[k * 2] = code[b] + (party[k] && !(code[b] % 16 >= 8) ? 8 : 0) + (gable ? 64 : 0) + (f && f.street ? 256 : 0);
      fac[k * 2 + 1] = Math.min(e, 499) + (pitched ? 500 : 0) + lvls[b] * 1000;
      if (f) { wal[k * 3] = f.lo; wal[k * 3 + 1] = f.hi - f.lo; wal[k * 3 + 2] = f.top; }
    }
    else fac[k * 2 + 1] = rT[b] !== 255 ? (kd === 1 && (rT[b] === 2 || rT[b] === 4) ? 0 : rT[b]) : (kd === 2 ? (gT[b] || 2) : 0);
  }
  return { col, fac, wal };
}

// air-conditioning units and vents on flat roofs (pixel-art references: roofs are never empty); only where the 3D data has a flat roof
function lod2Props(t, id, shown, tid) { // shown: the index actually drawn (after every hiding rule) - props only on visible roofs
  const G = new Geo(true), P = t.pos, I = shown, /* facade attributes (all 0): drawn with the house material, so they dissolve with their house (Runde 50) */ rnd = mulberry(hashStr('rp' + id) * 1e9 | 0), byG = new Map(), out = [];
  for (let i = 0; i < I.length; i += 3) {
    const a = I[i], b = I[i + 1], c = I[i + 2]; if (t.kind[a] !== 2) continue;
    const y = (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3; if (y < 3) continue;
    const ux = P[b * 3] - P[a * 3], uz = P[b * 3 + 2] - P[a * 3 + 2], vx = P[c * 3] - P[a * 3], vz = P[c * 3 + 2] - P[a * 3 + 2], ar = Math.abs(ux * vz - uz * vx) / 2;
    if (ar < 2) continue;
    const g = t.grp[t.bid[a]]; if (t.wallG && t.wallG[g]) continue; /* Runde 419 (Nutzer, Miltenberg Conradyweg: "da schwebt ein Teil" - a chimney 12 m in the sky): the town wall
       climbs from the Main to the Mildenburg as one LoD2 group; since Runde 362 a wall stands on the terrain point by point, but the roof things
       still took the height of the whole group. A wall carries no AC units, vents, dishes or chimneys */
    let e = byG.get(g); if (!e) byG.set(g, e = { A: 0, tris: [] }); e.A += ar; e.tris.push(a, b, c, ar);
  }
  for (const e of byG.values()) {
    if (e.A < 60 || rnd() < 0.3) continue;
    const n = Math.min(5, Math.floor(e.A / 120) + 1);
    for (let k = 0; k < n; k++) {
      let r = rnd() * e.A, j = 0; for (; j < e.tris.length - 4; j += 4) { r -= e.tris[j + 3]; if (r < 0) break; }
      const a = e.tris[j], b = e.tris[j + 1], c = e.tris[j + 2]; let u = rnd() * .8 + .1, v = rnd() * .8 + .1; if (u + v > .95) { u *= .5; v *= .5; }
      const x = P[a * 3] + u * (P[b * 3] - P[a * 3]) + v * (P[c * 3] - P[a * 3]), z = P[a * 3 + 2] + u * (P[b * 3 + 2] - P[a * 3 + 2]) + v * (P[c * 3 + 2] - P[a * 3 + 2]);
      const y = P[a * 3 + 1] + u * (P[b * 3 + 1] - P[a * 3 + 1]) + v * (P[c * 3 + 1] - P[a * 3 + 1]);
      const rr = rnd(), ty = rr < .45 ? 22 : rr < .68 ? 23 : rr < .88 ? 40 : 41; // AC unit, vent, satellite dish, chimney
      const gb = t.gBase ? t.gBase[t.grp[t.bid[a]]] || 0 : 0, an = rnd() * Math.PI * 2;
      const n0 = G.p.length; roofThing(G, ty, x, y + gb, z, Math.cos(an), Math.sin(an), rnd());
      if (!G.gid) G.gid = []; for (let v = n0 / 3; v < G.p.length / 3; v++) G.gid.push((tid || 0) * 8192 + (t.grp[t.bid[a]] % 8192)); // vanishes with its building
    }
  }
  const geo = G.p.length ? G.out() : null; if (geo && G.gid) geo.gid = Float32Array.from(G.gid);
  return { spr: new Float32Array(out), geo };
}
/* Roof things as small solid bodies (Runde 45; phone test: the sprites were drawn from 30 deg above, seen from roof height on a slope
   the AC unit showed its top and looked tilted). Hard-edged things that are seen from any height are geometry, 6-40 triangles each. */
function roofThing(G, ty, x, y, z, dx, dz, s) { const n0 = G.p.length; roofThing0(G, ty, x, y, z, dx, dz, s);
  for (let i = n0; i < G.p.length; i += 3) { G.p[i] = x + (G.p[i] - x) * 1.4; G.p[i + 1] = y + (G.p[i + 1] - y) * 1.4; G.p[i + 2] = z + (G.p[i + 2] - z) * 1.4; }
  if (G.b) for (let i = n0 / 3; i < G.b.length; i++) G.b[i] = y; } // 1.4 x life size: must read in the iso view; base = the roof it stands on
function roofThing0(G, ty, x, y, z, dx, dz, s) {
  const GREY = hex('#c9cbc8'), DARK = hex('#3c3f42'), MID = hex('#8d9093'), BRICK = hex('#8a4a36'), CAP = hex('#4a4643');
  if (ty === 22) { // air-conditioning unit: box with the fan grille on its long side
    obox(G, x, y, z, 1.3, .85, .8, dx, dz, GREY);
    const fx = x - dz * .41, fz = z + dx * .41; obox(G, fx, y + .15, fz, .6, .55, .02, dx, dz, DARK);
  } else if (ty === 23) { // vent pipe with a cap
    obox(G, x, y, z, .45, .7, .45, dx, dz, MID); obox(G, x, y + .7, z, .7, .1, .7, dx, dz, DARK);
  } else if (ty === 41) { // chimney
    obox(G, x, y, z, .7, 1.4 + s * .6, .55, dx, dz, BRICK); obox(G, x, y + 1.4 + s * .6, z, .8, .12, .65, dx, dz, CAP);
  } else { // satellite dish on a short mast, facing south (+z) and 30 deg up
    obox(G, x, y, z, .07, .75, .07, 1, 0, MID);
    const cy = y + .85, cz = z + .05, R = .5, ny = Math.sin(Math.PI / 6), nz = Math.cos(Math.PI / 6), ux = 1, uy = 0, uz = 0, vx = 0, vy = nz, vz = -ny; // disc axes u (east), v (in the disc plane)
    const W = hex('#e4e4de'), N8 = 10; for (let k = 0; k < N8; k++) { const a0 = k / N8 * Math.PI * 2, a1 = (k + 1) / N8 * Math.PI * 2;
      const p = a => [x + (ux * Math.cos(a) + vx * Math.sin(a)) * R, cy + (uy * Math.cos(a) + vy * Math.sin(a)) * R, cz + (uz * Math.cos(a) + vz * Math.sin(a)) * R], A = p(a0), B = p(a1);
      G.tri(x, cy, cz, A[0], A[1], A[2], B[0], B[1], B[2], W, 0, ny, nz); G.tri(x, cy, cz, A[0], A[1], A[2], B[0], B[1], B[2], MID, 0, -ny, -nz); } // front white, back grey
    G.tri(x, cy, cz, x - .03, cy + ny * .4, cz + nz * .4, x + .03, cy + ny * .4, cz + nz * .4, DARK, 1, 0, 0); G.tri(x, cy, cz, x - .03, cy + ny * .4, cz + nz * .4, x + .03, cy + ny * .4, cz + nz * .4, DARK, -1, 0, 0); // arm
    obox(G, x, cy + ny * .4 - .05, cz + nz * .4, .1, .1, .12, 1, 0, DARK); // receiver
  }
}
function postRoofThings(key, g) { post({ type: 'roofthings', key: key + ':rt', pos: g ? g.pos : null, nor: g ? g.nor : null, col: g ? g.col : null, fac: g ? g.fac : null, wal: g ? g.wal : null, base: g ? g.base : null, gid: g && g.gid ? g.gid : null }, g ? [g.pos.buffer, g.nor.buffer, g.col.buffer, g.fac.buffer, g.wal.buffer, g.base.buffer].concat(g.gid ? [g.gid.buffer] : []) : []); }
/* Runde 262: inside the ring or within d metres of its edges (robust for L-shaped basins, unlike a grown ring) */
function nearRing(x, z, r, d) { if (inPoly(x, z, r)) return true; const n = r.length / 2, d2 = d * d;
  for (let i = 0; i < n; i++) { const j = (i + 1) % n, ax = r[i * 2], az = r[i * 2 + 1], ex = r[j * 2] - ax, ez = r[j * 2 + 1] - az, q = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez || 1)));
    if ((ax + ex * q - x) ** 2 + (az + ez * q - z) ** 2 <= d2) return true; } return false; }
/* Runde 261: a ring pushed outward by d metres (mitred corners, at most 2 d) - only for convex rings */
function growRing(r, d) { if (r.length > 4 && r[0] === r[r.length - 2] && r[1] === r[r.length - 1]) r = r.slice(0, -2); const n = r.length / 2, sg = ringArea(r) > 0 ? 1 : -1, out = new Float32Array(r.length), nrm = i => { const j = (i + 1) % n, ex = r[j * 2] - r[i * 2], ez = r[j * 2 + 1] - r[i * 2 + 1], L = Math.hypot(ex, ez) || 1; return [ez / L * sg, -ex / L * sg]; };
  for (let i = 0; i < n; i++) { const a = nrm((i + n - 1) % n), b = nrm(i); let mx = a[0] + b[0], mz = a[1] + b[1]; const ml = Math.hypot(mx, mz) || 1; mx /= ml; mz /= ml; const k = Math.min(2 * d, d / Math.max(.2, mx * b[0] + mz * b[1]));
    out[i * 2] = r[i * 2] + mx * k; out[i * 2 + 1] = r[i * 2 + 1] + mz * k; } return out; }
function rasterFill(m, W, H, x0, z0, C, polys, bit) { // scanline fill, even-odd over each polygon's outer ring and holes
  const xs = [];
  for (const pl of polys) {
    let a = Infinity, b = -Infinity; for (const r of pl) for (let i = 1; i < r.length; i += 2) { if (r[i] < a) a = r[i]; if (r[i] > b) b = r[i]; }
    const ra = Math.max(0, Math.floor((a - z0) / C)), rb = Math.min(H - 1, Math.ceil((b - z0) / C));
    for (let row = ra; row <= rb; row++) {
      const z = z0 + (row + .5) * C; xs.length = 0;
      for (const r of pl) for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) { const zi = r[i + 1], zj = r[j + 1]; if ((zi > z) !== (zj > z)) xs.push(r[i] + (z - zi) / (zj - zi) * (r[j] - r[i])); }
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) { const ca = Math.max(0, Math.ceil((xs[k] - x0) / C - .5)), cb = Math.min(W - 1, Math.floor((xs[k + 1] - x0) / C - .5)); for (let c = ca; c <= cb; c++) m[row * W + c] |= bit; }
    }
  }
}
/* Water field of one map tile (2 m raster): distance of every water cell to the nearest shore and the kind of that shore.
   Sent once as a small texture; the water shader draws depth bands, waves, foam and quay shadows from it (one texture read).
   Tile-cut edges are no shore (outside counts as water). With terrain the water lies 1.2 m below the land: quay walls
   (stone) and banks (earth) are built here as one face per run of shore cells. */
/* Shore outline (phone test: the banks were 2 m stairs - many zigzags and triangles): marching squares over the land/water raster
   (diagonals instead of steps), loops closed along the tile edge (outside counts as water), then simplified (Douglas-Peucker, 1 m).
   Returns loops [x, z, ...] with land: true when the loop encloses land (else it encloses a lake inside land). */
function shoreLoops(land, W, H, x0, z0, C, snapRing) {
  /* Runde 461 (load time): land asked once per cell (was four times per corner), the marching-squares table built once (was per cell) */
  const LA = new Uint8Array(W * H); for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) LA[j * W + i] = land(i, j) ? 1 : 0;
  const L = (i, j) => i >= 0 && j >= 0 && i < W && j < H && LA[j * W + i] === 1;
  const P = new Map(), key = (u, v) => Math.round(u * 2) * 100003 + Math.round(v * 2), seg = [];
  const add = (u1, v1, u2, v2) => { const a = key(u1, v1), b = key(u2, v2); if (!P.has(a)) P.set(a, { u: u1, v: v1, n: [] }); if (!P.has(b)) P.set(b, { u: u2, v: v2, n: [] }); P.get(a).n.push(b); P.get(b).n.push(a); };
  const PU = [.5, 1, .5, 0], PV = [0, .5, 1, .5]; /* the edge midpoints T, R, B, L of a cell */
  const SQ = [null, [3, 0], [0, 1], [3, 1], [1, 2], [3, 0, 1, 2], [0, 2], [3, 2], [3, 2], [0, 2], [0, 1, 3, 2], [1, 2], [3, 1], [0, 1], [3, 0]];
  for (let j = -1; j < H; j++) for (let i = -1; i < W; i++) {
    const c = (L(i, j) ? 1 : 0) | (L(i + 1, j) ? 2 : 0) | (L(i + 1, j + 1) ? 4 : 0) | (L(i, j + 1) ? 8 : 0); if (c === 0 || c === 15) continue;
    const S = SQ[c]; for (let q = 0; q < S.length; q += 2) add(i + PU[S[q]], j + PV[S[q]], i + PU[S[q + 1]], j + PV[S[q + 1]]); }
  const loops = [], used = new Set();
  for (const [k0, p0] of P) { if (used.has(k0)) continue; const ring = []; let prev = null, k = k0;
    for (let g = 0; g < 1e6; g++) { used.add(k); const p = P.get(k); ring.push(x0 + (p.u + .5) * C, z0 + (p.v + .5) * C); const nx = p.n[0] !== prev ? p.n[0] : p.n[1]; prev = k; k = nx; if (k === undefined || k === k0) break; }
    if (ring.length >= 8) loops.push(ring); }
  const dp = (pts, tol) => { // Douglas-Peucker on an open chain [x, z, ...]
    const n = pts.length / 2, keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1; const st = [[0, n - 1]];
    while (st.length) { const [a, b] = st.pop(); const ax = pts[a * 2], az = pts[a * 2 + 1], ex = pts[b * 2] - ax, ez = pts[b * 2 + 1] - az, l = Math.hypot(ex, ez) || 1; let md = 0, mi = -1;
      for (let i = a + 1; i < b; i++) { const d = Math.abs((pts[i * 2] - ax) * ez - (pts[i * 2 + 1] - az) * ex) / l; if (d > md) { md = d; mi = i; } }
      if (md > tol) { keep[mi] = 1; st.push([a, mi], [mi, b]); } }
    const o = []; for (let i = 0; i < n; i++) if (keep[i]) o.push(pts[i * 2], pts[i * 2 + 1]); return o; };
  const out = [];
  for (const r of loops) { const rs = snapRing ? snapRing(r) : r; /* Runde 452: the raster outline moved onto the map's own shore (see waterField) */
    const n = rs.length / 2; let far = 0, fd = 0; for (let i = 1; i < n; i++) { const d = (rs[i * 2] - rs[0]) ** 2 + (rs[i * 2 + 1] - rs[1]) ** 2; if (d > fd) { fd = d; far = i; } }
    const A = dp(rs.slice(0, far * 2 + 2), C * .5), B = dp(rs.slice(far * 2).concat(rs.slice(0, 2)), C * .5);
    const s2 = A.concat(B.slice(2, B.length - 2)); if (s2.length < 6) continue;
    // which side is land? interior lies left of a counter-clockwise loop (x/z maths)
    let ar = 0; for (let i = 0, j = s2.length - 2; i < s2.length; j = i, i += 2) ar += s2[j] * s2[i + 1] - s2[i] * s2[j + 1];
    // which side is land: test both sides of the outline segment by segment until one side is land and the other water
    let ar0 = 0; for (let a = 0, b = r.length - 2; a < r.length; b = a, a += 2) ar0 += r[b] * r[a + 1] - r[a] * r[b + 1];
    let li = -1; for (let i = 0; i + 3 < r.length && li < 0; i += 2) { const mx = (r[i] + r[i + 2]) / 2, mz = (r[i + 1] + r[i + 3]) / 2, ex = r[i + 2] - r[i], ez = r[i + 3] - r[i + 1], l = Math.hypot(ex, ez) || 1;
      const side = q => L(Math.floor((mx - ez / l * q - x0) / C), Math.floor((mz + ex / l * q - z0) / C));
      const lft = side(C * .7), rgt = side(-C * .7); if (lft !== rgt) li = (lft ? 1 : 0) ^ (ar0 < 0 ? 1 : 0); }
    if (li < 0) continue;
    out.push({ ring: Float32Array.from(s2), land: li === 1 }); }
  return out;
}
/* Runde 264 (Nutzer: see-through water for rivers and lakes, with gravel, sand ... on the bottom): depth of the bed below the water
   surface from the distance to the shore - natural banks run out flat, at quay walls it is deep at once; at most 4 m. The app and the
   water shader use the same rule (app.js bedDepth). */
const bedDepth = hxBedDepth; /* Runde 462: gemeinsam.js */
/* bed kinds: 0 sand, 1 gravel, 2 mud with plants, 3 stone (quays, canals), 4 rocks (steep streams), 7 none (pools: own floor, opaque) */
/* Runde 456 (Nutzer: "alles umsetzen" - the level per water body across the tile border; research: Unreal and Cities hold one body per
   water, USGS one level per lake): every tile computes its levels from its own part of the water - at the border two tiles could
   disagree (Obersee 0.4 m, a steep stream in Freiburg 2.8 m). The tile built later bends its levels within 48 m of a built neighbour
   onto the neighbour's level at the shared border (smoothstep): the water never steps; the neighbour, already shown, stays. */
const LVC = [];
function lvStitch(x0, z0, TW, TH, c, w, h, a, val) {
  const at = (N, x, z) => { const fx = Math.max(0, Math.min(N.w - 1, (x - N.x0) / N.c)), fz = Math.max(0, Math.min(N.h - 1, (z - N.z0) / N.c)), i = Math.min(N.w - 2, Math.floor(fx)), j = Math.min(N.h - 2, Math.floor(fz)), u = fx - i, v = fz - j;
    let sw = 0, sv = 0; for (const [o, k] of [[j * N.w + i, (1 - u) * (1 - v)], [j * N.w + i + 1, u * (1 - v)], [(j + 1) * N.w + i, (1 - u) * v], [(j + 1) * N.w + i + 1, u * v]]) if (N.val[o] && k > 1e-4) { sw += k; sv += k * N.a[o]; } return sw > .2 ? sv / sw : null; };
  const B = 48, X1 = x0 + TW, Z1 = z0 + TH;
  for (const N of LVC) { if (Math.abs(N.x0 - x0) < 1 && Math.abs(N.z0 - z0) < 1) continue; const NX1 = N.x0 + N.TW, NZ1 = N.z0 + N.TH, zo = N.z0 < Z1 && NZ1 > z0, xo = N.x0 < X1 && NX1 > x0;
    const side = zo && Math.abs(N.x0 - X1) < 8 ? 0 : zo && Math.abs(NX1 - x0) < 8 ? 1 : xo && Math.abs(N.z0 - Z1) < 8 ? 2 : xo && Math.abs(NZ1 - z0) < 8 ? 3 : -1; if (side < 0) continue;
    for (let gz = 0; gz < h; gz++) for (let gx = 0; gx < w; gx++) { const px = x0 + gx * c, pz = z0 + gz * c, d = side === 0 ? X1 - px : side === 1 ? px - x0 : side === 2 ? Z1 - pz : pz - z0; if (d >= B) continue;
      const e = side < 2 ? at(N, side === 0 ? N.x0 : NX1, pz) : at(N, px, side === 2 ? N.z0 : NZ1); if (e === null) continue;
      const t = Math.max(0, d / B), k = t * t * (3 - 2 * t), o = gz * w + gx; a[o] = e + (a[o] - e) * k; if (!val[o]) val[o] = 1; } }
  lvcPut({ x0, z0, TW, TH, c, w, h, a, val }); }
function lvcPut(e) { for (let i = LVC.length - 1; i >= 0; i--) if (Math.abs(LVC[i].x0 - e.x0) < 1 && Math.abs(LVC[i].z0 - e.z0) < 1) LVC.splice(i, 1);
  LVC.push(e); if (LVC.length > 80) LVC.shift(); }

function waterField(polys, lines, toL, cls, G) {
  const c0 = toL(0, 0), c1 = toL(4096, 4096), x0 = Math.min(c0[0], c1[0]), z0 = Math.min(c0[1], c1[1]), C = 2;
  const W = Math.ceil((Math.max(c0[0], c1[0]) - x0) / C), H = Math.ceil((Math.max(c0[1], c1[1]) - z0) / C), N = W * H;
  const m = new Uint8Array(N); // bit 1 water, 2 green/natural land, 4 settlement area, 8 house
  rasterFill(m, W, H, x0, z0, C, polys, 1);
  const KB = new Uint8Array(N); /* Runde 264: kind bits of the water (see poly.wk; 16 stream line, 32 ditch line) */
  { const byK = new Map(); for (const p of polys) { const k = p.wk || 4; if (!byK.has(k)) byK.set(k, []); byK.get(k).push(p); } for (const [k, ps] of byK) rasterFill(KB, W, H, x0, z0, C, ps, k); }
  /* Runde 261 (Nutzer: pool rims stuck out over the water): the 2 m raster shore of an outdoor-pool basin wandered up to a metre into the basin
     (a grey bank wall and land inside the tiled walls). The raster sees such basins 1.5 m larger - its shore lies under the pool deck - and
     builds no bank face there; the basin has its own tiled walls at the exact outline. */
  const FREI = cls.frei || [];
  for (const r of FREI) { let a0 = 1e9, a1 = -1e9, b0 = 1e9, b1 = -1e9; for (let i = 0; i < r.length; i += 2) { a0 = Math.min(a0, r[i]); a1 = Math.max(a1, r[i]); b0 = Math.min(b0, r[i + 1]); b1 = Math.max(b1, r[i + 1]); }
    /* every cell that touches the basin is water (Runde 262: by distance - a grown ring broke at the inner corner of L-shaped basins) */
    for (let gz = Math.max(0, Math.floor((b0 - 3 - z0) / C)); gz <= Math.min(H - 1, Math.floor((b1 + 3 - z0) / C)); gz++) for (let gx = Math.max(0, Math.floor((a0 - 3 - x0) / C)); gx <= Math.min(W - 1, Math.floor((a1 + 3 - x0) / C)); gx++)
      if (nearRing(x0 + (gx + .5) * C, z0 + (gz + .5) * C, r, POOLM.grow)) { m[gz * W + gx] |= 1; KB[gz * W + gx] |= 64; } } /* Runde 454: the ring is pool too - no see-through bed of its own (it showed as sand squares beside the deck) */ /* Runde 263: 2.2 m (phone: the simplified shore cut a green corner into the basin) - the shore lies under the 3.6 m deck */
  const inFrei = (x, z) => FREI.some(r => nearRing(x, z, r, POOLM.zone));
  /* Runde 477 (Nutzer, Köln Frankenwerft: die Uferböschung als 4-5 m hohe senkrechte Kante): the river area of the map reaches up the bank;
     inside it no land was drawn, only water at the gauge's mean level (1.7 m under the water the laser saw). The laser terrain holds the bank:
     a cell of a map water area whose ground slopes (over 6 % across 4 m) and lies more than 0.8 m over the lowest ground within 48 m (the
     laser's water) is dry bank - land. Flat water stays water, also above a weir (flat behind it); line water (streams) is stamped after this */
  if (TERRAIN_ON && LASER() && polys.length) { const B = 8, BW = Math.ceil(W / B), BH = Math.ceil(H / B), bmin = new Float32Array(BW * BH).fill(Infinity);
    for (let gz = 0; gz < H; gz += 2) for (let gx = 0; gx < W; gx += 2) { const i = gz * W + gx; if (!(m[i] & 1)) continue; const h = hAt(x0 + (gx + .5) * C, z0 + (gz + .5) * C), b = Math.floor(gz / B) * BW + Math.floor(gx / B); if (h < bmin[b]) bmin[b] = h; }
    let nDryB = 0;
    /* Runde 481 (Ladezeit): the lowest water within 3 blocks, once per block (was asked again for every water cell: 49 looks each) */
    const LO = new Float32Array(BW * BH); for (let bz = 0; bz < BH; bz++) for (let bx = 0; bx < BW; bx++) { let lo = Infinity; for (let v = -3; v <= 3; v++) for (let u = -3; u <= 3; u++) { const X = bx + u, Z = bz + v; if (X >= 0 && Z >= 0 && X < BW && Z < BH && bmin[Z * BW + X] < lo) lo = bmin[Z * BW + X]; } LO[bz * BW + bx] = lo; }
    for (let gz = 0; gz < H; gz++) for (let gx = 0; gx < W; gx++) { const i = gz * W + gx; if (!(m[i] & 1) || (KB[i] & 64)) continue; const lo = LO[Math.floor(gz / B) * BW + Math.floor(gx / B)];
      const x = x0 + (gx + .5) * C, z = z0 + (gz + .5) * C, h = hAt(x, z); if (!(h > lo + .8)) continue;
      const gr = Math.hypot(hAt(x + 2, z) - hAt(x - 2, z), hAt(x, z + 2) - hAt(x, z - 2)) / 4; if (gr < .06) continue;
      m[i] &= ~1; nDryB++; }
    if (nDryB) G && G.info && G.info('Ufer: ' + nDryB + ' Zellen Böschung statt Wasser'); }
  const NARROW = TERRAIN_ON; /* Runde 439: narrow line water is stamped 1.2 m wider than its smooth cut (below) - the land covers the rest, no raster step shows inside the cut */
  for (let k = 0; k < lines.length; k += 2) { const l = lines[k], lw = lines[k + 1], r = NARROW && lw <= 2.6 ? Math.max(1.2, lw / 2 + .5) + 1.2 : lines[k + 1] / 2, rc0 = Math.ceil(r / C); // rivers and streams drawn as lines
    for (let i = 0; i + 3 < l.length; i += 2) { const L = Math.hypot(l[i + 2] - l[i], l[i + 3] - l[i + 1]), n = Math.ceil(L) + 1;
      for (let s = 0; s <= n; s++) { const x = l[i] + (l[i + 2] - l[i]) * s / n, z = l[i + 1] + (l[i + 3] - l[i + 1]) * s / n, cx = Math.floor((x - x0) / C), cz = Math.floor((z - z0) / C);
        for (let u = -rc0; u <= rc0; u++) for (let v = -rc0; v <= rc0; v++) { const X = cx + u, Z = cz + v; if (X < 0 || Z < 0 || X >= W || Z >= H) continue; if ((u * C) ** 2 + (v * C) ** 2 <= r * r + 1) { m[Z * W + X] |= 1; KB[Z * W + X] |= lw >= 10 ? 1 : lw >= 7 ? 2 : lw >= 2 ? 16 : 32; } } } } }
  rasterFill(m, W, H, x0, z0, C, cls.green, 2); rasterFill(m, W, H, x0, z0, C, cls.urban, 4); rasterFill(m, W, H, x0, z0, C, cls.blds, 8);
  const wat = i => m[i] & 1;
  // shore type (Google 3D Landungsbruecken: in towns the shore is a quay wall, not a beach): natural on green land without houses
  // or settlement within 40 m; hard in settlement areas, near houses, on paved ground or next to a road
  const anyBit = (x, z, r, bit) => { for (let v = -r; v <= r; v++) for (let u = -r; u <= r; u++) { const X = x + u, Z = z + v; if (X >= 0 && Z >= 0 && X < W && Z < H && (m[Z * W + X] & bit)) return true; } return false; };
  const greenShare = (x, z, r) => { let g = 0, n = 0; for (let v = -r; v <= r; v += 2) for (let u = -r; u <= r; u += 2) { const X = x + u, Z = z + v; if (X < 0 || Z < 0 || X >= W || Z >= H) continue; const k = m[Z * W + X]; if (k & 1) continue; n++; if (k & 2) g++; } return n ? g / n : 0; };
  // natural: a real green strip along the water (>= 60 % green land within 12 m) and no house within 20 m (Dresden Elbwiesen);
  // otherwise walled when houses or settlement lie within 40 m or the ground is paved (Berlin Kupfergraben, Hamburg)
  const hardAt = (x, z) => { if ((m[z * W + x] & 2) && greenShare(x, z, 6) >= .6 && !anyBit(x, z, 10, 8)) return false;
    return !!((m[z * W + x] & 12) || cls.paved(x0 + (x + .5) * C, z0 + (z + .5) * C) || anyBit(x, z, 20, 12)); };
  const d = new Float32Array(N).fill(1e9), lab = new Uint8Array(N);
  for (let z = 0; z < H; z++) for (let x = 0; x < W; x++) { const i = z * W + x; if (wat(i)) continue; d[i] = 0;
    if ((x > 0 && wat(i - 1)) || (x < W - 1 && wat(i + 1)) || (z > 0 && wat(i - W)) || (z < H - 1 && wat(i + W))) lab[i] = hardAt(x, z) ? 2 : 1; }
  // chamfer distance transform, carrying the kind of the nearest shore along
  const D2 = 1.4142;
  for (let z = 0; z < H; z++) for (let x = 0; x < W; x++) { const i = z * W + x; if (!wat(i)) continue;
    const t = (j, c) => { if (d[j] + c < d[i]) { d[i] = d[j] + c; lab[i] = lab[j]; } };
    if (x > 0) t(i - 1, 1); if (z > 0) { t(i - W, 1); if (x > 0) t(i - W - 1, D2); if (x < W - 1) t(i - W + 1, D2); } }
  for (let z = H - 1; z >= 0; z--) for (let x = W - 1; x >= 0; x--) { const i = z * W + x; if (!wat(i)) continue;
    const t = (j, c) => { if (d[j] + c < d[i]) { d[i] = d[j] + c; lab[i] = lab[j]; } };
    if (x < W - 1) t(i + 1, 1); if (z < H - 1) { t(i + W, 1); if (x < W - 1) t(i + W + 1, D2); if (x > 0) t(i + W - 1, D2); } }
  /* Runde 454 (Nutzer: "die Regeln neu schreiben, Altlasten weg"): the water level of every node of an 8 m raster, from the water itself.
     Before, the level was the lowest ground within 48 m (37 samples, Runden 292/311/312) with corrections on top (Runden 313, 451): on a slope
     that is the land downhill (Freiburg: a 17 m wide stream valley 8.5 m too low), where the laser model holds the bed it is the bed
     (Hamburg harbour). Now:
     - water with a flow line (river, stream, canal - also inside a wide river area): the line is sampled every 4 m; its level is the median
       of the laser heights within 16 m along the line. A node takes the level of the nearest sample of its own water body (connected water
       cells) and of its own kind (a map water area only from a line that runs inside such an area - a pond near the Freibad Gadderbaum took
       the level of a stream passing it 2.5 m higher), up to 192 m away; a sample farther than 24 m counts only where it lies within 2 m of
       the median of the water cells within 16 m (Bielefeld Sparrenberg: a sample 150 m downhill put a hillside pond 13 m under the slope),
       else that median;
     - water without a flow line (lake, pond, harbour basin): one level per water body, the median of its cells (2 m and more from the shore);
     - connected water stands level but for its fall: within 100 m of wide water (16 m and more; a stream mouth lies at the level of
       its river) of a body that holds the water of WSV gauges within 10 km (a tenth of its cells, at least 10 of a 4 m sample, within 2.5 m
       of the gauge's mean water, daten/pegel.json), the level is their mean water, weighted by distance (Runde 455; Runde 454 had a ceiling
       0.5 m + 0.2 m/km above it - Hamburg Speicherstadt: the laser model has no Fleete there, only the quays at 5.6 m; the Fleete hang on the
       Elbe at 0.3 m); other water there never lies more than 2.5 m below the nearest gauge (a laser model holding the bed);
     - narrow line water rises towards its banks (Runde 356, below).
     The raster goes to the game as field.lv; worker and game read the same values. */
  const FLIPL = new Uint8Array(lines.length); /* Runde 457: lines the level fit found drawn upstream */
  const EXC = 8, EW = Math.ceil(W * C / EXC) + 1, EH = Math.ceil(H * C / EXC) + 1, LV = new Float32Array(EW * EH).fill(NaN), FIX = new Float32Array(EW * EH).fill(NaN), VAL = new Uint8Array(EW * EH);
  if (TERRAIN_ON) { const RC = Math.round(30 / C);
    /* a river running along the tile border is cut by it - inside it looks narrow: water along the border for more than 60 m means
       its width is unknown there */
    const RUN = new Float32Array(N); { const runs = (idx, n) => { let a = 0; for (let k = 0; k <= n; k++) { if (k < n && wat(idx(k))) continue; for (let q = a; q < k; q++) RUN[idx(q)] = Math.max(RUN[idx(q)], (k - a) * C); a = k + 1; } };
      runs(k => k, W); runs(k => (H - 1) * W + k, W); runs(k => k * W, H); runs(k => k * W + W - 1, H); }
    /* window counts from summed-area tables (Runde 450) */
    const winR = (S, fx, fz, R) => { const a = Math.max(0, fx - R), b = Math.min(W, fx + R + 1), c = Math.max(0, fz - R), e = Math.min(H, fz + R + 1); if (a >= b || c >= e) return 0; return S[e * (W + 1) + b] - S[c * (W + 1) + b] - S[e * (W + 1) + a] + S[c * (W + 1) + a]; };
    const SW = new Int32Array((W + 1) * (H + 1)), SWD = new Int32Array(SW.length), SBAD = new Int32Array(SW.length); /* Runde 461 (load time): the three sum tables in one pass, no closures (was 3 x sat) */
    for (let z = 0; z < H; z++) { let a1 = 0, a2 = 0, a3 = 0; const r0 = z * (W + 1) + 1, r1 = (z + 1) * (W + 1) + 1;
      for (let x = 0; x < W; x++) { const i = z * W + x; if (m[i] & 1) { a1++; if (d[i] * C >= 8 && RUN[i] === 0) a2++; if (!(KB[i] & 48) || d[i] * C > 2 || RUN[i] > 0) a3++; }
        SW[r1 + x] = SW[r0 + x] + a1; SWD[r1 + x] = SWD[r0 + x] + a2; SBAD[r1 + x] = SBAD[r0 + x] + a3; } }
    /* water bodies: connected water cells */
    const comp = new Int32Array(N).fill(-1); let nc = 0; { const st = new Int32Array(N); for (let i0 = 0; i0 < N; i0++) { if (!wat(i0) || comp[i0] >= 0) continue; comp[i0] = nc; let sp = 0; st[sp++] = i0;
        while (sp) { const i = st[--sp], x = i % W; if (x > 0 && comp[i - 1] < 0 && wat(i - 1)) { comp[i - 1] = nc; st[sp++] = i - 1; } if (x < W - 1 && comp[i + 1] < 0 && wat(i + 1)) { comp[i + 1] = nc; st[sp++] = i + 1; }
          if (i >= W && comp[i - W] < 0 && wat(i - W)) { comp[i - W] = nc; st[sp++] = i - W; } if (i + W < N && comp[i + W] < 0 && wat(i + W)) { comp[i + W] = nc; st[sp++] = i + W; } } nc++; } }
    const HC = new Float32Array(N).fill(NaN), hc = i => { let h = HC[i]; if (h !== h) { const x = i % W; h = HC[i] = hAt(x0 + (x + .5) * C, z0 + ((i - x) / W + .5) * C); } return h; }; /* laser height of a cell, asked once */
    const cell = (x, z) => { const gx = Math.floor((x - x0) / C), gz = Math.floor((z - z0) / C); return gx >= 0 && gz >= 0 && gx < W && gz < H ? gz * W + gx : -1; };
    /* flow lines: samples every 4 m with the median level of 16 m along the line */
    const PLY = new Uint8Array(N); rasterFill(PLY, W, H, x0, z0, C, polys, 1); /* cells of the map's water areas (lake, river area) - the rest is line water only */
    const SX = [], SZ = [], SL = [], SC = [], SP = [], KG = 32, GW = Math.ceil(W * C / KG) + 1, GH = Math.ceil(H * C / KG) + 1, SG = new Array(GW * GH), NSC = new Int32Array(nc);
    for (let k = 0; k < lines.length; k += 2) { const l = lines[k], px = [], pz = []; let carry = 0;
      for (let i = 0; i + 3 < l.length; i += 2) { const ax = l[i], az = l[i + 1], ex = l[i + 2] - ax, ez = l[i + 3] - az, L = Math.hypot(ex, ez); if (L < 1e-6) continue;
        for (let t = carry; t < L; t += 4) { px.push(ax + ex * t / L); pz.push(az + ez * t / L); } carry = (4 - ((L - carry) % 4)) % 4; }
      { let k = 0; for (let i = 0; i < px.length; i++) { const ci = cell(px[i], pz[i]); if (ci >= 0 && comp[ci] >= 0) { px[k] = px[i]; pz[k] = pz[i]; k++; } } px.length = pz.length = k; } /* only where the line runs in water: over a culvert or a road it measures the land */
      const n = px.length; if (!n) continue; const hs = px.map((x, i) => hAt(x, pz[i])), md = hs.map((_, i) => { const r = Math.min(4, i, n - 1 - i), w = []; for (let j = i - r; j <= i + r; j++) w.push(hs[j]); w.sort((p, q) => p - q); return w[w.length >> 1]; }); /* Runde 455: the window shrinks evenly at the line's end (the tile border): one-sided it took the height 8 m inwards - 1 m off on a steep stream, the neighbour tile the other way (Freiburg: a 3.7 m step) */
      /* water runs one way: the level never rises along the line (pool adjacent violators - the closest falling line); the map's drawing
         direction is not trusted (a pond near the Freibad Gadderbaum: its stream drawn upstream, the falling fit raised it 2.5 m) - the
         direction that fits the heights better wins */
      const fall = a => { const bv = [], bn = []; for (const v of a) { bv.push(v); bn.push(1); while (bv.length > 1 && bv[bv.length - 1] > bv[bv.length - 2]) { const v1 = bv.pop(), n1 = bn.pop(), v0 = bv.pop(), n0 = bn.pop(); bv.push((v0 * n0 + v1 * n1) / (n0 + n1)); bn.push(n0 + n1); } }
        const o = []; for (let q = 0; q < bv.length; q++) for (let r = 0; r < bn[q]; r++) o.push(bv[q]); return o; };
      { const f1 = fall(md), f2 = fall(md.slice().reverse()).reverse(); let e1 = 0, e2 = 0; for (let i = 0; i < n; i++) { e1 += (f1[i] - md[i]) ** 2; e2 += (f2[i] - md[i]) ** 2; } const f = e1 <= e2 ? f1 : f2; for (let i = 0; i < n; i++) md[i] = f[i]; if (e2 < e1 && f[n - 1] - f[0] > .3) FLIPL[k] = 1; /* Runde 457: drawn upstream - the flow turns */ }
      for (let i = 0; i < n; i++) { const ci = cell(px[i], pz[i]);
        const si = SX.length; SX.push(px[i]); SZ.push(pz[i]); SL.push(md[i]); SC.push(comp[ci]); SP.push(PLY[ci]); NSC[comp[ci]]++; const kk = Math.floor((pz[i] - z0) / KG) * GW + Math.floor((px[i] - x0) / KG); (SG[kk] || (SG[kk] = [])).push(si); } }
    /* water bodies without a line: the median of their cells */
    const CH = Array.from({ length: nc }, () => []), CA = Array.from({ length: nc }, () => []);
    for (let z = 0; z < H; z += 2) for (let x = (z & 2); x < W; x += 4) { const i = z * W + x, c = comp[i]; if (c < 0) continue; const h = hc(i); CA[c].push(h); if (d[i] * C >= 2) CH[c].push(h); }
    /* the laser model shows a water surface flat; where the cells of a water body differ by more than 1.5 m (middle half) it holds the bed
       and the banks (Hamburg Fleete: 4 m median, the water at 0-2 m) - such water takes its gauge, or without one its lowest quarter */
    const CM = CH.map((a, c) => { const L = Float32Array.from(a.length >= 4 ? a : CA[c]).sort(); if (!L.length) return NaN;
      if (L.length >= 8 && L[Math.floor(L.length * .75)] - L[Math.floor(L.length * .25)] > 1.5) return L[L.length >> 2]; return L[L.length >> 1]; });
    const PG = []; if (PEGEL && H0 !== null) for (const [la, lo, lv] of PEGEL) { if (!O) break; const m = merc(la, lo), gx = (m.X - O.X0) * O.c, gz = -(m.Y - O.Y0) * O.c; if (gx > x0 - 10000 && gx < x0 + W * C + 10000 && gz > z0 - 10000 && gz < z0 + H * C + 10000) PG.push([gx, gz, lv - H0]); }
    /* Runde 455: the gauges whose water this body holds (a tenth of its cells, at least 10 of a 4 m sample, within 2.5 m of the gauge's mean
       water) give the level, weighted by distance - the same value whatever tile asks: no step at the tile border (Hamburg: one tile under
       the old ceiling at 0 m, its neighbour at the ceiling 1.2 m). Without such a gauge: [nearest gauge level, 0] */
    /* Runde 459 (Bremen Wallgraben: a moat inside the tile took the gauge above the Weser weir 4.5 km away, 0.8 m over the laser): the
       gauge lies within 300 m of the body, or the body runs on over the tile border */
    const CBB = new Float64Array(nc * 5); for (let c = 0; c < nc; c++) { CBB[c * 5] = CBB[c * 5 + 1] = Infinity; CBB[c * 5 + 2] = CBB[c * 5 + 3] = -Infinity; }
    for (let z = 0; z < H; z++) for (let x = 0; x < W; x++) { const c = comp[z * W + x]; if (c < 0) continue; const px = x0 + (x + .5) * C, pz = z0 + (z + .5) * C, o = c * 5;
      if (px < CBB[o]) CBB[o] = px; if (pz < CBB[o + 1]) CBB[o + 1] = pz; if (px > CBB[o + 2]) CBB[o + 2] = px; if (pz > CBB[o + 3]) CBB[o + 3] = pz; if (x < 2 || z < 2 || x >= W - 2 || z >= H - 2) CBB[o + 4] = 1; }
    const atG = new Map(), holds = (c, k) => { const key = c * 4096 + k; let v = atG.get(key); if (v === undefined) { const [gx, gz, g] = PG[k]; let n = 0, m = 0; for (const h of CA[c]) { n++; if (Math.abs(h - g) < 2.5) m++; } v = m >= 10 && m >= n * .1 && (CBB[c * 5 + 4] || (gx > CBB[c * 5] - 300 && gx < CBB[c * 5 + 2] + 300 && gz > CBB[c * 5 + 1] - 300 && gz < CBB[c * 5 + 3] + 300)); atG.set(key, v); } return v; };
    const gaugeLv = (c, x, z) => { let bd = 1e8, nv = null, dm = 1e4; const D = PG.map(([gx, gz, lv], k) => { const dd = (gx - x) ** 2 + (gz - z) ** 2; if (dd < bd) { bd = dd; nv = lv; } const q = dd < 1e8 && holds(c, k) ? Math.sqrt(dd) : Infinity; dm = Math.min(dm, q); return q; });
      let sw = 0, sv = 0; for (let k = 0; k < PG.length; k++) { const q = D[k]; if (!(q < dm + 3000)) continue; const w = (1 - (q - dm) / 3000) / (q + 200) ** 2; sw += w; sv += w * PG[k][2]; } /* gauges up to 3 km farther than the nearest, fading
        out: a gauge beyond a weir 4 km away does not count in one tile and not in the next (Bremen: upper Weser 4.6 m, tidal 0.5 m) */
      return sw && dm <= Math.sqrt(bd) + 1000 ? [sv / sw, 1] : nv === null ? null : [nv, 0]; }; /* Runde 459: and the body holds the nearest gauge (1 km slack): the moat beside the Weser does not, so the gauge beyond the weir does not count */
    const RL = Math.round(16 / C), BS = new Float32Array((RL + 1) ** 2), BD = new Float32Array((RL + 1) ** 2);
    let lv = NaN, sd = Infinity, qc = -1, qp = 0, qx = 0, qz = 0, kx = 0, kz = 0;
    const look = (a, b) => { const X = kx + a, Z = kz + b; if (X < 0 || Z < 0 || X >= GW || Z >= GH) return; const g = SG[Z * GW + X]; if (g) for (const si of g) { if (SC[si] !== qc || SP[si] !== qp) continue; const q = Math.hypot(SX[si] - qx, SZ[si] - qz); if (q < sd) { sd = q; lv = SL[si]; } } };
    for (let gz = 0; gz < EH; gz++) for (let gx = 0; gx < EW; gx++) { const px = x0 + gx * EXC, pz = z0 + gz * EXC, fx = Math.floor((px - x0) / C), fz = Math.floor((pz - z0) / C);
      if (winR(SW, fx, fz, RL) === 0) continue; let c = -1, cp = 0, bd = Infinity; /* the nearest water cell names the water body */
      const tc = (u, v) => { const X = fx + u, Z = fz + v; if (X < 0 || Z < 0 || X >= W || Z >= H) return; const i = Z * W + X; if (comp[i] < 0) return; const q = u * u + v * v; if (q < bd) { bd = q; c = comp[i]; cp = PLY[i]; } };
      for (let r = 0; r <= RL && bd > r * r; r++) { if (!r) { tc(0, 0); continue; } for (let a = -r; a <= r; a++) { tc(a, -r); tc(a, r); } for (let b = -r + 1; b < r; b++) { tc(-r, b); tc(r, b); } } /* rings outwards: a node in the water stops at once */
      if (c < 0) continue; lv = NaN; sd = Infinity; qc = c; qp = cp; qx = px; qz = pz; kx = Math.floor((px - x0) / KG); kz = Math.floor((pz - z0) / KG);
      if (NSC[c]) for (let r = 0; r <= 6 && !(sd <= (r - 1) * KG); r++) { if (!r) { look(0, 0); continue; } for (let a = -r; a <= r; a++) { look(a, -r); look(a, r); } for (let b = -r + 1; b < r; b++) { look(-r, b); look(r, b); } } /* the ring's border only */
      if (!(sd <= 24)) { let ns = 0, nd = 0; for (let v = -RL; v <= RL; v += 4) { const Z = fz + v; if (Z < 0 || Z >= H) continue; for (let u = -RL; u <= RL; u += 4) { const X = fx + u, i = Z * W + X; if (X < 0 || X >= W || comp[i] !== c) continue; const h = hc(i); BS[ns++] = h; if (d[i] * C >= 2) BD[nd++] = h; } }
        const L = nd >= 4 ? BD.subarray(0, nd).sort() : BS.subarray(0, ns).sort(); const loc = L.length ? L[L.length >> 1] : NaN; /* the water here (16 m) */
        if (!(sd <= 192)) lv = CM[c]; if (!isNaN(loc) && !(Math.abs(lv - loc) <= 2)) lv = loc; }
      if (isNaN(lv)) continue;
      if (PG.length && winR(SWD, fx, fz, Math.round(100 / C)) > 0) { const G = gaugeLv(c, px, pz); if (G !== null) { if (G[1]) FIX[gz * EW + gx] = G[0]; else if (lv < G[0] - 2.5) lv = G[0]; } }
      LV[gz * EW + gx] = lv; }
    /* Runde 356 (Nutzer, Ornbau: "die Graeben muessen nicht so tief sein, das Wasser kann hoeher sein"): where all water within 30 m is narrow
       line water (ditch, drain, stream up to 4 m) the surface rises to 0.35 m below the lowest bank ground around it (bank of the 12 m
       model, 6 m around the node) - never above the level by more than 1.5 m. Runde 454: on the level raster. */
    for (let gz = 0; gz < EH; gz++) for (let gx = 0; gx < EW; gx++) { const px = x0 + gx * EXC, pz = z0 + gz * EXC, fx = Math.floor((px - x0) / C), fz = Math.floor((pz - z0) / C);
      if (winR(SBAD, fx, fz, RC) > 0 || winR(SW, fx, fz, RC) < 2) continue; /* Runde 450: wide = any water in the window that is not narrow line water */ let lo = Infinity; for (let a = -6; a <= 6; a += 3) for (let b = -6; b <= 6; b += 3) lo = Math.min(lo, hAt(px + a, pz + b));
      const o = gz * EW + gx; if (isNaN(LV[o])) continue; const raise = Math.min(1.5, (lo - .35) - (LV[o] - WL())); if (raise > 0) LV[o] += raise; }
    for (let o = 0; o < LV.length; o++) if (!isNaN(FIX[o])) LV[o] = FIX[o]; /* the gauge level (above) also over the rise of Runde 356 */
    for (let o = 0; o < LV.length; o++) if (!isNaN(LV[o])) VAL[o] = 1;
    /* nodes without water near: the mean of their neighbours (three passes), else the ground - bilinear reads stay smooth at the shore */
    for (let pass = 0; pass < 3; pass++) { const T = LV.slice(); for (let gz = 0; gz < EH; gz++) for (let gx = 0; gx < EW; gx++) { const o = gz * EW + gx; if (!isNaN(T[o])) continue; let sm = 0, n = 0;
      for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) { const X = gx + u, Z = gz + v; if (X < 0 || Z < 0 || X >= EW || Z >= EH) continue; const t = T[Z * EW + X]; if (!isNaN(t)) { sm += t; n++; } } if (n) LV[o] = sm / n; } } }
  { let sm = 0, n = 0; for (let o = 0; o < LV.length; o++) if (!isNaN(LV[o])) { sm += LV[o]; n++; } const mean = n ? sm / n : 0; for (let o = 0; o < LV.length; o++) if (isNaN(LV[o])) LV[o] = mean; } /* nodes 40 m and more from any water: never read */
  if (TERRAIN_ON) lvStitch(x0, z0, W * C, H * C, EXC, EW, EH, LV, VAL);
  const LVF = { c: EXC, w: EW, h: EH, a: LV }, hWX = (x, z) => lvField({ x0, z0, lv: LVF }, x, z);
  const WLv = WL();
  /* Runde 452 (Nutzer: Uferkanten; Hamburg Alsterfleet from above: the straight quay was drawn as a saw-tooth - the outline came from the
     2 m raster, its points lay 0.8 m on either side of the map's shore, p90 1 m): every point of the raster outline within 1.6 m of an edge
     of the map's water areas that runs the same way moves onto that edge; where two neighbouring points land on different edges, their
     corner is put in between (sharp quay corners). Straight runs then fall together. The raster stays for walking, depth and flow.
     Not on the tile edge, not at outdoor-pool basins (their raster is larger on purpose, Runde 261) */
  const snapRing = (() => { const EG = new Map(), K = 8, X1 = x0 + W * C, Z1 = z0 + H * C, FB = FREI.map(r => { let a0 = 1e9, a1 = -1e9, b0 = 1e9, b1 = -1e9; for (let i = 0; i < r.length; i += 2) { a0 = Math.min(a0, r[i]); a1 = Math.max(a1, r[i]); b0 = Math.min(b0, r[i + 1]); b1 = Math.max(b1, r[i + 1]); } return [a0 - POOLM.zone, a1 + POOLM.zone, b0 - POOLM.zone, b1 + POOLM.zone]; });
    for (const pl of polys) for (const r of pl) for (let i = 0; i < r.length; i += 2) { const j = (i + 2) % r.length, ax = r[i], az = r[i + 1], bx = r[j], bz = r[j + 1]; if (ax === bx && az === bz) continue;
      for (let gx = Math.floor((Math.min(ax, bx) - 2) / K); gx <= Math.floor((Math.max(ax, bx) + 2) / K); gx++) for (let gz = Math.floor((Math.min(az, bz) - 2) / K); gz <= Math.floor((Math.max(az, bz) + 2) / K); gz++) { const k = gx * 100003 + gz; let l = EG.get(k); if (!l) EG.set(k, l = []); l.push(ax, az, bx, bz); } }
    if (!EG.size) return null;
    return r => { const n = r.length / 2, S = new Array(n).fill(null);
      for (let a = 0; a < n; a++) { const x = r[a * 2], z = r[a * 2 + 1]; if (x - x0 < .6 || z - z0 < .6 || X1 - x < .6 || Z1 - z < .6 || FB.some(b => x > b[0] && x < b[1] && z > b[2] && z < b[3])) continue;
        const l = EG.get(Math.floor(x / K) * 100003 + Math.floor(z / K)); if (!l) continue; const p = (a + n - 4) % n, q = (a + 4) % n, tx = r[q * 2] - r[p * 2], tz = r[q * 2 + 1] - r[p * 2 + 1], tl = Math.hypot(tx, tz) || 1;
        let bd = 1.6, best = null; for (let e = 0; e < l.length; e += 4) { const ex = l[e + 2] - l[e], ez = l[e + 3] - l[e + 1], L = Math.hypot(ex, ez); if (Math.abs(ex * tx + ez * tz) / (L * tl) < .8) continue;
          const u = Math.max(0, Math.min(1, ((x - l[e]) * ex + (z - l[e + 1]) * ez) / (L * L))), px = l[e] + ex * u, pz = l[e + 1] + ez * u, dd = Math.hypot(x - px, z - pz); if (dd < bd) { bd = dd; best = [px, pz, l[e], l[e + 1], ex, ez]; } }
        S[a] = best; }
      const out = []; for (let a = 0; a < n; a++) { const s0 = S[a]; out.push(s0 ? s0[0] : r[a * 2], s0 ? s0[1] : r[a * 2 + 1]); const s1 = S[(a + 1) % n];
        if (s0 && s1 && (s0[2] !== s1[2] || s0[3] !== s1[3] || s0[4] !== s1[4])) { const den = s0[4] * s1[5] - s0[5] * s1[4]; if (Math.abs(den) > 1e-6 * Math.hypot(s0[4], s0[5]) * Math.hypot(s1[4], s1[5])) {
          const t = ((s1[2] - s0[2]) * s1[5] - (s1[3] - s0[3]) * s1[4]) / den, cx = s0[2] + s0[4] * t, cz = s0[3] + s0[5] * t; if (Math.hypot(cx - s0[0], cz - s0[1]) < 2.5 && Math.hypot(cx - s1[0], cz - s1[1]) < 2.5) out.push(cx, cz); } } }
      return out; }; })();
  const loops = shoreLoops((i, j) => !wat(j * W + i), W, H, x0, z0, C, snapRing);
  /* Runde 439 (Nutzer: the old stream look is better - "da soll nur der Schnitt im Gelände via Spline erfolgen"): the cut of a narrow
     stream, ditch or drain (line water up to 2.6 m) followed the 2 m raster - jagged, stepped edges. With the grid ground the shore
     outline near such a line is cut into pieces of at most 1.5 m and each point moves onto the parallel curve of the line at half its width
     + 0.5 m (at least 1.2 m); round at its ends. Banks, quay faces, the meadow edge and the cut of the area layers all use this outline;
     material, glitter and bed stay. Not where a water area (pond, lake) lies within 4 m, not on the tile edge */
  let NW = null; if (TERRAIN_ON) { const NL = [], K8 = 8, grid = new Map();
    for (let k = 0; k < lines.length; k += 2) { const l = lines[k], lw = lines[k + 1]; if (lw > 2.6) continue; const re = Math.max(1.2, lw / 2 + .5);
      for (let i = 0; i + 3 < l.length; i += 2) { const si = NL.length; NL.push([l[i], l[i + 1], l[i + 2], l[i + 3], re]);
        for (let cx = Math.floor((Math.min(l[i], l[i + 2]) - 6) / K8); cx <= Math.floor((Math.max(l[i], l[i + 2]) + 6) / K8); cx++) for (let cz = Math.floor((Math.min(l[i + 1], l[i + 3]) - 6) / K8); cz <= Math.floor((Math.max(l[i + 1], l[i + 3]) + 6) / K8); cz++) {
          const kk = cx * 100003 + cz; let g2 = grid.get(kk); if (!g2) grid.set(kk, g2 = []); g2.push(si); } } }
    if (NL.length) { const X1 = x0 + W * C, Z1 = z0 + H * C;
      const near = (x, z) => { const g2 = grid.get(Math.floor(x / K8) * 100003 + Math.floor(z / K8)); if (!g2) return null; let best = null, bd = Infinity;
        for (const si of g2) { const [ax, az, bx, bz, re] = NL[si], ex = bx - ax, ez = bz - az, L2 = ex * ex + ez * ez || 1, u = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / L2)), px = ax + ex * u, pz = az + ez * u, d = Math.hypot(x - px, z - pz);
          if (d - re < bd) { bd = d - re; best = [px, pz, d, re]; } } return best; };
      const PB = polys.map(pl => { const r = pl[0]; let a0 = 1e9, a1 = -1e9, b0 = 1e9, b1 = -1e9; for (let i = 0; i < r.length; i += 2) { a0 = Math.min(a0, r[i]); a1 = Math.max(a1, r[i]); b0 = Math.min(b0, r[i + 1]); b1 = Math.max(b1, r[i + 1]); } return [a0 - 4, b0 - 4, a1 + 4, b1 + 4, r]; });
      const pondNear = (x, z) => PB.some(q => x >= q[0] && x <= q[2] && z >= q[1] && z <= q[3] && (inPoly(x, z, q[4]) || nearRing(x, z, q[4], 4)));
      const onEdge = (x, z) => x - x0 < .6 || z - z0 < .6 || X1 - x < .6 || Z1 - z < .6;
      /* wet or dry beside such a line: by its smooth cut, not by the wider raster (the area layers kept a pale halo) - segments near a pond left out */
      { const o = []; for (const q of NL) if (!pondNear(q[0], q[1]) && !pondNear(q[2], q[3]) && !pondNear((q[0] + q[2]) / 2, (q[1] + q[3]) / 2)) o.push(q[0], q[1], q[2], q[3], q[4]); if (o.length) NW = new Float32Array(o); }
      const snap = (x, z) => { if (onEdge(x, z)) return null; const q = near(x, z); if (!q || q[2] > q[3] + 4.5 || pondNear(x, z)) return null; const d = q[2] || 1e-6, dx = (x - q[0]) / d, dz = (z - q[1]) / d; return [q[0] + dx * q[3], q[1] + dz * q[3]]; };
      for (const o of loops) { const r = o.ring, n = r.length / 2, out = []; let any = false;
        for (let a = 0; a < n; a++) { const b = (a + 1) % n, ax = r[a * 2], az = r[a * 2 + 1], bx = r[b * 2], bz = r[b * 2 + 1], sa = snap(ax, az), sb = snap(bx, bz);
          if (!sa && !sb) { out.push(ax, az); continue; } any = true; const m = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 1.5));
          for (let k = 0; k < m; k++) { const x = ax + (bx - ax) * k / m, z = az + (bz - az) * k / m, sp = snap(x, z); if (sp) out.push(sp[0], sp[1]); else out.push(x, z); } }
        if (!any || out.length < 6) continue;
        /* back to few points (at most 0.2 m off): the area layers are cut piece by piece along every outline segment (up to 64 pieces) */
        const n2 = out.length / 2, keep = new Uint8Array(n2); keep[0] = keep[n2 - 1] = 1; const st = [[0, n2 - 1]];
        while (st.length) { const [a0, b0] = st.pop(); const ax = out[a0 * 2], az = out[a0 * 2 + 1], ex = out[b0 * 2] - ax, ez = out[b0 * 2 + 1] - az, l = Math.hypot(ex, ez) || 1; let md = 0, mi = -1;
          for (let i = a0 + 1; i < b0; i++) { const dd = Math.abs((out[i * 2] - ax) * ez - (out[i * 2 + 1] - az) * ex) / l; if (dd > md) { md = dd; mi = i; } } if (md > .2) { keep[mi] = 1; st.push([a0, mi], [mi, b0]); } }
        const o2 = []; for (let i = 0; i < n2; i++) if (keep[i]) o2.push(out[i * 2], out[i * 2 + 1]); if (o2.length >= 6) o.ring = Float32Array.from(o2); } } }
  if (G) { let nw = 0; const BANK = hex('#76704e'), X1 = x0 + W * C, Z1 = z0 + H * C, edge = (x, z) => x < x0 + .01 || z < z0 + .01 || x > X1 - .01 || z > Z1 - .01;
    const cellW = (x, z) => { const gi = Math.floor((x - x0) / C), gj = Math.floor((z - z0) / C); return gi >= 0 && gj >= 0 && gi < W && gj < H && wat(gj * W + gi); };
    // bank / quay faces along the simplified outline: long straight pieces instead of 2 m steps
    for (const { ring: r } of loops) for (let a = 0, n = r.length / 2; a < n; a++) { if (nw++ > 12000) break;
      const b = (a + 1) % n, ax = r[a * 2], az = r[a * 2 + 1], bx = r[b * 2], bz = r[b * 2 + 1]; if (edge(ax, az) && edge(bx, bz)) continue; // tile border, not a shore
      const ex = bx - ax, ez = bz - az, l = Math.hypot(ex, ez); if (l < .05) continue; let nx = -ez / l, nz = ex / l; const mx = (ax + bx) / 2, mz = (az + bz) / 2;
      /* normal towards the water. Runde 356 (Nutzer, Ornbau: a ditch bank see-through from one side only): one test 1.6 m out crossed a
         1.3 m ditch onto the far bank - the face turned to the land and was culled. Now the nearest distance where both sides differ decides */
      for (const q of [.15, .3, .5, .8, 1.2]) { const pw = cellW(mx + nx * C * q, mz + nz * C * q), mw = cellW(mx - nx * C * q, mz - nz * C * q); if (pw === mw) continue; if (mw) { nx = -nx; nz = -nz; } break; }
      let hard = false; for (let q = .3; q <= 1.6 && !hard; q += .65) { const gi = Math.floor((mx - nx * C * q - x0) / C), gj = Math.floor((mz - nz * C * q - z0) / C); if (gi >= 0 && gj >= 0 && gi < W && gj < H && lab[gj * W + gi] === 2) hard = true; }
      if (FREI.length && inFrei(mx, mz)) continue; /* Runde 261: outdoor-pool basins have their own tiled walls */
      if (WLv > 0) { const da = TERRAIN_ON ? Math.min(0, hWX(ax, az) - hAt(ax, az)) : 0, db = TERRAIN_ON ? Math.min(0, hWX(bx, bz) - hAt(bx, bz)) : 0; /* Runde 292: the bank reaches down to the (now lower) water */
        /* Runde 358 (Nutzer, Ornbau ditch: "noch ein kleiner Spalt"): a long straight face followed the ground only at its two ends - between
           them the meadow lay higher and a sliver of sky showed under its edge. Pieces of at most 1.5 m, top 7 cm over the ground */
        const ns = Math.max(1, Math.ceil(l / 1.5)), dep = -WLv - (hard ? 4.3 : .5);
        /* Runde 458 (Nutzer: "alles umsetzen"; research: Unreal water carves a shoulder and a falling bank): natural banks slope 1.2 m
           out under the water (ditches and streams 0.35 m - the far bank is near); quays stay upright */
        let run = 0; if (!hard) { const gi = Math.floor((mx + nx * .6 - x0) / C), gj = Math.floor((mz + nz * .6 - z0) / C), wi = gi >= 0 && gj >= 0 && gi < W && gj < H ? gj * W + gi : -1; run = wi >= 0 && (KB[wi] & 48) ? .35 : 1.2; }
        const rx = nx * run, rz = nz * run, hh = .07 - dep, nl = Math.hypot(hh, run), Nx = nx * hh / nl, Ny = run / nl, Nz = nz * hh / nl;
        for (let k = 0; k < ns; k++) { const f0 = k / ns, f1 = (k + 1) / ns, px = ax + ex * f0, pz = az + ez * f0, qx = ax + ex * f1, qz = az + ez * f1, d0 = da + (db - da) * f0, d1 = da + (db - da) * f1;
          G.quad([px + rx, dep + d0, pz + rz], [qx + rx, dep + d1, qz + rz], [qx, .07, qz], [px, .07, pz], hard ? QUAY : BANK, Nx, Ny, Nz); } } /* Runde 264: quay walls down to the bed */
      else if (hard) obox(G, mx - nx * .3, 0, mz - nz * .3, l, .45, .6, ex / l, ez / l, QUAY); } // flat world: low quay kerb
  }
  // piers and bridges: walkable, so they count as land in the field the game uses for walking (bit 16)
  if (cls.dryPolys) rasterFill(m, W, H, x0, z0, C, cls.dryPolys, 16);
  /* Runde 481 (Ladezeit: ~0.1 s): samples every metre fall twice into a 2 m cell - a cell already stamped from (with this radius) is skipped */
  if (cls.dryLines) for (let k = 0; k < cls.dryLines.length; k += 2) { const l = cls.dryLines[k], r = cls.dryLines[k + 1] / 2, rc0 = Math.ceil(r / C), done = new Set();
    for (let i = 0; i + 3 < l.length; i += 2) { const L = Math.hypot(l[i + 2] - l[i], l[i + 3] - l[i + 1]), n = Math.ceil(L) + 1;
      for (let s2 = 0; s2 <= n; s2++) { const x = l[i] + (l[i + 2] - l[i]) * s2 / n, z = l[i + 1] + (l[i + 3] - l[i + 1]) * s2 / n, cx = Math.floor((x - x0) / C), cz = Math.floor((z - z0) / C);
        { const q = cx * 100003 + cz; if (done.has(q)) continue; done.add(q); }
        for (let u = -rc0; u <= rc0; u++) for (let v = -rc0; v <= rc0; v++) { const X = cx + u, Z = cz + v; if (X < 0 || Z < 0 || X >= W || Z >= H) continue; if ((u * C) ** 2 + (v * C) ** 2 <= r * r + 1) m[Z * W + X] |= 16; } } } }
  // bridges: water flows on underneath (texture unchanged - phone test: a foamy 'shore' flickered along a bridge over the Trave),
  // walking uses a separate mask
  const dry = new Uint8Array(N); let nDry = 0;
  /* Runde 502 (Nutzer, Berlin Marschallbruecke: das Auto blieb auf der Bruecke stecken): a bridge carries several lines side by side (carriageway,
     sidewalks); between their strips 2 m of water stayed, slanted across the deck, and stopped the car. The mapped bridge outline is dry as a
     whole, and each bridge line's strip reaches 1.5 m further (closes gaps up to 3 m where no outline is mapped) */
  if (cls.bridgeOut && cls.bridgeOut.length) { rasterFill(dry, W, H, x0, z0, C, cls.bridgeOut, 1); for (let i = 0; i < N; i++) if (dry[i]) { nDry++; break; } }
  if (cls.bridgeDry) for (let k = 0; k < cls.bridgeDry.length; k += 2) { const l = cls.bridgeDry[k], r = cls.bridgeDry[k + 1] / 2 + 1.5, rc0 = Math.ceil(r / C);
    for (let i = 0; i + 3 < l.length; i += 2) { const L = Math.hypot(l[i + 2] - l[i], l[i + 3] - l[i + 1]), n = Math.ceil(L) + 1;
      for (let s2 = 0; s2 <= n; s2++) { const x = l[i] + (l[i + 2] - l[i]) * s2 / n, z = l[i + 1] + (l[i + 3] - l[i + 1]) * s2 / n, cx = Math.floor((x - x0) / C), cz = Math.floor((z - z0) / C);
        for (let u = -rc0; u <= rc0; u++) for (let v = -rc0; v <= rc0; v++) { const X = cx + u, Z = cz + v; if (X < 0 || Z < 0 || X >= W || Z >= H) continue; if ((u * C) ** 2 + (v * C) ** 2 <= r * r + 1) { dry[Z * W + X] = 1; nDry++; } } } } }
  /* Runde 181: flow - the direction of the nearest river or stream line (OSM draws waterways downstream), spread over the water by a
     breadth-first walk (up to 150 m); lakes and harbours without a waterway line stay still (128, 128 = no flow) */
  /* Runde 191 (phone test: a pond fed by a stream 'rushed' all the time - the flow had spread 150 m over the whole pond): the flow
     reaches only the stream itself and a few metres beside it (half its width + 8 m, at most 150 m), so a pond or lake it runs into stays still */
  const flow = new Uint8Array(N * 2).fill(128), fdep = new Uint8Array(N), flim = new Uint8Array(N), fq = [];
  /* Runde 457 (Nutzer: "alles umsetzen"; research: Valve flow maps, Godot Waterways bake flow and foam at load): the direction is the
     fall the level fit found (a line drawn upstream turns), the length tells the fall of the water there (over 96 m): 0.7 on flat water, 1.0 from
     4.5 % - rapids, steep streams, which the game draws white (weir data is not in the map tiles; the fall shows them) */
  const fallAt = (x, z, ux, uz) => TERRAIN_ON ? Math.abs(hWX(x - ux * 48, z - uz * 48) - hWX(x + ux * 48, z + uz * 48)) / 96 : 0; /* along the line only (across it the bank values come in), over 96 m: the falling fit is a staircase */
  for (let k = 0; k < lines.length; k += 2) { const l = lines[k], lim = Math.min(75, Math.max(2, Math.ceil(((lines[k + 1] || 0) / 2 + 8) / C))), sg = FLIPL[k] ? -1 : 1;
    for (let i = 0; i + 3 < l.length; i += 2) { const ex = l[i + 2] - l[i], ez = l[i + 3] - l[i + 1], L = Math.hypot(ex, ez); if (L < .1) continue; const n = Math.ceil(L / C) + 1;
      for (let s = 0; s <= n; s++) { const X = l[i] + ex * s / n, Z = l[i + 1] + ez * s / n, cx = Math.floor((X - x0) / C), cz = Math.floor((Z - z0) / C); if (cx < 0 || cz < 0 || cx >= W || cz >= H) continue;
        const j = cz * W + cx; if (!wat(j) || fdep[j]) continue; const t = Math.max(0, Math.min(1, (fallAt(X, Z, ex / L, ez / L) - .01) / .035)), mg = (.7 + .3 * t * t * (3 - 2 * t)) * sg;
        fdep[j] = 1; flim[j] = lim; flow[j * 2] = Math.round(128 + ex / L * mg * 127); flow[j * 2 + 1] = Math.round(128 + ez / L * mg * 127); fq.push(j); } } }
  for (let h = 0; h < fq.length; h++) { const i = fq[h]; if (fdep[i] >= flim[i]) continue; const x = i % W, z = (i - x) / W;
    for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, z > 0 ? i - W : -1, z < H - 1 ? i + W : -1]) if (j >= 0 && !fdep[j] && wat(j)) { fdep[j] = fdep[i] + 1; flim[j] = flim[i]; flow[j * 2] = flow[i * 2]; flow[j * 2 + 1] = flow[i * 2 + 1]; fq.push(j); } }
  const data = new Uint8Array(N * 2);
  for (let i = 0; i < N; i++) { data[i * 2] = wat(i) && !(m[i] & 16) ? Math.max(1, Math.min(255, Math.round(d[i] * C * 4))) : 0; data[i * 2 + 1] = lab[i] === 2 ? 255 : 0; } // distance in 0.25 m (up to 63 m); 0 = land, pier or bridge
  /* Runde 452: near the shore (up to 6 m) the distance is measured to the smooth outline (loops) instead of the raster steps - the foam
     line, the depth bands and the waves follow the straight quay, not a saw-tooth. Edges of the outline along the tile edge are no shore */
  if (loops.length) { const SG = new Map(), K = 8, X1 = x0 + W * C, Z1 = z0 + H * C, edge = (x, z) => x - x0 < .6 || z - z0 < .6 || X1 - x < .6 || Z1 - z < .6;
    for (const { ring: r } of loops) for (let a = 0, n = r.length / 2; a < n; a++) { const b = (a + 1) % n, ax = r[a * 2], az = r[a * 2 + 1], bx = r[b * 2], bz = r[b * 2 + 1]; if (edge(ax, az) && edge(bx, bz)) continue;
      for (let gx = Math.floor(Math.min(ax, bx) / K); gx <= Math.floor(Math.max(ax, bx) / K); gx++) for (let gz = Math.floor(Math.min(az, bz) / K); gz <= Math.floor(Math.max(az, bz) / K); gz++) { const k = gx * 100003 + gz; let l = SG.get(k); if (!l) SG.set(k, l = []); l.push(ax, az, bx, bz); } }
    for (let i = 0; i < N; i++) { if (!data[i * 2] || d[i] * C > 6) continue; const x = x0 + (i % W + .5) * C, z = z0 + (Math.floor(i / W) + .5) * C, gx = Math.floor(x / K), gz = Math.floor(z / K); let bd = Infinity;
      for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) { const l = SG.get((gx + u) * 100003 + gz + v); if (l) for (let q = 0; q < l.length; q += 4) { const ex = l[q + 2] - l[q], ez = l[q + 3] - l[q + 1], L2 = ex * ex + ez * ez || 1, t = Math.max(0, Math.min(1, ((x - l[q]) * ex + (z - l[q + 1]) * ez) / L2)), dd = Math.hypot(x - l[q] - ex * t, z - l[q + 1] - ez * t); if (dd < bd) bd = dd; } }
      if (bd < 8) data[i * 2] = Math.max(1, Math.min(255, Math.round((bd + C * .5) * 4))); } } /* + half a cell: the raster distance ran to the middle of the land cell, the shader's bands and foam are tuned to it */
  /* Runde 264: bed kind and clearness per cell (texture for the water shader: L = kind * 32, A = sight depth * 40 in m), and the bed itself:
     one quad per 2 m cell where the water is see-through (up to 16 m from the shore and while the depth is below ~3.5 x the sight depth),
     plus the land cells along the shore (no gaps under the smoothed bank). Deeper water is opaque - the old dark floor lies under it. */
  const bed = new Uint8Array(N * 2);
  for (let i = 0; i < N; i++) { if (!wat(i)) continue; const k = KB[i], x = i % W, z = (i - x) / W; let ty = 0, vis = 2.0;
    if (k & 64) { ty = 7; vis = .1; }
    else if (lab[i] === 2) { ty = 3; vis = k & 3 ? .7 : 1.2; }
    else if (k & 16) { const px = x0 + (x + .5) * C, pz = z0 + (z + .5) * C, sl = Math.hypot(hAt(px + 4, pz) - hAt(px - 4, pz), hAt(px, pz + 4) - hAt(px, pz - 4)) / 8; if (sl > .05) { ty = 4; vis = 3; } else { ty = 1; vis = 2.2; } }
    else if (k & 32) { ty = 2; vis = .4; }
    else if (k & 1) { ty = 1; vis = 1.3; }
    else if (k & 2) { ty = 3; vis = .7; }
    else if (k & 8) { ty = 2; vis = .5; }
    else if (k & 128) { ty = 0; vis = 2.6; }
    bed[i * 2] = ty * 32; bed[i * 2 + 1] = Math.min(255, Math.round(vis * 40)); }
  const BG = cls.bedG || G; if (BG && WLv > 0) { const ys = .02 - WLv, cd = (X, Z) => { if (X < 0 || Z < 0 || X >= W || Z >= H) return -1; const j = Z * W + X; return wat(j) ? d[j] * C : 0; };
    const corner = (X, Z, hd) => { let sm = 0, n = 0; for (const [u, v] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) { const q = cd(X + u, Z + v); if (q >= 0) { sm += q; n++; } } return ys - bedDepth(n ? sm / n : 0, hd); };
    let nq = 0; /* 4 m blocks (2 x 2 cells): a block is built when one of its cells is see-through water or land beside it */
    const ok = j => { if (!wat(j) || bed[j * 2] >= 224) return false; const vis = bed[j * 2 + 1] / 40, dm = d[j] * C; return dm <= 8 && bedDepth(dm, lab[j] === 2) < 2.0 * vis; };
    for (let z = 0; z < H && nq < 15000; z += 2) for (let x = 0; x < W; x += 2) { let src = -1;
      for (let v = 0; v < 2 && src < 0; v++) for (let u = 0; u < 2; u++) { const X = x + u, Z = z + v; if (X >= W || Z >= H) continue; const i = Z * W + X;
        if (ok(i)) { src = i; break; } if (!wat(i)) for (const j of [i - 1, i + 1, i - W, i + W]) if (j >= 0 && j < N && ok(j)) { src = j; break; } if (src >= 0) break; }
      if (src < 0) continue; const hd = lab[src] === 2 && !((KB[src] & 48) && d[src] * C <= 2.5) /* Runde 356: a narrow ditch or stream keeps a shallow bed, even between quay walls */, dep = bedDepth(d[src] * C, hd), ax = x0 + x * C, az = z0 + z * C, B = 2 * C, col = [bed[src * 2] / 255, Math.min(1, dep / 4), 4 / 255];
      BG.quad([ax, corner(x, z, hd), az], [ax + B, corner(x + 2, z, hd), az], [ax + B, corner(x + 2, z + 2, hd), az + B], [ax, corner(x, z + 2, hd), az + B], col, 0, 1, 0); nq++; } }
  return { data, flow, dry: nDry ? dry : null, bed, w: W, h: H, x0, z0, c: C, m, loops, nw: NW, lv: LVF };
}
// base ground of a tile with terrain: meadow quads per row run of land cells, so the lowered water is not covered
function meadow(G, toL, f) {
  const c0 = toL(0, 0), c1 = toL(4096, 4096), x0 = Math.min(c0[0], c1[0]), x1 = Math.max(c0[0], c1[0]), z0 = Math.min(c0[1], c1[1]), z1 = Math.max(c0[1], c1[1]), MW = hex(WELT === 'west' ? '#dcb27a' : WELT === 'cyber' ? '#101018' : '#8fa067');
  if (!f) { const n = 8; for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const ax = x0 + (x1 - x0) * i / n, bx = x0 + (x1 - x0) * (i + 1) / n, az = z0 + (z1 - z0) * j / n, bz = z0 + (z1 - z0) * (j + 1) / n;
      G.quad([ax, -0.08, az], [bx, -0.08, az], [bx, -0.08, bz], [ax, -0.08, bz], MW, 0, 1, 0); } return; }
  // land as polygons from the simplified shore outline (outer loops with their lakes as holes) - smooth banks, far fewer triangles
  /* Runde 373 (Nutzer, Ornbau: a blue dashed line across a field - "Kachelgrenzen?"): the raster's first cell column often counts as water
     (the tile edge runs slanted through it), so the land outline began a metre inside the tile while the neighbour's meadow ended exactly
     at the edge: a crack, the sky showed through. Outline points up to 1.5 m from the tile box move onto the edge and 0.3 m past it -
     neighbouring meadows overlap (same layer, same colour), a real shore at the edge only grows by that strip */
  const snapE = r => { const o = r.slice(); for (let i = 0; i < o.length; i += 2) { if (o[i] - x0 < 1.5) o[i] = x0 - .3; else if (x1 - o[i] < 1.5) o[i] = x1 + .3;
      if (o[i + 1] - z0 < 1.5) o[i + 1] = z0 - .3; else if (z1 - o[i + 1] < 1.5) o[i + 1] = z1 + .3; } return o; };
  const outer = f.loops.filter(o => o.land).map(o => ({ ring: snapE(o.ring) })), holes = f.loops.filter(o => !o.land), groups = outer.map(o => [o.ring]);
  const area = r => { let a = 0; for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) a += r[j] * r[i + 1] - r[i] * r[j + 1]; return Math.abs(a / 2); };
  for (const hl of holes) { let best = -1, ba = Infinity; for (let k = 0; k < outer.length; k++) if (inPoly(hl.ring[0], hl.ring[1], outer[k].ring)) { const a = area(outer[k].ring); if (a < ba) { ba = a; best = k; } } if (best >= 0) groups[best].push(hl.ring); }
  for (const g of groups) G.flat(g, -0.08, MW);
  // bed under everything, below the water level: closes every gap between the smoothed shore and the water outline (sky showed through)
  if (WL() > 0) { const BED = hex('#4a4a38'), n = 16; for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const ax = x0 + (x1 - x0) * i / n, bx = x0 + (x1 - x0) * (i + 1) / n, az = z0 + (z1 - z0) * j / n, bz = z0 + (z1 - z0) * (j + 1) / n;
    { /* only where the water field has water within 8 m (the bed was a whole extra layer under every tile) */ let wet = false; const gx0 = Math.max(0, Math.floor((ax - 8 - f.x0) / f.c)), gx1 = Math.min(f.w - 1, Math.floor((bx + 8 - f.x0) / f.c)), gz0 = Math.max(0, Math.floor((az - 8 - f.z0) / f.c)), gz1 = Math.min(f.h - 1, Math.floor((bz + 8 - f.z0) / f.c));
      for (let gz = gz0; gz <= gz1 && !wet; gz++) for (let gx = gx0; gx <= gx1; gx++) if (f.data[(gz * f.w + gx) * 2] > 0) { wet = true; break; } if (!wet) continue; }
    G.quad([ax, -WL() - 12, az], [bx, -WL() - 12, az], [bx, -WL() - 12, bz], [ax, -WL() - 12, bz], BED, 0, 1, 0); } } /* Runde 264: under the deepest bed; Runde 292: 13 m down (the water may now lie up to 10 m below the ground there) */
}
/* LoD2 plausibility (Sparrenburg Bielefeld: the whole fortress was one block with a flat top at tower height, 55 m above the slope).
   A cadastre outline that covers a castle, a walled courtyard or a building complex sometimes comes out as one block at the height of
   its highest point. Sign: a large flat top over ground that OSM shows as open (courtyard) or as much lower buildings.
   There the OSM buildings are drawn instead. General rule, no list of places. */
function inTri(x, z, t, k) {
  const ax = t[k], az = t[k + 1], bx = t[k + 2], bz = t[k + 3], cx = t[k + 4], cz = t[k + 5];
  const d1 = (x - bx) * (az - bz) - (ax - bx) * (z - bz), d2 = (x - cx) * (bz - cz) - (bx - cx) * (z - cz), d3 = (x - ax) * (cz - az) - (cx - ax) * (z - az);
  return !(((d1 < 0) || (d2 < 0) || (d3 < 0)) && ((d1 > 0) || (d2 > 0) || (d3 > 0)));
}
function blockGroups(d, prev) {
  const set = new Set(), tris = new Map(); set.bids = new Set(); if (!fpgrid.size && !bridgeGrid.size && !DRVG.size) return { set, tris }; /* Runde 331 (Ludwigshafen: the map tiles held no building footprints there - the check stopped here, and the LoD2 Hochstrasse stayed as a white slab 3 m over the deck): the bridge and road rules need no footprints */
  const P = d.pos, I = d.idx, top = new Float32Array(d.ng).fill(-1e9), all = new Map();
  for (let i = 0; i < I.length; i += 3) {
    const a = I[i], b = I[i + 1], c = I[i + 2]; if (d.kind[a] !== 2) continue; // roof surfaces only
    const g = d.grp[d.bid[a]], ym = Math.max(P[a * 3 + 1], P[b * 3 + 1], P[c * 3 + 1]);
    let t = all.get(g); if (!t) all.set(g, t = []);
    t.push(P[a * 3], P[a * 3 + 2], P[b * 3], P[b * 3 + 2], P[c * 3], P[c * 3 + 2], (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3);
    if (ym > top[g]) top[g] = ym;
  }
  // bridge decks: LoD2 sometimes holds a bridge as floating flat surfaces, even inside the same building as the gate house
  // (Sparrenburg gate bridge: 1-3 m above ground, drawn as a white house over the path). Surfaces that never touch the ground,
  // are at most 4 m thick and lie over a bridge road or path of the map are no house.
  const bids = new Set();
  if (bridgeGrid.size) {
    const nb = d.nb, lo = new Float32Array(nb).fill(1e9), hi = new Float32Array(nb).fill(-1e9);
    for (let k = 0; k < P.length / 3; k++) { const b = d.bid[k], y = P[k * 3 + 1]; if (y < lo[b]) lo[b] = y; if (y > hi[b]) hi[b] = y; }
    const near = (x, z, r) => { const ci = Math.floor(x / 8), cj = Math.floor(z / 8);
      for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) { const a = bridgeGrid.get(bk(ci + u, cj + v)); if (a) for (let i = 0; i < a.length; i += 2) if ((a[i] - x) ** 2 + (a[i + 1] - z) ** 2 < r * r) return true; }
      return false; };
    const hitB = new Set(), cand = new Map();
    for (let i = 0; i < I.length; i += 3) { const a = I[i], b = d.bid[a]; if (lo[b] < 0.6 || hi[b] - lo[b] > 4 || hi[b] > 12) continue;
      const cx = (P[a * 3] + P[I[i + 1] * 3] + P[I[i + 2] * 3]) / 3, cz = (P[a * 3 + 2] + P[I[i + 1] * 3 + 2] + P[I[i + 2] * 3 + 2]) / 3;
      cand.set(b, [cx, cz]); if (!hitB.has(b) && near(cx, cz, 3)) hitB.add(b); }
    // neighbouring floating surfaces of the same structure (sides, underside) go with it
    for (const [b, c] of cand) { if (hitB.has(b)) { bids.add(b); continue; } for (const h of hitB) { const q = cand.get(h); if (d.grp[h] === d.grp[b] && Math.hypot(q[0] - c[0], q[1] - c[1]) < 15) { bids.add(b); break; } } }
    // whole bridges (stand on piers, so not floating): most of their upper surface lies on a bridge road -> drawn from the map instead
    const upA = new Float32Array(d.ng), upN = new Float32Array(d.ng);
    for (let i = 0; i < I.length; i += 3) { const a = I[i], b = I[i + 1], c = I[i + 2], g = d.grp[d.bid[a]];
      const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2], vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz); if (l < 1e-6 || Math.abs(ny) / l < .8) continue;
      const ar = l / 2, cy = (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3; if (cy < .5) continue; // floor faces are no top
      upA[g] += ar; if (near((P[a * 3] + P[b * 3] + P[c * 3]) / 3, (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3, 5)) upN[g] += ar; }
    for (let g = 0; g < d.ng; g++) if (upA[g] > 30 && upN[g] / upA[g] > .6) { if (!set.has(g) && !(prev && prev.has(g))) post({ type: 'info', msg: 'LoD2-Brücke durch Kartenbrücke ersetzt: ' + upA[g].toFixed(0) + ' m²' }); set.add(g); }
    /* Runde 426 (Nutzer, Bielefeld Arndtstrasse: grey wedges 7-12 m high on the railway bridge): LoD2 holds some bridges as a 'building' with
       sloping faces (no flat top - the rule above did not see them). A structure whose footprint (all faces, by area) lies for half or more
       on bridge lines of the map (within 3 m) and that rises at most 16 m is the bridge itself - drawn from the map instead */
    { const on = new Float32Array(d.ng), an = new Float32Array(d.ng), gt = new Float32Array(d.ng).fill(-1e9);
      for (let k = 0; k < P.length / 3; k++) { const g = d.grp[d.bid[k]]; if (P[k * 3 + 1] > gt[g]) gt[g] = P[k * 3 + 1]; }
      for (let i = 0; i < I.length; i += 3) { const a = I[i], b = I[i + 1], c = I[i + 2], g = d.grp[d.bid[a]]; if (gt[g] > 16 || set.has(g)) continue; const ax = P[a * 3], az = P[a * 3 + 2], bx = P[b * 3], bz = P[b * 3 + 2], cx = P[c * 3], cz = P[c * 3 + 2];
        const ar = Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) / 2; if (ar < .5) continue; const n = Math.min(6, Math.max(1, Math.ceil(Math.sqrt(ar) / 3)));
        for (let u0 = 0; u0 < n; u0++) for (let v0 = 0; u0 + v0 < n; v0++) { const u = (u0 + 1 / 3) / n, v = (v0 + 1 / 3) / n, w = ar / (n * (n + 1) / 2); an[g] += w; if (near(ax + (bx - ax) * u + (cx - ax) * v, az + (bz - az) * u + (cz - az) * v, 3)) on[g] += w; } }
      for (let g = 0; g < d.ng; g++) if (gt[g] <= 16 && an[g] >= 40 && on[g] / an[g] >= .5 && !set.has(g)) { set.add(g); if (!prev || !prev.has(g)) post({ type: 'info', msg: 'LoD2-Brückenbauwerk ausgeblendet: ' + an[g].toFixed(0) + ' m², ' + gt[g].toFixed(1) + ' m' }); } }
    if (bids.size && !(prev && prev.bids && prev.bids.size === bids.size)) post({ type: 'info', msg: 'LoD2-Brückenflächen ausgeblendet: ' + bids.size });
  }
  /* Runde 328c (Bielefeld Ostwestfalendamm at Brackwede: a white slab 2 m high across the expressway - LoD2 holds the box of an underpass under
     the road as a 'building' of 1000 m2): a low structure (roof below 3.5 m) standing on a carriageway on the ground is no house - a house over
     a street (a gateway) is taller. Its footprint on the axis of such a road (4 m cells): a tenth or more */
  if (DRVG.size) { const on = new Float32Array(d.ng), an = new Float32Array(d.ng), gt = new Float32Array(d.ng).fill(-1e9); /* every face (some hold only 'wall' faces), points spread over its footprint, weighted by area */
    for (let k = 0; k < P.length / 3; k++) { const g = d.grp[d.bid[k]]; if (P[k * 3 + 1] > gt[g]) gt[g] = P[k * 3 + 1]; }
    for (let i = 0; i < I.length; i += 3) { const a = I[i], b = I[i + 1], c = I[i + 2], g = d.grp[d.bid[a]]; if (gt[g] >= 3.5) continue; const ax = P[a * 3], az = P[a * 3 + 2], bx = P[b * 3], bz = P[b * 3 + 2], cx = P[c * 3], cz = P[c * 3 + 2];
      const ar = Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) / 2; if (ar < .5) continue; const n = Math.min(6, Math.max(1, Math.ceil(Math.sqrt(ar) / 3)));
      for (let u0 = 0; u0 < n; u0++) for (let v0 = 0; u0 + v0 < n; v0++) { const u = (u0 + 1 / 3) / n, v = (v0 + 1 / 3) / n, x = ax + (bx - ax) * u + (cx - ax) * v, z = az + (bz - az) * u + (cz - az) * v, w = ar / (n * (n + 1) / 2); an[g] += w; if (DRVG.has(rg4(x, z))) on[g] += w; } }
    for (let g = 0; g < d.ng; g++) if (gt[g] < 3.5 && an[g] >= 20 && on[g] / an[g] >= .1 && !set.has(g)) { set.add(g); if (!prev || !prev.has(g)) { let sx = 0, sz = 0, sn = 0; for (let k = 0; k < P.length / 3; k++) if (d.grp[d.bid[k]] === g) { sx += P[k * 3]; sz += P[k * 3 + 2]; sn++; } post({ type: 'info', msg: 'LoD2 niedrig auf Fahrbahn ausgeblendet: ' + gt[g].toFixed(1) + ' m, ' + an[g].toFixed(0) + ' m2 bei ' + toLatLon(sx / sn, sz / sn).map(v => v.toFixed(5)) }); } } }
  // castle and town walls: LoD2 models bastions of hill fortresses as solid cylinders up to the height of the whole complex
  // (Sparrenburg: Kiekstattrondell 47 m). Where OSM maps the wall, it is drawn from OSM (retaining wall up to the courtyard).
  { const wn = new Uint32Array(d.ng), an = new Uint32Array(d.ng);
    for (let k = 0; k < P.length / 3; k += 2) { if (P[k * 3 + 1] > 1.5) continue; const g = d.grp[d.bid[k]]; an[g]++; if (wallAt(P[k * 3], P[k * 3 + 2])) wn[g]++; }
    for (const [g, t] of all) if (an[g] >= 4 && wn[g] / an[g] > .6 && !set.has(g)) { set.add(g); tris.set(g, t); if (!prev || !prev.has(g)) post({ type: 'info', msg: 'LoD2-Burgmauer durch OSM ersetzt: Dach ' + top[g].toFixed(0) + ' m' }); } }
  // inside castle and fortress grounds LoD2 often gives bastions and the whole complex the height of its highest point
  // (Sparrenburg: a 45 m cylinder where a bastion stands). There, a structure much taller than OSM says - or where OSM has
  // no building at all - is drawn from OSM (or left out).
  if (castleAreas.size) {
    const cx = new Float64Array(d.ng), cz = new Float64Array(d.ng), cn = new Uint32Array(d.ng), cov = new Uint32Array(d.ng), oh = new Float32Array(d.ng);
    const tLo = new Float32Array(d.ng).fill(1e9), tHi = new Float32Array(d.ng).fill(-1e9);
    for (let k = 0; k < P.length / 3; k += 2) { if (P[k * 3 + 1] > 1.5) continue; const g = d.grp[d.bid[k]], x = P[k * 3], z = P[k * 3 + 2]; cx[g] += x; cz[g] += z; cn[g]++;
      if (TERRAIN_ON) { const h = hAt(x, z); if (h < tLo[g]) tLo[g] = h; if (h > tHi[g]) tHi[g] = h; }
      const fp = fpAt(x, z) || (wallAt(x, z) ? { h: 0 } : null); if (fp) { cov[g]++; if (fp.h > oh[g]) oh[g] = fp.h; } }
    for (const [g, t] of all) { if (set.has(g) || !cn[g] || top[g] < 20) continue;
      const x = cx[g] / cn[g], z = cz[g] / cn[g]; let inside = false;
      for (const a of castleAreas) if (x >= a.minx && x <= a.maxx && z >= a.minz && z <= a.maxz && inPoly(x, z, a.ring)) { inside = true; break; }
      if (!inside) continue;
      // height above the HIGHEST ground under it (a castle on a slope is legitimately tall on the valley side), flat top only
      const above = top[g] - (TERRAIN_ON && tHi[g] > -1e8 ? tHi[g] - tLo[g] : 0);
      let flatA = 0, allA = 0; for (let k = 0; k < t.length; k += 7) { const ar = Math.abs((t[k + 2] - t[k]) * (t[k + 5] - t[k + 1]) - (t[k + 4] - t[k]) * (t[k + 3] - t[k + 1])) / 2; allA += ar; if (t[k + 6] > top[g] - 1.5) flatA += ar; }
      if (cov[g] / cn[g] >= .5 && above > 2 * Math.max(oh[g], 6) && flatA > .7 * allA) { set.add(g); tris.set(g, t); if (!prev || !prev.has(g)) post({ type: 'info', msg: 'LoD2 im Burggelände ersetzt: ' + above.toFixed(0) + ' m über Kuppe (OSM ' + oh[g].toFixed(0) + ' m, Abdeckung ' + Math.round(cov[g] / cn[g] * 100) + ' %)' }); }
    }
  }
  /* Runde 244: a LoD2 building of at most 60 m whose extent (all its surfaces, also towers without a roof surface like Norderney) holds a
     lighthouse point gives way to the tower model */
  /* Runde 245: arenas - per full-size pitch in a stadium area: how densely the 25 m strip round it is covered by LoD2 roofs (5 m above the
     ground or more), per side; three sides at 35 % or more = arena. Its LoD2 buildings give way to the bowl (height from the stands). */
  if (STADP.size && d.tid !== undefined) { let ai = 0; const G = new Geo(true), acol = [], arects = [];
    for (const S of STADP.values()) { const cx = lx(S.X), cz = lz(S.Y), iu = S.w / 2 + 4, iv = S.d / 2 + 4, R2 = Math.max(iu, iv) + 55;
      const cand = []; for (const [g, t] of all) { let hit = false; for (let k = 0; k < t.length && !hit; k += 7) hit = Math.abs(t[k] - cx) < R2 && Math.abs(t[k + 1] - cz) < R2; if (hit) cand.push([g, t]); }
      if (!cand.length) continue; const W = (u, v) => [cx + u * S.c - v * S.s, cz + u * S.s + v * S.c], U = (x, z) => [(x - cx) * S.c + (z - cz) * S.s, -(x - cx) * S.s + (z - cz) * S.c];
      const g0 = TERRAIN_ON ? hAt(cx, cz) : 0, hitG = new Set(); let full = 0, H = 0;
      const cov = []; /* Runde 245b (Schwalmstadion: a pitch in a hollow - ordinary roofs up the slope counted as stands): heights against the ground under each sample, half of the strip built on three sides */
      for (const [su, sv] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) { let n = 0, hit = 0;
        for (let tt = -1; tt <= 1.001; tt += .1) for (let dd = 3; dd <= 25; dd += 4) { const [x, z] = W(su ? su * (iu + dd) : tt * iu, sv ? sv * (iv + dd) : tt * iv), gl = TERRAIN_ON ? hAt(x, z) : 0; n++;
          for (const [g, t] of cand) { let on = false; for (let k = 0; k < t.length; k += 7) if (inTri(x, z, t, k) && t[k + 6] - gl > 5) { on = true; H = Math.max(H, t[k + 6] - gl); break; } if (on) { hit++; hitG.add(g); break; } } }
        cov.push(+(hit / n).toFixed(2)); if (hit / n >= .5) full++; }
      if (full < 3) continue;
      let ou = iu + 8, ov = iv + 8; for (const [g, t] of cand) if (hitG.has(g)) for (let k = 0; k < t.length; k += 7) for (let m = 0; m < 6; m += 2) { const [pu, pv] = U(t[k + m], t[k + m + 1]); if (Math.abs(pu) < iu + 50 && Math.abs(pv) < iv + 50) { ou = Math.max(ou, Math.abs(pu)); ov = Math.max(ov, Math.abs(pv)); } }
      const A = { cx, cz, c: S.c, s: S.s, iu, iv, ou: Math.min(ou, iu + 50), ov: Math.min(ov, iv + 50), H: Math.max(12, Math.min(40, top[0] === undefined ? H : H)), seed: hashStr('ar' + Math.round(S.X) + ',' + Math.round(S.Y)) };
      ARENAS.set(Math.round(S.X) + ',' + Math.round(S.Y), { X: S.X, Y: S.Y, c: S.c, s: S.s, ou: A.ou, ov: A.ov });
      const from = G.p.length, base = TERRAIN_ON ? dzLift(cx, cz, g0) : 0; arenaBowl(G, A); G.lift(from, base); arenaCollide(A, acol, base); arects.push(cx, cz, S.c, S.s, A.ou + 3, A.ov + 3); ai++; }
    if (ai) post({ type: 'arena', key: 'l:' + d.tid + ':arena', rects: arects, collide: Float32Array.from(acol) }); /* the app ignores LoD2 walls inside, the bowl blocks except at its entrances */
    if (ai) { const o = G.out(); post({ type: 'bld', key: 'l:' + d.tid + ':arena', pos: o.pos, nor: o.nor, col: o.col, fac: o.fac, wal: o.wal, base: o.base }, [o.pos.buffer, o.nor.buffer, o.col.buffer, o.fac.buffer, o.wal.buffer, o.base.buffer]); } }
  /* Runde 248 (Ostkreuz, Suedkreuz: the hall over the platforms was a solid block - no way onto the platforms): a LoD2 building with platform
     points under its roof (4 platform or 8 track points, level faces more than 2.5 m above the ground - Ostkreuz: 3.6 m) is a station hall - drawn as before, but the figure walks through it */
  const CAN = [];
  if ((PLATP.size || RAILP.size) && d.tid !== undefined) { const PP = [...PLATP.values()].map(q => [lx(q.X), lz(q.Y), 2]).concat([...RAILP.values()].map(q => [lx(q.X), lz(q.Y), 1])), hr = []; /* a platform point counts twice: 4 platform or 8 track points */
    const HT = new Map(), P3 = d.pos, I3 = d.idx; /* all level faces (the Ostkreuz hall roof comes as wall faces), height = middle of the face */
    for (let i = 0; i < I3.length; i += 3) { const A = I3[i], B = I3[i + 1], C = I3[i + 2], ux = P3[B * 3] - P3[A * 3], uy = P3[B * 3 + 1] - P3[A * 3 + 1], uz = P3[B * 3 + 2] - P3[A * 3 + 2], vx = P3[C * 3] - P3[A * 3], vy = P3[C * 3 + 1] - P3[A * 3 + 1], vz = P3[C * 3 + 2] - P3[A * 3 + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz); if (l < 1e-6 || Math.abs(ny) / l < .7) continue;
      const g = d.grp[d.bid[A]]; let t = HT.get(g); if (!t) HT.set(g, t = []); t.push(P3[A * 3], P3[A * 3 + 2], P3[B * 3], P3[B * 3 + 2], P3[C * 3], P3[C * 3 + 2], (P3[A * 3 + 1] + P3[B * 3 + 1] + P3[C * 3 + 1]) / 3); }
    for (const [g, t] of HT) { let a = Infinity, b = -Infinity, c = Infinity, e = -Infinity; for (let k = 0; k < t.length; k += 7) for (let m = 0; m < 6; m += 2) { a = Math.min(a, t[k + m]); b = Math.max(b, t[k + m]); c = Math.min(c, t[k + m + 1]); e = Math.max(e, t[k + m + 1]); }
      if (b - a < 15 && e - c < 15) continue; let n = 0;
      /* Runde 248 (Hannover Hbf: platform roofs as closed LoD2 blocks with brick ends down to the ground): a long narrow block (40 m or more,
         at most 22 m wide, 3 times as long as wide, 3-30 m high) with tracks along both long sides is a platform roof - drawn as a flat roof
         on one row of posts, the figure walks under it */
      if (!set.has(g) && RAILP.size) { const V0 = []; for (let k = 0; k < t.length; k += 7) for (let m = 0; m < 6; m += 2) V0.push(t[k + m], t[k + m + 1]); const o = obb(Float32Array.from(V0));
        if (o && o.w >= 40 && o.d <= 22 && o.w >= 3 * o.d) { const gl = TERRAIN_ON ? hAt(o.cx, o.cz) : 0; let hm = -1e9; for (let k = 0; k < t.length; k += 7) hm = Math.max(hm, t[k + 6]); const H = hm - gl;
          if (H >= 3 && H <= 30) { let l = 0, r = 0; for (const [x, z, wt] of PP) { if (wt !== 1) continue; const u = (x - o.cx) * o.c + (z - o.cz) * o.s, v = -(x - o.cx) * o.s + (z - o.cz) * o.c; if (Math.abs(u) > o.w / 2 || Math.abs(v) > o.d / 2 + 7) continue; if (v < -o.d / 2 + 1) l++; else if (v > o.d / 2 - 1) r++; }
            if (l >= 4 && r >= 4) { set.add(g); tris.set(g, []); CAN.push(o.cx, o.cz, o.c, o.s, o.w, o.d, H > 12 ? 5 : H); continue; /* above 12 m: the roof of an upper level whose tracks lie on the ground in the game (Koeln Messe/Deutz) - at 5 m */ } } } }
      for (const [x, z, wt] of PP) { if (x < a || x > b || z < c || z > e) continue; const gl = TERRAIN_ON ? hAt(x, z) : 0; for (let k = 0; k < t.length; k += 7) if (inTri(x, z, t, k) && t[k + 6] - gl > 2.5) { n += wt; break; } if (n >= 8) break; }
      if (n < 8) continue; const V = []; for (let k = 0; k < t.length; k += 7) for (let m = 0; m < 6; m += 2) V.push(t[k + m], t[k + m + 1]); const o = obb(Float32Array.from(V));
      if (o) hr.push(o.cx, o.cz, o.c, o.s, o.w / 2 + 1, o.d / 2 + 1); }
    if (hr.length) post({ type: 'arena', key: 'l:' + d.tid + ':halle', rects: hr, collide: new Float32Array(0) });

    if (CAN.length) { const G = new Geo(true), RO = hex('#8d9398'), PO = hex('#5d6266');
      for (let i = 0; i < CAN.length; i += 7) { const [cx, cz, c, s2, w, dd, H] = CAN.slice(i, i + 7), from = G.p.length, base = TERRAIN_ON ? dzLift(cx, cz, hAt(cx, cz)) : 0;
        obox2(G, cx, H - .35, cz, w, .35, dd, c, s2, RO, true);
        for (let u = -w / 2 + 4; u <= w / 2 - 4; u += 12) { obox2(G, cx + c * u, 0, cz + s2 * u, .35, H - .35, .35, c, s2, PO, false); }
        G.lift(from, base); }
      const o = G.out(); post({ type: 'bld', key: 'l:' + d.tid + ':dach', pos: o.pos, nor: o.nor, col: o.col, fac: o.fac, wal: o.wal, base: o.base }, [o.pos.buffer, o.nor.buffer, o.col.buffer, o.fac.buffer, o.wal.buffer, o.base.buffer]); } }
  const PM = ptModels(); /* Runde 245: lighthouses and windmills; arenas below */
  if (PM.length || ARENAS.size) { const ng = d.ng, x0 = new Float32Array(ng).fill(1e9), x1 = new Float32Array(ng).fill(-1e9), z0 = new Float32Array(ng).fill(1e9), z1 = new Float32Array(ng).fill(-1e9);
    for (let k = 0; k < P.length / 3; k++) { const g = d.grp[d.bid[k]], x = P[k * 3], z = P[k * 3 + 2]; if (x < x0[g]) x0[g] = x; if (x > x1[g]) x1[g] = x; if (z < z0[g]) z0[g] = z; if (z > z1[g]) z1[g] = z; }
    const pts = PM, AR = [...ARENAS.values()].map(A => ({ x: lx(A.X), z: lz(A.Y), c: A.c, s: A.s, ou: A.ou + 3, ov: A.ov + 3 }));
    for (let g = 0; g < ng; g++) { if (set.has(g) || x1[g] < x0[g]) continue; const gx = (x0[g] + x1[g]) / 2, gz = (z0[g] + z1[g]) / 2;
      if (AR.some(A => { const u = (gx - A.x) * A.c + (gz - A.z) * A.s, v = -(gx - A.x) * A.s + (gz - A.z) * A.c; return Math.abs(u) < A.ou && Math.abs(v) < A.ov; })) { set.add(g); tris.set(g, all.get(g) || []); continue; } /* Runde 245: arena */
      if (x1[g] - x0[g] > 60 || z1[g] - z0[g] > 60) continue;
      if (pts.some(([x, z]) => x > x0[g] - 3 && x < x1[g] + 3 && z > z0[g] - 3 && z < z1[g] + 3)) { set.add(g); tris.set(g, [x0[g] - 1, z0[g] - 1, x1[g] + 1, z0[g] - 1, x1[g] + 1, z1[g] + 1, 0, x0[g] - 1, z0[g] - 1, x1[g] + 1, z1[g] + 1, x0[g] - 1, z1[g] + 1, 0]); } } } /* Runde 246: its ground box (towers often have no roof surface) - so the footprint under it is drawn instead */
  /* Runde 238: some LoD2 models hold churches and castles as flat-topped blocks (Bardowick, Petruskirche). Where OSM has a church or
     castle footprint under a flat LoD2 top, it is drawn from OSM (with gable roof and tower) instead. */
  for (const [g, t] of all) { if (set.has(g)) continue;
    let sx = 0, sz = 0, flatA = 0, allA = 0; for (let k = 0; k < t.length; k += 7) { const ar = Math.abs((t[k + 2] - t[k]) * (t[k + 5] - t[k + 1]) - (t[k + 4] - t[k]) * (t[k + 3] - t[k + 1])) / 2; allA += ar; sx += (t[k] + t[k + 2] + t[k + 4]) / 3 * ar; sz += (t[k + 1] + t[k + 3] + t[k + 5]) / 3 * ar; if (t[k + 6] > top[g] - 1) flatA += ar; }
    if (LHS && allA > 0 && allA < 3000) { const gx = sx / allA, gz = sz / allA; /* Runde 244: a LoD2 lighthouse (also joined with its keeper's house, Norderney) gives way to the tower model; the rest comes from OSM */
      if (LHS.some(L => { const x = lx(L.X), z = lz(L.Y); if (Math.abs(x - gx) > 60 || Math.abs(z - gz) > 60) return false; if (Math.hypot(x - gx, z - gz) < 15) return true; for (let k = 0; k < t.length; k += 7) if (inTri(x, z, t, k)) return true; return false; })) { set.add(g); tris.set(g, t); continue; } }
    if (allA < 10) continue;
    const fp = fpAt(sx / allA, sz / allA); if (!fp || (allA < 60 && !fp.lh) || !(fp.lh || fp.btype === 7 || ((fp.btype === 1 || (fp.btype === 4 && fp.hall)) && flatA >= 0.85 * allA))) continue; /* Runde 242: flat LoD2 sports halls -> hall model (skylights, barrel) */ /* castles keep LoD2: OSM often lacks their height (Montfort became a stump) */ // ruins: always from OSM (open walls)
    set.add(g); tris.set(g, t); if (!prev || !prev.has(g)) post({ type: 'info', msg: 'LoD2-Flachblock ' + (fp.btype === 1 ? 'Kirche' : 'Burg') + ' durch OSM ersetzt: ' + allA.toFixed(0) + ' m²' }); }
  for (const [g, t] of all) {
    if (top[g] < 12 || set.has(g)) continue;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let k = 0; k < t.length; k += 7) for (let m = 0; m < 6; m += 2) { x0 = Math.min(x0, t[k + m]); x1 = Math.max(x1, t[k + m]); z0 = Math.min(z0, t[k + m + 1]); z1 = Math.max(z1, t[k + m + 1]); }
    if ((x1 - x0) * (z1 - z0) < 2500) continue;
    let plat = 0, cov = 0; const hs = [];
    /* Runde 427 (load time: 8.5 million triangle tests here - every 3 m point of a big roof against all its triangles): each triangle marks
       only the points inside its own bounds, the highest wins as before */
    const XS = [], ZS = []; for (let x = x0 + 1.5; x < x1; x += 3) XS.push(x); for (let z = z0 + 1.5; z < z1; z += 3) ZS.push(z); const NJ = ZS.length, HG = new Float64Array(XS.length * NJ).fill(-1e9);
    for (let k = 0; k < t.length; k += 7) { const i0 = Math.max(0, Math.floor((Math.min(t[k], t[k + 2], t[k + 4]) - x0 - 1.5) / 3)), i1 = Math.min(XS.length - 1, Math.ceil((Math.max(t[k], t[k + 2], t[k + 4]) - x0 - 1.5) / 3)),
        j0 = Math.max(0, Math.floor((Math.min(t[k + 1], t[k + 3], t[k + 5]) - z0 - 1.5) / 3)), j1 = Math.min(NJ - 1, Math.ceil((Math.max(t[k + 1], t[k + 3], t[k + 5]) - z0 - 1.5) / 3)), hv = t[k + 6];
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const o = i * NJ + j; if (hv > HG[o] && inTri(XS[i], ZS[j], t, k)) HG[o] = hv; } }
    for (let i = 0; i < XS.length; i++) for (let j = 0; j < NJ; j++) { const x = XS[i], z = ZS[j];
      const h = HG[i * NJ + j];
      if (h < top[g] - 2) continue; plat++;
      const fp = fpAt(x, z, null, true); if (fp) { cov++; hs.push(fp.h); } /* Runde 479: building parts count (a building mapped in parts has no outline in the map tiles) */
    }
    if (plat * 9 < 2500) continue;
    hs.sort((a, b) => a - b); const med = hs.length ? hs[hs.length >> 1] : 0, share = cov / plat;
    // top mostly over open ground in OSM, but OSM does know buildings there, and they are much lower
    if (share >= 0.08 && share <= 0.5 && top[g] >= 1.5 * med) { set.add(g); tris.set(g, t); if (!prev || !prev.has(g)) post({ type: 'info', msg: 'LoD2-Block ersetzt: Dach ' + top[g].toFixed(0) + ' m, ' + (plat * 9) + ' m², OSM-Anteil ' + (share * 100).toFixed(0) + ' %, OSM-Höhe ' + med.toFixed(0) + ' m' }); }
  }
  /* Runde 483 (Nutzer, Koeln Tunisstrasse: the WDR Archivhaus, a 15-storey block bridging the street, stood as a white wedge with leaning
     walls from under the street up to 83 m): LoD2 walls are vertical by construction (footprint drawn up to the roof). A building whose walls
     lean for a large part is broken in the data - drawn from the map instead where the map knows a building there (OSM also knows its
     passage height) */
  { const wA = new Float32Array(d.ng), lA = new Float32Array(d.ng), sx = new Float64Array(d.ng), sz = new Float64Array(d.ng);
    for (let i = 0; i < I.length; i += 3) { const a = I[i], b = I[i + 1], c = I[i + 2]; if (d.kind[a] !== 0) continue; const g = d.grp[d.bid[a]];
      const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2], vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz); if (l < 1e-6) continue; const ar = l / 2, q = Math.abs(ny) / l;
      wA[g] += ar; sx[g] += (P[a * 3] + P[b * 3] + P[c * 3]) / 3 * ar; sz[g] += (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3 * ar; if (q > .1 && q < .9) lA[g] += ar; }
    for (let g = 0; g < d.ng; g++) { if (set.has(g) || lA[g] < 80 || lA[g] < .25 * wA[g]) continue; const cx = sx[g] / wA[g], cz = sz[g] / wA[g]; let fp = fpAt(cx, cz, null, true); /* raised map buildings (over a passage) are not in the footprint grid */ if (!fp) fp = raisedAt(cx, cz);
      if (!fp) continue; set.add(g); const fx = fp.cx !== undefined ? fp.cx : cx, fz = fp.cz !== undefined ? fp.cz : cz; tris.set(g, (all.get(g) || []).concat([fx - 1, fz - 1, fx + 1, fz - 1, fx, fz + 1, 0])); /* the roof of a broken building may not lie over the map building: its centre counts as inside */ if (!prev || !prev.has(g)) post({ type: 'info', msg: 'LoD2 mit schiefen Wänden durch OSM ersetzt: ' + lA[g].toFixed(0) + ' von ' + wA[g].toFixed(0) + ' m²' }); } }
  /* Runde 483b (Nutzer, Koeln Tunisstrasse: "da ist immer noch ein Gebaeude im Weg" - the WDR Archivhaus stood in LoD2 from the street up,
     a wall of windows across the carriageway): LoD2 knows no passages, a house over a street stands on the ground there. Where a carriageway on
     the ground runs under a LoD2 roof and the map has a raised building (with its passage height) over that spot, the map building is drawn */
  if (DRVG.size) { const HZ = new Map(), gt = new Float32Array(d.ng).fill(-1e9); /* every face lying flat (roofs, also those whose material reads as wall) */
    for (let k = 0; k < P.length / 3; k++) { const g = d.grp[d.bid[k]]; if (P[k * 3 + 1] > gt[g]) gt[g] = P[k * 3 + 1]; }
    for (let i = 0; i < I.length; i += 3) { const a = I[i], b = I[i + 1], c = I[i + 2], g = d.grp[d.bid[a]]; if (gt[g] < 6 || set.has(g)) continue;
      const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2], vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
      const ny = uz * vx - ux * vz, l = Math.hypot(uy * vz - uz * vy, ny, ux * vy - uy * vx); if (l < 1e-6 || Math.abs(ny) / l < .7) continue;
      let t = HZ.get(g); if (!t) HZ.set(g, t = []); t.push(P[a * 3], P[a * 3 + 2], P[b * 3], P[b * 3 + 2], P[c * 3], P[c * 3 + 2], 0); }
  for (const [g, t] of HZ) { let hit = null, n = 0;
    for (let k = 0; k < t.length; k += 7) { const ax = t[k], az = t[k + 1], bx = t[k + 2], bz = t[k + 3], cx = t[k + 4], cz = t[k + 5], ar = Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) / 2; if (ar < 1) continue;
      const m = Math.min(8, Math.max(1, Math.ceil(Math.sqrt(ar) / 3)));
      for (let u0 = 0; u0 < m; u0++) for (let v0 = 0; u0 + v0 < m; v0++) { const u = (u0 + 1 / 3) / m, v = (v0 + 1 / 3) / m, x = ax + (bx - ax) * u + (cx - ax) * v, z = az + (bz - az) * u + (cz - az) * v;
        if (!DRVG.has(rg4(x, z))) continue; const it = raisedAt(x, z); if (it) { hit = it; n++; } } }
    if (!hit || n < 2) continue; set.add(g); if (!(hit.l2top >= gt[g])) hit.l2top = gt[g]; /* the LoD2 height counts (the map often has too few storeys) */ tris.set(g, t.concat([hit.cx - 1, hit.cz - 1, hit.cx + 1, hit.cz - 1, hit.cx, hit.cz + 1, 0]));
    if (!prev || !prev.has(g)) post({ type: 'info', msg: 'LoD2 über Fahrbahn durch Kartenhaus mit Durchfahrt ersetzt: Dach ' + gt[g].toFixed(0) + ' m, Durchfahrt ' + hit.minH.toFixed(1) + ' m' + ' bei ' + hit.cx.toFixed(0) + ',' + hit.cz.toFixed(0) }); } }
  set.bids = bids; set.all = all; return { set, tris };
}
/* map buildings raised over a passage (not in the footprint grid) */
function raisedAt(x, z) { for (const m of mvt.values()) if (m.items) for (const it of m.items) if (it.p && it.minH >= 2 && it.cx !== undefined && x >= it.minx && x <= it.maxx && z >= it.minz && z <= it.maxz && inPoly(x, z, it.p)) return it; return null; }
function wallAt(x, z) { // an OSM castle/town wall here (inside or on its outline - LoD2 walls stand exactly on the outline)
  const a = fpgrid.get(gkey(Math.floor(x / CELL), Math.floor(z / CELL))); if (!a) return false;
  for (const it of a) if (it.util && it.btype === 3 && x > it.minx - 2 && x < it.maxx + 2 && z > it.minz - 2 && z < it.maxz + 2 && (inPoly(x, z, it.p) || nearRing(x, z, it.p, 1.5))) return true;
  return false;
}
function blockIdx(rec) {
  const d = rec.data, I = rec.idx0, bids = rec.block.bids; if (!rec.block.size && !(bids && bids.size)) return I.slice();
  const keep = []; for (let i = 0; i < I.length; i += 3) { const b = d.bid[I[i]]; if (!rec.block.has(d.grp[b]) && !(bids && bids.has(b))) keep.push(I[i], I[i + 1], I[i + 2]); }
  return Uint32Array.from(keep);
}
// OSM fallback buildings inside replaced blocks (their buckets were held back because LoD2 covers the tile)
function rescueFor(rec) {
  const key = 'l:' + rec.tile.id + ':r';
  /* Runde 250 (Frankfurt Flughafen, Kassel-Wolfsanger: new fire stations, only their floor slab was drawn): a map building held back for this
     LoD2 tile, with no LoD2 roof over its middle or its inner points, is newer than the LoD2 survey - it is drawn from the map */
  const gk2 = (x, z) => Math.floor(x / 16) * 100003 + Math.floor(z / 16);
  if (!rec.coverG && rec.data && rec.data.idx) { const AG0 = new Map(), d = rec.data, P = d.pos, I = d.idx; /* every roof face (pitched and flat) of the tile, once */
    for (let i = 0; i < I.length; i += 3) { const a = I[i], b2 = I[i + 1], c = I[i + 2]; if (d.kind[a] === 0 && !(rec.under && rec.under[d.grp[d.bid[a]]])) continue; /* Runde 318: an underground structure (hidden) covers too - the map building over it is that same structure, not a newer house */ const t = [P[a * 3], P[a * 3 + 2], P[b2 * 3], P[b2 * 3 + 2], P[c * 3], P[c * 3 + 2]];
      const x0 = Math.min(t[0], t[2], t[4]), x1 = Math.max(t[0], t[2], t[4]), z0 = Math.min(t[1], t[3], t[5]), z1 = Math.max(t[1], t[3], t[5]);
      for (let a2 = Math.floor(x0 / 16); a2 <= Math.floor(x1 / 16); a2++) for (let b = Math.floor(z0 / 16); b <= Math.floor(z1 / 16); b++) { const kk = a2 * 100003 + b; let l = AG0.get(kk); if (!l) AG0.set(kk, l = []); l.push(t, Math.max(P[a * 3 + 1], P[b2 * 3 + 1], P[c * 3 + 1])); } }
    rec.coverG = AG0; }
  const AG = rec.coverG || new Map();
  const roofed = (x, z) => { const l = AG.get(gk2(x, z)); if (l) for (let i = 0; i < l.length; i += 2) if (inTri(x, z, l[i], l[i + 1])) return true; return false; };
  /* Runde 412 (Nutzer, Bielefeld Schildescher Straße: der 120 m hohe Ziegelschornstein des Heizkraftwerks fehlte): the LoD2 survey has no
     chimneys or masts; the chimney stands half inside a LoD2 hall, so it counted as covered. A narrow map building (at most 25 m across, 30 m
     or taller) that rises 15 m or more above every LoD2 roof under it and 8 m around it is drawn from the map too */
  const roofTop = (x, z) => { const l = AG.get(gk2(x, z)); let m = -1; if (l) for (let i = 0; i < l.length; i += 2) if (inTri(x, z, l[i], l[i + 1]) && l[i + 1] > m) m = l[i + 1]; return m; };
  const tall = it => { if (!it.p || !(it.h >= 30)) return false; let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; const n = it.p.length / 2;
    for (let i = 0; i < n; i++) { const x = it.p[i * 2], z = it.p[i * 2 + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z; }
    if (x1 - x0 > 25 || z1 - z0 > 25) return false; let m = -1; /* the LoD2 tower may stand a few metres beside the map outline (Bielefeld Neustädter Marienkirche): look 8 m around it */
    for (let x = x0 - 8; x <= x1 + 8; x += 2) for (let z = z0 - 8; z <= z1 + 8; z += 2) m = Math.max(m, roofTop(x, z));
    return m < 0 || m - hAt(it.cx, it.cz) < it.h - 15; }; /* LoD2 roofs are world heights, the map height is above the ground */
  const gap = it => { if (!AG.size || !it.p) return false; const n = it.p.length / 2; if (roofed(it.cx, it.cz)) return false;
    for (let i = 0; i < n; i += Math.max(1, Math.floor(n / 6))) { const x = (it.p[i * 2] + it.cx) / 2, z = (it.p[i * 2 + 1] + it.cz) / 2; if (roofed(x, z)) return false; } return true; };
  if ((!rec.block || !rec.block.size) && !AG.size) { if (rec.rescued) { post({ type: 'drop', prefix: key }); rec.rescued = false; } return; }
  const R = new Geo(true), RP = []; /* Runde 479: centres of the map houses drawn here - the app keeps their outlines as walls */
  for (const m of mvt.values()) if (m.items) for (const it of m.items) {
    if (!it.G || it.G.sent || it.cx === undefined) continue;
    let inside = false; if (rec.blockTris) for (const t of rec.blockTris.values()) { for (let k = 0; k < t.length && !inside; k += 7) inside = inTri(it.cx, it.cz, t, k); if (inside) break; }
    const own = m.buckets && (m.buckets.get(rec.tile.id) === it.G || m.buckets.get(String(rec.tile.id)) === it.G);
    if (!inside && !(own && (gap(it) || tall(it)))) continue;
    if (it.sq && !inside) continue; /* Runde 484: the map house is mapped in parts too (drawn from them, the finer model) - not twice */
    if (rec.parts && rec.parts.length && it.p) { const inP = (x, z) => { for (const q of rec.parts) if (!q.hid && !q.l2hid && x >= q.minx && x <= q.maxx && z >= q.minz && z <= q.maxz && inPoly(x, z, q.ring)) return true; return false; };
      let n = 1, inn = inP(it.cx, it.cz) ? 1 : 0; for (let i = 0; i < it.p.length; i += 2) { n++; if (inP(it.p[i] * .9 + it.cx * .1, it.p[i + 1] * .9 + it.cz * .1)) inn++; } if (inn >= .9 * n) continue; } /* Runde 484: the map house lies inside a LoD2 house of a neighbouring tile that is drawn and at least as tall - not twice */
    if (it.p && L2HS.size) { const G = it.G; let hi = -Infinity; for (let i = it.r0 + 1; i < it.r1; i += 3) if (G.p[i] > hi) hi = G.p[i];
      const under = (x, z) => { for (const q of (L2HS.get(Math.floor(x / 8) * 100003 + Math.floor(z / 8)) || [])) if (q.t !== rec.tile.id && q.top >= hi - .3 && x >= q.a && x <= q.b && z >= q.c && z <= q.d && inPoly(x, z, q.p)) return true; return false; };
      let n = 1, inn = under(it.cx, it.cz) ? 1 : 0; for (let i = 0; i < it.p.length; i += 2) { n++; if (under(it.p[i] * .9 + it.cx * .1, it.p[i + 1] * .9 + it.cz * .1)) inn++; } if (inn >= .9 * n) continue; } /* Runde 318 (Nutzer, Hamburg Jungfernstieg: a 4400 m2 white slab - the station under the square, in the map only as a 5 m 'building part' without its 'underground' tag): a low, large map building in the middle of a square with no LoD2 roof over it is something under the square, not a newer house */
    const G = it.G, v0 = it.r0 / 3, v1 = it.r1 / 3; RP.push(it.cx, it.cz);
    /* Runde 483c (Koeln WDR-Archivhaus: LoD2 94 m, the map 15 storeys = 56 m): a map house standing in for a LoD2 house over a street is
       stretched above its passage up to the LoD2 roof */
    let yb = 0, k = 1; if (it.l2top && TERRAIN_ON) { let lo = Infinity, hi = -Infinity; for (let i = it.r0 + 1; i < it.r1; i += 3) { if (G.p[i] < lo) lo = G.p[i]; if (G.p[i] > hi) hi = G.p[i]; }
      yb = Math.max(lo, hi - it.h + (it.minH || 0)); const want = hi - it.h + it.l2top; if (want > hi + 2 && hi > yb + 1) k = (want - yb) / (hi - yb); }
    for (let i = it.r0; i < it.r1; i++) { R.p.push(k !== 1 && (i - it.r0) % 3 === 1 && G.p[i] > yb ? yb + (G.p[i] - yb) * k : G.p[i]); R.n.push(G.n[i]); R.c.push(G.c[i]); R.w.push(G.w[i]); }
    for (let v = v0; v < v1; v++) { R.f.push(G.f[v * 2], G.f[v * 2 + 1]); R.b.push(G.b[v]); }
  }
  if (!R.p.length) return;
  const g = R.out(); rec.rescued = true;
  post({ type: 'bld', key, pos: g.pos, nor: g.nor, col: g.col, fac: g.fac, wal: g.wal, base: g.base, resc: RP }, [g.pos.buffer, g.nor.buffer, g.col.buffer, g.fac.buffer, g.wal.buffer, g.base.buffer]);
}
/* Runde 479 (Nutzer: "unsichtbare Gebäude"; Bielefeld Niederwall: the figure stood 30 m up on an invisible 96 x 94 m LoD2 house over the
   square - the LoD2 house was hidden later because the map shows something newer, its collision outline stayed): the outlines of the LoD2
   houses drawn, from the index actually shown */
function l2CollideOf(d, py, idx2) { /* py: drawn height of every vertex */
  const collide = [], CG = collide.g = []; /* Runde 501: building group of every item - a fire takes the whole building */ {
    const used = new Uint8Array(d.ng); for (let i = 0; i < idx2.length; i += 3) used[d.grp[d.bid[idx2[i]]]] = 1;
    /* Runde 479 (Hamburg Domstrasse: standing 55 m up over a 11 m roof): the block rules also hide single buildings of a group (bids) - the
       outline and the height come only from the buildings that are drawn */
    let nbid = 0; for (let k = 0; k < d.bid.length; k++) if (d.bid[k] >= nbid) nbid = d.bid[k] + 1; const usedB = new Uint8Array(nbid); for (let i = 0; i < idx2.length; i++) usedB[d.bid[idx2[i]]] = 1;
    const pts = new Map(), top = new Float32Array(d.ng).fill(-1e9);
    for (let k = 0; k < d.pos.length / 3; k++) { const g = d.grp[d.bid[k]]; if (!used[g] || !usedB[d.bid[k]]) continue; if (py[k] > top[g]) top[g] = py[k];
      if (d.pos[k * 3 + 1] < 1.0) { let l = pts.get(g); if (!l) pts.set(g, l = []); l.push([d.pos[k * 3], d.pos[k * 3 + 2]]); } }
    /* Runde 258 (phone, Nuernberg Feuerwache 5: an invisible barrier a metre in front of the wall - the map outline collided, the drawn LoD2
       house is smaller): every drawn LoD2 house gets its real ground plan - the bottom edges of its walls chained into rings (courtyards
       stay open); the app then lets the map outline under it go. The convex hull below stays for houses whose rings do not close. */
    const ringed = new Set(); { const gmin = new Float32Array(d.ng).fill(1e9); for (let k = 0; k < d.pos.length / 3; k++) { const g = d.grp[d.bid[k]]; if (d.pos[k * 3 + 1] < gmin[g]) gmin[g] = d.pos[k * 3 + 1]; }
      const E = new Map(), I3 = d.idx, P3 = d.pos, key = (x, z) => Math.round(x * 10) + ',' + Math.round(z * 10);
      for (let i = 0; i < I3.length; i += 3) { const a = I3[i]; if (d.kind[a] !== 0 || !usedB[d.bid[a]]) continue; const g = d.grp[d.bid[a]]; if (!used[g]) continue; const ft = d.gFoot && isFinite(d.gFoot[g]) ? Math.max(gmin[g], d.gFoot[g]) : gmin[g], lim = ft + 1.5, vs = [I3[i], I3[i + 1], I3[i + 2]].filter(v => P3[v * 3 + 1] < lim && P3[v * 3 + 1] > ft - .5); /* Runde 417: the foot ring, not stray points under it */ if (vs.length !== 2) continue;
        const pa = [P3[vs[0] * 3], P3[vs[0] * 3 + 2]], pb = [P3[vs[1] * 3], P3[vs[1] * 3 + 2]]; if (Math.hypot(pa[0] - pb[0], pa[1] - pb[1]) < .05) continue; let m = E.get(g); if (!m) E.set(g, m = new Map());
        const ka = key(pa[0], pa[1]), kb = key(pb[0], pb[1]); if (!m.has(ka)) m.set(ka, { p: pa, n: new Set() }); if (!m.has(kb)) m.set(kb, { p: pb, n: new Set() }); m.get(ka).n.add(kb); m.get(kb).n.add(ka); }
      const ringsOf = m => { const out = [], done = new Set(); /* closed chains of wall foot edges, larger than 4 m2 */
        for (const [k0, v0] of m) { if (done.has(k0) || v0.n.size !== 2) continue; const ring = []; let prev = null, cur = k0, guard = 0, ok = false;
          while (guard++ < 2000) { done.add(cur); const v = m.get(cur); ring.push(v.p); let nxt = null; for (const q of v.n) if (q !== prev && (!done.has(q) || (q === k0 && ring.length > 2))) { nxt = q; break; } if (!nxt || nxt === k0) { ok = nxt === k0; break; } prev = cur; cur = nxt; }
          if (ring.length < 3 || !ok) continue; let A = 0; for (let i = 0; i < ring.length; i++) { const a2 = ring[i], b2 = ring[(i + 1) % ring.length]; A += a2[0] * b2[1] - b2[0] * a2[1]; } if (Math.abs(A) / 2 >= 4) out.push(ring); }
        return out; };
      /* Runde 479 (Hamburg Domstrasse and Jungfernstieg: standing 46 m up over an 11 m wing and over a roofless inner court): the ring
         carried the group's highest point over all its wings and voids. A stepped roof (roof faces more than 3 m apart) collides with its
         drawn roof faces only, each triangle at its own height - one stands on the wing, the tower stays a wall, the court stays open */
      const RT = new Map(); for (let i = 0; i < I3.length; i += 3) { const a = I3[i]; if (d.kind[a] === 0 || !usedB[d.bid[a]]) continue; /* roofs: 1 pitched, 2 flat */ const g = d.grp[d.bid[a]]; if (!used[g]) continue;
        const h = Math.max(py[a], py[I3[i + 1]], py[I3[i + 2]]); let l = RT.get(g); if (!l) RT.set(g, l = []); l.push(i, h); }
      for (const [g, m] of E) { const base = d.gBase ? d.gBase[g] : 0; if (!isFinite(base) || top[g] - base < 1.2) continue;
        const rt = RT.get(g); let lo = Infinity; if (rt) for (let j = 1; j < rt.length; j += 2) if (rt[j] > base + 1.2 && rt[j] < lo) lo = rt[j];
        if (isFinite(lo) && top[g] - lo > 3) { for (let j = 0; j < rt.length; j += 2) { const i = rt[j], h = rt[j + 1]; if (h <= base + 1.2) continue; collide.push(-3, h, base); CG.push(g); for (const v of [I3[i], I3[i + 1], I3[i + 2]]) collide.push(P3[v * 3], P3[v * 3 + 2]); } ringed.add(g); continue; }
        for (const ring of ringsOf(m)) { collide.push(ring.length, top[g], base); CG.push(g); for (const q of ring) collide.push(q[0], q[1]); ringed.add(g); } } }
    for (const [g, l] of pts) { if (l.length < 3 || ringed.has(g)) continue; l.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]), lo = [], hi = [];
      for (const p of l) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
      for (let i = l.length - 1; i >= 0; i--) { const p = l[i]; while (hi.length >= 2 && cr(hi[hi.length - 2], hi[hi.length - 1], p) <= 0) hi.pop(); hi.push(p); }
      const h = lo.slice(0, -1).concat(hi.slice(0, -1)); if (h.length < 3) continue;
      let A = 0, cx = 0, cz = 0; for (let i = 0; i < h.length; i++) { const a = h[i], b = h[(i + 1) % h.length]; A += a[0] * b[1] - b[0] * a[1]; cx += a[0]; cz += a[1]; } A = Math.abs(A) / 2; cx /= h.length; cz /= h.length;
      if (A < 4 || A > 300 || fpAt(cx, cz)) continue;                                   // OSM outline there: that one counts
      const base = d.gBase ? d.gBase[g] : 0; if (!isFinite(base) || top[g] - base < 1.2) continue;
      collide.push(h.length, top[g], base); CG.push(g); for (const p of h) collide.push(p[0], p[1]); } }
  return collide;
}
// MVT footprints arrive after the LoD2 tile: check again and update the index of the shown mesh
function recheckBlock(rec) {
  const b = blockGroups(rec.data, rec.block), same = b.set.size === rec.block.size && [...b.set].every(g => rec.block.has(g)) && b.set.bids.size === (rec.block.bids ? rec.block.bids.size : 0);
  if (!same) {
    rec.block = b.set; rec.blockTris = b.tris; const idx = blockIdx(rec), rp = lod2Props(rec.data, rec.tile.id, idx), spr = rp.spr;
    const c0 = rec.py ? l2CollideOf(rec.data, rec.py, idx) : null, collide = c0 ? Float32Array.from(c0) : null, collideG = c0 ? Uint32Array.from(c0.g, g => (rec.tid || 0) * 8192 + (g % 8192)) : null;
    post({ type: 'lod2idx', key: 'l:' + rec.tile.id, idx, spr, collide, collideG }, collide ? [idx.buffer, spr.buffer, collide.buffer] : [idx.buffer, spr.buffer]); postRoofThings('l:' + rec.tile.id, rp.geo);
  }
  if (rec.block) rec.block.all = b.set.all; /* Runde 250: the roof list for the gap rescue, also when the chosen groups stayed the same */
  rescueFor(rec); refreshFacs(); /* Runde 254: snap the facade parts onto the walls of this LoD2 tile */
}
/* ------------------------------------------------------------ roofs measured from aerial photos (features only, never shown) */
function roofTypeOf(r, g, b, flat) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), s = mx ? (mx - mn) / mx : 0;
  if (b > r + 0.08 && b > g + 0.03 && mx < 0.42 && s > 0.22) return 3;  // solar panels (dark, clearly blue; dark slate is not)
  if (flat && g > r + 0.03 && g > b + 0.03) return 4;                    // green roof
  if (s < 0.12) return flat ? 2 : (mx < 0.38 ? 1 : 0);                  // gravel / slate / grey tiles
  return flat ? 2 : 0;                                                   // tiles
}
// typical roof materials in Germany; a measured colour is matched by hue and lightness, so a hazy aerial photo still gives a clean colour
const ROOF_TONES = { tile: ['#a8503a', '#9c4636', '#8c3b2e', '#b6603f', '#7a3a2e', '#6e3b30', '#5b3a32', '#8a5a44'].map(hex),
  dark: ['#3e4046', '#4a4c52', '#34363b', '#55575c'].map(hex), grey: ['#6e6e6c', '#7c7a76', '#62646a', '#8a8884'].map(hex), flat: ['#8a877e', '#7a7872', '#9a988f', '#6a6862'].map(hex),
  solar: ['#2c3a5a', '#33405e'].map(hex), green: ['#7a8550', '#6a7a46'].map(hex), copper: ['#5f8a76'].map(hex) };
function rgb2hsl(r, g, b) { const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn; let h = 0, s = 0;
  if (d > 1e-6) { s = d / (1 - Math.abs(2 * l - 1)); h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h /= 6; if (h < 0) h += 1; } return [h, s, l]; }
// regions where slate roofs dominate (Eifel, Hunsrück/Mosel, Sauerland/Siegerland, Westerwald, Harz, Thüringer Wald, Erzgebirge)
const SLATE = [[50.0, 50.75, 6.0, 7.4], [49.6, 50.2, 6.6, 7.8], [50.8, 51.45, 7.6, 8.7], [50.45, 50.8, 7.6, 8.1], [51.6, 51.95, 10.3, 11.2], [50.4, 50.8, 10.5, 11.6], [50.4, 50.75, 12.5, 13.6]];
function slateRegion(x, z) { const ll = toLatLon(x, z); return SLATE.some(b => ll[0] >= b[0] && ll[0] <= b[1] && ll[1] >= b[2] && ll[1] <= b[3]); }
// flat roofs without aerial data (Google 3D checks, Dresden): most flat roofs built after 2000 are green (sedum, brownish green),
// some carry solar panels; older flat roofs are mostly gravel/bitumen. Returns [colour, roof type] or null for plain gravel.
function flatGuess(era, util, s) {
  if (util) return null;
  const r = hashStr('fl' + s), pg = era === 5 ? 0.55 : era === 4 ? 0.18 : era === 6 ? 0.05 : 0.08, ps = era === 5 ? 0.15 : era === 6 ? 0.2 : 0.06;
  if (r < pg) return [ROOF_TONES.green[Math.floor(s * 2) % 2], 4];
  if (r < pg + ps) return [ROOF_TONES.solar[Math.floor(s * 2) % 2], 3];
  return null;
}
/* Runde 137 (Google 3D, 40 squares: Frankfurt, Wiesbaden, Bonn, Düsseldorf, Karlsruhe, Potsdam): tall city buildings (eaves from about
   14 m, four storeys and more) mostly carry slate, zinc or dark concrete tiles; red tiles are the rule on low houses. Only without
   aerial data. */
function roofGuess(x, z, s, h, bt) {
  /* Runde 238: churches, castles and civic buildings - grey was the wrong fallback (26 of 80 churches had grey roofs that are red tile).
     Slate region -> slate; brick country, Franconia/Swabia, Bavaria -> red tile; elsewhere mostly tile, some slate. The height rule (tall
     city blocks carry slate) does not apply to them - a church is tall, not a city block. */
  if (bt === 1 || bt === 3 || bt === 6) { const r = hashStr('rk' + s), sl = slateRegion(x, z), ll = toLatLon(x, z), brickC = brickProb(1, ll[0], ll[1]) >= 0.4;
    const tile = ROOFS[[0, 1, 2, 6][Math.floor(hashStr('rt' + s) * 4)]], dark = ROOFS[4 + Math.floor(hashStr('rd' + s) * 2)]; // neutral slate grey (the dark tones read blue on big roofs - Celle)
    if (sl) return r < 0.85 ? dark : tile; return r < 0.85 ? tile : dark; } /* Runde 241 (2nd sample: grey roofs outside slate land) */
  return (slateRegion(x, z) && hashStr('sl' + s) < 0.8) || (h >= 14 && hashStr('hr' + s) < 0.65) ? ROOF_TONES.dark[Math.floor(s * ROOF_TONES.dark.length)] : ROOFS[Math.floor(hashStr('r' + s) * ROOFS.length)]; }
/* Runde 498 (Earth-Gegenprobe Schloss Nymphenburg: knallrote Dächer): OSM roof:colour is often a colour name (red, green) - pure screen colours.
   Strong colours are mapped onto real roof tones (tile, copper); plain or measured colours stay */
function tameRoof(c) { const [h, s, l] = rgb2hsl(c[0], c[1], c[2]); if (s < 0.55) return c; const set = h < 0.12 || h > 0.9 ? ROOF_TONES.tile : h > 0.2 && h < 0.6 ? ROOF_TONES.copper : null; if (!set) return c;
  let best = set[0], bd = Infinity; for (const t of set) { const d = Math.abs(rgb2hsl(t[0], t[1], t[2])[2] - Math.min(l, 0.55)); if (d < bd) { bd = d; best = t; } } return best; }
function snapRoof(r, g, b, type, flat) {
  let set = type === 3 ? ROOF_TONES.solar : type === 4 ? ROOF_TONES.green : type === 1 ? ROOF_TONES.dark : flat || type === 2 ? ROOF_TONES.flat : null;
  const [h, s, l] = rgb2hsl(r, g, b);
  if (!set) { // pitched roof with some colour: reddish/brownish -> tiles, greenish-blue -> copper, otherwise dark/grey
    if ((h < 0.12 || h > 0.9) && s > 0.06) set = ROOF_TONES.tile; else if (h > 0.35 && h < 0.55 && s > 0.12) set = ROOF_TONES.copper; else set = l < 0.4 ? ROOF_TONES.dark : ROOF_TONES.grey; // Google 3D Bavaria: light grey concrete tiles are common, not red
  }
  let best = set[0], bd = Infinity;
  for (const c of set) { const [h2, , l2] = rgb2hsl(c[0], c[1], c[2]); const dh = Math.min(Math.abs(h - h2), 1 - Math.abs(h - h2)); const d = dh * 2 + Math.abs(l - l2) * 1.4; if (d < bd) { bd = d; best = c; } }
  return best;
}
async function measureRoofs(rec) {
  const t = rec.tile, lat = Math.atan(Math.sinh(t.cy / R)) * 180 / Math.PI, lon = t.cx / R * 180 / Math.PI;
  const srcs = quellenAlle('luftbild', lat, lon); // any open WMS with EPSG:3857 and CORS, registered in daten/quellen.json
  if (!srcs.length || typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') return false;
  const d = rec.data, roofM = new Float32Array(d.nb * 3).fill(-1), roofT = new Uint8Array(d.nb).fill(255);
  let any = false;
  for (const src of srcs) { // near state borders an image can be empty (white/black): those houses try the next source
    try { if (await measureWith(src, rec, roofM, roofT)) any = true; } catch (e) { post({ type: 'warn', msg: 'Luftbild ' + (src.ebene || '') + ': ' + e.message }); }
    let open = 0; for (let b = 0; b < d.nb; b++) if (roofM[b * 3] < 0) open++;
    if (open < d.nb * 0.05) break;
  }
  let done = 0; for (let b = 0; b < d.nb; b++) if (roofM[b * 3] >= 0) done++;
  post({ type: 'info', msg: 'Luftbild ' + rec.tile.id + ': ' + done + '/' + d.nb + ' Dächer gemessen' });
  if (!any) return false;
  d.roofM = roofM; d.roofT = roofT;
  return true;
}
async function measureWith(src, rec, roofM, roofT) {
  const t = rec.tile, S = 512, x0 = t.cx - 500, y1 = t.cy + 500;
  const url = src.url + '?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=' + src.ebene + '&STYLES=&CRS=EPSG:3857&BBOX=' + (t.cx - 500) + ',' + (t.cy - 500) + ',' + (t.cx + 500) + ',' + (t.cy + 500) + '&WIDTH=' + S + '&HEIGHT=' + S + '&FORMAT=image/jpeg';
  let buf = await cget(url);
  if (!buf) { buf = await (await fetchOk(url)).arrayBuffer(); cput(url, buf); }
  const bmp = await createImageBitmap(new Blob([buf], { type: 'image/jpeg' }));
  const cv = new OffscreenCanvas(S, S), g = cv.getContext('2d'); g.drawImage(bmp, 0, 0); const px = g.getImageData(0, 0, S, S).data;
  const d = rec.data, P = d.pos, I = d.idx, samples = Array.from({ length: d.nb }, () => []), flatN = new Uint32Array(d.nb), roofN = new Uint32Array(d.nb);
  const sample = (x, z, b) => {
    if (roofM[b * 3] >= 0) return; // already measured from an earlier source
    const X = x / O.c + O.X0, Y = -z / O.c + O.Y0, u = Math.floor((X - x0) / 1000 * S), v = Math.floor((y1 - Y) / 1000 * S);
    if (u < 0 || v < 0 || u >= S || v >= S) return; const o = (v * S + u) * 4;
    const mn = Math.min(px[o], px[o + 1], px[o + 2]), mx = Math.max(px[o], px[o + 1], px[o + 2]);
    if (mn >= 250 || mx <= 4) return; // no data here (outside the state's coverage)
    samples[b].push(px[o] / 255, px[o + 1] / 255, px[o + 2] / 255);
  };
  for (let i = 0; i < I.length; i += 3) {
    const a = I[i], b = I[i + 1], c = I[i + 2], kd = d.kind[a]; if (kd === 0) continue;
    const bid = d.bid[a]; if (samples[bid].length > 180) continue;
    if (kd === 2) flatN[bid]++; else roofN[bid]++;
    const cx = (P[a * 3] + P[b * 3] + P[c * 3]) / 3, cz = (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3;
    sample(cx, cz, bid);
    for (const v of [a, b, c]) sample((cx + P[v * 3]) / 2, (cz + P[v * 3 + 2]) / 2, bid);
  }
  let got = 0;
  for (let b = 0; b < d.nb; b++) {
    const s = samples[b], n = s.length / 3; if (n < 4) continue; got++;
    const order = Array.from({ length: n }, (_, i) => i).sort((p, q) => (s[p * 3] + s[p * 3 + 1] + s[p * 3 + 2]) - (s[q * 3] + s[q * 3 + 1] + s[q * 3 + 2]));
    let r = 0, gg = 0, bb = 0, k = 0;
    for (let i = Math.floor(n * 0.3); i < Math.ceil(n * 0.85); i++) { const j = order[i]; r += s[j * 3]; gg += s[j * 3 + 1]; bb += s[j * 3 + 2]; k++; } // drop shadows and glare
    r /= k; gg /= k; bb /= k;
    const flat = flatN[b] > roofN[b]; // (Runde 498 tried: clearly red flat = tiles - Mannheim got red planes, Earth shows slate: taken back)
    roofT[b] = roofTypeOf(r, gg, bb, flat);
    if (!flat && roofT[b] === 0 && slateRegion(d.cent[b * 2], d.cent[b * 2 + 1])) { // slate country: only clearly red roofs are tiles
      const hsl = rgb2hsl(r, gg, bb); if (!((hsl[0] < 0.07 || hsl[0] > 0.95) && hsl[1] > 0.28)) roofT[b] = 1;
    }
    const snapped = snapRoof(r, gg, bb, roofT[b], flat); // aerial photos are hazy: map the measurement onto real roof tones
    roofM[b * 3] = snapped[0]; roofM[b * 3 + 1] = snapped[1]; roofM[b * 3 + 2] = snapped[2];
  }
  return got > 0;
}

/* ------------------------------------------------------------ Overpass colours (lazy) */
let opIdx = 0, opOffUntil = 0;
async function overpassColours(t) {
  const key = 'op2:' + t.id; let data = await cget(key, 7 * 864e5);
  if (!data && Date.now() < opOffUntil) return 0; // public Overpass servers are often blocked or overloaded: don't keep trying
  if (!data) {
    const toLL = (X, Y) => [Math.atan(Math.sinh(Y / R)) * 180 / Math.PI, X / R * 180 / Math.PI];
    const sw = toLL(t.cx - 560, t.cy - 560), ne = toLL(t.cx + 560, t.cy + 560), bb = sw[0].toFixed(5) + ',' + sw[1].toFixed(5) + ',' + ne[0].toFixed(5) + ',' + ne[1].toFixed(5);
    const q = '[out:json][timeout:25][bbox:' + bb + '];(way["building"]["roof:colour"];way["building"]["building:colour"];way["building"]["building:material"];way["building"]["roof:material"];relation["building"]["roof:colour"];relation["building"]["building:colour"];node["natural"="tree"];);out geom;';
    let err;
    for (let i = 0; i < OVERPASS.length; i++) {
      const ep = OVERPASS[(opIdx + i) % OVERPASS.length];
      try {
        const ac = new AbortController(), to = setTimeout(() => ac.abort(), 15000);
        const r = await fetchOk(ep, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: ac.signal }).finally(() => clearTimeout(to));
        const j = await r.json(); opIdx = (opIdx + i) % OVERPASS.length;
        data = [];
        for (const el of j.elements || []) {
          if (el.type === 'node') { data.push({ tree: [+el.lat.toFixed(7), +el.lon.toFixed(7)], h: parseFloat((el.tags || {}).height) || 0 }); continue; }
          const tg = el.tags || {}, geoms = el.type === 'way' ? [el.geometry] : (el.members || []).filter(m => m.role === 'outer').map(m => m.geometry);
          const wall = tg['building:colour'] || null, roof = tg['roof:colour'] || null, mat = tg['building:material'] || null, rmat = tg['roof:material'] || null;
          for (const g of geoms) { if (!g || g.length < 4) continue; const ll = []; for (const p of g) ll.push(+p.lat.toFixed(7), +p.lon.toFixed(7)); data.push({ ll, wall, roof, mat, rmat }); }
        }
        cput(key, data); break;
      } catch (e) { err = e; }
    }
    if (!data) { opOffUntil = Date.now() + 10 * 60000; throw err || new Error('overpass'); }
  }
  const RMAT = { roof_tiles: null, tile: null, slate: '#3e4046', metal: '#8a8e92', concrete: '#9a988f', copper: '#5f8a76', glass: '#7f9fb4', tar_paper: '#4a4a4a', gravel: '#8a877e', grass: '#6f8a4a', thatch: '#8a7a50', wood: '#7a5a40', eternit: '#6a6a6a' };
  let n = 0;
  const trees = new Geo(), trnd = mulberry(+t.id || 7);
  for (const d of data) {
    if (d.tree) { // single trees mapped in OSM (street trees, trees in courtyards)
      const m = merc(d.tree[0], d.tree[1]), x = lx(m.X), z = lz(m.Y);
      if (!fpAt(x, z)) tree(trees, x, z, d.h ? Math.min(1.8, Math.max(0.7, d.h / 12)) : 0.9 + trnd() * 0.5, trnd);
      continue;
    }
    const p = new Float32Array(d.ll.length);
    for (let i = 0; i < d.ll.length; i += 2) { const m = merc(d.ll[i], d.ll[i + 1]); p[i] = lx(m.X); p[i + 1] = lz(m.Y); }
    const wall = parseCol(d.wall) || (d.mat && MATERIAL[d.mat] ? hex(MATERIAL[d.mat]) : null);
    const roof = (d.roof && parseCol(d.roof) ? tameRoof(parseCol(d.roof)) : null) || (d.rmat && RMAT[d.rmat] ? hex(RMAT[d.rmat]) : null);
    if (!wall && !roof) continue;
    gridAdd(Object.assign({ p, wall, roof, src: 2, tile: 'op' + t.id }, bbox(p))); n++;
  }
  poolFlushMain(); /* Runde 463 */
  const g = trees.out();
  if (g.pos.length) post({ type: 'trees', key: 'l:' + t.id + ':trees', pos: g.pos, nor: g.nor, col: g.col }, [g.pos.buffer, g.nor.buffer, g.col.buffer]);
  return n;
}

/* ------------------------------------------------------------ scheduler */
let tilesUrl = null;
const mvt = new Map();   // key -> {state, rec}
const lod2 = new Map();  // id -> {state, tile, data}
let pos = null, running = 0, busy = false, updAgain = false;
const queue = [];        // {key, kind, prio, run}

/* Runde 547 (Nutzer-Protokoll Handy, Zugfahrt: dieselben Kacheln 3-4 mal neu gebaut; gemessen PC 6 km bei 30 m/s: 10 Kacheln 33 Bauten):
   the 3D houses of a map tile came one LoD2 tile after the other as the player neared them, and each rebuilt the whole map tile. Moving
   fast, the LoD2 tiles under a map tile not yet built are loaded BEFORE it is built (its build waits for them as for the near ones). What
   they would show is held back here until they come into the usual LoD2 distance - the picture stays as before */
const L2HOLD = new Map();
function post(msg, transfer) { if (L2HOLD.size) { const k = msg.key || msg.prefix; const m = typeof k === 'string' && /^l:(\d+)/.exec(k); const q = m && L2HOLD.get(+m[1]); if (q) { if (msg.type === 'drop') L2HOLD.delete(+m[1]); else q.push([msg, transfer]); return; } }
  self.postMessage(msg, transfer || []); }
function l2Release(id) { const q = L2HOLD.get(id); if (!q) return; L2HOLD.delete(id); for (const [m, t] of q) self.postMessage(m, t || []); }
function status() { let a = 0, b = 0; for (const v of mvt.values()) if (v.state === 'loading') a++; for (const v of lod2.values()) if (v.state === 'loading' || v.state === 'colour') b++; post({ type: 'status', loading: a + b + queue.length }); }

/* Runde 470 (Nutzer, Lade-Protokoll Köln am Handy: die Kachel unter der Figur kam als fünfte, nach 48 s; alle nacheinander in Namensreihenfolge):
   every job started the moment it was queued, before the next one was in the list - the first tiles of a pass (west, then north) took the
   slots, whatever their distance. Now the jobs of one pass are queued first and started together, nearest first */
let PUMPQ = false, RUNL2 = 0;
function enqueue(job) { queue.push(job); if (!PUMPQ) { PUMPQ = true; queueMicrotask(() => { PUMPQ = false; pump(); }); } }
/* Runde 422 (Nutzer, Bielefeld Schildesche, Handy: hinter der Figur Himmel statt Boden, "Lade Daten (57)"): the load order used the distance
   to a tile's CENTRE - a map tile is 1.5 km wide, so the ground tile the player stands in (its centre 500-1000 m away) waited behind houses
   tiles and other ground tiles. Now the distance to the tile's edge counts (0 inside), the same in the first rank and in every new rank */
/* Runde 551 (Nutzer, RB Bielefeld - Herford auf dem Handy: "immer wieder Abschnitte, wo nichts geladen ist oder nur ein paar Häuser"):
   a map tile takes 18-62 s on the phone, the train crosses one in ~40 s, and loading looked only ~8 s ahead. Riding a timetable vehicle,
   the app sends where it will be in 15-90 s along its line (pos.AH, at most 4 km off). Tiles there are loaded ahead - ranked by the
   straight distance from the player to that point (the nearest stretch first), and kept, not dropped, while the line passes them */
function aheadPts(a, px, pz) { if (!a || !a.length || !O) return null; const out = []; for (let i = 0; i + 1 < a.length; i += 2) { const x = a[i], z = a[i + 1]; if (Math.hypot(x - px, z - pz) > 4000) break; out.push(x / O.c + O.X0, -z / O.c + O.Y0); } return out.length ? out : null; }
function aheadD(x, y, h) { const A = pos && pos.AH; if (!A) return Infinity; let m = Infinity; for (let i = 0; i < A.length; i += 2) { const d = Math.hypot(Math.max(0, Math.abs(x - A[i]) - (h || 0)), Math.max(0, Math.abs(y - A[i + 1]) - (h || 0))); if (d < m) m = d; } return m; }
function jobDist(j, X, Y, AX, AY) { const h = j.hs || 0, bx = (x, y) => Math.hypot(Math.max(0, Math.abs(j.at[0] - x) - h), Math.max(0, Math.abs(j.at[1] - y) - h));
  let d = Math.min(bx(X, Y), bx(AX, AY) * 1.15); const A = pos && pos.AH; if (A) for (let i = 0; i < A.length; i += 2) if (bx(A[i], A[i + 1]) === 0) d = Math.min(d, Math.hypot(A[i] - X, A[i + 1] - Y) * 1.1); return d; }
function keepDist(j, X, Y, AX, AY) { return Math.min(jobDist(j, X, Y, AX, AY), aheadD(j.at[0], j.at[1], j.hs || 0)); }
function pump() {
  /* Runde 61 (phone: teleporting back and forth, the new place got no streets): priorities are worked out again from where the player
     is NOW, and jobs for places that are far away by now are dropped (they are asked for again when needed) - before, the jobs of the
     old place kept their good rank and ran first, dozens of them after a few jumps */
  if (pos && O && !self.NOREPRIO) { const c = O.c, AX = pos.AX || pos.X, AY = pos.AY || pos.Y;
    for (let i = queue.length - 1; i >= 0; i--) { const j = queue[i]; if (!j.at) continue;
      const d = jobDist(j, pos.X, pos.Y, AX, AY) * c;
      j.prio = d + j.base + (keepDist(j, pos.X, pos.Y, AX, AY) * c > j.dropDist() ? 1e5 : 0); } } // far by now: to the back, but still built (ready when the player jumps back)
  /* Runde 517 (Nutzer-Protokoll Handy v1199, Berlin: the LoD2 houses came only after the map tiles, 19-24 s, and every built tile whose
     streets ran into them was built again - 9-25 s each on the phone, the stutter while standing): all slots were held by map tiles waiting
     for a pool worker, while this worker idled. LoD2 tiles have 2 slots of their own now (with pool workers), so the houses are known before
     most map tiles start their streets */
  while (queue.length) { /* Runde 463: more slots with pool workers (a slot waits while its builder or a neighbour is busy) */
    queue.sort((a, b) => a.prio - b.prio);
    let qi = 0, l2s = false; if (running >= 3 + POOLW.length) { if (!POOLW.length || RUNL2 >= 2) break; qi = queue.findIndex(j => j.kind === 'LoD2'); if (qi < 0) break; l2s = true; }
    const job = queue.splice(qi, 1)[0]; if (l2s) RUNL2++; else running++; let freed = false;
    const free = () => { if (freed) return; freed = true; if (l2s) RUNL2--; else running--; status(); pump(); };
    /* Runde 77 (phone: "Lade Daten" for ever, no ground ahead): a job that never ends held one of the 3 slots for good; after 60 s
       its slot is freed and its tile is forgotten, so it is asked for again */
    /* Runde 507 (Nutzer-Protokoll Handy, Berlin: Kacheln "hängt, neu angefordert (Verbinde Wege)" immer wieder, nach 20 min noch im Bau):
       the 60 s counted from the start of the build, so a slow build on the phone (three at once, warm) was killed while it was working,
       its pool worker kept building the dead job and the tile came back in the queue - again and again. And a page asleep in the
       background woke with every timer overdue: all builds at once were called hung. Now each step of the build sets the count back to 0,
       and a timer that fires far too late (the page slept) only starts a new count */
    let dog = 0, armT = 0; const arm = () => { if (freed) return; clearTimeout(dog); armT = performance.now(); dog = setTimeout(() => { if (performance.now() - armT > 75000) { arm(); return; } post({ type: 'warn', msg: job.kind + ': hängt, neu angefordert' + (job.rec ? ' ' + job.rec.tx + '/' + job.rec.ty + ' (' + (BAUL.get(job.rec.tx + '/' + job.rec.ty) || 'kein Schritt') + ')' : '') }); try { if (job.cancel) job.cancel(); } catch (e) { } free(); }, 60000); };
    arm(); if (job.rec) { job.rec.arm = arm; job.rec.step = false; WAITR.add(job.rec); } /* Runde 470: the 60 s count from the start of the build, not from the wait for a builder */
    /* Runde 510 (Nutzer-Protokoll Handy v1173, Berlin: "Karte: hängt, neu angefordert" ohne Kachel, fünfmal in 2 min, und einmal "(kein Schritt)"):
       the rebuilds (alleys, bridges, ramps, tiles built side by side) went into the queue without their tile, so no step of theirs fed the
       watchdog - 60 s after the start they were called hung while they waited for a builder or were building; the dead job ran on beside a
       new one. Every build job now carries its tile. And a job still waiting for its turn (no step of its own yet) is fed by any step of
       any build: it only waits while others make progress */
    /* Runde 485 (phone, standing still: "Lade Daten" and jerks for ever; measured Berlin: the two start tiles were dropped and built anew
       68 s after the start): a later rebuild of the same tile (bridge or ramp from a neighbour) runs loadMVT with the same rec and called
       rec.arm - the watchdog of the FIRST job, long finished. 60 s later it called the finished tile hung, deleted it, and it was built again.
       A finished job's watchdog can no longer be armed */
    job.run().catch(e => post({ type: 'warn', msg: job.kind + ': ' + (e && e.message || e) + ' @ ' + String(e && e.stack || '').split('\n').slice(1, 4).join(' | ') })).finally(() => { clearTimeout(dog); if (job.rec && job.rec.arm === arm) { job.rec.arm = null; WAITR.delete(job.rec); } free(); });
  }
  status();
}

/* Runde 56 (phone: a fast drive stutters): the 128 m blocks are cut here, not on the main thread (8-22 ms per tile on a PC, ~5x on a
   phone, all in one frame); normals and colours go as 8-bit values (half the transfer and graphics memory) */
function chunkify(g, det) { const p = g.pos, ix = g.idx || null, nt = (ix ? ix.length : p.length / 3) / 3, groups = new Map(), CH = 128;
  for (let t = 0; t < nt; t++) { const a = ix ? ix[t * 3] : t * 3, b = ix ? ix[t * 3 + 1] : t * 3 + 1, c = ix ? ix[t * 3 + 2] : t * 3 + 2;
    const k = Math.floor((p[a * 3] + p[b * 3] + p[c * 3]) / 3 / CH) * 100003 + Math.floor((p[a * 3 + 2] + p[b * 3 + 2] + p[c * 3 + 2]) / 3 / CH);
    let l = groups.get(k); if (!l) groups.set(k, l = [[], [], []]); l[det ? det[t] || 0 : 0].push(a, b, c); }
  let tot = 0; for (const l of groups.values()) tot += l[0].length + l[1].length + l[2].length;
  /* Runde 286: base, small pieces, thin pieces - in that order, so a far block draws the first part only (cinfo: start, nBase, nMid, nAll, box) */
  const cidx = new Uint32Array(tot), cinfo = new Float32Array(groups.size * 10); let o = 0, ci = 0;
  for (const [l0, l1, l2] of groups.values()) { const start = o; let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const l of [l0, l1, l2]) for (const v of l) { cidx[o++] = v; const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z; }
    cinfo.set([start, l0.length, l0.length + l1.length, l0.length + l1.length + l2.length, x0, y0, z0, x1, y1, z1], ci * 10); ci++; }
  g.cidx = cidx; g.cinfo = cinfo; }
function quant8(g) { if (g.nor && !(g.nor instanceof Int8Array)) { const n = new Int8Array(g.nor.length); for (let i = 0; i < n.length; i++) n[i] = Math.round(Math.max(-1, Math.min(1, g.nor[i])) * 127); g.nor = n; }
  if (g.col && !(g.col instanceof Uint8Array)) { const c = new Uint8Array(g.col.length); for (let i = 0; i < c.length; i++) c[i] = Math.round(Math.max(0, Math.min(1, g.col[i])) * 255); g.col = c; } }
async function update() {
  if (!O || !pos) return; if (busy) { updAgain = true; return; } busy = true; updAgain = false;
  try { await quellen(); ensureFar(); } catch (e) { }
  try {
    await quellen();
    const { X, Y } = pos, c = O.c, AX = pos.AX || X, AY = pos.AY || Y;
    if (!tilesUrl) {
      let tj = await cget('tilejson', 864e5);
      if (!tj) { tj = await (await fetchOk(TILEJSON)).json(); cput('tilejson', tj); }
      tilesUrl = tj.tiles[0];
    }
    if (!POOLW.length && !HELFER && INITMSG && !self.POOLTRY) { self.POOLTRY = 1; poolStart(poolSize(INITMSG)); post({ type: 'info', msg: 'Hilfsworker: ' + POOLW.length + ' (Kerne ' + (self.navigator && navigator.hardwareConcurrency || '?') + ')' }); } /* Runde 463 */
    farPaint().catch(e => post({ type: 'warn', msg: 'Fernfarben: ' + e.message })); /* Runde 464 */
    const pass = ++UPDN; /* Runde 517 */
    // vector tiles
    const n = 1 << Z, rM = MVT_RADIUS / c;
    const t0x = Math.floor((Math.min(X, AX) - rM + HALF) / WORLD * n), t1x = Math.floor((Math.max(X, AX) + rM + HALF) / WORLD * n);
    const t0y = Math.floor((HALF - (Math.max(Y, AY) + rM)) / WORLD * n), t1y = Math.floor((HALF - (Math.min(Y, AY) - rM)) / WORLD * n);
    const TL = []; for (let tx = t0x; tx <= t1x; tx++) for (let ty = t0y; ty <= t1y; ty++) TL.push(tx, ty);
    const AHT = new Set(); if (pos.AH) { const e = 250 / c; for (let i = 0; i < pos.AH.length; i += 2) for (const ox of [-e, 0, e]) for (const oy of [-e, 0, e]) { /* Runde 551: the tile under each point ahead, and the one beside it when the line runs near its edge */
      const tx = Math.floor((pos.AH[i] + ox + HALF) / WORLD * n), ty = Math.floor((HALF - (pos.AH[i + 1] + oy)) / WORLD * n), k = tx + '/' + ty; if (!AHT.has(k)) { AHT.add(k); TL.push(tx, ty); } } }
    for (let ti = 0; ti < TL.length; ti += 2) { const tx = TL[ti], ty = TL[ti + 1];
      const key = tx + '/' + ty; if (mvt.has(key)) continue; { const fl = mvtFail.get(key); if (fl && Date.now() < fl.until) continue; } // Runde 120: never give up for good - after an outage the map must come back
      const cx = (tx + .5) / n * WORLD - HALF, cy = HALF - (ty + .5) / n * WORLD, dC = Math.hypot(cx - X, cy - Y), dA = Math.hypot(cx - AX, cy - AY);
      if (Math.min(dC, dA) > rM + WORLD / n * .75 && !AHT.has(key)) continue; // only tiles near the player or near where they will be (or on the line ahead)
      const rec = { state: 'loading', tx, ty, pass }; mvt.set(key, rec);
      enqueue({ kind: 'Karte', rec, prio: jobDist({ at: [cx, cy], hs: WORLD / n / 2 }, X, Y, AX, AY) * c - 400, at: [cx, cy], hs: WORLD / n / 2, base: -400, dropDist: () => MVT_DROP * .8, cancel: () => { if (mvt.get(key) === rec) mvt.delete(key); }, run: () => loadMVT(rec, key).catch(e => { mvt.delete(key); const fl = mvtFail.get(key) || { n: 0 }; fl.n++; fl.until = Date.now() + Math.min(60000, 4000 * Math.pow(2, fl.n - 1)); mvtFail.set(key, fl); post({ type: 'quelle', q: 'karte', ok: false }); throw e; }) });
    }
    // LoD2 tiles (Germany only) - Runde 423: after the map tiles are queued (the LoD2 index may still have to come from the net)
    let l2 = [];
    try { l2 = await lod2TilesNear(X, Y, L2_RADIUS / c); } catch (e) { post({ type: 'warn', msg: 'LoD2-Index: ' + e.message }); }
    if (Math.hypot(AX - X, AY - Y) * c > 150) { try { for (const t of await lod2TilesNear(AX, AY, L2_RADIUS / c)) if (!l2.some(q => q.id === t.id)) l2.push(t); } catch (e) { } }
    for (const t of l2) {
      const dR = Math.max(0, Math.min(Math.hypot(t.cx - X, t.cy - Y), Math.hypot(t.cx - AX, t.cy - AY) * 1.15) - 500) * c, d = jobDist({ at: [t.cx, t.cy], hs: 500 }, X, Y, AX, AY) * c; /* which tiles: as before; rank: edge distance */
      if (WELT !== 'heute' || dR > L2_RADIUS || lod2.has(t.id)) continue;
      const rec = { state: 'loading', tile: t, data: null }; lod2.set(t.id, rec);
      enqueue({ kind: 'LoD2', prio: d + 250, at: [t.cx, t.cy], hs: 500, base: 250, dropDist: () => L2_DROP, cancel: () => { if (lod2.get(t.id) === rec) lod2.delete(t.id); }, run: () => loadLod2(rec) }); // after the ground tiles nearby (Runde 58: ground, streets, then houses)
    }
    /* Runde 547: early LoD2 under map tiles not built yet (only moving fast: car, train); shown once near, like the others */
    if (WELT === 'heute' && L2_RADIUS > 0 && self.GASSEN !== false && (Math.hypot(AX - X, AY - Y) * c > 150 || pos.AH)) { const hsT = WORLD / n / 2;
      for (const [key, r] of mvt) { if (r.ever || r.state !== 'loading') continue; const cx = (r.tx + .5) / n * WORLD - HALF, cy = HALF - (r.ty + .5) / n * WORLD; let L = [];
        try { L = await lod2TilesNear(cx, cy, hsT + 100 / c); } catch (e) { } /* Runde 550: only those that meet the map tile (they are what rebuilds it) */
        for (const t of L) { if (lod2.has(t.id)) continue; const rec = { state: 'loading', tile: t, data: null, early: true }; lod2.set(t.id, rec); L2HOLD.set(t.id, []);
          enqueue({ kind: 'LoD2', prio: jobDist({ at: [cx, cy], hs: hsT }, X, Y, AX, AY) * c + 200, at: [t.cx, t.cy], hs: 500, base: 250, dropDist: () => MVT_DROP + 1400, cancel: () => { if (lod2.get(t.id) === rec) { lod2.delete(t.id); L2HOLD.delete(t.id); } }, run: () => loadLod2(rec) }); } } }
    for (const [id, r] of lod2) if (r.early) { const t = r.tile, dR = Math.max(0, Math.min(Math.hypot(t.cx - X, t.cy - Y), Math.hypot(t.cx - AX, t.cy - AY) * 1.15) - 500) * c; if (dR <= L2_RADIUS) { r.early = false; l2Release(id); } }
    L2PASS = pass; if (POOLW.length) buildKick(); /* Runde 517: the LoD2 tiles of this pass are known (queued) */
    // drop far data
    for (const [key, rec] of mvt) {
      const cx = (rec.tx + .5) / n * WORLD - HALF, cy = HALF - (rec.ty + .5) / n * WORLD;
      if (rec.state === 'loading') continue; // still in the queue or being built: dropped later when ready (else its result had nowhere to go)
      if (Math.hypot(cx - X, cy - Y) * c > MVT_DROP && aheadD(cx, cy, WORLD / n / 2) * c > 300) { mvt.delete(key); gridRemove(i => i.tile === key); gRemove(fpgrid, i => i.tile === key); poolUnit({ drop: key }); post({ type: 'drop', prefix: 'm:' + key }); }
    }
    for (const [id, rec] of lod2) {
      if (rec.state === 'loading') continue;
      /* Runde 550 (RB61 Bielefeld - Herford mitgefahren: 589 LoD2 loads for 264 tiles): a tile ahead was loaded by its distance to the
         look-ahead point, but dropped by its distance to the player alone - a second later, then loaded again, built, dropped... Dropped
         now only when far from both. And the early ones (Runde 547) were taken from up to 2.7 km for map tiles at the edge, past their own
         drop distance (2.6 km): loaded, dropped, loaded... (held back, so unseen, but work). Now only LoD2 tiles that meet the map tile,
         kept until 1.4 km past the map tiles' drop distance - a map tile at the edge and its LoD2 tiles go together */
      if (Math.min(Math.hypot(rec.tile.cx - X, rec.tile.cy - Y), Math.hypot(rec.tile.cx - AX, rec.tile.cy - AY), rec.early ? aheadD(rec.tile.cx, rec.tile.cy) + 1400 / c : Infinity) * c > (rec.early ? MVT_DROP + 1400 : L2_DROP)) { lod2.delete(id); gridRemove(i => i.tile === 'op' + id); poolUnit({ drop: 'op' + id }); post({ type: 'drop', prefix: 'l:' + id }); }
    }
  } catch (e) { post({ type: 'warn', msg: 'Update: ' + e.message }); }
  busy = false; if (updAgain) { updAgain = false; setTimeout(update, 0); } /* Runde 423: a new position (jump) that came while busy is not left for the next 1.2 s tick */
}

/* Runde 414 (Nutzer, Bielefeld Schildescher Straße under the railway near the Hauptbahnhof: the street ended at a 7 m embankment): OSM maps
   most underpasses as a street on the ground under a railway BRIDGE, without a tunnel on the street. The track bed of Runde 343 closed the
   laser gap under that bridge and buried the street. Such a street line (on the ground, not covered) is an open underpass too: returns the
   stretch from 30 m before the first to 30 m behind the last bridge crossing, or null. Shared by the tile build (track bed cut out, street
   levelled on the fine raster) and the trough search (no trough on top - the laser terrain already holds the real underpass) */
const BBW = new WeakMap(); function lineBox(L) { let b = BBW.get(L); if (!b) { b = [Infinity, -Infinity, Infinity, -Infinity]; for (let i = 0; i + 1 < L.length; i += 2) { if (L[i] < b[0]) b[0] = L[i]; if (L[i] > b[1]) b[1] = L[i]; if (L[i + 1] < b[2]) b[2] = L[i + 1]; if (L[i + 1] > b[3]) b[3] = L[i + 1]; } BBW.set(L, b); } return b; }
function boxMeet(a, b) { return a[0] <= b[1] && b[0] <= a[1] && a[2] <= b[3] && b[2] <= a[3]; } /* Runde 461 (load time): lines whose boxes do not meet cannot cross */
function open414(line, RAILL, RAILBR, ROADBRL) { let acc = 0; const XP = [], BP = [], LB = lineBox(line); RAILL = RAILL.filter(R => boxMeet(LB, lineBox(R))); ROADBRL = ROADBRL.filter(R => boxMeet(LB, lineBox(R)));
          for (let i = 0; i + 3 < line.length; i += 2) { const ex = line[i + 2] - line[i], ez = line[i + 3] - line[i + 1], sl = Math.hypot(ex, ez);
            for (const R of RAILL) for (let j = 0; j + 3 < R.length; j += 2) { const fx = R[j + 2] - R[j], fz = R[j + 3] - R[j + 1], den = ex * fz - ez * fx; if (Math.abs(den) < 1e-9) continue;
              const t = ((R[j] - line[i]) * fz - (R[j + 1] - line[i + 1]) * fx) / den, u = ((R[j] - line[i]) * ez - (R[j + 1] - line[i + 1]) * ex) / den; if (t < 0 || t > 1 || u < 0 || u > 1) continue;
              (RAILBR.has(R) ? BP : XP).push([line[i] + ex * t, line[i + 1] + ez * t, acc + sl * t, R]); }
            acc += sl; }
          if (!BP.length) return null;
          const s0 = Math.min(...BP.map(b => b[2])) - 30, s1 = Math.max(...BP.map(b => b[2])) + 30;
          if (XP.some(p => p[2] > s0 && p[2] < s1 && !BP.some(b => Math.hypot(b[0] - p[0], b[1] - p[1]) < 4))) return null; /* a level crossing in that stretch: no underpass */
          { let rb = false, a3 = 0; for (let i = 0; i + 3 < line.length && !rb; i += 2) { const ex = line[i + 2] - line[i], ez = line[i + 3] - line[i + 1], sl = Math.hypot(ex, ez); /* a street bridge over the same stretch (Johannistal under the Ostwestfalendamm and the railway): that corridor keeps its old treatment - its troughs under the street bridges would come out of the track bed 3 m deep */
              for (const R of ROADBRL) for (let j = 0; j + 3 < R.length && !rb; j += 2) { const fx = R[j + 2] - R[j], fz = R[j + 3] - R[j + 1], den = ex * fz - ez * fx; if (Math.abs(den) < 1e-9) continue;
                const t = ((R[j] - line[i]) * fz - (R[j + 1] - line[i + 1]) * fx) / den, u = ((R[j] - line[i]) * ez - (R[j + 1] - line[i + 1]) * ex) / den; if (t >= 0 && t <= 1 && u >= 0 && u <= 1 && BP.some(b => Math.hypot(b[0] - line[i] - ex * t, b[1] - line[i + 1] - ez * t) < RB424)) rb = true; }
              a3 += sl; } if (rb) return null; }
          const o = []; let a2 = 0; for (let i = 0; i + 3 < line.length; i += 2) { const sl = Math.hypot(line[i + 2] - line[i], line[i + 3] - line[i + 1]), b2 = a2 + sl, pt = q => { const t = sl > 0 ? (q - a2) / sl : 0; return [line[i] + (line[i + 2] - line[i]) * t, line[i + 1] + (line[i + 3] - line[i + 1]) * t]; };
            if (b2 >= s0 && a2 <= s1) { if (!o.length) o.push(...pt(Math.max(s0, a2))); o.push(...pt(Math.min(s1, b2))); } a2 = b2; }
          if (o.length < 4) return null; { /* only where the laser terrain along the street really is open under the bridge: nowhere more than 2.5 m over the straight line between the two ends (a closed gap keeps the old treatment - levelling the street to it would make a hump; streets on a slope bend by up to 1.5 m) */
            let tot = 0; for (let i = 0; i + 3 < o.length; i += 2) tot += Math.hypot(o[i + 2] - o[i], o[i + 3] - o[i + 1]); const h0 = hAt(o[0], o[1]), h1 = hAt(o[o.length - 2], o[o.length - 1]); let bad = false, cum = 0;
            for (let i = 0; i + 3 < o.length && !bad; i += 2) { const sl = Math.hypot(o[i + 2] - o[i], o[i + 3] - o[i + 1]); for (let q = 0; q < sl && !bad; q += 2) { const x = o[i] + (o[i + 2] - o[i]) * q / sl, z = o[i + 1] + (o[i + 3] - o[i + 1]) * q / sl; if (hAt(x, z) > h0 + (h1 - h0) * (cum + q) / (tot || 1) + 2.5) bad = true; } cum += sl; }
            if (bad) return null; }
  o.bp = BP.map(b => [b[0], b[1]]); o.a = Math.max(0, -s0); o.b = Math.max(0, s1 - acc); /* what is missing of the 30 m at either end: the street goes on in the next map piece */
  return o; }
/* Runde 414: the pieces of the street ways that join an open stretch at its ends (SL: [line, cls, feature] of the tile's streets on the ground),
   up to the missing part of the 30 m - or null when one of them passes under a street bridge (the corridor keeps its old treatment) */
/* Runde 415: an open underpass is levelled out to its half width + 6.5 m (and the embankment cut back as far): a 4 m raster triangle
   reaches 5.7 m - with less, a street running across the raster rose 1 m towards the embankment within its own width. The wall at the
   street edge with its top hides the levelled strip behind it */
const OPW = 6.5;
/* Runde 424 (Nutzer, Bielefeld Stapenhorststrasse: under the railway the street lay under the track bed, grass over the road, a 2 m hump): a
   street bridge anywhere in the 30 m around the railway crossing kept the open underpass away - the Ostwestfalendamm viaduct crosses the
   street 45 m from the railway bridge, the street runs level under both (Street View). The rule was made for Johannistal, where the
   expressway bridge lies right beside the railway bridges (the street in its trough under both): only a street bridge within 15 m of a
   railway bridge crossing counts now */
const RB424 = 15;
function ext414(o, ends, rng, SL, ROADBRL0) { const more = []; more.req = []; const bp = o.bp || [];
  const dRB = (R, b) => { let m = Infinity; for (let k = 0; k + 3 < R.length; k += 2) { const fx = R[k + 2] - R[k], fz = R[k + 3] - R[k + 1], l2 = fx * fx + fz * fz, u = l2 ? Math.max(0, Math.min(1, ((b[0] - R[k]) * fx + (b[1] - R[k + 1]) * fz) / l2)) : 0; m = Math.min(m, Math.hypot(R[k] + fx * u - b[0], R[k + 1] + fz * u - b[1])); } return m; };
  const ROADBRL = bp.length ? ROADBRL0.filter(R => bp.some(b => dRB(R, b) < RB424)) : ROADBRL0;
  const crossRB = o => { for (let i = 0; i + 3 < o.length; i += 2) { const ex = o[i + 2] - o[i], ez = o[i + 3] - o[i + 1]; for (const R of ROADBRL) for (let j = 0; j + 3 < R.length; j += 2) { const fx = R[j + 2] - R[j], fz = R[j + 3] - R[j + 1], den = ex * fz - ez * fx; if (Math.abs(den) < 1e-9) continue;
      const t = ((R[j] - o[i]) * fz - (R[j + 1] - o[i + 1]) * fx) / den, u = ((R[j] - o[i]) * ez - (R[j + 1] - o[i + 1]) * ex) / den; if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return true; } } return false; };
  for (const [ex, ez, need, dx, dz] of ends) { if (need <= 0) continue; let found = false; for (const [line, c2, r2] of SL) { if (r2 === rng) continue; let l = null;
      if (Math.hypot(line[0] - ex, line[1] - ez) < 1.5) l = line; else if (Math.hypot(line[line.length - 2] - ex, line[line.length - 1] - ez) < 1.5) { l = []; for (let i = line.length - 2; i >= 0; i -= 2) l.push(line[i], line[i + 1]); }
      if (!l) continue; found = true; const p = [l[0], l[1]]; let a = 0; for (let i = 0; i + 3 < l.length && a < need; i += 2) { const sl = Math.hypot(l[i + 2] - l[i], l[i + 3] - l[i + 1]), t = Math.min(1, (need - a) / (sl || 1)); p.push(l[i] + (l[i + 2] - l[i]) * t, l[i + 1] + (l[i + 3] - l[i + 1]) * t); a += sl; }
      if (p.length < 4) continue; if (crossRB(p)) return null; more.push([p, c2]); }
    if (!found) { if (crossRB([ex, ez, ex + dx * need, ez + dz * need])) return null; more.req.push([ex, ez, need, dx, dz]); } } /* the way ends there (or at the tile edge): straight on; the neighbouring tile takes the rest of it */
  /* nor beside one: a street bridge within 8 m of the open stretch (the footway along the Arndtstraße, its way cut at the tile edge) */
  const segD = (px, pz, ax, az, bx, bz) => { const fx = bx - ax, fz = bz - az, L2 = fx * fx + fz * fz; const t = L2 ? Math.max(0, Math.min(1, ((px - ax) * fx + (pz - az) * fz) / L2)) : 0; return Math.hypot(px - ax - fx * t, pz - az - fz * t); };
  for (const q of [o, ...more.map(m => m[0])]) for (let i = 0; i + 3 < q.length; i += 2) { const sl = Math.hypot(q[i + 2] - q[i], q[i + 3] - q[i + 1]), n = Math.max(1, Math.ceil(sl / 4));
    for (let k = 0; k <= n; k++) { const x = q[i] + (q[i + 2] - q[i]) * k / n, z = q[i + 1] + (q[i + 3] - q[i + 1]) * k / n; for (const R of ROADBRL) for (let j = 0; j + 3 < R.length; j += 2) if (segD(x, z, R[j], R[j + 1], R[j + 2], R[j + 3]) < 8) return null; } }
  return more; }
/* the two ends of a street line with the missing length and the outward direction, for ext414 */
function ends414(line, o) { const n = line.length, d = (ax, az, bx, bz) => { const l = Math.hypot(ax - bx, az - bz) || 1; return [(ax - bx) / l, (az - bz) / l]; };
  return [[line[0], line[1], o.a, ...d(line[0], line[1], line[2], line[3])], [line[n - 2], line[n - 1], o.b, ...d(line[n - 2], line[n - 1], line[n - 4], line[n - 3])]]; }
/* Underpass detection for one vector tile, run for the tile and its 8 neighbours before a tile is built: every tile then knows all
   troughs that reach into it (a trough found only later by a neighbour left the first tile's ground lying over it - phone test). */
const dipsDone = new Set();
const OPEN4 = new Map(); /* Runde 415: open underpasses (open414) found by detectDips, per tile 'x/y' - read by the tile and its neighbours (a street piece across the tile edge was levelled on one side only: a 0.5 m step across the road) */
function detectDips(layers, tx, ty) {
  const out = [], L = layers.transportation; if (!L) return out;
  const n = 1 << Z, mk = ext => (x, y) => { const X = (tx + x / ext) / n * WORLD - HALF, Y = HALF - (ty + y / ext) / n * WORLD; return [lx(X), lz(Y)]; }, toL = mk(L.extent || 4096);
  const sq0 = mk(4096)(0, 0), sq1 = mk(4096)(4096, 4096), inSq = (x, z) => x >= Math.min(sq0[0], sq1[0]) && x < Math.max(sq0[0], sq1[0]) && z >= Math.min(sq0[1], sq1[1]) && z < Math.max(sq0[1], sq1[1]);
  /* Runde 451: the level-crossing anchors of Runde 328 (embankment levels for the blurred 12 m model) are gone - unused on the laser terrain */
    // bridges that streets and paths can pass under: short road and rail bridges (footbridges stand on stairs, the road below stays level;
    // a bridge over ground that is already lower than its ends is a viaduct over a valley - nothing to dig)
    const bsegs = [];
    /* length of the whole bridge, not of one map piece (Runde 53, Hamburg: a 400 m viaduct came as short pieces and the B4 under it was dug) */
    const bl = []; for (const rng of L.feats) { const f = readFeature(L, rng), cls = f.props.class; if (f.type !== 2 || f.props.brunnel !== 'bridge' || !ROAD[cls] || /^(path|track|bridleway|pier)$/.test(cls)) continue; for (const line of geomLines(f, toL)) if (line.length >= 4) { let len = 0; for (let i = 0; i + 3 < line.length; i += 2) len += Math.hypot(line[i + 2] - line[i], line[i + 3] - line[i + 1]); bl.push({ f, cls, line, len }); } }
    { const nr = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1.5, en = l => [[l[0], l[1]], [l[l.length - 2], l[l.length - 1]]], g = new Array(bl.length).fill(-1); let ng = 0;
      for (let i = 0; i < bl.length; i++) { if (g[i] >= 0) continue; const st = [i]; g[i] = ng; let tot = 0, mem = [];
        while (st.length) { const a = st.pop(); mem.push(a); tot += bl[a].len; for (let j = 0; j < bl.length; j++) if (g[j] < 0 && en(bl[a].line).some(p => en(bl[j].line).some(q => nr(p, q)))) { g[j] = ng; st.push(j); } }
        /* Runde 87 (Bremen A270 at Vegesack: three streets meet ON the bridge - eleven 10-20 m pieces, 175 m together, counted as a viaduct
           and the motorway under it was not dug): the size of a street-bridge group is its extent (farthest two ends apart), not the sum */
        let ext = 0; for (const a of mem) for (const b of mem) for (const p of en(bl[a].line)) for (const q of en(bl[b].line)) ext = Math.max(ext, Math.hypot(p[0] - q[0], p[1] - q[1]));
        const c0 = mk(4096)(0, 0), c1 = mk(4096)(4096, 4096), inTile = q => q[0] > Math.min(c0[0], c1[0]) && q[0] < Math.max(c0[0], c1[0]) && q[1] > Math.min(c0[1], c1[1]) && q[1] < Math.max(c0[1], c1[1]);
        const whole = mem.every(a => en(bl[a].line).every(inTile)); // (a group cut at the tile's edge may go on: never counted as short)
        const fastG = mem.some(a => /^(motorway|trunk)$/.test(bl[a].cls)); // (motorway/trunk: the length - two carriageway bridges meeting in a V are long, not a cluster; Bielefeld OWD)
        for (const a of mem) { bl[a].chain = fastG ? tot : Math.min(tot, ext); bl[a].whole = whole; } ng++; } }
    /* Runde 247 (Kreuzbahnhöfe Ostkreuz, Südkreuz, Westkreuz, Osnabrück, Löhne: the upper railway crosses on bridges longer than 150 m
       with platforms on them - no trough, both levels at the same height): near a station a railway bridge group up to 700 m still makes
       the line below it sink */
    const stns = []; { const P = layers.poi; if (P) { const toP = mk(P.extent || 4096); for (const rng of P.feats) { const f = readFeature(P, rng); if (f.type !== 1 || f.props.class !== 'railway') continue; for (const q of pointsOf(f, toP)) stns.push(q); } } }
    const nearStn = line => stns.some(([sx, sz]) => { for (let i = 0; i < line.length; i += 2) if (Math.hypot(line[i] - sx, line[i + 1] - sz) < 350) return true; return false; });
    const LONGB = new Set(), lkey = l => l.slice(0, 2).concat(l.slice(-2)).map(v => v.toFixed(2)).join(','); /* Runde 426: street bridges that dig no trough (viaducts) */
    for (const { f, cls, line, len, chain, whole } of bl) { { const stnB = chain > 150; if (stnB && !(chain <= 700 && /^(rail|transit)$/.test(cls) && nearStn(line))) { LONGB.add(lkey(line)); continue; }
        const hE = Math.min(hAt(line[0], line[1]), hAt(line[line.length - 2], line[line.length - 1]));
        const low = (cls !== 'motorway' && cls !== 'trunk') || (chain <= 30 && whole); /* Runde 87 (Bremen A27 over the Bultenweg, A27 over the railway at the Bremer Kreuz: 8 m motorway bridges on the dam were never lifted - every crossing is within 8 m of an end - and nothing was dug): under a short motorway bridge the street or railway below is dug in (lifting the motorway would put a 180 m hump into it) */ /* (bridges > 150 m never get here) a street bridge that stays at street level (Runde 52); Runde 83: railway bridges too - they are never lifted, so a motorway under one is dug in (Berlin A100 under the Ringbahn at Halensee lay on the tracks) */
        for (let i = 0; i + 3 < line.length; i += 2) bsegs.push(line[i], line[i + 1], line[i + 2], line[i + 3], ROAD[cls][0] / 2 + 1, hE, stnB ? 2 : low ? 1 : 0, cls === 'rail' ? 1 : 0); } } /* 2: long station bridge - the whole lower level under it sinks to the railway depth */
    /* Runde 414: the rails and bridges of this tile, for open414 */
    let R4 = null; if (LASER()) { const RAILL = [], RAILBR = new Set(), ROADBRL = []; for (const rng of L.feats) { const f = readFeature(L, rng); if (f.type !== 2) continue; const c = f.props.class;
        if (f.props.brunnel === 'bridge' && !/^(rail|transit)$/.test(c)) { for (const l of geomLines(f, toL)) if (!LONGB.has(lkey(l))) { l.pth = /^(path|track|bridleway)$/.test(c); ROADBRL.push(l); } continue; } /* Runde 426 (Bielefeld, service road under the railway and the Ostwestfalendamm viaduct: buried 3.7 m under the track bed): only a street bridge that digs a trough under it keeps the old treatment - under a viaduct (a group over 150 m) nothing is dug, the street lies on its own laser ground like any open underpass */
        if (!/^(rail|transit)$/.test(c) || f.props.brunnel === 'tunnel' || (+f.props.layer || 0) < 0 || (+f.props.level || 0) < 0) continue; for (const l of geomLines(f, toL)) { RAILL.push(l); if (f.props.brunnel === 'bridge') RAILBR.add(l); } }
      if (RAILBR.size) { const SL = []; for (const rng of L.feats) { const f = readFeature(L, rng), cls = f.props.class; if (f.type !== 2 || f.props.brunnel || (+f.props.layer || 0) !== 0 || !ROAD[cls] || /^(rail|transit|pier)$/.test(cls)) continue; for (const line of geomLines(f, toL)) SL.push([line, cls, rng]); }
        R4 = [RAILL, RAILBR, ROADBRL, SL]; } }
    const REG = []; OPEN4.set(tx + '/' + ty, REG);
    /* Runde 426 (Bielefeld, a service road under the railway beside the Ostwestfalendamm: the raised slip-road bridge 16 m away kept it from being
       open, the track bed buried it 3.7 m deep): a street bridge near the railway crossing keeps the old treatment only where it really digs a
       trough into the street (Johannistal) - where none is dug under any street bridge along it, only footbridges beside it count */
    const o414 = (line, rng, cls, probe) => { let RB = R4[2], o = open414(line, R4[0], R4[1], RB), more = o && ext414(o, ends414(line, o), rng, R4[3], RB);
      if (!more && probe) { const RBp = RB.filter(l => l.pth); if (RBp.length < RB.length) { const o2 = open414(line, R4[0], R4[1], RBp), m2 = o2 && ext414(o2, ends414(line, o2), rng, R4[3], RBp); if (m2 && !probe()) { o = o2; more = m2; } } }
      if (!o || !more) return null;
      let L2 = 0; for (let i = 0; i + 3 < o.length; i += 2) L2 += Math.hypot(o[i + 2] - o[i], o[i + 3] - o[i + 1]); let a = 0, mx = o[0], mz = o[1]; for (let i = 0; i + 3 < o.length; i += 2) { const sl = Math.hypot(o[i + 2] - o[i], o[i + 3] - o[i + 1]); if (a + sl >= L2 / 2) { const t = sl ? (L2 / 2 - a) / sl : 0; mx = o[i] + (o[i + 2] - o[i]) * t; mz = o[i + 1] + (o[i + 3] - o[i + 1]) * t; break; } a += sl; }
      if (inSq(mx, mz)) REG.push({ o, cls, more, req: more.req }); /* kept by the tile its middle lies on (once) */ return o; };
    const underpass = (line, cls, w, walk, o4, probe) => { let probeN = 0; // crossings of this street with the bridges -> one trough per group of neighbouring bridges
      if (!bsegs.length) return; const path = /^(path|track|bridleway)$/.test(cls), cut = /^(rail|transit|motorway|trunk)$/.test(cls);
      /* Runde 426 (Hamburg Hauptbahnhof, tracks under the Altmannbrücke: a 5.5 m cutting dug under the street bridge, the track beside it on the
         laser ground fell 4.4 m into it; the deck took its clearance over the dug ground and stayed 2.3 m over the tracks): on the laser terrain
         the ground already shows the real cutting of a railway or motorway - none is dug on top; the street bridge over it rises to its clearance */
      if (cut && LASER()) return probe ? 0 : undefined;
      /* Runde 53: railways and motorways under a street bridge that stays at street level lie in a cutting (Hamburg Altmannbruecke,
         Berlin Kaiserdamm): deeper (overhead wires, lorries), long gentle ramps; only under those bridges */
      let D = path ? 3.2 : cut ? 5.5 : 4.6, R = D / (path ? .14 : cut ? .04 : .1); const hw = w / 2 + (walk ? 2.6 : path ? .6 : cut ? 1.6 : 1);
      const cr = []; let acc = 0, stnHit = false;
      for (let i = 0; i + 3 < line.length; i += 2) { const px = line[i], pz = line[i + 1], qx = line[i + 2], qz = line[i + 3], ex = qx - px, ez = qz - pz, sl = Math.hypot(ex, ez); if (sl < 1e-6) continue;
        for (let j = 0; j < bsegs.length; j += 8) { if (cut && !bsegs[j + 6]) continue; const ax = bsegs[j], az = bsegs[j + 1], fx = bsegs[j + 2] - ax, fz = bsegs[j + 3] - az, den = ex * fz - ez * fx; if (Math.abs(den) < 1e-9) continue;
          const t = ((ax - px) * fz - (az - pz) * fx) / den, u = ((ax - px) * ez - (az - pz) * ex) / den; if (t < 0 || t > 1 || u < 0 || u > 1) continue;
          const cx = px + ex * t, cz = pz + ez * t, hc = hAt(cx, cz); if (bsegs[j + 5] - hc > 3) continue; // valley under a viaduct
          if (probe && bsegs[j + 7]) continue; /* Runde 426: the probe asks for street-bridge troughs only */
          if (LASER() && bsegs[j + 7] && (o4 || hc > bsegs[j + 5] - 1.5)) continue; /* Runde 414: nor where the street is an open underpass (open414: on its own laser ground, no track bed over it) - a trough on top dug it up to 4 m below the real ground */ /* Runde 345: on the laser terrain the ground under a railway bridge shows the real gap - where it is closed the street runs covered (left out, Stuttgart), not dug in. (Not digging under every railway bridge took the level floor of the trough from open underpasses - Stolbergstraße narrower; Dresden unchanged) */
          if (Math.hypot(cx - line[0], cz - line[1]) < 1.5 || Math.hypot(cx - line[line.length - 2], cz - line[line.length - 1]) < 1.5) continue; // Runde 87 (Bremen-Vegesack): a street that ENDS at the bridge goes on onto it - it does not pass under (it was dug 4.6 m)
          if (bsegs[j + 6] === 2) stnHit = true; const sin = Math.abs(den) / (sl * Math.hypot(fx, fz)); let need = Infinity;
          if (bsegs[j + 7] && bsegs[j + 6] === 1 && DMG.size) { const gl = Math.hypot(fx, fz), ux = fx / gl, uz = fz / gl; let top = null; for (const o of [-30, -20, 20, 30]) { const v = embTopG(cx + ux * o, cz + uz * o, ux, uz); if (v !== null) top = Math.max(top ?? -Infinity, v); }
            if (top !== null) { const lift = top - Math.max(hc, bsegs[j + 5]); if (lift > .3) need = Math.max(cut ? 1.5 : .8, D - lift); } } /* Runde 331 (Brackwede, railway over the A33 on its embankment against Google Earth: the bridge 6-7 m over the motorway, in the game 10 m - the motorway was dug 5.5 m and the embankment lifted the deck): under a track on an OSM embankment the road sinks only by what the embankment does not give */
          cr.push(acc + sl * t, Math.min(40, bsegs[j + 4] / Math.max(.3, sin) + 2), need); }
        acc += sl; }
      if (!cr.length) return;
      if (stnHit && D < 5.5) { D = 5.5; R = D / (path ? .14 : .1); } /* Runde 247: paths and streets on the lower level of a Kreuzbahnhof lie as deep as its tracks (no 2 m steps) */
      const at = s => { s = Math.max(0, Math.min(acc, s)); let a = 0; for (let i = 0; i + 3 < line.length; i += 2) { const sl = Math.hypot(line[i + 2] - line[i], line[i + 3] - line[i + 1]); if (a + sl >= s || i + 4 >= line.length) { const t = sl > 0 ? Math.min(1, (s - a) / sl) : 0; return [line[i] + (line[i + 2] - line[i]) * t, line[i + 1] + (line[i + 3] - line[i + 1]) * t]; } a += sl; } return [line[0], line[1]]; };
      const idx = []; for (let k = 0; k < cr.length; k += 3) idx.push(k); idx.sort((a, b) => cr[a] - cr[b]);
      const groups = []; for (const k of idx) { const lo = cr[k] - cr[k + 1], hi = cr[k] + cr[k + 1], g = groups[groups.length - 1]; if (g && lo - g[1] < R) { g[1] = Math.max(g[1], hi); g[2] = Math.max(g[2], cr[k + 2]); } else groups.push([lo, hi, cr[k + 2]]); }
      const sl0 = path ? .14 : cut ? .04 : .1;
      for (const [lo, hi, nd] of groups) { const Dg = Math.min(D, nd); if (Dg < .3) continue; const Rg = Dg / sl0; /* Runde 328: under a track on its embankment the street sinks less (paths not at all) */
        const A = at(lo - R * .5), B = at(hi + R * .5); let ux = B[0] - A[0], uz = B[1] - A[1]; const ul = Math.hypot(ux, uz); if (ul < 1) continue; ux /= ul; uz /= ul;
        const c = at((lo + hi) / 2), F = (hi - lo) / 2;
        // a bent street: widen the trough so the curve fits inside (up to 5 m), else a steeper ramp (16 %), else no trough
        const dev = RR => { let m = 0; for (let s = lo - RR; s <= hi + RR; s += 3) { if (s < 0 || s > acc) continue; const p = at(s); m = Math.max(m, Math.abs(-(p[0] - c[0]) * uz + (p[1] - c[1]) * ux)); } return m; };
        let R2 = Math.min(R, Rg), dv = dev(R2); if (dv > hw * .7 + 5) { R2 = Dg / .16; dv = dev(R2); }
        if (dv <= hw * .7 + 5 && probe) probeN++; else if (dv <= hw * .7 + 5) out.push({ x: c[0], z: c[1], ux, uz, hw: hw + Math.max(0, dv - hw * .7), F, R: R2, D: Dg, cut: cut ? 1 : 0, cls, hw0: w / 2 + .5 }); } return probeN; };
  for (const rng of L.feats) { const f = readFeature(L, rng), cls = f.props.class, sub = f.props.subclass;
    if (f.type !== 2 || f.props.brunnel === 'bridge' || f.props.brunnel === 'tunnel' || ((f.props.layer || 0) < 0 && !/^(rail|transit|motorway|trunk)$/.test(cls)) || !/^(minor|service|tertiary|secondary|primary|path|track|busway|bridleway|rail|transit|motorway|trunk)$/.test(cls)) continue; // Runde 83: motorways/railways in a cutting (layer < 0) are dug under bridges too - the terrain model fills the bridges in (Essen A40: the motorway climbed 7 m at every bridge)
    let w = ROAD[cls][0]; if ((cls === 'path' && (sub === 'pedestrian' || sub === 'living_street')) || (cls === 'minor' && sub === 'living_street')) w = 5;
    const walk = /^(minor|tertiary|secondary|primary)$/.test(cls) && sub !== 'living_street';
    for (const line of geomLines(f, toL)) underpass(line, cls, w, walk, R4 && !f.props.brunnel && (+f.props.layer || 0) === 0 && !/^(rail|transit)$/.test(cls) ? o414(line, rng, cls, () => underpass(line, cls, w, walk, null, true)) : null); }
  // no trough where another street or path joins or crosses inside it (junction under the bridge, Koeln-Ehrenfeld: the walls cut
  // across the side street) - those stay level, the bridge is drawn over them
  /* Runde 84 (Essen A40: footbridges, stairs and ramps mapped as bridges, a park lid - the motorway still climbed at every bridge): the
     terrain model fills the space under bridges in. Along motorways, trunk roads and railways the ground is searched for narrow humps
     (< 60 m, > 1.5 m, found by a morphological opening of the height profile) that a bridge of any kind crosses - there the line keeps
     its own level: small troughs exactly as deep as the hump (no fixed 5.5 m, no ramps of their own - the surrounding ground is the ramp) */
  /* Runde 425 (Nutzer, Bielefeld Stapenhorststrasse: "viele Huckel in den Gleisen"): the outer track on the 50 m embankment between the
     railway bridges over the Stapenhorststrasse and the next street was dug 2 m into it - a trough every few metres along the track. The
     embankment between two underpasses is a narrow hump too, and the bridge that "crossed" it was the track's own bridge, joined at its
     end. A bridge that starts or ends at this line (within 2 m of one of its two ends) carries the line on - it does not cross over it */
  { const BR = [], BRE = []; for (const rng of L.feats) { const f = readFeature(L, rng); if (f.type !== 2 || f.props.brunnel !== 'bridge' || f.props.class === 'pier') continue; for (const line of geomLines(f, toL)) { const bi = BRE.length; BRE.push([line[0], line[1], line[line.length - 2], line[line.length - 1]]); for (let i = 0; i + 3 < line.length; i += 2) BR.push(line[i], line[i + 1], line[i + 2], line[i + 3], bi); } }
    let skipB = null; const crossB = (ax, az, bx, bz) => { for (let j = 0; j < BR.length; j += 5) { if (skipB && skipB.has(BR[j + 4])) continue; const ex = bx - ax, ez = bz - az, fx = BR[j + 2] - BR[j], fz = BR[j + 3] - BR[j + 1], den = ex * fz - ez * fx; if (Math.abs(den) < 1e-9) continue;
        const t = ((BR[j] - ax) * fz - (BR[j + 1] - az) * fx) / den, u = ((BR[j] - ax) * ez - (BR[j + 1] - az) * ex) / den; if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return true; } return false; };
    if (BR.length) for (const rng of L.feats) { const f = readFeature(L, rng), cls = f.props.class; if (f.type !== 2 || f.props.brunnel || !/^(motorway|trunk|rail|transit)$/.test(cls)) continue;
      if (LASER() && /^(rail|transit)$/.test(cls)) continue; /* Runde 427: on the laser terrain a track's own profile (fit427) passes the humps under bridges - a trough dug as deep as the hump left the track floating 2.5 m over its ground (Hamburg Altmannbruecke) */
      const hw = ROAD[cls][0] / 2 + 1.6, ST = 4, Wn = 7; // 4 m samples, window +-28 m (humps up to ~60 m wide)
      for (const line of geomLines(f, toL)) { const e0 = [line[0], line[1]], e1 = [line[line.length - 2], line[line.length - 1]]; skipB = new Set(); BRE.forEach((b, bi) => { for (const e of [e0, e1]) if (Math.hypot(b[0] - e[0], b[1] - e[1]) < 2 || Math.hypot(b[2] - e[0], b[3] - e[1]) < 2) skipB.add(bi); });
        const P = []; for (let i = 0; i + 3 < line.length; i += 2) { const L2 = Math.hypot(line[i + 2] - line[i], line[i + 3] - line[i + 1]), n = Math.max(1, Math.ceil(L2 / ST)); for (let q = 0; q < n; q++) P.push([line[i] + (line[i + 2] - line[i]) * q / n, line[i + 1] + (line[i + 3] - line[i + 1]) * q / n]); }
        P.push([line[line.length - 2], line[line.length - 1]]); if (P.length < 2 * Wn + 3) continue;
        const h = P.map(p => hAt(p[0], p[1])), er = h.map((_, i) => { let m = Infinity; for (let k = Math.max(0, i - Wn); k <= Math.min(h.length - 1, i + Wn); k++) m = Math.min(m, h[k]); return m; });
        const op = er.map((_, i) => { let m = -Infinity; for (let k = Math.max(0, i - Wn); k <= Math.min(h.length - 1, i + Wn); k++) m = Math.max(m, er[k]); return m; });
        // whole humps (Runde 84 fix, OWD at Brackwede: digging stopped where the bridge was 16 m away and left a 7 m wall): a run of
        // samples above the opened profile is dug as a whole when it is > 1.5 m high somewhere and a bridge crosses it
        for (let i = 0; i < P.length;) { if (h[i] - op[i] < .25) { i++; continue; } let j = i, mx = 0; while (j < P.length && h[j] - op[j] >= .25) { mx = Math.max(mx, h[j] - op[j]); j++; }
          let near = false; if (mx >= 1.5) for (let k = Math.max(0, i - 2); k < Math.min(P.length - 1, j + 2) && !near; k++) near = crossB(P[k][0], P[k][1], P[k + 1][0], P[k + 1][1]);
          if (near) for (let k = i; k < j; k++) { const a = P[Math.max(0, k - 1)], b = P[Math.min(P.length - 1, k + 1)], ul = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
            out.push({ x: P[k][0], z: P[k][1], ux: (b[0] - a[0]) / ul, uz: (b[1] - a[1]) / ul, hw, F: ST * .75, R: ST * .75, D: h[k] - op[k], cut: 1, cls, hump: 1 }); }
          i = j; } } } }
  /* Runde 83 (Essen A40 in its cutting: 156 of 253 troughs under bridges were dropped): the street that goes on from a bridge end is not a
     junction inside a motorway/railway trough - it is the street crossing over it */
  const bEnd = []; for (const b of bl) bEnd.push([b.line[0], b.line[1]], [b.line[b.line.length - 2], b.line[b.line.length - 1]]);
  const xs = []; for (const rng of L.feats) { const f = readFeature(L, rng), cls = f.props.class;
    if (f.type !== 2 || f.props.brunnel === 'bridge' || f.props.brunnel === 'tunnel' || (f.props.layer || 0) < 0 || !/^(motorway|trunk|primary|secondary|tertiary|minor|service|busway)$/.test(cls)) continue; // drivable only: footways crossing at a ramp end do no harm
    for (const line of geomLines(f, toL)) { const tb = bEnd.some(e => Math.hypot(e[0] - line[0], e[1] - line[1]) < 3 || Math.hypot(e[0] - line[line.length - 2], e[1] - line[line.length - 1]) < 3) ? 1 : 0; for (let i = 0; i + 3 < line.length; i += 2) xs.push(line[i], line[i + 1], line[i + 2], line[i + 3], tb); } }
  const joined = d => { if (d.cls === 'motorway') return false; /* Runde 87 (Bremen A27 under the Bremen-Hamburg railway: a service road beside the tracks, mapped without bridge/tunnel, "crossed" the motorway and cancelled its trough): nothing joins or crosses a motorway at grade - a line across it passes under or over */ const e = d.F + d.R * (1 - 1.5 / d.D); /* only where the trough is deeper than 1.5 m */ for (let i = 0; i < xs.length; i += 5) { if (d.cut && xs[i + 4]) continue; /* (Runde 87: tried for every trough - a slip road coming off another bridge then crossed a footpath trough and was dug 3 m, Bielefeld OWD: kept for cut troughs only) */
      const ax = xs[i], az = xs[i + 1], bx = xs[i + 2], bz = xs[i + 3], L2 = Math.hypot(bx - ax, bz - az); if (L2 < .5) continue;
      if (Math.abs(((bx - ax) * d.ux + (bz - az) * d.uz) / L2) > .8) continue; // along the trough: the street itself, its other lanes
      const sa = dipS(d, ax, az), sb = dipS(d, bx, bz), ta = dipT(d, ax, az), tb = dipT(d, bx, bz);
      if ((sa < -e && sb < -e) || (sa > e && sb > e) || (ta < -d.hw && tb < -d.hw) || (ta > d.hw && tb > d.hw)) continue;
      for (let k = 0; k <= 1.001; k += Math.min(1, 1.5 / L2)) { const s2 = sa + (sb - sa) * k, t2 = ta + (tb - ta) * k; if (Math.abs(s2) < e && Math.abs(t2) < d.hw) return true; } }
    return false; };
  const out2 = out.filter(d => !joined(d)); out.length = 0; out.push(...out2);
  /* Runde 119 (phone test Bielefeld Von-der-Recke-Strasse, underpass under the Ostwestfalendamm: the street bends there, the trough was
     widened to 20 m for the curve and its walls ran under the neighbouring houses - a house hung over the trough wall): a trough stays
     0.5 m away from every building footprint where it is deeper than 0.3 m; it is narrowed to that, but never below the carriageway */
  { const B = layers.building; if (B && out.length) { const tb = mk(B.extent || 4096), pts = [];
      for (const rng of B.feats) { const f = readFeature(B, rng); if (f.type !== 3) continue;
        for (const ring of geomLines(f, tb)) for (let i = 0; i + 3 < ring.length; i += 2) { const ax = ring[i], az = ring[i + 1], ex = ring[i + 2] - ax, ez = ring[i + 3] - az, n = Math.max(1, Math.ceil(Math.hypot(ex, ez))); for (let q = 0; q < n; q++) pts.push(ax + ex * q / n, az + ez * q / n); } }
      for (const d of out) { if (d.hump || !d.hw0) continue; const e = Math.abs(d.F) + d.R; let m = d.hw;
        for (let i = 0; i < pts.length; i += 2) { const sv = dipS(d, pts[i], pts[i + 1]); if (Math.abs(sv) > e) continue; const tv = Math.abs(dipT(d, pts[i], pts[i + 1])); if (tv - .5 >= m || dipProfile(d, sv) < .3) continue; m = tv - .5; }
        d.hw = Math.max(d.hw0, Math.min(d.hw, m)); } } }
  // never dig next to water (paths along a river under a bridge stay at the bank)
  const W = layers.water, wp = [], WL2 = layers.waterway, wl = [];
  if (W) { const tw = mk(W.extent || 4096); for (const rng of W.feats) { const f = readFeature(L === W ? L : W, rng); if (f.type !== 3 || f.props.brunnel === 'tunnel') continue; for (const poly of polygons(geomLines(f, tw))) wp.push(Float32Array.from(poly[0])); } }
  if (WL2) { const tw = mk(WL2.extent || 4096); for (const rng of WL2.feats) { const f = readFeature(WL2, rng); if (f.type !== 2 || f.props.brunnel === 'tunnel') continue; for (const line of geomLines(f, tw)) wl.push(line); } }
  const wet = (x, z) => { for (const p of wp) if (inPoly(x, z, p)) return true; for (const l of wl) for (let i = 0; i + 3 < l.length; i += 2) { const ax = l[i], az = l[i + 1], ex = l[i + 2] - ax, ez = l[i + 3] - az, q = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez || 1))); if (Math.hypot(ax + ex * q - x, az + ez * q - z) < 4) return true; } return false; };
  /* Runde 79 (Hamburg Elbtunnel south portal: in Google the A7 sinks into a walled trough and dives under; in the game the lanes ran on
     at ground level and stopped in the open): every road/rail tunnel end that is a portal (a surface road or track goes on there, inside
     this tile) gets a one-sided trough down to the tunnel (6 m road, 7 m rail, 4.5 % ramp) - the ground over the tunnel stays */
  { const tc0 = mk(4096)(0, 0), tc1 = mk(4096)(4096, 4096), bx0 = Math.min(tc0[0], tc1[0]), bx1 = Math.max(tc0[0], tc1[0]), bz0 = Math.min(tc0[1], tc1[1]), bz1 = Math.max(tc0[1], tc1[1]);
    const surf = [], tun = []; for (const rng of L.feats) { const f = readFeature(L, rng); if (f.type !== 2 || !ROAD[f.props.class]) continue; const r = f.props.class === 'rail' || f.props.class === 'transit', T = f.props.brunnel === 'tunnel' ? tun : surf; for (const line of geomLines(f, toL)) T.push([line[0], line[1], r], [line[line.length - 2], line[line.length - 1], r]); }
    /* Runde 94 (phone test Bielefeld Herforder Strasse: a 7 m trench in the street over the Stadtbahn station under the main station):
       a portal needs a surface piece OF THE SAME KIND going on (rail after a rail tunnel, road after a road tunnel) - a street that
       happens to end above a tunnel joint (stations, layer changes) does not count. */
    for (const rng of L.feats) { const f = readFeature(L, rng), cls = f.props.class; if (f.type !== 2 || f.props.brunnel !== 'tunnel' || !ROAD[cls] || /^(path|track|bridleway|pier|service)$/.test(cls)) continue; /* Runde 388c: service ways in a tunnel are garage and delivery ramps - no trough */
      const rail = cls === 'rail' || cls === 'transit', D = rail ? 7 : 6, w = ROAD[cls][0];
      const major = /^(motorway|trunk|primary|secondary|tertiary|rail|transit)$/.test(cls);
      for (const line of geomLines(f, toL)) { if (line.length < 4) continue; let len = 0; for (let i = 0; i + 3 < line.length; i += 2) len += Math.hypot(line[i + 2] - line[i], line[i + 3] - line[i + 1]);
        if (len < (major || LASER() ? 30 : 80)) continue; // building passages and short covered ways are mapped as tunnels too: no trough there (Runde 443: on the laser terrain a trough is only dug where the ground climbs to the portal - a passage under a house has none)
        for (const k of [0, 1]) { const px = k ? line[line.length - 2] : line[0], pz = k ? line[line.length - 1] : line[1], qx = k ? line[line.length - 4] : line[2], qz = k ? line[line.length - 3] : line[3];
          PST.cand++; if (px < bx0 || px > bx1 || pz < bz0 || pz > bz1) { PST.edge++; continue; } // clipped at the tile edge: no portal here
          if (!surf.some(e => e[2] === rail && Math.hypot(e[0] - px, e[1] - pz) < 8)) { PST.nosurf++; continue; } // no surface piece of this kind goes on: no portal
          const l = Math.hypot(qx - px, qz - pz) || 1; const tr = cls === 'transit', Dp = tr ? 6 : D; /* Runde 94: light rail ramps are steeper (7 %) and shallower than main-line or road ramps (Bielefeld Herforder Strasse ~90 m) */ const lz = LASER(); let Dl = .01, Rl = 0, X0 = px, Z0 = pz; if (lz && !rail) { /* streets only: a track tunnel leaves its trench, which the laser shows (Runde 426) */ /* Runde 443 (Nutzer, Koeln Konrad-Adenauer-Ufer against Google Earth: the street runs level through arched portals into the tunnel under the raised track field of the main station; in the game it climbed 3-4 m up the green dam face - the laser blurs the vertical portal wall into a slope, and the mapped tunnel begins half way up it): where the ground climbs towards and on into a portal, the trough takes the street down to the ground before the climb - its deepest point where the climb ends (at most 12 m into the tunnel: the slope face of the dam, not the track field on top), depth the rise there over the lowest ground 8-40 m out (at most 6 m, rail 7 m), running out where the climb begins */
            const ux0 = (qx - px) / l, uz0 = (qz - pz) / l; let gb = Infinity, sb = 0; for (let s = 8; s <= 40; s += 2) { const g = hAt(px - ux0 * s, pz - uz0 * s); if (g < gb) { gb = g; sb = s; } }
            let In = 0, gI = hAt(px, pz); for (let s = 1; s <= 12; s++) { const g = hAt(px + ux0 * s, pz + uz0 * s); if (g - gI < .15 || g - gb > Dp) break; In = s; gI = g; }
            if (gI - gb > .5) { Dl = Math.min(Dp, gI - gb); let r = 4; while (r < sb && hAt(px - ux0 * r, pz - uz0 * r) > gb + .3) r += 2; Rl = Math.max(r + In, Dl / .3); X0 = px + ux0 * In; Z0 = pz + uz0 * In; } }
          out.push({ x: X0, z: Z0, ux: (qx - px) / l, uz: (qz - pz) / l, hw: Math.min(w, 8) / 2 + 1.2 + (Rl ? RAS_G : 0) /* Runde 443: on the 4 m raster ground a grid cell across the trough edge rose over the road's edge - one cell wider */, F: -0.01, R: Rl || Dp / (tr ? .07 : .045), D: lz ? Dl : Dp, portal: 1, w: Math.min(w, 8), cls, lz, mx: px, mz: pz }); /* Runde 426 (Hamburg Hauptbahnhof, S-Bahn portals: the laser terrain already shows the open ramp down to the tunnel mouth - the trough dug on top made it 4 m deeper, and the track beside it fell into it): on the laser terrain no trough is dug at a portal, only its frame stands at the mouth */ /* (at most 2 lanes per tube + walls: the default 12 m width cut into service roads) */ } } } }
  /* R5 (Berlin Dreieck Funkturm): a street that crosses a tunnel approach right at the portal runs over the tunnel mouth - the portal
     moves back behind it, so the street stays on solid ground.
     R6: a railway/motorway trough (Runde 53) is not dug where another street runs inside it at ground level (Berlin Halenseestrasse
     beside the tracks dropped 4.5 m) */
  { const surfL = []; for (const rng of L.feats) { const f = readFeature(L, rng), cls = f.props.class; if (f.type !== 2 || f.props.brunnel || !ROAD[cls] || /^(rail|transit|pier)$/.test(cls)) continue;
      for (const line of geomLines(f, toL)) surfL.push({ line, w: ROAD[cls][0], cls }); }
    const crossS = (d, own) => { let best = null; for (const o of surfL) { if (o.line === own) continue; const M = o.line;
        if (Math.hypot(M[0] - d.x, M[1] - d.z) < 3 || Math.hypot(M[M.length - 2] - d.x, M[M.length - 1] - d.z) < 3) continue; // the approach road itself
        /* Runde 446 (Nutzer, Köln Gulliver-Tunnel: the street climbed the dam - its portal had been dropped): since Runde 443 the trough may begin
           up to 12 m inside the mapped tunnel; the streets meeting the 5 m approach at its outer end then counted as crossing the trough and
           pushed the portal out. Streets that begin or end within 8 m of the mapped tunnel end join the approach, they do not cross it */
        if (d.mx !== undefined && (Math.hypot(M[0] - d.mx, M[1] - d.mz) < 8 || Math.hypot(M[M.length - 2] - d.mx, M[M.length - 1] - d.mz) < 8)) continue;
        for (let j = 0; j + 3 < M.length; j += 2) { const sl = Math.hypot(M[j + 2] - M[j], M[j + 3] - M[j + 1]); if (sl > .5 && Math.abs(((M[j + 2] - M[j]) * d.ux + (M[j + 3] - M[j + 1]) * d.uz) / sl) > .8) continue; /* Runde 94 (Herforder Strasse: Stadtbahn ramp in the middle of the street): a road running ALONG the trough does not cross it */
          for (let q = 0; q <= 1; q += .1) { const x = M[j] + (M[j + 2] - M[j]) * q, z = M[j + 1] + (M[j + 3] - M[j + 1]) * q, t = Math.abs(dipT(d, x, z)), sd = dipS(d, x, z);
          if (t < d.hw && sd > -d.R && sd < 6 && (best === null || sd > best.s)) best = { s: sd, w: o.w }; } } } return best; };
    for (const d of out) { if (!d.portal) continue; const c = crossS(d, null); if (!c) continue; const back = Math.min(0, c.s - c.w / 2 - 1.5); if (back < -d.R * .6) { d.drop = 1; PST.r5++; continue; }
      d.x += d.ux * back; d.z += d.uz * back; }
    // R7: a portal trough beside another road at ground level (a ramp diving under next to the motorway) is narrowed to stay clear of it
    const portalPts = out.filter(d => d.portal).flatMap(d => d.mx !== undefined ? [[d.x, d.z], [d.mx, d.mz]] : [[d.x, d.z]]); /* Runde 446: the mapped tunnel end too */
    for (const d of out) { if (!d.portal || d.drop) continue; let minT = Infinity;
      for (const o of surfL) { const M = o.line; let inside = 0, centre = 0, tmin = Infinity;
        if (portalPts.some(p => Math.hypot(M[0] - p[0], M[1] - p[1]) < 8 || Math.hypot(M[M.length - 2] - p[0], M[M.length - 1] - p[1]) < 8)) continue; // the ramp of the other direction: one wide trough together
        if (o.w < 4) continue; // footpaths and narrow service ways beside a ramp: cut off by the trough wall (stairs/ramps in reality)
        if (o.cls === d.cls || (/^(motorway|trunk)$/.test(o.cls) && /^(motorway|trunk)$/.test(d.cls))) { let par = 0, nn = 0; for (let j = 0; j + 3 < M.length; j += 2) { const ex = M[j + 2] - M[j], ez = M[j + 3] - M[j + 1], l = Math.hypot(ex, ez); if (l < .1) continue; nn++; if (Math.abs(ex * d.ux + ez * d.uz) / l > .9) par++; } if (nn && par / nn > .6) continue; } // parallel carriageways/tubes of the same road: one trough
        for (let j = 0; j + 3 < M.length; j += 2) { const L2 = Math.hypot(M[j + 2] - M[j], M[j + 3] - M[j + 1]), m = Math.max(1, Math.ceil(L2 / 3));
          for (let q = 0; q <= m; q++) { const x = M[j] + (M[j + 2] - M[j]) * q / m, z = M[j + 1] + (M[j + 3] - M[j + 1]) * q / m, t = Math.abs(dipT(d, x, z)); if (t < d.hw + o.w / 2 && dipProfile(d, dipS(d, x, z)) > 1) { inside++; if (t < 1.5) centre++; tmin = Math.min(tmin, t - o.w / 2); } } }
        if (inside >= 3 && centre < inside * .5) minT = Math.min(minT, tmin); } // not the approach road (that one runs down the middle)
      if (minT < d.hw) { const need = Math.min(d.w / 2 + .2, 1.8); if (minT - .2 < need) { d.drop = 1; PST.r7++; } else d.hw = minT - .2; } } // only a wall between the ramp and the lanes beside it (Munich Prinzregentenstrasse)
    for (const d of out) { if (!d.cut) continue; let n = 0; for (const o of surfL) { if (/^(motorway|trunk)$/.test(d.cls) && /^(motorway|trunk|path|track|bridleway)$/.test(o.cls)) continue; /* Runde 84 (Essen A40): a footway beside the motorway does not cancel its trough */ const M = o.line; for (let j = 0; j + 3 < M.length; j += 2) { const L2 = Math.hypot(M[j + 2] - M[j], M[j + 3] - M[j + 1]), m = Math.max(1, Math.ceil(L2 / 3));
          if (L2 > .5 && Math.abs(((M[j + 2] - M[j]) * d.ux + (M[j + 3] - M[j + 1]) * d.uz) / L2) < .8) continue; // Runde 87: a line ACROSS the trough passes under or over it (level crossings: see joined) - only streets running along inside count
          for (let q = 0; q <= m; q++) { const x = M[j] + (M[j + 2] - M[j]) * q / m, z = M[j + 1] + (M[j + 3] - M[j + 1]) * q / m; if (Math.abs(dipT(d, x, z)) < d.hw - 1 && dipProfile(d, dipS(d, x, z)) > 1.5) n++; } } }
      if (n >= 4) d.drop = 1; } }
  /* Runde 87 (Bremen: the A1, A27 and A281 stayed level under every railway bridge - a drainage ditch runs beside the motorway in the
     marsh, 10 m from the centre line, and "never dig next to water" dropped each trough): a motorway or railway trough has walls, water
     beside it does not matter - only water across its centre line (a river, a canal; wet() adds 4 m around streams) */
  return out.filter(d => { if (d.drop) return false; if (d.portal) return true; const tw = d.cut && !d.hump ? 0 : d.hw + 3; for (let s = -d.F - d.R; s <= d.F + d.R; s += 4) for (let t = -tw; t <= tw; t += 3) if (wet(d.x + d.ux * s - d.uz * t, d.z + d.uz * s + d.ux * t)) return false; return true; });
}
/* Runde 323 (Nutzer: "Es darf nicht so lange laden"; first visit Kassel: up to 10.5 s per tile before it was built - the eight neighbour
   tiles were fetched one after the other): the neighbours are fetched and prepared at the same time; a tile fetched once is shared by the
   steps that need it (troughs, quays) and by tiles loading at the same time */
const NBL = new Map(); // 'tx/ty' -> Promise of decoded layers (a few, recent)
function nbLayers(x, y) { const k = x + '/' + y; let p = NBL.get(k); if (p) { NBL.delete(k); NBL.set(k, p); return p; }
  p = (async () => { const url = tilesUrl.replace('{z}', Z).replace('{x}', x).replace('{y}', y); let buf = await cget(url); if (!buf) { buf = await (await fetchOk(url)).arrayBuffer(); cput(url, buf); } return decodeMVT(buf); })();
  p.catch(() => NBL.delete(k)); NBL.set(k, p); while (NBL.size > 24) NBL.delete(NBL.keys().next().value); return p; }
const dipsPend = new Map();
function aroundEach(tx, ty, ownLayers, done, pend, margin, work) { const jobs = [];
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) { const k = (tx + dx) + '/' + (ty + dy); if (done.has(k)) continue; if (pend.has(k)) { jobs.push(pend.get(k)); continue; }
    const job = (async () => { try { const layers = dx === 0 && dy === 0 ? ownLayers : await nbLayers(tx + dx, ty + dy);
        const n = 1 << Z, cx = (tx + dx + .5) / n * WORLD - HALF, cy = HALF - (ty + dy + .5) / n * WORLD, half = WORLD / n / 2;
        await ensureTerrain(lx(cx - half - margin), lz(cy + half + margin), lx(cx + half + margin), lz(cy - half - margin));
        if (!done.has(k)) { work(layers, tx + dx, ty + dy, k); done.add(k); } } catch (e) { } finally { pend.delete(k); } })();
    pend.set(k, job); jobs.push(job); }
  return Promise.all(jobs); }
async function dipsAround(tx, ty, ownLayers) {
  if (TERRAIN_ON) try { const n = 1 << Z, X0 = (tx - 1) / n * WORLD - HALF, X1 = (tx + 2) / n * WORLD - HALF, Y0 = HALF - (ty + 2) / n * WORLD, Y1 = HALF - (ty - 1) / n * WORLD; await ensureTerrain(lx(X0), lz(Y1), lx(X1), lz(Y0)); await Promise.all([dammFor(lx(X0), lz(Y1), lx(X1), lz(Y0)), hoehenFor(lx(X0), lz(Y1), lx(X1), lz(Y0))]); } catch (e) { } /* Runde 331 */
  await aroundEach(tx, ty, ownLayers, dipsDone, dipsPend, 50, (layers, x, y) => { for (const d of detectDips(layers, x, y)) addDip(d); });
}
const PST = { cand: 0, edge: 0, nosurf: 0, r5: 0, r7: 0 }; self.PST = PST; // (debug: self.PST counts candidates and why portals were left out)
const PENDR = []; // ramp ends handed over at tile borders (Runde 79)
/* Runde 291 (Nutzer: solve the bridge seam): bridge chains of every built tile, so a bridge cut by a tile edge is completed with its
   neighbour's piece and both tiles compute ONE deck profile for the whole bridge. key 'tx/ty' -> { chains: [{ pts, up }], with: Set of keys merged } */
const BRG = new Map();
/* Runde 359 (Nutzer: houses reach into the streets; measured: the LoD2 houses come after the streets, the map tiles hold few outlines there):
   the ground plans of every LoD2 house loaded so far (8 m cells, houses over 2.5 m), and per map tile the street lines that the house gap
   may narrow. When a LoD2 tile arrives and a built tile's streets run into its houses, that tile is built once more (gassenRebuild). */
const L2HS = new Map(), GASSC = new Map();
function l2Houses(collide, tid) { let n = 0; for (let i = 0; i < collide.length;) { if (collide[i] < 0) { const k = -collide[i], p = collide.slice(i + 3, i + 3 + k * 2); if (collide[i + 1] - collide[i + 2] >= 2.5) { let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; for (let j = 0; j < p.length; j += 2) { a = Math.min(a, p[j]); b = Math.max(b, p[j]); c = Math.min(c, p[j + 1]); d = Math.max(d, p[j + 1]); } const it = { p: Float32Array.from(p), a, b, c, d, t: tid, top: collide[i + 1], rf: 1 }; l2Put(it); if (CAP) CAP.l2.push(it); else if (MAINREC) MAINREC.l2.push(it); } i += 3 + k * 2; continue; } /* a roof face (Runde 479), no house - kept for the hidden-part test (Runde 484), not for the street gaps */ const k = collide[i], top = collide[i + 1], base = collide[i + 2], p = collide.slice(i + 3, i + 3 + k * 2); i += 3 + k * 2; if (top - base < 2.5) continue;
    let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; for (let j = 0; j < p.length; j += 2) { a = Math.min(a, p[j]); b = Math.max(b, p[j]); c = Math.min(c, p[j + 1]); d = Math.max(d, p[j + 1]); }
    const it = { p: Float32Array.from(p), a, b, c, d, t: tid, top }; n++; l2Put(it); if (CAP) CAP.l2.push(it); else if (MAINREC) MAINREC.l2.push(it); }
  if (L2HS.size > 400000) { L2HS.clear(); L2T.clear(); if (CAP) CAP.l2clr = 1; else if (MAINREC) MAINREC.l2clr = 1; } return n; }
const PHID = { n: 0 }; /* Runde 484: parts left out inside LoD2 houses */ const L2T = new Set(); /* Runde 481: the LoD2 tiles whose houses are known here */
function l2Put(it) { if (it.t != null) L2T.add(it.t); for (let x = Math.floor(it.a / 8); x <= Math.floor(it.b / 8); x++) for (let z = Math.floor(it.c / 8); z <= Math.floor(it.d / 8); z++) { const q = x * 100003 + z; let l = L2HS.get(q); if (!l) L2HS.set(q, l = []); l.push(it); } }
function l2In(x, z, tid) { for (const it of (L2HS.get(Math.floor(x / 8) * 100003 + Math.floor(z / 8)) || [])) if (!it.rf && (tid == null || it.t === tid) && x >= it.a && x <= it.b && z >= it.c && z <= it.d && inPoly(x, z, it.p)) return true; return false; }
/* edge samples of a street ribbon (every 2 m, both edges 0.3 m inside) that lie in a LoD2 house */
function l2Hits(line, w, tid) { let h = 0; for (let i = 0; i + 3 < line.length; i += 2) { const x0 = line[i], z0 = line[i + 1], L = Math.hypot(line[i + 2] - x0, line[i + 3] - z0); if (L < .1) continue; const ux = (line[i + 2] - x0) / L, uz = (line[i + 3] - z0) / L, o = w / 2 - .3;
    for (let t = 1; t < L; t += 2) { const x = x0 + ux * t, z = z0 + uz * t; if (l2In(x - uz * o, z + ux * o, tid)) h++; if (l2In(x + uz * o, z - ux * o, tid)) h++; } } return h; }
/* Runde 423 (Ladezeiten gemessen: 5 map tiles were built 12 times in 15 s, all 7 extra builds from here): when the LoD2 tiles around a
   map tile arrive one after the other, the tile was built again for each of them. Now the rebuild waits while another LoD2 tile that
   touches the map tile is still on its way, and is done once for all of them (at the latest after 20 s) */
function l2Pending(k, tid) { const [tx, ty] = k.split('/').map(Number), n = 1 << Z, cx = (tx + .5) / n * WORLD - HALF, cy = HALF - (ty + .5) / n * WORLD, h = WORLD / n / 2 + 1100; /* LoD2 tiles reach ~800 m from their centre */
  for (const [id, l] of lod2) if (id !== tid && l.state === 'loading' && Math.abs(l.tile.cx - cx) < h && Math.abs(l.tile.cy - cy) < h) return true; return false; }
function gassenRebuild(tid, flush, only) { for (const [k, C] of GASSC) { if (only && k !== only) continue; const r = mvt.get(k); if (!r || r.state !== 'ready') continue;
    if (!r.l2Wait) { if (tid == null || (r.l2Re || (r.l2Re = new Set())).has(tid) || r.l2Re.size >= 4) continue;
      /* Runde 481 (Ladezeit, Köln: the first tile was built a second time 5 s after the start - 4 s of work for nothing): only the houses of
         the LoD2 tile that just came count. A street that still touched houses known at its build (the fit could not avoid them) made every
         later LoD2 tile, wherever it lay, rebuild the map tile */
      let hit = 0; for (const [line, w] of C) if (l2Hits(line, w, tid) >= 3 || l2Hits(line, w + 8, tid) >= 6) hit++;
      if (!hit) continue; /* Runde 361: houses along the front strip too (paving) */
      r.l2Re.add(tid); }
    if (!flush && l2Pending(k, tid)) { if (!r.l2Wait) { r.l2Wait = true; setTimeout(() => gassenRebuild(null, true), 20000); } continue; }
    r.l2Wait = false; r.state = 'loading'; post({ type: 'info', msg: 'Nachbau ' + k + ': 3D-Häuser ' + (tid != null ? 'l:' + tid : 'nach Wartezeit') }); /* Runde 518: every rebuild names its reason in the log */ const [tx, ty] = k.split('/').map(Number), n = 1 << Z, hs = WORLD / n / 2, at = [(tx + .5) / n * WORLD - HALF, HALF - (ty + .5) / n * WORLD];
    /* Runde 423: ranked like a first build, but behind missing ground nearby (a hole is worse than a street running into a house) */
    enqueue({ kind: 'Karte', prio: (pos ? jobDist({ at, hs }, pos.X, pos.Y, pos.AX || pos.X, pos.AY || pos.Y) * O.c : 0) - 100, at, hs, base: -100, dropDist: () => 1e9, rec: r, run: () => loadMVT(r, k) }); } }
function brRebuild(from, k) { const r = mvt.get(k); if (!r || r.state !== 'ready') return; const m = r.brFrom || (r.brFrom = new Map()), n = m.get(from) || 0; if (n >= 3) return; /* at most 3 times per pair: no ping-pong */ m.set(from, n + 1); r.state = 'loading'; post({ type: 'info', msg: 'Nachbau ' + k + ': Brückenhöhen von ' + from }); enqueue({ kind: 'Karte', rec: r, prio: -300, run: () => loadMVT(r, k) }); }
function pendRebuild(from, n0) { // a neighbour that is already built gets rebuilt once, so it carries the ramp on
  const n = 1 << Z, done = new Set();
  for (let i = n0; i < PENDR.length; i++) { const e = PENDR[i]; if (e.from !== from) continue; const l = Math.hypot(e.dx, e.dz) || 1, x = e.p[0] + e.dx / l * 20, z = e.p[1] + e.dz / l * 20;
    const X = x / O.c + O.X0, Y = -z / O.c + O.Y0, tx = Math.floor((X + HALF) / WORLD * n), ty = Math.floor((HALF - Y) / WORLD * n), k = tx + '/' + ty;
    if (k === from || done.has(k)) continue; done.add(k); const r = mvt.get(k);
    if (r && r.state === 'ready' && !(r.rampFrom || (r.rampFrom = new Set())).has(from)) { r.rampFrom.add(from); r.state = 'loading'; post({ type: 'info', msg: 'Nachbau ' + k + ': Rampe von ' + from }); enqueue({ kind: 'Karte', rec: r, prio: -300, run: () => loadMVT(r, k) }); } } }
let BAU = Promise.resolve(); function bauSperre() { let rel; const p = new Promise(r => { rel = r; }), prev = BAU; BAU = prev.then(() => p); return prev.then(() => rel); }
/* ================================================================ Runde 463: worker pool (Nutzer: "in sinnvoller Reihenfolge beides umsetzen")
   Map tiles are built by pool workers (copies of this worker) at the same time. A tile build adds to stores that later builds (and the LoD2
   pass here) read: street cells, footprints, bridge points, water cells, ramps handed over, water levels at the edges, troughs, station points,
   mills, stadium pitches, street candidates. What one build added (a "unit", recorded by capStart/capEnd) goes to the main worker, which takes it
   in and hands it on to every pool worker; what the main worker adds itself (LoD2 houses and colours) and drops go the same way. Neighbouring
   tiles are never built at the same time, so every build sees its neighbours as in a build one after another (in some order - the code
   tolerates any order: lvStitch, pendRebuild). Runde 505: until the world is free they may, and are built again after (see PAR). */
let CAP = null, MAINREC = null, POOLIDX = 0, PSEQ = 0;
const POOLW = [], PBUSY = new Map(), PWAIT = [], KOMPW = new Map(), L2DONE = [], GOW = new Map();
const PSETS = () => ({ roadGrid, DRVG, wetCells, castleAreas }), PMAPS = () => ({ PLATP, RAILP, MILLS, STADP, GASSC });
function capStart() { const c = { sets: {}, maps: {}, fp: [], cg: [], bg: [], l2: [], dips: DIPS.size, pend: PENDR.length, lvc: LVC.slice() };
  for (const [k, v] of Object.entries(PSETS())) c.sets[k] = v.size; for (const [k, v] of Object.entries(PMAPS())) c.maps[k] = new Map(v); CAP = c; return c; }
function tailOf(it, n0) { const o = []; let i = 0; for (const v of it) if (i++ >= n0) o.push(v); return o; }
function capEnd(c) { if (CAP === c) CAP = null; const u = { sets: {}, maps: {} };
  for (const [k, v] of Object.entries(PSETS())) { const t = tailOf(v, c.sets[k]); if (t.length) u.sets[k] = typeof t[0] === 'number' ? Float64Array.from(t) : t; }
  for (const [k, v] of Object.entries(PMAPS())) { const b = c.maps[k], t = []; for (const [kk, x] of v) if (b.get(kk) !== x) t.push([kk, k === 'GASSC' ? Array.from(x) : x]); if (t.length) u.maps[k] = t; }
  if (c.fp.length) u.fp = c.fp.filter(it => { const a = fpgrid.get(gkey(Math.floor(it.minx / CELL), Math.floor(it.minz / CELL))); return a && a.includes(it); }); /* minus the ones the build dropped again (nestedParts) */
  if (c.cg.length) u.cg = c.cg; if (c.bg.length) u.bg = Float64Array.from(c.bg); if (c.l2.length) u.l2 = c.l2; if (c.l2clr) u.l2clr = 1;
  if (DIPS.size > c.dips) u.dips = tailOf(DIPS.values(), c.dips); if (PENDR.length > c.pend) u.pend = PENDR.slice(c.pend);
  { const t = LVC.filter(e => !c.lvc.includes(e)); if (t.length) u.lvc = t; } return u; }
function capApply(u) { const c0 = CAP, m0 = MAINREC; CAP = null; MAINREC = null;
  try { if (u.drop) { gridRemove(i => i.tile === u.drop); gRemove(fpgrid, i => i.tile === u.drop); }
    for (const [k, t] of Object.entries(u.sets || {})) { const S = PSETS()[k]; for (const v of t) S.add(v); }
    for (const [k, t] of Object.entries(u.maps || {})) { const M = PMAPS()[k]; for (const [kk, x] of t) M.set(kk, x); }
    if (u.fp) for (const it of u.fp) gAdd(fpgrid, it); if (u.cg) for (const it of u.cg) gridAdd(it); if (u.bg) for (let i = 0; i < u.bg.length; i += 2) bgAdd(u.bg[i], u.bg[i + 1]);
    if (u.l2clr) { L2HS.clear(); L2T.clear(); } if (u.l2) for (const it of u.l2) l2Put(it); if (u.dips) for (const d of u.dips) addDip(d); if (u.pend) for (const e of u.pend) PENDR.push(e); if (u.lvc) for (const e of u.lvc) lvcPut(e); }
  finally { CAP = c0; MAINREC = m0; } }
function poolLight(u) { if (!u.fp) return u; return Object.assign({}, u, { fp: u.fp.map(it => { const o = Object.assign({}, it); delete o.G; return o; }) }); } /* footprints without their geometry bucket */
function poolUnit(u, from) { if (!POOLW.length) return; if (!u.drop) poolFlushMain(); u.w = from || 0; const L = poolLight(u); for (const W of POOLW) if (!W.dead) W.w.postMessage({ type: 'punit', u: L }); }
function poolFlushMain() { const r = MAINREC; if (!r || !(r.fp.length || r.cg.length || r.l2.length || r.l2clr)) return; MAINREC = { fp: [], cg: [], l2: [] };
  const u = { w: 0 }; if (r.fp.length) u.fp = r.fp; if (r.cg.length) u.cg = r.cg; if (r.l2.length) u.l2 = r.l2; if (r.l2clr) u.l2clr = 1; const L = poolLight(u); for (const W of POOLW) if (!W.dead) W.w.postMessage({ type: 'punit', u: L }); }
function poolSize(m) { const q = m.pool; if (q !== null && q !== undefined && q !== '' && isFinite(+q)) return Math.max(0, Math.min(6, Math.round(+q)));
  const hc = (self.navigator && navigator.hardwareConcurrency) || 2, mem = (self.navigator && navigator.deviceMemory) || 8; let k = hc >= 8 ? 3 : hc >= 6 ? 2 : hc >= 4 ? 1 : 0; if (mem <= 4) k = Math.min(k, 1); return k; }
function poolStart(n) { if (HELFER || POOLW.length || !n || !INITMSG || !tilesUrl) return; MAINREC = { fp: [], cg: [], l2: [] };
  for (let i = 1; i <= n; i++) { let w; try { w = new Worker(helferUrl()); } catch (e) { break; } const W = { w, idx: i, busy: null, dead: false, fails: 0, wait: new Map() };
    w.onmessage = e => { const m = e.data; if (m && m.pgat) { BWAIT.push({ tx: m.tx, ty: m.ty, W, pid: m.pgat, t0: performance.now() }); buildKick(); return; } if (m && m.pid) { const f = W.wait.get(m.pid); if (f) { W.wait.delete(m.pid); f(m); } return; }
      if (m && m.type === 'bau' && m.l) { for (const [k, , txt] of m.l) { BAUL.set(k, txt); const r = mvt.get(k); if (r) r.step = true; if (r && r.arm) r.arm(); } waitFeed(); } /* Runde 507: a step of the build feeds the watchdog */
      post(m); }; /* everything else (notes, warnings): on to the game */
    w.onerror = e => { post({ type: 'warn', msg: 'Pool-Worker ' + i + ': ' + (e.message || e) }); };
    w.postMessage({ type: 'pinit', init: INITMSG, tilesUrl, idx: i }); POOLW.push(W); }
  /* what was built before the pool started: as one unit */ }
function poolNear(tx, ty) { for (const k of PBUSY.keys()) { const [x, y] = k.split('/').map(Number); if (Math.abs(x - tx) <= 1 && Math.abs(y - ty) <= 1) return true; } return false; }
/* Runde 481 (Ladezeit: the second start tile fetched its data only after its neighbour was built - on the phone seconds of downloads in a
   row with the build): a tile takes a pool worker at once and gathers there (downloads, sources, troughs: no store a build writes is read);
   only its BUILD waits while a neighbour builds (PBUSY = tiles being built). The ranking and the protection of a waiting higher-ranked
   tile hold for the builds as before; free workers go first to tiles that may build at once, the rest gather ahead for blocked ones */
const BWAIT = [];
/* Runde 505 (Nutzer-Protokoll Berlin Luisenstrasse, Handy: Welt frei nach 42 s): the start lay at the corner of four tiles; neighbours never
   build at the same time, so all four came one after another (~10 s each on the phone) while two pool workers idled. Until the world is
   free (and again after a jump) neighbours may build at once. Each such build does not see its neighbour's stores; once the world is free,
   every tile that was built blind to a neighbour finished before it is built again (then it sees it - the order of a build one after
   another: the first finished stays, the later ones follow). PAR: parallel allowed; BLIND: tile -> neighbours built at the same time;
   FINO: finish order; PARRE: tiles to build again. A rebuild waits while a neighbour still waits for its first build (it would hold that
   tile back - Bielefeld: the fourth start tile came 14 s late behind two rebuilds) */
let PAR = true, FINN = 0; const BLIND = new Map(), FINO = new Map(), PARRE = new Set();
const adjK = (a, b) => { const [ax, ay] = a.split('/').map(Number), [bx, by] = b.split('/').map(Number); return a !== b && Math.abs(ax - bx) <= 1 && Math.abs(ay - by) <= 1; };
function blindAdd(a, b) { let s = BLIND.get(a); if (!s) BLIND.set(a, s = new Set()); s.add(b); }
function parDone(key) { FINO.set(key, ++FINN); const b = BLIND.get(key); BLIND.delete(key); if (b) { let need = false; for (const k of b) if (FINO.get(k) < FINO.get(key)) need = true; if (need) PARRE.add(key); } if (!PAR && PARRE.size) parFlush(); }
const firstDue = key => { const [x, y] = key.split('/').map(Number); for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { if (!a && !b) continue; const k = (x + a) + '/' + (y + b), r = mvt.get(k); if (r && r.state === 'loading' && !FINO.has(k)) return true; } return false; };
function parFlush() { const go = []; for (const key of PARRE) { const r = mvt.get(key); if (!r || r.state !== 'ready') { PARRE.delete(key); continue; } if (firstDue(key)) continue; PARRE.delete(key); go.push(key); r.state = 'loading'; enqueue({ kind: 'Karte', rec: r, prio: -300, run: () => loadMVT(r, key) }); }
  if (go.length) post({ type: 'info', msg: 'Nachbau gleichzeitig gebauter Kacheln: ' + go.join(' ') }); }
function parSet(on) { PAR = !!on; if (!PAR) { parFlush(); buildKick(); brVerifyKick(); } }
function poolRank(L) { if (pos && L.length > 1) { const n = 1 << Z, d = q => { const cx = (q.tx + .5) / n * WORLD - HALF, cy = HALF - (q.ty + .5) / n * WORLD; return jobDist({ at: [cx, cy], hs: WORLD / n / 2 }, pos.X, pos.Y, pos.AX || pos.X, pos.AY || pos.Y); };
    L.sort((a, b) => d(a) - d(b)); } }
function poolKick() { const live = POOLW.filter(W => !W.dead); if (!live.length) { while (PWAIT.length) PWAIT.shift().res(null); return; }
  poolRank(PWAIT); /* Runde 470: the nearest waiting tile first */
  const blocked = q => poolNear(q.tx, q.ty) || BWAIT.some(b => Math.abs(b.tx - q.tx) <= 1 && Math.abs(b.ty - q.ty) <= 1);
  for (const pass of [0, 1]) for (let i = 0; i < PWAIT.length; i++) { const W = live.find(w => !w.busy); if (!W) return; const q = PWAIT[i];
    if (pass === 0 && blocked(q)) continue;
    W.busy = q.tx + '/' + q.ty; PWAIT.splice(i--, 1); q.res(W); } }
function buildKick() { /* tiles still gathering on a worker rank too: a nearer one next to a gathered tile keeps its turn (Bielefeld: the
     neighbour came in first and built 4 s while the tile under the figure waited) */
  const L = BWAIT.slice(); for (const W of POOLW) if (!W.dead && W.busy && !PBUSY.has(W.busy) && !BWAIT.some(b => b.W === W)) { const [tx, ty] = W.busy.split('/').map(Number); L.push({ tx, ty, gath: true }); }
  poolRank(L); const held = [];
  for (const q of L) {
    if (q.gath) { if (!PAR) held.push(q); continue; }
    if (l2Hold(q)) { held.push(q); continue; } /* Runde 517 */
    if (!PAR && (poolNear(q.tx, q.ty) || held.some(h => Math.abs(h.tx - q.tx) <= 1 && Math.abs(h.ty - q.ty) <= 1))) { held.push(q); continue; } /* no tile next to a waiting higher-ranked one may start first */
    { const key = q.tx + '/' + q.ty; for (const k of PBUSY.keys()) if (adjK(k, key)) { blindAdd(key, k); blindAdd(k, key); } } /* Runde 505 */
    PBUSY.set(q.tx + '/' + q.ty, q.W); BWAIT.splice(BWAIT.indexOf(q), 1); poolFlushMain(); q.W.w.postMessage({ type: 'pgo', pid: q.pid }); } }
/* Runde 517 (Nutzer-Protokoll Handy v1199: every start tile built twice - its streets were laid before the LoD2 houses over it were known,
   the houses came 1-2 s later and the tile was built again, 9-14 s on the phone with a stutter at the end): a gathered tile starts its build
   only once the LoD2 tiles overlapping it are in, waiting at most 6 s (a slow or failing download must not hold the ground back) */
let L2KT = 0, UPDN = 0, L2PASS = 0;
function l2Hold(q) { if (self.GASSEN === false || WELT !== 'heute' || !q.t0) return false; const w = 6000 - (performance.now() - q.t0); if (w <= 0) return false;
  const n = 1 << Z, h = WORLD / n / 2 + 1100, cx = (q.tx + .5) / n * WORLD - HALF, cy = HALF - (q.ty + .5) / n * WORLD; const mr = mvt.get(q.tx + '/' + q.ty); let wait = !!(mr && mr.pass > L2PASS);
  if (!wait) for (const l of lod2.values()) if (!l.l2fertig && l.state !== 'failed' && Math.abs(l.tile.cx - cx) < h && Math.abs(l.tile.cy - cy) < h) { wait = true; break; }
  if (wait && !L2KT) L2KT = setTimeout(() => { L2KT = 0; buildKick(); }, Math.min(w, 1000) + 5); return wait; }
function poolRelease(W) { PBUSY.delete(W.busy); W.busy = null; for (let i = BWAIT.length - 1; i >= 0; i--) if (BWAIT[i].W === W) BWAIT.splice(i, 1); buildKick(); poolKick(); }
async function poolMVT(rec, key) {
  const W = await new Promise(res => { PWAIT.push({ tx: rec.tx, ty: rec.ty, res }); poolKick(); }); if (!W) return 'local'; if (rec.arm) rec.arm();
  let r; try {
    const kompP = TERRAIN_ON && WELT === 'heute' && sthStart() ? brKomp(rec.tx, rec.ty).catch(e => { post({ type: 'warn', msg: 'Brueckennetz ' + key + ': ' + e.message }); return null; }) : null;
    const pid = ++PSEQ, l2at = L2DONE.length; poolFlushMain();
    r = await new Promise((res, rej) => { const t = setTimeout(() => { W.wait.delete(pid); rej(new Error('keine Antwort')); }, 180000); W.wait.set(pid, m => { clearTimeout(t); if (m.err) rej(new Error(m.err)); else res(m); });
      W.w.postMessage({ type: 'pbau', pid, tx: rec.tx, ty: rec.ty });
      (kompP || Promise.resolve(null)).then(komp => { const brp = []; if (komp) for (const k of komp.keys()) if (k !== key && BRP.has(k)) brp.push([k, BRP.get(k)]); W.w.postMessage({ type: 'pkomp', pid, komp, brp }); }); });
    r.pn0 = PENDR.length; r.l2at = l2at; capApply(r.u); poolUnit(r.u, W.idx); W.fails = 0; parDone(key);
  } catch (e) { post({ type: 'warn', msg: 'Pool ' + key + ': ' + e.message + ' - hier gebaut' }); if (++W.fails >= 2) { W.dead = true; try { W.w.terminate(); } catch (e2) { } } return 'local'; }
  finally { poolRelease(W); }
  const out = r.out; for (const G of out.buckets.values()) Object.setPrototypeOf(G, Geo.prototype);
  if (mvt.get(key) !== rec) return; /* dropped meanwhile (watchdog, far away): its stores are in, nothing to show */
  mvtFinish(rec, key, out, r.pn0);
  if (self.GASSEN !== false) { const seen = new Set(r.l2seen || []); for (const tid of L2DONE.slice(r.l2at)) if (!seen.has(tid)) gassenRebuild(tid, false, key); } } /* Runde 517 (gemessen: a tile coming back rebuilt every OTHER built tile those houses touched, though they had been built with them): only this tile */ /* Runde 481: not for LoD2 tiles the pool worker already had when it began (they came while it fetched the sources) */ /* LoD2 houses that came while the tile was built elsewhere (as if they had come after it) */
function poolBufs(out) { const S = new Set(), add = o => { if (!o) return; for (const v of Object.values(o)) if (ArrayBuffer.isView(v) && v.buffer.byteLength) S.add(v.buffer); };
  add(out.ground); add(out.glow); add(out.bedg); add(out.poolw); add(out.parts); if (out.water) { add(out.water); add(out.water.field); } return [...S]; }
async function poolTask(m) { /* (in a pool worker) one map tile, gathered and built here like loadMVT */
  await quellen(); const rec = { tx: m.tx, ty: m.ty }, key = m.tx + '/' + m.ty;
  const kompP = new Promise(res => { const v = KOMPW.get(m.pid); if (v) { KOMPW.delete(m.pid); res(v); } else KOMPW.set(m.pid, res); })
    .then(k => { if (k.brp) for (const [kk, v] of k.brp) BRP.set(kk, v); return k.komp; });
  const G = await mvtGather(rec, key, kompP);
  bauZeit(key, 'Warte auf Bauplatz'); await new Promise(res => { GOW.set(m.pid, res); self.postMessage({ pgat: m.pid, tx: m.tx, ty: m.ty }); }); /* Runde 481: build only when no neighbour builds */
  const c = capStart(); let out, u; const l2seen = [...L2T];
  try { out = buildMVT(G.layers, rec.tx, rec.ty, G.l2, G.osm, G.komp ? { komp: G.komp } : null); } finally { u = capEnd(c); }
  bauZeit(key, 'Packe'); mvtPrep(out); bauZeitEnde(key); self.postMessage({ pid: m.pid, out, u, l2seen }, poolBufs(out));
  if (u.fp) for (const it of u.fp) delete it.G; } /* only the footprints stay here */
async function loadMVT(rec, key) {
  if (POOLW.length && !HELFER) { const r = await poolMVT(rec, key); if (r !== 'local') return; } /* Runde 463: built by a pool worker */
  const kompP = TERRAIN_ON && WELT === 'heute' && sthStart() ? brKomp(rec.tx, rec.ty).catch(e => { post({ type: 'warn', msg: 'Brueckennetz ' + key + ': ' + e.message }); return null; }) : null;
  const G = await mvtGather(rec, key, kompP);
  const pn0 = PENDR.length; let out, u = null; bauZeit(key, 'Warte auf Bauplatz'); const frei = await bauSperre(); if (rec.arm) rec.arm(); /* Runde 338: one tile at a time, until its ground is laid (by this worker and the helpers together) */
  try { const cp = POOLW.length ? capStart() : null; try { out = buildMVT(G.layers, rec.tx, rec.ty, G.l2, G.osm, G.komp ? { komp: G.komp } : null); } finally { if (cp) u = capEnd(cp); } if (out.groundJob) out.ground = await out.groundJob; } finally { frei(); }
  if (u) poolUnit(u);
  bauZeit(key, 'Packe'); mvtPrep(out); bauZeitEnde(key); mvtFinish(rec, key, out, pn0);
}
/* Runde 463: the gathering part of loadMVT (downloads, sources, troughs around) - the same in the main worker and in a pool worker */
/* Runde 480 (Nutzer, phone: the loading bar stood at 19 % for a long time, then ran to the end): a map tile is built in one piece of several
   seconds, and only its result moved the bar. Each tile now reports its steps (0..1 and what it does) - at most every 150 ms, always the
   newest step per tile; the loading panel moves the street step with them */
const BAUM = new Map(); let BAUT = 0;
const BAUL = new Map(); /* Runde 485: last step per tile, for the watchdog message */
const WAITR = new Set(); function waitFeed() { for (const r of WAITR) if (!r.step && r.arm) r.arm(); }
/* Runde 511 (Nutzer-Protokolle Handy v1173/v1176, Berlin: die erste Kachel erst nach 22-28 s, am PC nach 5 s): how long each step of a
   tile took, in the load log once the tile is built (the five longest steps over 0.2 s) - so a phone log says where the time goes */
const BZ = new Map();
function bauZeit(key, txt) { const t = performance.now(); let z = BZ.get(key); if (!z) BZ.set(key, z = { t0: t, t, txt, d: new Map() });
  else if (z.txt !== txt) { z.d.set(z.txt, (z.d.get(z.txt) || 0) + t - z.t); z.t = t; z.txt = txt; } }
function bauZeitEnde(key) { const z = BZ.get(key); if (!z) return; BZ.delete(key); const t = performance.now(); z.d.set(z.txt, (z.d.get(z.txt) || 0) + t - z.t);
  const L = [...z.d].filter(e => e[1] > 200).sort((a, b) => b[1] - a[1]).slice(0, 5);
  post({ type: 'info', msg: 'Bauzeit ' + key + ': ' + ((t - z.t0) / 1000).toFixed(1) + ' s (' + L.map(([n, v]) => n + ' ' + (v / 1000).toFixed(1)).join(' · ') + ')' }); }
function bauMeld(key, f, txt) { bauZeit(key, txt); BAUM.set(key, [f, txt]); BAUL.set(key, txt); if (!HELFER) { const r = mvt.get(key); if (r) r.step = true; if (r && r.arm) r.arm(); waitFeed(); } const t = performance.now(); if (t - BAUT < 150 && f < 1) return; BAUT = t; post({ type: 'bau', l: [...BAUM].map(([k, v]) => [k, v[0], v[1]]) }); BAUM.clear(); }
async function mvtGather(rec, key, kompP) {
  const url = tilesUrl.replace('{z}', Z).replace('{x}', rec.tx).replace('{y}', rec.ty);
  bauMeld(key, .02, 'Lade Kartenkachel'); let buf = await cget(url);
  if (!buf) { buf = await (await fetchOk(url)).arrayBuffer(); cput(url, buf); }
  bauMeld(key, .1, 'Hole Gelände, Häuser und Bäume'); let nQ = 0; const q = p => Promise.resolve(p).then(v => { bauMeld(key, .1 + .2 * ++nQ / 8, 'Hole Gelände, Häuser und Bäume'); return v; }); /* Runde 480 */
  // which LoD2 tiles touch this vector tile? (needed to know which fallback buildings to hold back)
  const n = 1 << Z, cx = (rec.tx + .5) / n * WORLD - HALF, cy = HALF - (rec.ty + .5) / n * WORLD;
  const half = WORLD / n / 2;
  /* Runde 423 (Ladezeiten: at a new place the sources came one after the other, and the bridge net of the neighbours - built in its own
     helper - only started after all of them): the bridge net starts first, the sources are fetched at the same time (they do not depend
     on each other: each one only fills its own store) */
  const [l2, , , osm, streets, trees, daemme, , bauwerke] = await Promise.all([
    q(lod2TilesNear(cx, cy, WORLD / n / 2 + 600).catch(() => [])),
    q(ensureZensus(lx(cx - half), lz(cy + half), lx(cx + half), lz(cy - half))),
    q(ensureTerrain(lx(cx - half - 50), lz(cy + half + 50), lx(cx + half + 50), lz(cy - half - 50))),
    q(osmFor(lx(cx - half), lz(cy + half), lx(cx + half), lz(cy - half))),
    q(strFor(lx(cx - half), lz(cy + half), lx(cx + half), lz(cy - half)).catch(() => [])),
    q(baumFor(lx(cx - half), lz(cy + half), lx(cx + half), lz(cy - half), mulberry(rec.tx * 31 + rec.ty))),
    q(TERRAIN_ON ? dammFor(lx(cx - half - 60), lz(cy + half + 60), lx(cx + half + 60), lz(cy - half - 60)).catch(() => []) : []),
    q(TERRAIN_ON ? hoehenFor(lx(cx - half - 60), lz(cy + half + 60), lx(cx + half + 60), lz(cy - half - 60)).catch(() => { }) : null), /* Runde 342 */ /* Runde 330 */
    q(bauFor(lx(cx - half - 400), lz(cy + half + 400), lx(cx + half + 400), lz(cy - half - 400)).catch(() => []))]); /* Runde 554: +400 m - a bridge reaching into the tile is matched as a whole */
  osm.streets = streets; osm.trees = trees; osm.daemme = daemme; osm.bauwerke = bauwerke || [];
  post({ type: 'info', msg: 'Baumkarte ' + key + ': ' + (osm.trees ? osm.trees.length / 2 + ' Baeume' : 'nicht verfuegbar') });
  const layers = decodeMVT(buf); await dipsAround(rec.tx, rec.ty, layers);
  if (WELT === 'mittel') await burgPrep(cx - half, cy - half, cx + half, cy + half); // Runde 154: castles and towns around this tile
  await Promise.all([WELT === 'heute' ? lhLoad() : null, WELT === 'heute' ? wsvLoad() : null, TERRAIN_ON ? pegLoad() : null]); /* Runde 244, 342, 454 */
  bauMeld(key, .32, 'Warte auf das Brückennetz'); const komp = kompP ? await kompP : null; /* Runde 340 */
  bauMeld(key, .34, 'Lese Straßen und Flächen'); return { layers, l2, osm, komp }; }
function mvtPrep(out) { if (out.prepped) return; out.prepped = true;
  const g = out.ground, gl = out.glow; chunkify(g, g.det); chunkify(gl, gl.det); quant8(g); quant8(gl);
  /* Runde 286: thin faces (det 2) as a per-corner flag for the ground shader - their corners are never shared with other faces */
  if (g.det) { const nv = g.pos.length / 3, th = new Uint8Array(nv), ix = g.idx; let any = 0; for (let t = 0; t < g.det.length; t++) if (g.det[t] === 2) { any = 1; for (let k = 0; k < 3; k++) th[ix ? ix[t * 3 + k] : t * 3 + k] = 255; } if (g.lat) for (const t of g.lat) for (let k = 0; k < 3; k++) th[ix ? ix[t * 3 + k] : t * 3 + k] = 128; /* Runde 555: lattice faces */ g.thin = any ? th : null; }
}
function mvtFinish(rec, key, out, pn0) {
  rec.state = 'ready'; rec.ever = 1; /* Runde 547 */ if (STALEB.delete(key)) setTimeout(() => { if (rec.state !== 'ready' || mvt.get(key) !== rec) return; rec.state = 'loading'; post({ type: 'info', msg: 'Nachbau ' + key + ': Brückenstücke veraltet' }); enqueue({ kind: 'Karte', rec, prio: -300, run: () => loadMVT(rec, key) }); }, 0); /* Runde 514: built with pieces found outdated meanwhile */ if (PENDR.length > pn0) pendRebuild(key, pn0); rec.buckets = out.buckets; rec.items = out.items;
  const g = out.ground, gl = out.glow;
  post({ type: 'ground', key: 'm:' + key, pos: g.pos, nor: g.nor, col: g.col, idx: g.idx || null, det: g.det, thin: g.thin || null, cidx: g.cidx, cinfo: g.cinfo, glow: gl, bea: out.bea, collide: out.collide, names: out.names, samples: out.samples, sqNames: out.sqNames, pedNames: out.pedNames, spawn: out.spawn, start: out.start, welt: out.welt, map: out.map, spr: out.spr, refl: out.refl, cars: out.cars, dips: out.dips, pass: out.pass, einr: out.einr, pools: out.pools, poolF: out.poolF, rails: out.rails, dz: out.dz, span: out.span, ramp: out.ramp, elev: out.elev, gtex: out.gtex }, [...(out.gtex ? [out.gtex.img.buffer] : []), ...(g.idx ? [g.idx.buffer] : []), g.pos.buffer, g.nor.buffer, g.col.buffer, g.cidx.buffer, g.cinfo.buffer, gl.pos.buffer, gl.nor.buffer, gl.col.buffer, gl.cidx.buffer, gl.cinfo.buffer, out.spr.buffer, out.refl.buffer, out.cars.buffer]);
  if (out.water) { const w = out.water, f = w.field; if (f) f.S = out.waterS;
    { const tr = [w.pos.buffer, w.nor.buffer, w.col.buffer]; if (f) { tr.push(f.data.buffer); if (f.bed) tr.push(f.bed.buffer); if (f.flow) tr.push(f.flow.buffer); if (f.dry) tr.push(f.dry.buffer); }
    post({ type: 'water', key: 'm:' + key + ':water', pos: w.pos, nor: w.nor, col: w.col, field: f }, tr); } }
  if (out.bedg) { const w = out.bedg; post({ type: 'bedg', key: 'm:' + key + ':bed', pos: w.pos, nor: w.nor, col: w.col }, [w.pos.buffer, w.nor.buffer, w.col.buffer]); } /* Runde 264 */
  if (out.poolw) { const w = out.poolw; post({ type: 'poolw', key: 'm:' + key + ':poolw', pos: w.pos, nor: w.nor, col: w.col }, [w.pos.buffer, w.nor.buffer, w.col.buffer]); } /* Runde 263 */
  if (out.parts) { const g2 = out.parts; post({ type: 'bld', key: 'm:' + key + ':parts', pos: g2.pos, nor: g2.nor, col: g2.col, fac: g2.fac, wal: g2.wal, base: g2.base }, [g2.pos.buffer, g2.nor.buffer, g2.col.buffer, g2.fac.buffer, g2.wal.buffer, g2.base.buffer]); }
  if (out.sights.length) post({ type: 'sights', key: 'm:' + key, sights: out.sights });
  if (out.facs && out.facs.length) { FACS.set(key, out.facs); postFac(key); } else FACS.delete(key); /* Runde 254 */
  if (out.lights && out.lights.length) post({ type: 'lights', key: 'm:' + key, lights: out.lights }); /* Runde 244 */
  if (out.roofs && out.roofs.length) post({ type: 'roofs', key: 'm:' + key, roofs: out.roofs }); /* Runde 528 */
  if (out.stops && out.stops.length) post({ type: 'stops', key: 'm:' + key, stops: out.stops }); /* Runde 529 */
  for (const [owner] of out.buckets) sendBucket(rec, key, owner);
  // LoD2 tiles already shown get another pass now that footprints, shops and colours are known
  for (const r of lod2.values()) if (r.data) { recolour(r); if (r.idx0) recheckBlock(r); }
}
function sendBucket(rec, key, owner) {
  if (!rec.buckets || !rec.buckets.has(owner)) return;
  if (owner !== 'none') { const l = lod2.get(owner); if (!l || l.state !== 'failed') { if (l || inRangeL2(owner)) return; } }
  const G = rec.buckets.get(owner); if (G.sent) return; G.sent = true;
  const g = G.out(); post({ type: 'bld', key: 'm:' + key + ':' + owner, pos: g.pos, nor: g.nor, col: g.col, fac: g.fac, wal: g.wal, base: g.base }, [g.pos.buffer, g.nor.buffer, g.col.buffer, g.fac.buffer, g.wal.buffer, g.base.buffer]);
}
function inRangeL2() { return true; } // LoD2 tile will be requested when the player gets close; until then fog hides it

let L2SEQ = 0; // Runde 68: every LoD2 building gets a number (tile number * 8192 + gml group): the app hides whole buildings by it
async function loadLod2(rec) {
  const t = rec.tile, url = L2BASE + t.col.dir + 'tiles/' + t.id + '.b3dm';
  try {
    let buf = await cget(url);
    if (!buf) { buf = await (await fetchOk(url)).arrayBuffer(); cput(url, buf); }
    rec.data = parseB3dm(buf, t); rec.data.tid = t.id; /* Runde 245: arena meshes are keyed by the LoD2 tile */
  } catch (e) {
    rec.state = 'failed'; post({ type: 'warn', msg: 'LoD2 ' + t.id + ': ' + e.message }); if (POOLW.length) buildKick(); gassenRebuild(null); /* Runde 423: tiles waiting for it */
    for (const [key, m] of mvt) if (m.state === 'ready') sendBucket(m, key, t.id);
    return;
  }
  rec.state = 'ready';
  await ensureZensus(lx(t.cx - 520), lz(t.cy + 520), lx(t.cx + 520), lz(t.cy - 520));
  thickWalls(rec.data);
  const d = rec.data, { col, fac, wal } = colourLod2(d);
  const pos2 = d.pos.slice(), nor2 = d.nor.slice(), base = new Float32Array(pos2.length / 3);
  let idx2 = d.idx.slice();
  { // structures lower than 1.2 m (roofs of underground stations, garages under squares) are no buildings: with terrain they stuck
    // out of the street a few cm and turned into a dotted see-through area over road and cars (phone test, Augsburger Strasse)
    const gt = new Float32Array(d.ng).fill(-1e9); for (let k = 0; k < d.pos.length / 3; k++) { const g = d.grp[d.bid[k]]; if (d.pos[k * 3 + 1] > gt[g]) gt[g] = d.pos[k * 3 + 1]; }
    const under = new Uint8Array(d.ng); rec.under = under; let low = 0; for (let g = 0; g < d.ng; g++) if (gt[g] < 1.2) { under[g] = 1; low++; }
    if (low) { const keep = []; for (let i = 0; i < idx2.length; i += 3) if (!under[d.grp[d.bid[idx2[i]]]]) keep.push(idx2[i], idx2[i + 1], idx2[i + 2]); idx2 = Uint32Array.from(keep); }
  }
  /* Runde 555: LoD2 also holds power towers as narrow blocks (a white house with windows inside the lattice tower) - a body under 16 m wide
     and over 20 m high standing within 8 m of a vertex of a high-voltage line is left out: the lattice tower stands there */
  if (WELT === 'heute') try { const bw = (await bauFor(lx(t.cx - 520), lz(t.cy + 520), lx(t.cx + 520), lz(t.cy - 520))).filter(i => (i.art === 4 && i.a === 1) || i.art === 2); /* + wind turbines: LoD2 holds their towers too (a white stick with windows, Nutzer) */
    if (bw.length) { const P = d.pos, ng = d.ng, a = new Float64Array(ng).fill(1e9), b = new Float64Array(ng).fill(-1e9), c = new Float64Array(ng).fill(1e9), e = new Float64Array(ng).fill(-1e9), top = new Float64Array(ng).fill(-1e9);
      for (let k = 0; k < P.length / 3; k++) { const g = d.grp[d.bid[k]], x = P[k * 3], z = P[k * 3 + 2]; if (x < a[g]) a[g] = x; if (x > b[g]) b[g] = x; if (z < c[g]) c[g] = z; if (z > e[g]) e[g] = z; if (P[k * 3 + 1] > top[g]) top[g] = P[k * 3 + 1]; }
      const PV = new Map(); for (const L of bw) for (let k = 0; k < L.pts.length; k += 2) { const ck = Math.floor(L.pts[k] / 16) * 100003 + Math.floor(L.pts[k + 1] / 16); let q = PV.get(ck); if (!q) PV.set(ck, q = []); q.push(L.pts[k], L.pts[k + 1]); }
      const hide = new Uint8Array(ng); let nh = 0; for (let g = 0; g < ng; g++) { if (b[g] - a[g] > 16 || e[g] - c[g] > 16 || top[g] < 20) continue; const x = (a[g] + b[g]) / 2, z = (c[g] + e[g]) / 2;
        for (let i = -1; i <= 1 && !hide[g]; i++) for (let j = -1; j <= 1 && !hide[g]; j++) for (let k = 0, q = PV.get((Math.floor(x / 16) + i) * 100003 + Math.floor(z / 16) + j) || []; k < q.length; k += 2) if (Math.hypot(q[k] - x, q[k + 1] - z) < 8) { hide[g] = 1; nh++; break; } }
      if (nh) { const keep = []; for (let i = 0; i < idx2.length; i += 3) if (!hide[d.grp[d.bid[idx2[i]]]]) keep.push(idx2[i], idx2[i + 1], idx2[i + 2]); idx2 = Uint32Array.from(keep); } } } catch (e) { }
  // landmarks mapped in parts (OSM Simple 3D Buildings) are drawn from those parts: hide the coarse LoD2 building
  // where at least 60 % of its ground points lie inside parts
  try {
    if (self.SONDER) { // Runde 206: LoD2 buildings standing where a landmark model stands are left out
      const rects = SONDER.list.map(e => { const m = merc(e.lat, e.lon); return SONDER.frame(e, lx(m.X), lz(m.Y)).rect; }).filter(r => r.some(([x, z]) => Math.abs(x - lx(t.cx)) < 900 && Math.abs(z - lz(t.cy)) < 900));
      if (rects.length) { const sx = new Float64Array(d.ng), sz = new Float64Array(d.ng), sn = new Uint32Array(d.ng), P = d.pos;
        for (let k = 0; k < P.length / 3; k++) { if (P[k * 3 + 1] > 1.5) continue; const g = d.grp[d.bid[k]]; sx[g] += P[k * 3]; sz[g] += P[k * 3 + 2]; sn[g]++; }
        const hide = new Uint8Array(d.ng); let nh = 0; for (let g = 0; g < d.ng; g++) if (sn[g] && rects.some(r => SONDER.inRect(sx[g] / sn[g], sz[g] / sn[g], r))) { hide[g] = 1; nh++; }
        if (nh) { const keep = []; for (let i = 0; i < idx2.length; i += 3) if (!hide[d.grp[d.bid[idx2[i]]]]) keep.push(idx2[i], idx2[i + 1], idx2[i + 2]); idx2 = Uint32Array.from(keep); } } }
    const om = await osmFor(lx(t.cx - 520), lz(t.cy + 520), lx(t.cx + 520), lz(t.cy - 520)); rec.parts = om.parts; /* Runde 484: for the rescue (map houses where parts stand) */
    if (om.parts.length) {
      const inG = new Uint32Array(d.ng), allG = new Uint32Array(d.ng), P = d.pos;
      for (let k = 0; k < P.length / 3; k++) { if (P[k * 3 + 1] > 1.5) continue; const g = d.grp[d.bid[k]], x = P[k * 3], z = P[k * 3 + 2]; allG[g]++;
        for (const q of om.parts) if (x >= q.minx - .5 && x <= q.maxx + .5 && z >= q.minz - .5 && z <= q.maxz + .5 && (inPoly(x, z, q.ring) || nearRing(x, z, q.ring, 0.8))) { inG[g]++; break; } }
      const hide = new Uint8Array(d.ng); let nh = 0; for (let g = 0; g < d.ng; g++) if (allG[g] && inG[g] / allG[g] >= 0.6) { hide[g] = 1; nh++; }
      if (nh) { const keep = []; for (let i = 0; i < idx2.length; i += 3) if (!hide[d.grp[d.bid[idx2[i]]]]) keep.push(idx2[i], idx2[i + 1], idx2[i + 2]); idx2 = Uint32Array.from(keep); }
    }
  } catch (e) { }
  if (TERRAIN_ON) await ensureTerrain(lx(t.cx - 520), lz(t.cy + 520), lx(t.cx + 520), lz(t.cy - 520)); // heights needed by the plausibility checks
  rec.idx0 = idx2.slice(); { const b = blockGroups(d); rec.block = b.set; rec.blockTris = b.tris; idx2 = blockIdx(rec); }
  if (TERRAIN_ON) { // every building (gml_id group) stands on the lowest terrain point under its ground floor
    await ensureTerrain(lx(t.cx - 520), lz(t.cy + 520), lx(t.cx + 520), lz(t.cy - 520));
    const gb = new Float32Array(d.ng).fill(Infinity), P = d.pos;
    /* Runde 284 (Nutzer: a building floated in Bethel): a building whose lowest point lies 1.5-6 m above the zero of the data (an annex up a
       slope) had no ground-floor points and stood at the terrain height of its centre - up to 3 m in the air on the low side. Its own
       lowest points count as its ground floor now; higher structures (bridges, skyways) stay as they are */
    const gm = new Float32Array(d.ng).fill(Infinity); for (let k = 0; k < P.length / 3; k++) { const g = d.grp[d.bid[k]]; if (P[k * 3 + 1] < gm[g]) gm[g] = P[k * 3 + 1]; }
    /* Runde 417 (Nutzer, Bielefeld-Brackwede Hauptstrasse: "hier schwebt ein Gebaeude", a church complex 25 m in the air with a spike down to the
       street): the data holds the whole building from 25 m up and only two or three stray triangles reaching down to its zero. Those strays made
       the lowest point 0, so the building counted as standing and stayed in the air. The ground floor now is the lowest level that at least three
       different corners share (within 1.5 m in height) spread over 2 m or more - a real foot ring always has that, a stray point never */
    const gRaw = gm.slice(), gTop = new Float32Array(d.ng); /* strays reaching below the foot ring: the building was meant to stand - a data error, never a skyway */
    { const byG = new Map(); for (let k = 0; k < P.length / 3; k++) { const g = d.grp[d.bid[k]]; let l = byG.get(g); if (!l) byG.set(g, l = []); l.push(k); }
      for (const [g, l] of byG) { l.sort((a, b) => P[a * 3 + 1] - P[b * 3 + 1]); gTop[g] = P[l[l.length - 1] * 3 + 1];
        if (gTop[g] - P[l[0] * 3 + 1] < 6) continue; /* low pieces (roof parts on a neighbour) keep their lowest point */
        for (let i = 0; i < l.length; i++) { const y0 = P[l[i] * 3 + 1], seen = new Set(); let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, ok = false;
          for (let j = i; j < l.length && P[l[j] * 3 + 1] <= y0 + 1.5; j++) { const x = P[l[j] * 3], z = P[l[j] * 3 + 2]; seen.add(Math.round(x * 2) * 65536 + Math.round(z * 2)); if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z;
            if (seen.size >= 3 && (x1 - x0) * (x1 - x0) + (z1 - z0) * (z1 - z0) >= 4) { ok = true; break; } } /* Runde 418: numeric keys, stop as soon as the ring is proven */
          if (ok) { if (gTop[g] - y0 >= 6) gm[g] = y0; break; } } } }
    /* Runde 405 (Nutzer, Koeln Heumarkt: a hotel 60 m in the air, its ground plan an empty square): a group lying high above the zero of the
       data but at least 18 m wide both ways is no skyway or bridge between houses (those are narrow) - a data error: it stands on the ground too */
    const bx0 = new Float32Array(d.ng).fill(Infinity), bx1 = new Float32Array(d.ng).fill(-Infinity), bz0 = new Float32Array(d.ng).fill(Infinity), bz1 = new Float32Array(d.ng).fill(-Infinity);
    for (let k = 0; k < P.length / 3; k++) { const g = d.grp[d.bid[k]], x = P[k * 3], z = P[k * 3 + 2]; if (x < bx0[g]) bx0[g] = x; if (x > bx1[g]) bx1[g] = x; if (z < bz0[g]) bz0[g] = z; if (z > bz1[g]) bz1[g] = z; }
    const g0 = g => gm[g] > 1.5 && (gm[g] <= 6 || gRaw[g] < gm[g] - 1.5 || Math.min(bx1[g] - bx0[g], bz1[g] - bz0[g]) >= 18) ? gm[g] : 0;
    for (let k = 0; k < P.length / 3; k++) { const g = d.grp[d.bid[k]]; if (P[k * 3 + 1] > g0(g) + 1.5) continue; const h = hAt(P[k * 3], P[k * 3 + 2]); if (h < gb[g]) gb[g] = h; }
    for (let g = 0; g < d.ng; g++) if (isFinite(gb[g])) gb[g] -= g0(g);
    /* Runde 362 (Nutzer, Rothenburg: "die Mauer scheint zu hoch", Google Earth: a 7 m wall with a roofed walk): the whole town wall is one
       LoD2 building 1 km long running down to the Tauber. Stood on its lowest terrain point as one piece, every metre our terrain differs
       from the data lifted it - 15 m in the air with the skirt below as a wall of windows. Walls (thickWalls) stand on the terrain point by point */
    const WF = d.wallFoot;
    for (let k = 0; k < P.length / 3; k++) { const g = d.grp[d.bid[k]]; if (WF && !isNaN(WF[k])) { const h = hAt(P[k * 3], P[k * 3 + 2]); base[k] = h; pos2[k * 3 + 1] = h + WF[k]; continue; }
      let b = gb[g]; if (!isFinite(b)) { b = hAt(d.cent[d.bid[k] * 2], d.cent[d.bid[k] * 2 + 1]); gb[g] = b; } base[k] = b; pos2[k * 3 + 1] += b; }
    d.gBase = gb; d.gFoot = gm;
  }
  /* Runde 479 (Nutzer: "Dächer, die auf dem Boden liegen"; Hamburg Rathausmarkt: the deck of the station under the square, one group with its
     3 m exit houses, lay as a flat roof 0-0.7 m over the paving): the rule for whole groups lower than 1.2 m, face by face - a flat roof and its
     walls no more than 0.8 m over the terrain on average (walls also nowhere more than 1.5 m) are no building (the exit houses stay; the
     terrain drawn differs from the one here by some decimetres, and a long flat face may reach over a dip) */
  if (TERRAIN_ON) { const ov = new Float32Array(pos2.length / 3); for (let k = 0; k < ov.length; k++) ov[k] = pos2[k * 3 + 1] - hAt(pos2[k * 3], pos2[k * 3 + 2]);
    const flt = I => { const keep = []; let n = 0; for (let i = 0; i < I.length; i += 3) { const a = I[i], b = I[i + 1], c = I[i + 2]; const kd = d.kind[a]; if (kd !== 1 && ov[a] + ov[b] + ov[c] < 2.4 && (kd === 2 || Math.max(ov[a], ov[b], ov[c]) < 1.5)) { n++; continue; } keep.push(a, b, c); } return n ? Uint32Array.from(keep) : I; };
    idx2 = flt(idx2); rec.idx0 = flt(rec.idx0); }
  /* Runde 484 (Nutzer: "immer das beste Modell" - doppelte Gebaeude): LoD2 sometimes holds one house twice (two gml groups, the lower one
     inside the taller one: Bielefeld 2900 m2 with roofs at 16 and 21 m). A house whose roofs lie for 90 % or more under the roof of another
     house standing on the same ground is hidden inside it - it is not built (also no collision) */
  { const C = 1.5, cell = new Map(), nC = new Uint32Array(d.ng), cov = new Uint32Array(d.ng), lo = new Float32Array(d.ng).fill(1e9), N = pos2.length / 3;
    for (let k = 0; k < N; k++) { const g = d.grp[d.bid[k]]; if (pos2[k * 3 + 1] < lo[g]) lo[g] = pos2[k * 3 + 1]; }
    for (let i = 0; i < idx2.length; i += 3) { const a = idx2[i], b = idx2[i + 1], c = idx2[i + 2], g = d.grp[d.bid[a]];
      const ax = pos2[a * 3], ay = pos2[a * 3 + 1], az = pos2[a * 3 + 2], bx = pos2[b * 3], by = pos2[b * 3 + 1], bz = pos2[b * 3 + 2], cx = pos2[c * 3], cy = pos2[c * 3 + 1], cz = pos2[c * 3 + 2];
      const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az, ny = uz * vx - ux * vz, l = Math.hypot(uy * vz - uz * vy, ny, ux * vy - uy * vx); if (l < 1e-6 || Math.abs(ny) / l < .7) continue;
      const my = (ay + by + cy) / 3, t = [ax, az, bx, bz, cx, cz];
      for (let ii = Math.ceil(Math.min(ax, bx, cx) / C - .5); ii <= Math.floor(Math.max(ax, bx, cx) / C - .5); ii++) for (let jj = Math.ceil(Math.min(az, bz, cz) / C - .5); jj <= Math.floor(Math.max(az, bz, cz) / C - .5); jj++) {
        if (!inTri((ii + .5) * C, (jj + .5) * C, t, 0)) continue; const ck = ii * 100003 + jj; let m = cell.get(ck); if (!m) cell.set(ck, m = new Map()); const o = m.get(g); if (o === undefined) { m.set(g, my); nC[g]++; } else if (my > o) m.set(g, my); } }
    let nh = 0; for (const m of cell.values()) { if (m.size < 2) continue; for (const [g, y] of m) for (const [h, y2] of m) if (h !== g && y2 > y + .3 && lo[h] <= lo[g] + 1) { cov[g]++; break; } }
    const hide = new Uint8Array(d.ng); for (let g = 0; g < d.ng; g++) if (nC[g] >= 4 && cov[g] >= .9 * nC[g]) { hide[g] = 1; nh++; }
    if (nh) { const fl = I => { const keep = []; for (let i = 0; i < I.length; i += 3) if (!hide[d.grp[d.bid[I[i]]]]) keep.push(I[i], I[i + 1], I[i + 2]); return Uint32Array.from(keep); }; idx2 = fl(idx2); rec.idx0 = fl(rec.idx0); post({ type: 'info', msg: 'LoD2: ' + nh + ' verdeckte Doppelhäuser weggelassen' }); } }
  const tid = (L2SEQ++ % 2000) + 1; rec.tid = tid; const gid = new Float32Array(pos2.length / 3); for (let k = 0; k < gid.length; k++) gid[k] = tid * 8192 + (d.grp[d.bid[k]] % 8192);
  /* Runde 75 (phone: "jumping onto it does not work" - a garage): many small LoD2 buildings (garages, sheds, annexes) have no OSM
     outline, and standing, jumping and walls only knew OSM outlines. Their outline now comes from LoD2 itself: the convex hull of the
     ground-level corners of each drawn building, up to 300 m2 (larger ones have OSM outlines; a hull would fill courtyards) */
  const py = new Float32Array(pos2.length / 3); for (let k = 0; k < py.length; k++) py[k] = pos2[k * 3 + 1]; rec.py = py; /* (pos2 goes to the app) */
  const collide = l2CollideOf(d, py, idx2); /* Runde 479: computed again when the shown buildings change (recheckBlock) */
  if (l2Houses(collide, t.id) && self.GASSEN !== false) gassenRebuild(t.id); /* Runde 359: streets of built tiles that run into these houses */
  rec.l2fertig = true; if (POOLW.length) { L2DONE.push(t.id); poolFlushMain(); buildKick(); } /* Runde 463: on to the pool workers at once; tiles they are building now are checked when they come back */
  const rp = lod2Props(d, t.id, idx2, tid), spr = rp.spr; postRoofThings('l:' + t.id, rp.geo);
  post({ type: 'lod2', key: 'l:' + t.id, pos: pos2, nor: nor2, col, fac, wal, base, idx: idx2, spr, gid, collide: Float32Array.from(collide), collideG: Uint32Array.from(collide.g, g => tid * 8192 + (g % 8192)) }, [pos2.buffer, nor2.buffer, col.buffer, fac.buffer, wal.buffer, base.buffer, idx2.buffer, spr.buffer, gid.buffer]);
  rescueFor(rec); refreshFacs(); /* Runde 254 */
  enqueue({ kind: 'Dächer', prio: 2000, run: async () => { try { if (await measureRoofs(rec) && lod2.get(t.id) === rec) recolour(rec); } catch (e) { post({ type: 'warn', msg: 'Luftbild ' + t.id + ': ' + e.message }); } } });
  // colours and trees now come from own OSM tiles (daten/osm); the public Overpass servers were blocked or overloaded.
  // Overpass stays available only as an opt-in fallback for places outside the prepared tiles.
  if (self.HX_OVERPASS) { opWait.push(rec); runOverpass(); }
}
const opWait = []; let opBusy = false;
async function runOverpass() {
  if (opBusy || !opWait.length) return; opBusy = true;
  opWait.sort((a, b) => Math.hypot(a.tile.cx - pos.X, a.tile.cy - pos.Y) - Math.hypot(b.tile.cx - pos.X, b.tile.cy - pos.Y));
  const rec = opWait.shift();
  if (lod2.get(rec.tile.id) === rec) {
    try { const n = await overpassColours(rec.tile); if (n && lod2.get(rec.tile.id) === rec) recolour(rec); }
    catch (e) { post({ type: 'warn', msg: 'Farben (Overpass): ' + e.message }); }
  }
  opBusy = false; post({ type: 'colours', waiting: opWait.length }); runOverpass();
}
function recolour(rec) {
  if (!rec.data) return; const { col, fac, wal } = colourLod2(rec.data);
  post({ type: 'recolour', key: 'l:' + rec.tile.id, col, fac, wal }, [col.buffer, fac.buffer, wal.buffer]);
}

/* light map tiles for the big map (pan anywhere, any zoom): only areas, streets and (at z14) house outlines, no 3D */
async function mapTile(z, x, y) {
  if (!tilesUrl || !O) return;
  const url = tilesUrl.replace('{z}', z).replace('{x}', x).replace('{y}', y);
  let buf = await cget(url); if (!buf) { buf = await (await fetchOk(url)).arrayBuffer(); cput(url, buf); }
  const layers = decodeMVT(buf), n = 1 << z, md = { areas: [], roads: [], blds: [] };
  const mk = ext => (px, py) => { const X = (x + px / ext) / n * WORLD - HALF, Y = HALF - (y + py / ext) / n * WORLD; return [lx(X), lz(Y)]; };
  // Runde 165: the big map of the medieval world shows the same countryside - through roads, towns of the castles known so far
  const MT = WELT === 'mittel' ? [...BURGS.values()].filter(Boolean).map(b => ({ x: lx(b.tX), z: lz(b.tY), R: b.R })) : null;
  const inTownM = (pts) => { if (!MT) return true; for (let i = 0; i < pts.length; i += 2) for (const t of MT) if (Math.hypot(pts[i] - t.x, pts[i + 1] - t.z) < t.R * 1.1) return true; return false; };
  for (const ln of ['landcover', 'landuse', 'park', 'water']) { const L = layers[ln]; if (!L) continue; const toL = mk(L.extent || 4096);
    for (const rng of L.feats) { const f = readFeature(L, rng); if (f.type !== 3) continue;
      if (MT && ln === 'landuse' && /^(residential|commercial|industrial|retail|railway|construction|garages|brownfield|landfill|military|parking|cemetery|school|university|hospital)$/.test(f.props.class) && !inTownM(geomLines(f, toL)[0] || [])) continue;
      let k; if (ln === 'water') k = 'w'; else { const a = AREA[f.props.class] || AREA[f.props.subclass]; if (!a) continue; k = a[2] > 1 / 300 ? 'f' : 'g'; }
      for (const poly of polygons(geomLines(f, toL))) md.areas.push({ k, rings: poly.map(r => Float32Array.from(r)) }); } }
  { const L = layers.transportation; if (L) { const toL = mk(L.extent || 4096);
    for (const rng of L.feats) { const f = readFeature(L, rng), cls = f.props.class; if (f.type !== 2 || f.props.brunnel === 'tunnel') continue;
      if (MT && (/^(motorway|trunk|rail|transit|busway|raceway)$/.test(cls) || (!/^(primary|secondary|tertiary)$/.test(cls) && !inTownM(geomLines(f, toL)[0] || [])))) continue;
      const spec = ROAD[cls]; const w = spec ? spec[0] : 3;
      for (const line of geomLines(f, toL)) md.roads.push({ w, k: cls === 'rail' || cls === 'transit' ? 'r' : (cls === 'path' || cls === 'track' ? 'p' : 'm'), p: Float32Array.from(line), o: +f.props.oneway || 0, a: cls === 'motorway' ? 1 : 0, b: f.props.brunnel ? 1 : 0 }); } } }
  if (z >= 14) { const L = layers.building; if (L) { const toL = mk(L.extent || 4096);
    for (const rng of L.feats) { const f = readFeature(L, rng); if (f.type !== 3) continue; for (const poly of polygons(geomLines(f, toL))) if (!MT || inTownM(poly[0])) md.blds.push(Float32Array.from(poly[0])); } } }
  post({ type: 'maptile', key: z + '/' + x + '/' + y, z, map: md });
}
/* Runde 135: "where am I" for the big map - house numbers and place names (neighbourhood, district, town) from the same vector map
   tiles as the map itself (mostly from the cache already), no extra service. z14: numbers + small places, z12: districts, z10: towns */
async function whereAmI(x, z) {
  if (!tilesUrl || !O) return null; const X = x / O.c + O.X0, Y = -z / O.c + O.Y0, nums = [], places = [];
  for (const zz of [14, 12, 10]) { const n = 1 << zz, tx = Math.floor((X + HALF) / WORLD * n), ty = Math.floor((HALF - Y) / WORLD * n);
    const url = tilesUrl.replace('{z}', zz).replace('{x}', tx).replace('{y}', ty);
    let buf; try { buf = await cget(url); if (!buf) { buf = await (await fetchOk(url)).arrayBuffer(); cput(url, buf); } } catch (e) { continue; }
    const layers = decodeMVT(buf);
    const pt = (L, f) => { const g = f.geom; if ((g[0] & 7) !== 1) return null; const zz2 = v => (v >> 1) ^ (-(v & 1)), ext = L.extent || 4096;
      const PX = (tx + zz2(g[1]) / ext) / n * WORLD - HALF, PY = HALF - (ty + zz2(g[2]) / ext) / n * WORLD; return [lx(PX), lz(PY)]; };
    if (zz === 14 && layers.housenumber) { const L = layers.housenumber; for (const r of L.feats) { const f = readFeature(L, r); const p = f.type === 1 && pt(L, f); if (p && f.props.housenumber) nums.push([p[0], p[1], String(f.props.housenumber)]); } }
    const L = layers.place; if (L) for (const r of L.feats) { const f = readFeature(L, r), nm = f.props['name:de'] || f.props.name_de || f.props.name; const p = f.type === 1 && nm && pt(L, f); if (p) places.push([p[0], p[1], f.props.class || '', nm]); } }
  return { nums, places };
}
/* Runde 140: saved routes (orte.js) - the autopilot's way of finding streets (A* over the street lines, one-ways, motorways
   preferred, service ways avoided), but over the z14 street tiles along the whole leg instead of only the loaded map. The result
   is the street line itself, simplified (every bend kept): many waypoints that lie on the street - the autopilot then only has
   to follow them. Tiles come from the same cache as the map. */
const RT_W = { motorway: 12, trunk: 10, primary: 9, secondary: 8, tertiary: 7, minor: 6, service: 3.6, busway: 6 }, rtLines = new Map();
async function rtTile(tx, ty) {
  const key = tx + '/' + ty; if (rtLines.has(key)) return rtLines.get(key);
  const url = tilesUrl.replace('{z}', 14).replace('{x}', tx).replace('{y}', ty), n = 1 << 14, out = [];
  try { let buf = await cget(url); if (!buf) { buf = await (await fetchOk(url)).arrayBuffer(); cput(url, buf); }
    const L = decodeMVT(buf).transportation;
    if (L) { const ext = L.extent || 4096, toL = (x, y) => { const X = (tx + x / ext) / n * WORLD - HALF, Y = HALF - (ty + y / ext) / n * WORLD; return [lx(X), lz(Y)]; };
      for (const r of L.feats) { const f = readFeature(L, r), w = RT_W[f.props.class]; if (f.type !== 2 || !w || f.props.access === 'no') continue;
        for (const line of geomLines(f, toL)) out.push({ p: line, w: f.props.class === 'motorway' ? 1012 : w, o: +f.props.oneway || 0 }); } }
  } catch (e) { out.err = 1; }
  if (rtLines.size > 400) rtLines.clear(); if (!out.err) rtLines.set(key, out); return out;
}
async function planLeg(ax, az, bx, bz) {
  const n = 1 << 14, T = (x, z) => { const X = x / O.c + O.X0, Y = -z / O.c + O.Y0; return [(X + HALF) / WORLD * n, (HALF - Y) / WORLD * n]; };
  const A = T(ax, az), B = T(bx, bz), len = Math.hypot(B[0] - A[0], B[1] - A[1]), pad = 1 + Math.min(2.5, len * .15), want = [];
  for (let tx = Math.floor(Math.min(A[0], B[0]) - pad); tx <= Math.floor(Math.max(A[0], B[0]) + pad); tx++)
    for (let ty = Math.floor(Math.min(A[1], B[1]) - pad); ty <= Math.floor(Math.max(A[1], B[1]) + pad); ty++) {
      const cx = tx + .5, cy = ty + .5, dx = B[0] - A[0], dy = B[1] - A[1], t = len ? Math.max(0, Math.min(1, ((cx - A[0]) * dx + (cy - A[1]) * dy) / (len * len))) : 0;
      if (Math.hypot(A[0] + dx * t - cx, A[1] + dy * t - cy) <= pad + .2) want.push([tx, ty]); }
  if (want.length > 260) return { err: 'weit' };
  const lines = []; for (let i = 0; i < want.length; i += 8) { const got = await Promise.all(want.slice(i, i + 8).map(([x, y]) => rtTile(x, y))); for (const g of got) for (const l of g) lines.push(l); }
  // graph: line corners closer than 2.5 m are one node (the same corner in two neighbouring tiles), one-ways only along
  const xs = [], zs = [], adj = [], cell = new Map();
  const nodeAt = (x, z) => { const cx = Math.floor(x / 4), cz = Math.floor(z / 4);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const l = cell.get((cx + a) * 100003 + cz + b); if (l) for (const k of l) if ((xs[k] - x) ** 2 + (zs[k] - z) ** 2 < 6.25) return k; }
    const k = xs.length; xs.push(x); zs.push(z); adj.push([]); const key = cx * 100003 + cz; let l = cell.get(key); if (!l) cell.set(key, l = []); l.push(k); return k; };
  const segs = []; // a, b (b ahead on a one-way), weight, one-way
  for (const r of lines) { let prev = -1; for (let i = 0; i < r.p.length; i += 2) { const k = nodeAt(r.p[i], r.p[i + 1]);
    if (prev >= 0 && prev !== k) { const d = Math.hypot(xs[k] - xs[prev], zs[k] - zs[prev]); if (r.o >= 0) adj[prev].push(k, d, r.w); if (r.o <= 0) adj[k].push(prev, d, r.w); segs.push(r.o < 0 ? k : prev, r.o < 0 ? prev : k, r.w, r.o ? 1 : 0); }
    prev = k; } }
  const SC = 24, sg = new Map();
  for (let i = 0; i < segs.length; i += 4) { const a = segs[i], b = segs[i + 1];
    for (let cx = Math.floor((Math.min(xs[a], xs[b]) - 6) / SC); cx <= Math.floor((Math.max(xs[a], xs[b]) + 6) / SC); cx++) for (let cz = Math.floor((Math.min(zs[a], zs[b]) - 6) / SC); cz <= Math.floor((Math.max(zs[a], zs[b]) + 6) / SC); cz++) { const key = cx * 100003 + cz; let l = sg.get(key); if (!l) sg.set(key, l = []); l.push(i); } }
  const deg = new Uint16Array(xs.length); for (let i = 0; i < segs.length; i += 4) { deg[segs[i]]++; deg[segs[i + 1]]++; }
  const near = (x, z, R, skip) => { let best = -1, bd = R * R, bt = 0; const cx = Math.floor(x / SC), cz = Math.floor(z / SC), m = Math.ceil(R / SC);
    for (let u = -m; u <= m; u++) for (let v = -m; v <= m; v++) { const l = sg.get((cx + u) * 100003 + cz + v); if (l) for (const i of l) { const a = segs[i], b = segs[i + 1]; if (skip && skip(a, b)) continue;
      const dx = xs[b] - xs[a], dz = zs[b] - zs[a], L2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((x - xs[a]) * dx + (z - zs[a]) * dz) / L2)), d = (xs[a] + dx * t - x) ** 2 + (zs[a] + dz * t - z) ** 2;
      if (d < bd) { bd = d; best = i; bt = t; } } }
    return best < 0 ? null : [best, bt, Math.sqrt(bd)]; };
  const split = (i, t) => { const a = segs[i], b = segs[i + 1], w = segs[i + 2], k = xs.length; xs.push(xs[a] + (xs[b] - xs[a]) * t); zs.push(zs[a] + (zs[b] - zs[a]) * t); adj.push([]);
    const da = Math.hypot(xs[k] - xs[a], zs[k] - zs[a]), db = Math.hypot(xs[k] - xs[b], zs[k] - zs[b]);
    adj[a].push(k, da, w); adj[k].push(b, db, w); if (!segs[i + 3]) { adj[k].push(a, da, w); adj[b].push(k, db, w); } return k; };
  // dead ends (lines cut at the tile edge, T-junctions without a shared corner) join the nearest other street within 6 m
  for (let k = 0; k < deg.length; k++) { if (deg[k] !== 1) continue; const hit = near(xs[k], zs[k], 6, (a, b) => a === k || b === k); if (!hit) continue;
    const w = segs[hit[0] + 2]; if (w >= 1000) continue; const m = split(hit[0], hit[1]), d = Math.hypot(xs[m] - xs[k], zs[m] - zs[k]); adj[m].push(k, d, w); adj[k].push(m, d, w); }
  // start and goal hang on up to 5 nearby streets (the nearest may be a closed-off way or the wrong carriageway): a virtual node joins
  // them, farther streets cost three times their distance - the search takes the nearest one that leads somewhere
  const attach = (x, z, out) => { const found = []; for (let k = 0; k < 5; k++) { const hit = near(x, z, 400, (a, b) => { for (let i = 0; i < found.length; i += 3) if (segs[found[i]] === a && segs[found[i] + 1] === b) return true; return false; }); if (!hit || (k && hit[2] > found.d0 + 120)) break; if (!k) found.d0 = hit[2]; found.push(hit[0]); found.push(hit[1], hit[2]); }
    if (!found.length) return -1; const v = xs.length; xs.push(x); zs.push(z); adj.push([]);
    for (let i = 0; i < found.length; i += 3) { const m = split(found[i], found[i + 1]), c = found[i + 2] * 3 + .1; if (out) adj[v].push(m, c, 6); else adj[m].push(v, c, 6); } return v; };
  const s = attach(ax, az, true), t = attach(bx, bz, false); if (s < 0 || t < 0) return { err: 'abseits', which: s < 0 ? 0 : 1 };
  // A* (cost like the autopilot: motorways fast, service ways slow)
  const N = xs.length, g = new Float64Array(N).fill(Infinity), from = new Int32Array(N).fill(-1), done = new Uint8Array(N), hk = [], hf = [];
  const push = (k, f) => { hk.push(k); hf.push(f); let i = hk.length - 1; while (i) { const p = (i - 1) >> 1; if (hf[p] <= hf[i]) break; [hf[p], hf[i]] = [hf[i], hf[p]]; [hk[p], hk[i]] = [hk[i], hk[p]]; i = p; } };
  const pop = () => { const top = hk[0], lk = hk.pop(), lf = hf.pop(); if (hk.length) { hk[0] = lk; hf[0] = lf; let i = 0; for (;;) { const l = i * 2 + 1, r = l + 1; let m = i; if (l < hk.length && hf[l] < hf[m]) m = l; if (r < hk.length && hf[r] < hf[m]) m = r; if (m === i) break; [hf[m], hf[i]] = [hf[i], hf[m]]; [hk[m], hk[i]] = [hk[i], hk[m]]; i = m; } } return top; };
  const H = k => Math.hypot(xs[k] - xs[t], zs[k] - zs[t]) * .55;
  g[s] = 0; push(s, H(s));
  while (hk.length) { const k = pop(); if (done[k]) continue; done[k] = 1; if (k === t) break; const a = adj[k];
    for (let j = 0; j < a.length; j += 3) { const m = a[j], w = a[j + 2], ng = g[k] + a[j + 1] * (w >= 1000 ? .55 : w < 4 ? 1.6 : 1); if (ng < g[m]) { g[m] = ng; from[m] = k; push(m, ng + H(m)); } } }
  if (!done[t]) return { err: 'keinweg' };
  const path = []; for (let k = t; k >= 0; k = from[k]) if (k !== s && k !== t) path.push(xs[k], zs[k]); /* without the two virtual end nodes */ const P = []; for (let i = path.length - 2; i >= 0; i -= 2) P.push(path[i], path[i + 1]);
  return { p: P };
}
function dpSimplify(p, eps) { // Douglas-Peucker on [x, z, ...]: keeps every bend
  const n = p.length / 2; if (n < 3) return p.slice(); const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1; const st = [[0, n - 1]];
  while (st.length) { const [a, b] = st.pop(); let md = 0, mi = -1; const ax = p[a * 2], az = p[a * 2 + 1], dx = p[b * 2] - ax, dz = p[b * 2 + 1] - az, L = Math.hypot(dx, dz) || 1;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((p[i * 2] - ax) * dz - (p[i * 2 + 1] - az) * dx) / L; if (d > md) { md = d; mi = i; } }
    if (md > eps) { keep[mi] = 1; st.push([a, mi], [mi, b]); } }
  const o = []; for (let i = 0; i < n; i++) if (keep[i]) o.push(p[i * 2], p[i * 2 + 1]); return o; }
async function planRoute(via) { // via: [[x, z], ...] -> { pts: [[lat, lon, via index or -1]], km } or { err, leg }
  if (!tilesUrl || !O) return { err: 'nochnicht', leg: 0 };
  const pts = []; let km = 0;
  for (let i = 0; i + 1 < via.length; i++) { const r = await planLeg(via[i][0], via[i][1], via[i + 1][0], via[i + 1][1]); if (r.err) return { err: r.err, leg: i, which: r.which };
    const q = dpSimplify(r.p, 6); for (let k = 2; k < q.length; k += 2) km += Math.hypot(q[k] - q[k - 2], q[k + 1] - q[k - 1]) / 1000;
    for (let k = i ? 2 : 0; k < q.length; k += 2) { const ll = toLatLon(q[k], q[k + 1]); pts.push([+ll[0].toFixed(5), +ll[1].toFixed(5), k === 0 ? i : k === q.length - 2 ? i + 1 : -1]); } }
  return { pts, km };
}
self.onmessage = e => {
  const m = e.data;
  if (HELFER) { if (m.type === 'stinit') { applyInit(m.init); tilesUrl = m.tilesUrl; return; } /* Runde 340: the helper for bridge pieces */
    if (m.type === 'pinit') { INITMSG = m.init; applyInit(m.init); tilesUrl = m.tilesUrl; POOLIDX = m.idx; return; } /* Runde 463: a pool worker */
    if (m.type === 'punit') { if (m.u.w !== POOLIDX || !m.u.w) capApply(m.u); return; }
    if (m.type === 'pdbg') { (async () => { let r; try { r = await eval(m.code); } catch (er) { r = String(er); } self.postMessage({ pid: m.pid, r: JSON.stringify(r) }); })(); return; } /* debug hook for test tools (werkzeuge/) */
    if (m.type === 'pgo') { const f = GOW.get(m.pid); if (f) { GOW.delete(m.pid); f(); } return; } /* Runde 481 */
    if (m.type === 'pkomp') { const f = KOMPW.get(m.pid); if (f) { KOMPW.delete(m.pid); f(m); } else KOMPW.set(m.pid, m); return; }
    if (m.type === 'pbau') { poolTask(m).catch(er => self.postMessage({ pid: m.pid, err: String(er && er.message || er) + ' @ ' + String(er && er.stack || '').split('\n').slice(1, 3).join(' | ') })); return; }
    if (m.type === 'stuecke') { stueckeTask(m.tx, m.ty).then(r => self.postMessage({ id: m.id, r }), er => self.postMessage({ id: m.id, err: String(er && er.message || er) })); return; }
    return; } /* Runde 338/340 */
  if (m.type === 'dbg') { (async () => { let r; try { r = await eval(m.code); } catch (er) { r = String(er); } post({ type: 'dbg', r: JSON.stringify(r) }); })(); return; } // debug hook for test tools (werkzeuge/)
  if (m.type === 'route') { planRoute(m.via).then(r => post({ type: 'route', id: m.id, r }), er => post({ type: 'route', id: m.id, r: { err: 'fehler', msg: String(er), leg: 0 } })); return; }
  if (m.type === 'wo') { whereAmI(m.x, m.z).then(r => post({ type: 'wo', id: m.id, r }), () => post({ type: 'wo', id: m.id, r: null })); return; }
  if (m.type === 'maptile') { mapTile(m.z, m.x, m.y).catch(err => post({ type: 'maptile', key: m.z + '/' + m.x + '/' + m.y, z: m.z, map: null })); return; }
  if (m.type === 'init') { INITMSG = m; applyInit(m); update(); }
  else if (m.type === 'frei') parSet(!m.on); /* Runde 505: world free -> neighbours one after another again, blind builds again */
  else if (m.type === 'pos' && O) { pos = { AH: aheadPts(m.ah, m.x, m.z), X: m.x / O.c + O.X0, Y: -m.z / O.c + O.Y0, AX: (m.x + Math.max(-700, Math.min(700, (m.vx || 0) * 8))) / O.c + O.X0, AY: -(m.z + Math.max(-700, Math.min(700, (m.vz || 0) * 8))) / O.c + O.Y0 }; update(); } // AX/AY: where the player will be in ~8 s (Runde 56: load ahead at speed)
  else if (m.type === 'prefetch') { // warm the cache while the player is still in the profile screen
    TERRAIN_ON = !!m.terrain;
    const o = merc(m.lat, m.lon); if (!O) { O = { X0: o.X, Y0: o.Y, c: Math.cos(m.lat * Math.PI / 180) }; pos = { X: o.X, Y: o.Y }; update(); }
  }
};
