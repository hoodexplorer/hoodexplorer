/* HoodExplorer demo client: profile, rendering, controls, game loop. Data comes from worker.js. */
(function () {
'use strict';
const $ = id => document.getElementById(id);
const R = 6378137;
const merc = (lat, lon) => ({ X: lon * Math.PI / 180 * R, Y: Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) * R });
const store = { get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } } };

/* ================================================================ worker */
let worker = null, workerOrigin = null;
// terrain switch (settings): on by default; switching rebuilds the world
// view distance (settings): 1 normal, 2 far, 3 very far - thinner fog and larger load radii in the worker (more data, more work on the phone)
const VIEW = (() => { try { const v = +localStorage.getItem('hx.view'); return v >= 1 && v <= 3 ? v : 1; } catch (e) { return 1; } })(), VIEW_FOG = [1, .62, .42][VIEW - 1];
const WELT = (() => { const q = new URLSearchParams(location.search).get('welt'); if (/^(heute|west|cyber|mittel)$/.test(q)) return q; // Runde 93: world switch (welten.js)
  try { const v = JSON.parse(localStorage.getItem('hx.welt')); return /^(west|cyber|mittel)$/.test(v) ? v : 'heute'; } catch (e) { return 'heute'; } })(); window.HX_WELT = WELT;
const TERRAIN = (() => { try { const v = JSON.parse(localStorage.getItem('hx.terrain')); return v === null ? true : !!v; } catch (e) { return true; } })();
// terrain heights, sent by the worker per Terrarium tile (zoom 13); heights relative to the start point, 0 without terrain
const TER = { tiles: new Map(), far: new Map(), h0: null, z: 14 }; /* Runde 341: zoom 14 (laser terrain, ~6 m per pixel) */
// underpass troughs from the worker (see worker.js DIPS): [x, z, ux, uz, hw, F, R, D] each; keyed by tile, deduplicated on use
const FU744 = new Map(); /* Runde 744: raised pixels of the height tiles (worker, bridge744) */
const DIPS_APP = new Map(), PASS_APP = new Map(), POOLS_APP = new Map(); /* Runde 259: pool basins per map tile (no fish there) */
/* Runde 271 (Nutzer: 'I sink in at the pool edge'): the 2 m water raster sees outdoor-pool basins 2.2 m larger (Runde 263, the bank lies under the deck) -
   for walking and swimming only the real basin outline counts there */
function nearFrei(x, z, d) { for (const a of POOLS_APP.values()) for (let k = 0; k < a.length; k++) { if (!(a.f && a.f[k])) continue; const r = a[k], n = r.length / 2;
    let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (let i = 0; i < r.length; i += 2) { if (r[i] < x0) x0 = r[i]; if (r[i] > x1) x1 = r[i]; if (r[i + 1] < z0) z0 = r[i + 1]; if (r[i + 1] > z1) z1 = r[i + 1]; }
    if (x < x0 - d || x > x1 + d || z < z0 - d || z > z1 + d) continue;
    for (let i = 0; i < n; i++) { const j = (i + 1) % n, ax = r[i * 2], az = r[i * 2 + 1], ex = r[j * 2] - ax, ez = r[j * 2 + 1] - az, q = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez || 1)));
      if ((ax + ex * q - x) ** 2 + (az + ez * q - z) ** 2 <= d * d) return true; } } return false; }
/* Runde 453: the outdoor-pool measures the game needs, from the worker's table (worker.js POOLM): water below the edge, water depth, deck zone */
const POOLM_APP = { surf: .18, depth: 1.32, zone: 4.6 };
const poolDeck = (x, z) => POOLS_APP.size > 0 && !inPool(x, z, 1) && nearFrei(x, z, POOLM_APP.zone);
function inPool(x, z, frei) { for (const a of POOLS_APP.values()) for (let k = 0; k < a.length; k++) if ((!frei || (a.f && a.f[k])) && inPoly(x, z, a[k])) return true; return false; } /* frei: only outdoor-pool basins (Runde 262) */ /* Runde 248: building passages per map tile - [ax, az, bx, bz, half width] */
function inPassage(x, z) { for (const a of PASS_APP.values()) for (let i = 0; i < a.length; i += 5) { const ex = a[i + 2] - a[i], ez = a[i + 3] - a[i + 1], l2 = ex * ex + ez * ez || 1, t = Math.max(0, Math.min(1, ((x - a[i]) * ex + (z - a[i + 1]) * ez) / l2));
  if ((a[i] + ex * t - x) ** 2 + (a[i + 1] + ez * t - z) ** 2 < a[i + 4] * a[i + 4]) return true; }
  const G = window.HX_PASS; if (G) for (const v of G.list) { const ex = v[2] - v[0], ez = v[3] - v[1], l2 = ex * ex + ez * ez || 1, t = Math.max(0, Math.min(1, ((x - v[0]) * ex + (z - v[1]) * ez) / l2)); /* Runde 356: the opened gateway (it may reach past the mapped passage) */
    if ((v[0] + ex * t - x) ** 2 + (v[1] + ez * t - z) ** 2 < (v[4] + .3) * (v[4] + .3)) return true; }
  return false; }
// bridge railings [x0, z0, x1, z1, offset] per tile: solid for whoever is up on the deck (phone test: walked through them)
const RAILS = new Map();
/* Runde 647 (Hamburg: stairs and paths that join a bridge from the side ended at its railing): where a street or path on the ground crosses the line of a railing at the height of the deck,
   the railing lets through. The crossings of a railing piece are looked up once, when someone first touches it */
const RGATE = { v: -1, m: new Map() };
function railGate(a, i, lat, s, x, z, g) {
  if (RGATE.v !== TILEVER) { RGATE.v = TILEVER; RGATE.m = new Map(); } let A = RGATE.m.get(a); if (!A) RGATE.m.set(a, A = new Map()); const o = a[i + 4] < .2 ? 0 : lat < 0 ? -a[i + 4] : a[i + 4], k = o < 0 ? -i - 1 : i; let l = A.get(k);
  if (!l) { A.set(k, l = []); const ex = a[i + 2] - a[i], ez = a[i + 3] - a[i + 1], L = Math.hypot(ex, ez), ux = ex / L, uz = ez / L, px = a[i] + uz * o, pz = a[i + 1] - ux * o;
    for (const t of tiles.values()) for (const r of t.roads || []) { if (r.b || r.k === 'r') continue; const p = r.p; for (let j = 0; j + 3 < p.length; j += 2) { const h0 = (p[j] - px) * uz - (p[j + 1] - pz) * ux, h1 = (p[j + 2] - px) * uz - (p[j + 3] - pz) * ux; if (h0 * h1 > 0 || h0 === h1) continue;
        const q = h0 / (h0 - h1), cx = p[j] + (p[j + 2] - p[j]) * q, cz = p[j + 1] + (p[j + 3] - p[j + 1]) * q, sc = (cx - px) * ux + (cz - pz) * uz; if (sc > -.5 && sc < L + .5) l.push(sc, Math.max(1, r.w / 2)); } } }
  for (let j = 0; j < l.length; j += 2) if (Math.abs(s - l[j]) < l[j + 1] && Math.abs(terrainH(x, z, -99) - g) < 1) return true; return false; }
function railAt(x, z, y) {
  for (const a of RAILS.values()) for (let i = 0; i < a.length; i += 5) {
    const ax = a[i], az = a[i + 1], ex = a[i + 2] - ax, ez = a[i + 3] - az, L = Math.hypot(ex, ez); if (L < .1) continue;
    const s = ((x - ax) * ex + (z - az) * ez) / L; if (s < -.2 || s > L + .2) continue;
    const t = Math.abs(((x - ax) * ez - (z - az) * ex) / L); if (Math.abs(t - a[i + 4]) > .35) continue;
    if (y === undefined) return true; let sd = SPAN_APP.size ? spanDeck(x, z) : null;
    /* Runde 646 (Nutzer, Altenbeken Stapelsberg: "als wäre da eine unsichtbare Wand"): a railing a little outside its deck found no deck there and stood on the street 30 m below - the deck is asked beside the railing too, up to 2 m to either side and on the centre line */
    if (sd === null && SPAN_APP.size) { const px = ax + ex * s / L, pz = az + ez * s / L, nx = -ez / L, nz = ex / L; for (const o of [0, -.7, .7, -1.4, 1.4, -2, 2]) { const d = spanDeck(px + nx * o, pz + nz * o); if (d !== null && (sd === null || d > sd)) sd = d; } }
    const g = sd !== null ? sd : terrainRaw(x, z) + (ELEV_APP.size ? bridgeElev(x, z) : 0); if (y > g - 1.5 && y < g + 1.0 && !railGate(a, i, ((x - ax) * ez - (z - az) * ex) / L, s, x, z, g)) return true; } // on deck level and not jumping over it (railing .95 m)
  return false;
}
/* Runde 485: the troughs in 16 m cells too (dipInfo runs for every height asked) */
const DPG = { v: -1, g: new Map() }; let DPV = 0;
function dipIndex() { if (DPG.v === DPV) return; DPG.v = DPV; DPG.g.clear();
  for (const a of DIPS_APP.values()) for (let i = 0; i < a.length; i += 9) { const r = Math.hypot(Math.max(0, a[i + 5]) + a[i + 6], a[i + 4]) + 1;
    for (let ix = Math.floor((a[i] - r) / 16); ix <= Math.floor((a[i] + r) / 16); ix++) for (let iz = Math.floor((a[i + 1] - r) / 16); iz <= Math.floor((a[i + 1] + r) / 16); iz++) { const k = ix * 100003 + iz; let l = DPG.g.get(k); if (!l) DPG.g.set(k, l = []); l.push(a, i); } } }
function dipInfo(x, z, h) { // h: ground before the trough (Runde 621: a portal trough ends at the street's own level, a[i + 8]) // depth of the trough here and whether a bridge deck may lie above (flat part)
  dipIndex(); const l = DPG.g.get(Math.floor(x / 16) * 100003 + Math.floor(z / 16)); if (!l) return null;
  let m = 0, flat = false; for (let k = 0; k < l.length; k += 2) { const a = l[k], i = l[k + 1];
    const dx = x - a[i], dz = z - a[i + 1], sd = dx * a[i + 2] + dz * a[i + 3], s = Math.abs(sd), t = Math.abs(-dx * a[i + 3] + dz * a[i + 2]), F = a[i + 5];
    if (F < 0 && sd > 0) continue; // tunnel approach: one-sided, the ground over the tunnel stays (Runde 79)
    if (t > a[i + 4] || s >= Math.max(0, F) + a[i + 6]) continue; let v = s <= F ? a[i + 7] : a[i + 7] * (1 - (s - Math.max(0, F)) / a[i + 6]); if (h !== undefined && a[i + 8] > -1e5) v = Math.min(v, Math.max(0, h - a[i + 8])); if (v > m) { m = v; flat = s <= F; } }
  return m > 0 ? { d: m, flat } : null;
}
// ground height; yRef = height of whoever stands there: under a bridge deck it picks the deck when coming from above, the trough below otherwise
/* shared height raster (worker buildDZ): height = terrain * (1 - W) + W * T on 4 m cells - the same function the ground is built from */
const DZ_APP = new Map();
function dzA(F, A, x, z) { const fx = (x - F.x0) / F.c, fz = (z - F.z0) / F.c, i = Math.floor(fx), j = Math.floor(fz); if (i < 0 || j < 0 || i >= F.nx - 1 || j >= F.nz - 1) return 0;
  const u = fx - i, v = fz - j, o = j * F.nx + i;
  if (u + v <= 1) { const a = A[o]; return a + (A[o + 1] - a) * u + (A[o + F.nx] - a) * v; }
  const d = A[o + F.nx + 1]; return d + (A[o + F.nx] - d) * (1 - u) + (A[o + 1] - d) * (1 - v); }
/* Runde 652 (Nutzer, Köln Konrad-Adenauer-Ufer: "versinkende Autos"): before a tunnel the street is drawn on its own height line, the trough formula lay up to 0.9 m
   under it. The worker hands over the drawn height of the grid nodes there (DZ.por) */
let POROFF = false; function dzPor(x, z) { let bi = -1, F = null; for (const f of DZ_APP.values()) { const fx = (x - f.x0) / f.c, fz = (z - f.z0) / f.c, ins = Math.min(fx, fz, f.nx - 1 - fx, f.nz - 1 - fz); if (ins > bi) { bi = ins; F = f; } } if (!F || !F.por || POROFF) return null;
  const fx = (x - F.x0) / F.c, fz = (z - F.z0) / F.c, i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, o = j * F.nx + i, P = F.por, b = P.get(o + 1), c = P.get(o + F.nx); if (b === undefined || c === undefined) return null;
  if (u + v <= 1) { const a = P.get(o); return a === undefined ? null : a + (b - a) * u + (c - a) * v; } const d = P.get(o + F.nx + 1); return d === undefined ? null : d + (c - d) * (1 - u) + (b - d) * (1 - v); }
/* Runde 666: the cells beside a lower street that are drawn in metres (worker, FC), 25 heights of the top and 25 of the ground under it - who stands there stands on what is drawn, who drives well below an upper street on the ground there */
let DZB_ = null, FEINAUS = false; function dzFein(x, z, yRef) { const F = DZB_; if (!F || !F.fein || FEINAUS) return null; const fx = (x - F.x0) / F.c, fz = (z - F.z0) / F.c, i = Math.floor(fx), j = Math.floor(fz), q = F.fein.get(j * F.nx + i); if (q === undefined) return null;
  const A = F.feinA, a = (fx - i) * 4, b = (fz - j) * 4, k = Math.min(3, Math.floor(a)), l = Math.min(3, Math.floor(b)), u = a - k, v = b - l, p = q + l * 5 + k, at = p => u + v <= 1 ? A[p] + (A[p + 1] - A[p]) * u + (A[p + 5] - A[p]) * v : A[p + 6] + (A[p + 5] - A[p + 6]) * (1 - u) + (A[p + 1] - A[p + 6]) * (1 - v), t = at(p); return yRef !== undefined && yRef < t - 2 ? at(p + 25) : t; }
function dzH(x, z) { DZB_ = null; const h = terrainGrid(x, z); if (!DZ_APP.size) return h; let bw = 0, bf = null;
  /* Runde 583 (Nutzer, Westhofen: Strasse unter der A1): the rasters of neighbouring tiles overlap by ~42 m; the ground there is drawn by the
     tile that owns the point (the raster it lies deepest inside) - that raster counts, now that it carries the drawn street heights */
  let bi = -1; for (const F of DZ_APP.values()) { const fx = (x - F.x0) / F.c, fz = (z - F.z0) / F.c, ins = Math.min(fx, fz, F.nx - 1 - fx, F.nz - 1 - fz); if (ins > bi) { bi = ins; bf = F; } }
  DZB_ = bf; if (bf) bw = dzA(bf, bf.W, x, z); if (!(bw > 0)) return h;
  if (!bf) return h; /* Runde 350: as the worker lays it - per 4 m node the lift W * (T - ground at the node), between the nodes on triangles */
  if (bf.dg !== TG_GEN) { bf.dg = TG_GEN; bf.dc = new Float32Array(bf.W.length).fill(NaN); }
  const dc = bf.dc, nd = o => { let v = dc[o]; if (v !== v) { const w = bf.W[o]; if (!w) v = 0; else { const i = o % bf.nx, j = (o - i) / bf.nx; v = bf.WT[o] - w * terrainGrid(bf.x0 + i * bf.c, bf.z0 + j * bf.c); if (Math.abs(v) < .01) v = 0; } dc[o] = v; } return v; };
  const fx = (x - bf.x0) / bf.c, fz = (z - bf.z0) / bf.c, i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, o = j * bf.nx + i;
  let b; if (u + v <= 1) { const a = nd(o); b = h + a + (nd(o + 1) - a) * u + (nd(o + bf.nx) - a) * v; } else { const d = nd(o + bf.nx + 1); b = h + d + (nd(o + bf.nx) - d) * (1 - u) + (nd(o + 1) - d) * (1 - v); }
  if (bw <= .5) return b; const k = Math.min(1, (bw - .5) * 2); return b + (dzA(bf, bf.WT, x, z) + (1 - bw) * h - b) * k; } /* Runde 415: fully levelled - on the levelled plane (as the worker) */
/* raised bridge decks (worker Runde 51): segments x0, z0, x1, z1, half width, height above the terrain */
/* Runde 437 (vehicles on the line net): ramps where a line leaves a bridge deck (worker rasterGround RS): segments [x0, z0, o0, x1, z1, o1,
   half width, embankment] with the rise o over the ground; kept per tile with an 8 m cell index. Everything that stands on the ground
   (cars, trains, figure, passers-by) goes through terrainH and so drives up the ramp instead of through it */
const RAMP_APP = new Map();
function rampSet(key, a) { if (!a || !a.length) { RAMP_APP.delete(key); return; } const cells = new Map();
  for (let i = 0; i < a.length; i += 8) { const r = a[i + 6] + (a[i + 7] < 0 ? (-1 - a[i + 7]) * 1.5 + .5 : a[i + 7] ? Math.max(Math.abs(a[i + 2]), Math.abs(a[i + 5])) * 1.5 + .5 : 0); /* Runde 581: flag < 0 - absolute heights, the rise in the flag */
    for (let cx = Math.floor((Math.min(a[i], a[i + 3]) - r) / 8); cx <= Math.floor((Math.max(a[i], a[i + 3]) + r) / 8); cx++) for (let cz = Math.floor((Math.min(a[i + 1], a[i + 4]) - r) / 8); cz <= Math.floor((Math.max(a[i + 1], a[i + 4]) + r) / 8); cz++) {
      const k = cx * 65536 + cz; let l = cells.get(k); if (!l) cells.set(k, l = []); l.push(i); } }
  /* Runde 581: per piece the first and last piece of its chain (pieces go on where one ends where the next starts) - a ramp ends square at its free ends */
  /* Runde 585 (Bielefeld OWD: the ramp up to the bridge cut off, the figure 4 m under its road): two ramps of one line meeting at their foot were one chain
     running back on itself - its "end" pointed back, and the square end cut the upper ramp. A piece turning back (directions opposed) starts a chain of its own */
  const go = (q, r) => (a[q * 8 + 3] - a[q * 8]) * (a[r * 8 + 3] - a[r * 8]) + (a[q * 8 + 4] - a[q * 8 + 1]) * (a[r * 8 + 4] - a[r * 8 + 1]) > 0;
  const n = a.length / 8, cs = new Int32Array(n), ce = new Int32Array(n); for (let q = 0; q < n; q++) cs[q] = q > 0 && a[q * 8 - 5] === a[q * 8] && a[q * 8 - 4] === a[q * 8 + 1] && go(q - 1, q) ? cs[q - 1] : q;
  for (let q = n - 1; q >= 0; q--) ce[q] = q < n - 1 && a[q * 8 + 8] === a[q * 8 + 3] && a[q * 8 + 9] === a[q * 8 + 4] && go(q, q + 1) ? ce[q + 1] : q;
  RAMP_APP.set(key, { a, cells, cs, ce }); }
function rampOff(x, z, h0) { const k = Math.floor(x / 8) * 65536 + Math.floor(z / 8); let best = 0, bd = Infinity, up = 0; /* raised: the highest ramp or embankment (as drawn, the upper one covers); in a cut: the nearest */
  /* Runde 585 (Bielefeld OWD/Stapenhorststrasse: cars on the street beside the ramp's foot 1.3 m in the air): the 4 m ground margin in hw now for everyone, and of it 0.3 m, not 1 m (a street passing beside and under the ramp 8.1 m from its line, half width 7.4 m)
     (since Runde 584 the game's ground carries the drawn heights there - beside a ramp the ground stays as drawn, the street below or the slope). And a ramp is a chain of 2 m pieces, each
     reaching hw (carriageway + 4 m margin) round its ends - an upper piece's disc reached over the lower part of the same ramp and, the highest
     winning, lifted it. Within one chain only its nearest piece counts (as drawn: the line's height across from the point); between chains the highest */
  let cR = null, cC = -1, cd = Infinity, cv = null; const fl = () => { if (cv !== null) { if (cv > up) up = cv; if (cv < 0 && cd < bd) { bd = cd; best = cv; } } cv = null; cd = Infinity; };
  for (const R of RAMP_APP.values()) { const l = R.cells.get(k); if (!l) continue; const a = R.a;
    for (const i of l) { const ch = R.cs[i / 8]; if (R !== cR || ch !== cC) { fl(); cR = R; cC = ch; } const ex = a[i + 3] - a[i], ez = a[i + 4] - a[i + 1], L2 = ex * ex + ez * ez || 1; const ru = ((x - a[i]) * ex + (z - a[i + 1]) * ez) / L2, u = Math.max(0, Math.min(1, ru)), d = Math.hypot(a[i] + ex * u - x, a[i + 1] + ez * u - z);
      const o = a[i + 2] + (a[i + 5] - a[i + 2]) * u - (a[i + 7] < 0 ? (h0 === undefined ? (DZ_APP.size ? dzH(x, z) : terrainGrid(x, z)) : h0) : 0), hw = a[i + 6]; let v = null; /* Runde 581: flag < 0 - absolute heights from the worker, the rise over the game's own ground here */
      const rs = (q) => { const ax = a[q], az = a[q + 1], fx = a[q + 3] - ax, fz = a[q + 4] - az; return ((x - ax) * fx + (z - az) * fz) / (fx * fx + fz * fz || 1); };
      if (d <= (a[i + 7] < 0 ? Math.max(2, hw - 3.7) : hw) && rs(R.cs[i / 8] * 8) >= -.02 && rs(R.ce[i / 8] * 8) <= 1.02) { if (d < cd) { cd = d; cv = o; } continue; } /* Runde 581: square at the chain's free ends (the start at the deck), round only between its pieces. Runde 582 (Bielefeld OWD/Stapenhorststrasse: cars on the junction beside the ramp drove 1.7 m in the air): hw holds the 4 m ground margin (RAS_G) - a vehicle is lifted only within the carriageway + 1 m */ else if (a[i + 7] > 0 && o > 0 && ru >= -.02 && ru <= 1.02) { /* Runde 585: not for lines with absolute heights - their slope is in the game's ground (Runde 584), where the drawn rules (a street beats a slope) already decided */ /* Runde 472: the slope beside the ramp, not round its ends (as the drawn ground) */ const t = Math.max(0, Math.min(1, (d - hw) / (o * 1.5 + .01))); if (t < 1) v = o * (1 - t); }
      if (v === null) continue; if (v > up) up = v; if (v < 0 && d < bd) { bd = d; best = v; } } }
  fl(); return up > 0 ? up : best; }
const ELEV_APP = new Map(), SPAN_APP = new Map(); // SPAN_APP (Runde 83): bridge decks spanning straight between their ends [x0, z0, x1, z1, half width, h0, h1]
/* Runde 485 (phone, Berlin zoomed out: 18 fps standing still): spanDeck and bridgeElev went through every bridge piece of every loaded tile for each
   height asked with a reference height (cars every 80 cm, the figure, passers-by) - 0.14 ms a call in Berlin. Now in 16 m cells, rebuilt when the pieces change */
const BSG = { v: -1, e: new Map(), s: new Map() }; let BRV = 0;
function bsIndex() { if (BSG.v === BRV) return; BSG.v = BRV; BSG.e.clear(); BSG.s.clear();
  const put = (G, a, i, w) => { for (let ix = Math.floor((Math.min(a[i], a[i + 2]) - w) / 16); ix <= Math.floor((Math.max(a[i], a[i + 2]) + w) / 16); ix++) for (let iz = Math.floor((Math.min(a[i + 1], a[i + 3]) - w) / 16); iz <= Math.floor((Math.max(a[i + 1], a[i + 3]) + w) / 16); iz++) { const k = ix * 100003 + iz; let l = G.get(k); if (!l) G.set(k, l = []); l.push(a, i); } };
  for (const a of ELEV_APP.values()) for (let i = 0; i < a.length; i += 6) put(BSG.e, a, i, a[i + 4]);
  for (const a of SPAN_APP.values()) for (let i = 0; i < a.length; i += 7) put(BSG.s, a, i, Math.abs(a[i + 4])); }
/* Runde 735 (Pforzheim, Goldschmiedesteg: the autopilot looked for a way over open ground and took a footbridge 2 m wide, stuck in its railing): the deck here is narrower than a car needs (half width with 1.6 m margin) */
function steg(x, z) { if (!SPAN_APP.size) return false; bsIndex(); const l = BSG.s.get(Math.floor(x / 16) * 100003 + Math.floor(z / 16)); if (!l) return false; let s = false; for (let k = 0; k < l.length; k += 2) { const a = l[k], i = l[k + 1], w = Math.abs(a[i + 4]), ex = a[i + 2] - a[i], ez = a[i + 3] - a[i + 1], q = Math.max(0, Math.min(1, ((x - a[i]) * ex + (z - a[i + 1]) * ez) / (ex * ex + ez * ez || 1))); if (w === 1.0625) continue; /* Runde 736: strip of a walking area */
  if (Math.hypot(x - a[i] - ex * q, z - a[i + 1] - ez * q) < w) { if (w > 2.8) return false; s = true; } } return s; }
function spanDeck(x, z) { let best = null, bd = Infinity; bsIndex(); const l = BSG.s.get(Math.floor(x / 16) * 100003 + Math.floor(z / 16)); if (!l) return null; for (let k = 0; k < l.length; k += 2) { const a = l[k], i = l[k + 1]; const ex = a[i + 2] - a[i], ez = a[i + 3] - a[i + 1], L2 = ex * ex + ez * ez || 1, q = Math.max(0, Math.min(1, ((x - a[i]) * ex + (z - a[i + 1]) * ez) / L2));
  const d = Math.hypot(x - a[i] - ex * q, z - a[i + 1] - ez * q), dd = d + (a[i + 4] < 0 ? 1000 : a[i + 4] === 1.0625 ? 500 : 0); if (d < Math.abs(a[i + 4]) && dd < bd) { bd = dd; best = a[i + 5] + (a[i + 6] - a[i + 5]) * q; } } return best; } // the nearest deck: parallel bridges (carriageway and slip road) overlap; Runde 87: a tile's own deck first, a neighbour's (half width < 0) only where none
function bridgeElev(x, z) { bsIndex(); const l = BSG.e.get(Math.floor(x / 16) * 100003 + Math.floor(z / 16)); if (!l) return 0; for (let k = 0; k < l.length; k += 2) { const a = l[k], i = l[k + 1]; const ex = a[i + 2] - a[i], ez = a[i + 3] - a[i + 1], L2 = ex * ex + ez * ez || 1, q0 = ((x - a[i]) * ex + (z - a[i + 1]) * ez) / L2, q = Math.max(0, Math.min(1, q0)); if (q0 < -.02 || q0 > 1.02) continue; /* Runde 581: end pieces square, as drawn */
  if (Math.hypot(x - a[i] - ex * q, z - a[i + 1] - ez * q) < a[i + 4]) return a[i + 5]; } return 0; }
// bridge lines of the loaded tiles in 8 m cells (rebuilt when tiles change): the deck carries across a trough everywhere, not only over its flat middle
const BRL = { n: -1, g: new Map() }; let TILEVER = 0;
function onBridgeLine(x, z) {
  if (BRL.n !== TILEVER) { BRL.n = TILEVER; BRL.g.clear(); for (const t of tiles.values()) for (const r of t.roads || []) { if (!r.b) continue; const p = r.p;
      for (let i = 0; i + 3 < p.length; i += 2) { const s = [p[i], p[i + 1], p[i + 2], p[i + 3], r.w / 2 + .6]; for (let ix = Math.floor((Math.min(p[i], p[i + 2]) - 4) / 8); ix <= Math.floor((Math.max(p[i], p[i + 2]) + 4) / 8); ix++) for (let iz = Math.floor((Math.min(p[i + 1], p[i + 3]) - 4) / 8); iz <= Math.floor((Math.max(p[i + 1], p[i + 3]) + 4) / 8); iz++) { const k = ix * 100003 + iz; let l = BRL.g.get(k); if (!l) BRL.g.set(k, l = []); l.push(s); } } } }
  const l = BRL.g.get(Math.floor(x / 8) * 100003 + Math.floor(z / 8)); if (!l) return false;
  for (const s of l) { const ex = s[2] - s[0], ez = s[3] - s[1], L2 = ex * ex + ez * ez || 1, u = Math.max(0, Math.min(1, ((x - s[0]) * ex + (z - s[1]) * ez) / L2)); if (Math.hypot(s[0] + ex * u - x, s[1] + ez * u - z) < s[4]) return true; }
  return false; }

/* ================================================================ tunnels (Runde 80: "tunnels drivable, worked out automatically")
   The tunnel lines of the map (road tunnels from 30/80 m, see the portals of Runde 79) become a tube underground: floor 6 m below the
   ground at both ends of every piece, linear in between (the same height the approach trough reaches at the portal). Walls, ceiling and
   a row of lights are drawn by the game per tile; driving, walking and the autopilot follow the floor. Underground, houses do not block.
   In the diorama the tube and the car show through the ground while one is inside. */
const TUN = { segs: [], g: new Map(), ver: -1, meshes: new Map(), xray: false, alt: new Set() };
const TUN_D = 6, TUN_H = 4.5; /* Runde 621: 4.5 m clear height as real road tunnels (5.2 cut away streets lying 4.6-5 m over the floor, Berlin Alexanderplatz) */
const MOUTH = { a: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) }, b: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) }, t: { value: Array.from({ length: 8 }, () => new THREE.Vector3()) }, e: { value: new Array(8).fill(10) }, n: { value: 0 } }; // the six nearest tunnel mouths, for the ground shader
function mouthFrame(x, z) { const l = (TUN.mouths || []).filter(m => Math.abs(m.x - x) < 400 && Math.abs(m.z - z) < 400); if (l.length > 1) l.sort((a, b) => (a.x - x) ** 2 + (a.z - z) ** 2 - (b.x - x) ** 2 - (b.z - z) ** 2);
  const n = MOUTH.n.value = Math.min(8, l.length); for (let i = 0; i < n; i++) { const m = l[i]; MOUTH.a.value[i].set(m.x, m.z, m.ux, m.uz); MOUTH.b.value[i].set(m.hw, m.y, m.sl, m.len); MOUTH.t.value[i].set(Math.min(m.tp + .3, m.dk ?? 1e4), m.y + m.sl * m.len + m.th + .05, m.ap || 0); MOUTH.e.value[i] = m.ext || 10; } }
function tunGround(x, z) { return DZ_APP.size ? dzH(x, z) : terrainRaw(x, z); }
/* Runde 621 (A7 Elbtunnel): the map cuts a tunnel into several ways. A way beginning 40 m inside the hill took the portal for its own start - two tubes at two
   heights in one opening. Ways that go on in one another (exactly two ends at the point, no sharp turn) are one tunnel */
function tunChain(roads, key) { const L = roads.filter(r => r.k === 't' && r.rail !== 2 && r.p.length >= 4).map(r => ({ k: 't', w: r.w, rail: r.rail ? 1 : 0, o: r.o ? 1 : 0, p: Array.from(r.p) })) /* Runde 630 (Nutzer: "gehe als nächstes die Zugtunnel an"): railway tunnels too, no underground and light rail */, E = new Map(), ek = (x, z) => Math.round(x * 2) + ',' + Math.round(z * 2);
  for (const r of L) for (const i of [0, r.p.length - 2]) { const k = ek(r.p[i], r.p[i + 1]); E.set(k, (E.get(k) || 0) + 1); }
  /* Runde 724 (Siegen, Wellersbergtunnel): at a crossing inside a tunnel (three ends and more) the straightest pair goes on as one tunnel, the others branch off it */
  const ARM = new Map(); for (const r of L) for (const i of [0, r.p.length - 2]) { const k = ek(r.p[i], r.p[i + 1]); if (E.get(k) < 3) continue; const j = i ? i - 2 : 2, x = r.p[j] - r.p[i], z = r.p[j + 1] - r.p[i + 1], l = Math.hypot(x, z) || 1; let a = ARM.get(k); if (!a) ARM.set(k, a = []); a.push([x / l, z / l, r.rail, r.w, r.o]); }
  const GER = new Map(); for (const [k, a] of ARM) { let b = -.96, q = null; if (TUN.alt.has(key)) break; for (let i = 0; i < a.length; i++) for (let j = 0; j < i; j++) { const c = a[i][0] * a[j][0] + a[i][1] * a[j][1]; if (a[i][2] === a[j][2] && a[i][3] === a[j][3] && a[i][4] === a[j][4] && c < b) { b = c; q = [a[i], a[j]]; } } if (q) GER.set(k, q); }
  const gerade = (k, ax, az, bx, bz) => { const q = GER.get(k); if (!q) return false; const f = (u, x, z) => u[0] * x + u[1] * z > .9995 * Math.hypot(x, z); return f(q[0], ax, az) && f(q[1], bx, bz) || f(q[1], ax, az) && f(q[0], bx, bz); };
  const flip = p => { const o = []; for (let i = p.length - 2; i >= 0; i -= 2) o.push(p[i], p[i + 1]); return o; };
  for (let i = 0; i < L.length; i++) { let go = true; while (go) { go = false; for (let j = 0; j < L.length; j++) { if (j === i || !L[j] || L[j].rail !== L[i].rail) continue; const a = L[i].p, b = L[j].p; for (const fa of [0, 1]) for (const fb of [0, 1]) { if (go) continue; const A = fa ? flip(a) : a, B = fb ? flip(b) : b, n = A.length, k = ek(A[n - 2], A[n - 1]); if (k !== ek(B[0], B[1]) || E.get(k) !== 2 && !gerade(k, A[n - 4] - A[n - 2], A[n - 3] - A[n - 1], B[2] - B[0], B[3] - B[1])) continue;
          const ux = A[n - 2] - A[n - 4], uz = A[n - 1] - A[n - 3], vx = B[2] - B[0], vz = B[3] - B[1]; if (ux * vx + uz * vz < .6 * Math.hypot(ux, uz) * Math.hypot(vx, vz)) continue; const o = A.concat(B.slice(2)); L[i] = { k: 't', w: Math.max(L[i].w, L[j].w), rail: L[i].rail, o: L[i].o, p: o, ger: L[i].ger || L[j].ger || (E.get(k) !== 2 ? key : undefined) }; L.splice(j, 1); if (j < i) i--; go = true; }
        if (go) break; } } }
  return L; }
const tunBox = p => { let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity; for (let i = 0; i < p.length; i += 2) { a = Math.min(a, p[i]); c = Math.max(c, p[i]); b = Math.min(b, p[i + 1]); d = Math.max(d, p[i + 1]); } return [a - 2, b - 2, c + 2, d + 2]; };
/* Runde 621 (Garmisch, A7 Elbtunnel): neighbour tiles hold the same tunnel, each cut a little past its edge. Drawn twice, the two floors differed - a step
   across the road, a hole in the wall, and the cut end took the portal for its own. The pieces are joined to one line, a copy lying in another one is dropped */
const tunOn = (x, z, r) => { const b = r.b, p = r.p; if (x < b[0] || x > b[2] || z < b[1] || z > b[3]) return -1; for (let i = 0; i + 3 < p.length; i += 2) { const fx = p[i + 2] - p[i], fz = p[i + 3] - p[i + 1], L2 = fx * fx + fz * fz || 1, u = Math.max(0, Math.min(1, ((x - p[i]) * fx + (z - p[i + 1]) * fz) / L2)); if (Math.hypot(x - p[i] - fx * u, z - p[i + 1] - fz * u) < 1.2) return i; } return -1; };
function tunJoin(L) { const on = tunOn;
  const flip = p => { const o = []; for (let i = p.length - 2; i >= 0; i -= 2) o.push(p[i], p[i + 1]); return o; };
  for (let run = 0, go = true; go && run < 300; run++) { go = false;
    for (let i = 0; i < L.length && !go; i++) for (let j = 0; j < L.length && !go; j++) { if (i === j || L[i].rail !== L[j].rail || L[i].key === L[j].key && !L[i].j && !L[j].j) continue; const A = L[j]; let B = L[i].p, n = B.length, h0 = on(B[0], B[1], A), h1 = on(B[n - 2], B[n - 1], A); if (h0 < 0 && h1 < 0) continue;
      if (h0 >= 0 && h1 >= 0) { const m = (n >> 2) << 1; if (n < 6 || on(B[m], B[m + 1], A) >= 0) { L.splice(i, 1); go = true; } continue; } // a copy of a part of the other
      if (h0 < 0) { B = flip(B); h0 = h1; } let a = A.p, k = h0; if ((a[k + 2] - a[k]) * (B[2] - B[0]) + (a[k + 3] - a[k + 1]) * (B[3] - B[1]) < 0) { a = flip(a); k = on(B[0], B[1], { p: a, b: A.b }); }
      const e = a.length; if (Math.hypot(a[e - 2] - B[0], a[e - 1] - B[1]) > .6 && on(a[e - 2], a[e - 1], L[i]) < 0) continue; // a fork, not the same tunnel
      const p = Array.from(a.slice(0, k + 2)); if (Math.hypot(p[k] - B[0], p[k + 1] - B[1]) < .5) p.length = k; const q = p.concat(Array.from(B)); L[j] = { k: 't', sw: A.sw, w: Math.max(A.w, L[i].w), rail: A.rail, p: q, key: A.key, b: tunBox(q), j: 1, ger: A.ger || L[i].ger }; L.splice(i, 1); go = true; } }
  return L; }
/* Runde 648 (Nutzer: "die Straßenfarbe soll überall gleich sein, zumindest beim Übergang zum Tunnel"): the tunnel's road in the colour of the street before it (the width tells its class, as ROAD in
   worker.js), with its sidewalk strip, in the same light at the opening - 14 m further in it has gone over into the tube's own dim light */
const TWELT = { west: [192, 138, 84], mittel: [160, 142, 120], cyber: [86, 84, 82] }[WELT], TROAD = w => (TWELT || (w >= 10 ? [74, 77, 82] : w >= 9 ? [76, 79, 84] : w >= 8 ? [78, 81, 86] : w >= 7 ? [80, 83, 88] : [84, 87, 91])).map(v => v / 255), TERDE = WELT === 'west' || WELT === 'mittel' /* Runde 731: asphalt with a centre line lay in the tunnels of the old worlds */, TWALK = TERDE ? TWELT.map(v => v * .9 / 255) : [184 / 255, 177 / 255, 163 / 255], TMARK = TERDE ? TROAD(6) : [227 / 255, 220 / 255, 203 / 255], TCURB = TERDE ? TWELT.map(v => v * .8 / 255) : [141 / 255, 138 / 255, 132 / 255];
const tunFloorMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }); tunFloorMat.onBeforeCompile = sh => { sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aIn; varying float vIn;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvIn = aIn;');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vIn;').replace('#include <envmap_fragment>', '#include <envmap_fragment>\noutgoingLight = mix(outgoingLight, diffuseColor.rgb * (diffuseColor.r > .8 ? .9 : .6), vIn);'); };
function tunLow(q, hw) { let l = 0; for (let i = 0; i + 3 < q.length; i += 2) l += Math.hypot(q[i + 2] - q[i], q[i + 3] - q[i + 1]); if (l < 14 || l > 60) return null;
  const n = q.length, X = 24, at = c => { if (c <= 0 || c >= l) { const i = c <= 0 ? 0 : n - 2, j = c <= 0 ? 2 : n - 4, dx = q[i] - q[j], dz = q[i + 1] - q[j + 1], k = Math.hypot(dx, dz) || 1, o = c <= 0 ? -c : c - l; return [q[i] + dx / k * o, q[i + 1] + dz / k * o]; }
    let i = 0, d; while (i + 5 < n && c > (d = Math.hypot(q[i + 2] - q[i], q[i + 3] - q[i + 1]))) { c -= d; i += 2; } d = Math.hypot(q[i + 2] - q[i], q[i + 3] - q[i + 1]) || 1; return [q[i] + (q[i + 2] - q[i]) * c / d, q[i + 1] + (q[i + 3] - q[i + 1]) * c / d]; };
  const N = Math.round((l + 2 * X) / 2), st = (l + 2 * X) / N, R = []; for (let k = 0; k <= N; k++) { const c = k * st - X, [x, z] = at(c), [a, b] = at(c - 1), [e, f] = at(c + 1), d = Math.hypot(e - a, f - b) || 1; let g = Infinity; for (const o of [-.9, 0, .9]) g = Math.min(g, tunGround(x - (f - b) / d * hw * o, z + (e - a) / d * hw * o)); R.push(g); }
  const F = R.map((g, k) => { let a = g, b = g; for (let i = 1; i <= 5; i++) { if (k >= i) a = Math.max(a, R[k - i]); if (k + i <= N) b = Math.max(b, R[k + i]); } return Math.min(a, b); });
  let m = -1, M = -Infinity; for (let k = Math.ceil(X / st); k + 4 <= Math.floor((X + l) / st); k++) { const v = Math.min(...F.slice(k, k + 5)); if (v > M) { M = v; m = k; } } if (m < 0) return null;
  let a = m, b = m + 4; while (a > 1 && !(F[a] < M - 2 && F[a - 1] > F[a] - .25)) a--; while (b < N - 1 && !(F[b] < M - 2 && F[b + 1] > F[b] - .25)) b++; if (a <= 1 || b >= N - 1) return null;
  const T = M - Math.max(F[a] + (F[b] - F[a]) * (m - a) / (b - a), F[a] + (F[b] - F[a]) * (m + 4 - a) / (b - a)); if (T < 2.6 || T > TUN_H + .5 || Math.abs(F[a] - F[b]) > 2 || (b - a) * st < 16) return null;
  const A = at(a * st - X), B = at(b * st - X); return { e: [[...A, F[a]], [...B, F[b]]], th: Math.min(TUN_H, Math.max(2.4, T - .3)), n: c => { const u = Math.max(0, Math.min(N - 1e-6, a + c / st)), k = Math.floor(u); return F[k] + (F[k + 1] - F[k]) * (u - k); } }; }
/* Runde 724 (Karlsruhe, Köln): how far (m) an opening may reach before a street that crosses on top of the tunnel - the cover begins there, as high as fits */
function querUeber(X, Z, ux, uz, hw, len, fw, c0) { let best = len; for (const t of tiles.values()) for (const r of t.roads || []) { if (r.k !== 'r' && (r.k !== 'm' || r.w < 3) || r.b) continue; const q = r.p, rw = r.k === 'r' ? 4 : r.w, b = r.bb || (r.bb = tunBox(q)), m = len + hw; if (X < b[0] - m || X > b[2] + m || Z < b[1] - m || Z > b[3] + m) continue;
    for (let i = 0; i + 3 < q.length; i += 2) { const ex = q[i + 2] - q[i], ez = q[i + 3] - q[i + 1], l = Math.hypot(ex, ez); if (l < .5 || Math.abs(ex * ux + ez * uz) > (r.k === 'r' ? .97 : .85) * l) continue; for (let k = 0, n = Math.ceil(l); k <= n; k++) { const x = q[i] + ex * k / n - X, z = q[i + 1] + ez * k / n - Z, a = x * ux + z * uz; if (a < 1 || a - rw / 2 > best || Math.abs(-x * uz + z * ux) > hw * .8) continue; if (terrainH(x + X, z + Z) - fw(c0 + Math.min(a, len)) < 2.6) continue; best = Math.min(best, a - rw / 2 - .8); } } }
  return best; }
function tunRebuild() { if (TUN.ver === TILEVER) return; POROFF = true; try { for (let n = 0; n < 9 && tunRebuild0(); n++) for (const [k, t] of tiles) if (TUN.alt.has(k) && !t.tunA) { t.tunA = 1; t.tunM = null; } } finally { POROFF = false; } }
/* Runde 722: the opening is a straight box; where the first piece of the line is short it follows the chord of the first 34 m, as long as the way keeps within 1.5 m of it */
function sehne(p, w, l, D) { if (l >= D) return null; const n = p.length / 2, at = k => { const i = w ? n - 1 - k : k; return [p[2 * i], p[2 * i + 1]]; }, A = at(0), Q = []; let s = 0, B = A; for (let k = 1; k < n && s < D; k++) { const C = at(k), d = Math.hypot(C[0] - B[0], C[1] - B[1]), f = Math.min(1, (D - s) / (d || 1)); B = [B[0] + (C[0] - B[0]) * f, B[1] + (C[1] - B[1]) * f]; Q.push(B); s += d; }
  const x = B[0] - A[0], z = B[1] - A[1], q = Math.hypot(x, z) || 1; for (const c of Q) if (Math.abs((c[0] - A[0]) * z - (c[1] - A[1]) * x) / q > 1.5) return null; return [x / q, z / q, q]; }
function tunRebuild0() { TUN.ver = TILEVER; TUN.segs = []; TUN.g.clear(); TUN.mouths = [];
  /* Runde 504 (Nutzer: ruckelt im Stehen, Potsdamer Platz): every tunnel end without a trough looked through all streets of all loaded tiles
     for one ending within 8 m - with the Tiergarten tunnel 18 ms on the PC at each new tile (≈ 100 ms on the phone). The street ends go into
     an 8 m grid once per rebuild */
  const ENDS = new Map(); { const add = (x, z) => { const k = Math.floor(x / 8) * 100003 + Math.floor(z / 8); let l = ENDS.get(k); if (!l) ENDS.set(k, l = []); l.push(x, z); };
    for (const t2 of tiles.values()) for (const r2 of t2.roads || []) { if (r2.k !== 'm') continue; const q = r2.p; if (q.length < 4) continue; add(q[0], q[1]); add(q[q.length - 2], q[q.length - 1]); } }
  const endNear = (x, z) => { const cx = Math.floor(x / 8), cz = Math.floor(z / 8); for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const l = ENDS.get((cx + a) * 100003 + cz + b); if (l) for (let i = 0; i < l.length; i += 2) if (Math.hypot(l[i] - x, l[i + 1] - z) < 8) return true; } return false; };
  const TL = []; for (const [key, t] of tiles) for (const r of t.tunM || (t.tunM = tunChain(t.roads || [], key))) TL.push({ k: 't', w: r.w, sw: !r.rail && r.w >= 6 && r.w < 10 && !(r.o && r.w >= 7) /* the one-way tubes of a dual carriageway have none */, rail: r.rail, p: r.p, key, b: tunBox(r.p), ger: r.ger });
  const TJ = tunJoin(TL), inside = (x, z, r) => TJ.some(o => { if (o === r) return false; const q = o.p, n = q.length; return Math.hypot(q[0] - x, q[1] - z) > 3 && Math.hypot(q[n - 2] - x, q[n - 1] - z) > 3 && tunOn(x, z, o) >= 0; }); // an end in the middle of another tunnel (a fork) is no portal (Stuttgart: a second tube began 15 m behind the opening)
  /* Runde 676 (Karlsruhe, Karoline-Luise-Tunnel): where another tunnel leads on outwards from this end, two tubes part underground - a street that
     happens to end above it made it an exit, and the tubes rose to the crossing on top */
  const leadsOn = (x, z, ux, uz, r) => { for (const o of TJ) { if (o === r || !o.rail !== !r.rail) continue; const q = o.p, n = q.length; for (const [i, d] of [[0, 2], [n - 2, -2]]) { if (Math.hypot(q[i] - x, q[i + 1] - z) > 3) continue; let j = i + d; while (j + d >= 0 && j + d < n && Math.hypot(q[j] - q[i], q[j + 1] - q[i + 1]) < 3) j += d; const dx = q[j] - q[i], dz = q[j + 1] - q[i + 1], l = Math.hypot(dx, dz) || 1; if ((dx * ux + dz * uz) / l > .5) { let m = 0; for (let k = 0; k + 3 < n; k += 2) m += Math.hypot(q[k + 2] - q[k], q[k + 3] - q[k + 1]); return m; } } } return 0; };
  /* Runde 630: where a railway tunnel's entrance stands. The mapped tunnel may begin up on the blurred slope (Cochem: 10 m over the track) - then at its foot.
     Tracks side by side begin at the same place (Brandleitetunnel: 12 m apart, a wall between them) */
  const RE = []; for (const r of TJ) if (r.rail && r.p.length > 3) for (const w of [0, 1]) { const p = r.p, i = w ? p.length - 2 : 0, j = w ? i - 2 : 2, dx = p[i] - p[j], dz = p[i + 1] - p[j + 1], l = Math.hypot(dx, dz) || 1, ux = dx / l, uz = dz / l, gO = s => terrainH(p[i] + ux * s, p[i + 1] + uz * s);
    let g0 = Infinity, back = 4; for (let s = 0; s <= 30; s += 2) g0 = Math.min(g0, gO(s)); if (gO(4) - g0 > 1.5) while (back < 30 && gO(back) > g0 + .5) back += 2; RE.push([p[i], p[i + 1], ux, uz, back, g0]); }
  const railFoot = (x, z, ux, uz) => { let back = 4, g0 = Infinity; for (const e of RE) if (Math.hypot(e[0] - x, e[1] - z) < 7 && e[2] * ux + e[3] * uz > .85) { back = Math.max(back, e[4]); g0 = Math.min(g0, e[5]); } return [back, g0]; };
  /* Runde 652/725: a branch after the tunnel it leaves, also where that one leaves another itself (Darmstadt Wilhelminenstraße: the long branch came first and guessed its height, 2 m under the crossing) */
  { const A = TJ.slice(), IN = new Set(), O = [], v = r => { if (IN.has(r)) return; IN.add(r); if (!r.rail && r.p.length > 3) { const q = r.p, n = q.length; for (const i of [0, n - 2]) if (inside(q[i], q[i + 1], r)) for (const o of A) { if (o === r || o.rail || IN.has(o)) continue; const w = o.p, m = w.length; if (Math.hypot(w[0] - q[i], w[1] - q[i + 1]) > 3 && Math.hypot(w[m - 2] - q[i], w[m - 1] - q[i + 1]) > 3 && tunOn(q[i], q[i + 1], o) >= 0) v(o); } } O.push(r); }; for (const r of A) v(r); for (let i = 0; i < O.length; i++) TJ[i] = O[i]; }
  for (const r of TJ) { const key = r.key, p0 = r.p, n = p0.length / 2; if (n < 2) continue;
    // both ends 10 m longer: the tube reaches into the approach trough (also where the portal moved back behind a street, Runde 79 R5)
    const p = Float32Array.from(p0), hasP = [false, false], hasT = [false, false], extW = [0, 0], flo = [null, null]; let more = 0; /* metres of tunnel beyond its forks */ { const e = (i, j, w) => { if (inside(p0[i], p0[i + 1], r)) { hasP[w] = true; return; } const dx = p[i] - p[j], dz = p[i + 1] - p[j + 1], l = Math.hypot(dx, dz) || 1, ux = dx / l, uz = dz / l; const on = leadsOn(p0[i], p0[i + 1], ux, uz, r); if (on) { more += on; hasP[w] = true; return; } let ext = 10;
        // the portal of this end (a one-sided trough lying on in line, possibly moved back behind a street): the tube starts right there
        for (const a of DIPS_APP.values()) for (let q = 0; q < a.length; q += 9) { if (a[q + 5] >= 0 || (a[q + 7] < .5 && !r.rail)) continue; /* Runde 581: a trough of 1 cm (Köln Kennedy-Ufer north) is no portal - the tube went 25 m on under the open street */ const ox = a[q] - p[i], oz = a[q + 1] - p[i + 1], along = ox * ux + oz * uz, lat = Math.abs(-ox * uz + oz * ux);
          if (along > -54 /* Runde 623: the slope may lie up to 40 m behind the mapped tunnel begin */ && along < 70 && lat < a[q + 4] + 3 && -(a[q + 2] * ux + a[q + 3] * uz) > .85) { ext = Math.max(ext, along + 2); hasP[w] = hasT[w] = true; } }
        /* Runde 630: a railway portal digs no trough (its cutting is in the ground model) - it is one where the ground climbs over the tube within 40 m; the tube begins at most 4 m before the mapped end */
        if (r.rail && hasT[w]) { const [back, g0] = railFoot(p[i], p[i + 1], ux, uz); let up = false; for (let c = 2; c <= Math.min(40, l) && !up; c += 2) up = terrainH(p[i] - ux * c, p[i + 1] - uz * c) > g0 + TUN_H + .6; if (up) { ext = back; if (g0 < terrainH(p[i] + ux * back, p[i + 1] + uz * back) - .7) flo[w] = g0; /* on a rough slope: the floor of the lowest track beside it */ } else { hasT[w] = false; hasP[w] = true; ext = 0; } }
        if (!hasP[w]) { ext = 0; // no trough: an open end only where a surface street goes on - else a tile seam or the next tunnel piece (stays deep)
          const open = endNear(p[i], p[i + 1]);
          if (!open) hasP[w] = true; }
        p[i] += ux * ext; p[i + 1] += uz * ext; extW[w] = ext; }; e(0, 2, 0); e(p.length - 2, p.length - 4, 1); }
    /* Runde 648 (München Varnhagenstraße, 3.6 m high under a wide railway dam): a short road tunnel through a dam lower than the usual tube had no openings.
       It gets a tube as high as fits (at least 2.4 m) from one foot of the dam to the other. NAT = the dam's height along the way, holes dug into it closed */
    let low = null; if (!r.rail && !(hasT[0] && hasT[1]) /* Runde 653: it has its two openings already (München Candidtunnel: one of two parallel tubes took this rule by a centimetre) */ && r.p.length <= 12 && !inside(p0[0], p0[1], r) && !inside(p0[p0.length - 2], p0[p0.length - 1], r)) low = tunLow(p0, Math.min(r.w, 8) / 2 + 1.2);
    if (low) for (const w of [0, 1]) { const i = w ? p.length - 2 : 0, e = low.e[w]; p[i] = e[0]; p[i + 1] = e[1]; flo[w] = e[2]; extW[w] = 0; hasP[w] = hasT[w] = true; }
    let L = 0; const cum = [0]; for (let i = 0; i + 3 < p.length; i += 2) cum.push(L += Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1])); if (L < 20 || (r.rail && !hasT[0] && !hasT[1])) continue;
    if (r.ya === undefined) { r.ya = tunGround(p0[0], p0[1]) - TUN_D; r.yb = tunGround(p0[p0.length - 2], p0[p0.length - 1]) - TUN_D; }
    let ya = r.ya, yb = r.yb; if (!r.rail) { if (hasP[0] && !hasT[0]) { const f = tunnelFork(p0[0], p0[1]); if (f !== null) ya = f; } if (hasP[1] && !hasT[1]) { const f = tunnelFork(p0[p0.length - 2], p0[p0.length - 1]); if (f !== null) yb = f; } } /* Runde 652 (Köln Trankgasse: the branch began 6 m over the tunnel it leaves, a bus jumped up there and on onto the tracks): a fork lies on the floor of the tunnel it leaves */
    const hw = r.rail ? 2.5 : Math.min(r.w, 8) / 2 + 1.2, gA0 = flo[0] !== null ? flo[0] : terrainH(p[0], p[1]), gB0 = flo[1] !== null ? flo[1] : terrainH(p[p.length - 2], p[p.length - 1]); // the road height where the tube begins (also in a cutting)
    /* Runde 621 (Nutzer: tunnels were simply left closed, no rule how they are cut into the ground): from the portal on the floor follows the street until the
       ground climbs over it (cA/cB) - there the tube and its fall begin, not on the level road before it */
    const follow = w => { let y = w ? gB0 : gA0, c = 0; if (!hasT[w]) return [0, y]; const i = w ? p.length - 2 : 0, j = w ? i - 2 : 2, dx = p[j] - p[i], dz = p[j + 1] - p[i + 1], l = Math.hypot(dx, dz) || 1, mx = Math.min(40, l, L * .4);
      for (; c + 1 <= mx; c++) { const x = p[i] + dx / l * (c + 1), z = p[i + 1] + dz / l * (c + 1), g = terrainH(x, z), o = hw * .6, sx = -dz / l * o, sz = dx / l * o; if (g > y + .25 || terrainH(x + sx, z + sz) > y + .5 || terrainH(x - sx, z - sz) > y + .5) break; y = Math.max(y - .12, Math.min(y + .12, g)); } return [c, y]; };
    FEINAUS = true; /* Runde 667 (Essen A 40): where a mouth sits does not hang on how finely the ground beside it is drawn */ const [cA, gA] = follow(0), [cB, gB] = follow(1); FEINAUS = false;
    const gef = (y, z, f, l) => f && !r.rail && y - z > .06 * l ? Math.min(.15, (y - z) / Math.max(1, l)) : .06, sA = gef(gA, yb, hasP[1] && !hasT[1] && hasT[0], L - cA - 4), sB = gef(gB, ya, hasP[0] && !hasT[0] && hasT[1], L - cB - 4); /* Runde 724: a short branch falls as steeply as it must to meet the floor of the tunnel it leaves (it ended 1.4 m over it) */
    const fl0 = c => c < cA ? gA0 + (gA - gA0) * c / cA : L - c < cB ? gB0 + (gB - gB0) * (L - c) / cB : Math.max(sA > .06 ? yb : sB > .06 ? ya : ya + (yb - ya) * c / L, hasP[0] && !hasT[0] ? -1e9 : gA - sA * (c - cA), hasP[1] && !hasT[1] ? -1e9 : gB - sB * (L - c - cB)); // Runde 80: no trough at an end -> a ramp inside the tube from ground level
    /* Runde 626 (Köln Trankgasse: the tube hung 4.7 m over the street at its portal - the other end, on the track field's height, held it up): at an end with a
       trough the floor lies on the street and climbs from there, 6 % or straight to the other end's height */
    const kA = Math.max(.06, (gB - gA) / Math.max(1, L - cA - cB)), kB = Math.max(.06, (gA - gB) / Math.max(1, L - cA - cB));
    const fl = c => { let y = fl0(c); if (hasT[0] && c >= cA) y = Math.min(y, gA + kA * (c - cA)); if (hasT[1] && L - c >= cB) y = Math.min(y, gB + kB * (L - c - cB)); return y; };
    /* Runde 581 (Köln Kennedy-Ufer, under the ramp of the Hohenzollernbrücke: cars dropped 3.5 m at the portal and came out 5 m deep): a trough end too -
       the floor starts at the trough's bottom (gA/gB: the road height where the tube begins) and falls at most 6 % - ya (6 m under the ground at
       the portal, here on the slope of the embankment) only where the trough is as deep. Tile seams and tunnel pieces (no trough, no street) stay deep */
    /* Runde 621 (Garmisch, underpass at the station: road -3.3 m at one end, -3.6 m at the other, the tube sagged to -6 m between them and a dark plate stood across
       the road): with a trough at both ends the floor runs straight from road to road where the ground above leaves room for the tube; else as before */
    const line = c => c < cA || L - c < cB ? fl(c) : gA + (gB - gA) * (c - cA) / Math.max(1, L - cA - cB);
    let flat = hasT[0] && hasT[1]; if (flat && !low) { const mg = Math.max(cA, cB) + Math.min(20, L * .3); for (let i = 0; i + 3 < p.length && flat; i += 2) { const sl = cum[i / 2 + 1] - cum[i / 2], m = Math.max(1, Math.ceil(sl / 10)); for (let k = 0; k <= m; k++) { const c = cum[i / 2] + sl * k / m; if (c < mg || c > L - mg) continue;
      if (tunGround(p[i] + (p[i + 2] - p[i]) * k / m, p[i + 1] + (p[i + 3] - p[i + 1]) * k / m) - line(c) < TUN_H + .3) { flat = false; break; } } } }
    /* Runde 629 (Nutzer, Köln Ehrenfeldgürtel: "eigentlich normale Unterquerungen"): nowhere on its way the ground closes over the tube - an open underpass
       below bridge decks. Its road sank like in a hill and the ground stood through it in jags: here it lies on the ground, at most 5 % up or down */
    const steil = (a, b, f) => f ? Math.max(.1, Math.min(.18, (b - a) / Math.max(1, L - 2))) : .1, stA = steil(gA0, yb, hasP[1] && !hasT[1]), stB = steil(gB0, ya, hasP[0] && !hasT[0]); /* Runde 725 (Düsseldorf): a short ramp up to a fork climbs as steeply as it must to get there */
    let env = null; { const open = inside(p0[0], p0[1], r) || inside(p0[p0.length - 2], p0[p0.length - 1], r) ? 2 : 2.6 /* a branch of another tunnel is no open underpass (Köln) */, N = Math.max(2, Math.ceil(L / 3)), G = []; let cov = false; const at = c => { let i = 0; while (i + 2 < cum.length && cum[i + 1] < c) i++; const l = cum[i + 1] - cum[i] || 1, u = (c - cum[i]) / l, dx = p[2 * i + 2] - p[2 * i], dz = p[2 * i + 3] - p[2 * i + 1]; return [p[2 * i] + dx * u, p[2 * i + 1] + dz * u, -dz / l, dx / l]; }, ln = c => gA0 + (gB0 - gA0) * c / L;
      if (low || L + more >= 150) cov = true; if (L < 150) for (let k = 0; k <= N && !cov; k++) { const c = L * k / N, [x, z, nx, nz] = at(c); if (tunGround(x, z) > ln(c) + open) cov = true; /* Runde 662 (Wuppertal Bundesallee under the plaza bridge: a single hump of 2.2 m made it a tunnel, cars drove through the hump): less than this is no room for a tube */ let g = -Infinity; for (const o of [-.95, -.5, 0, .5, .95]) g = Math.max(g, tunGround(x + nx * hw * o, z + nz * hw * o)); G.push(Math.min(g, ln(c) + open - (open < 2.5 ? .5 : 0)) + .07); }
      if (L < 150 && !cov) env = c => { let y = -Infinity; for (let k = 0; k <= N; k++) y = Math.max(y, G[k] - .05 * Math.abs(c - L * k / N)); return Math.min(y, gA0 + .03 + stA * c, gB0 + .03 + stB * (L - c)); }; }
    const lvl = c => hasT[0] && hasT[1] ? line(c) : hasT[0] ? (c < cA ? fl(c) : gA) : (L - c < cB ? fl(c) : gB); /* tracks run on level into the hill */
    /* Runde 662 (Essen A 40: the ground dips along the way, 2 m over the carriageway - cars drove with their roofs in the lawn): a road tunnel lies deep enough
       for its height under the ground everywhere, falling and climbing at 6 % at most; at its open ends the ramp down from the street comes first */
    let deep = null; /* Runde 695 (Muenchen Marienplatz: the S-Bahn tube hung 10 m over the square - tracks run on level from the portal, the town lies lower): railway tunnels too, at most 4 % */ const fb = r.rail ? lvl : fl, sm = r.rail ? .04 : .06; if (!env && !flat && !low) { const N = Math.max(2, Math.ceil(L / 10)), st = L / N, E = new Float32Array(N + 1); let i = 0, need = false;
      for (let k = 0; k <= N; k++) { const c = k * st; while (i + 2 < cum.length && cum[i + 1] < c) i++; const u = (c - cum[i]) / (cum[i + 1] - cum[i] || 1); E[k] = tunGround(p[2 * i] + (p[2 * i + 2] - p[2 * i]) * u, p[2 * i + 1] + (p[2 * i + 3] - p[2 * i + 1]) * u) - TUN_H - .4; if (E[k] < fb(c)) need = true; }
      if (need) { for (let k = 1; k <= N; k++) E[k] = Math.min(E[k], E[k - 1] + sm * st); for (let k = N - 1; k >= 0; k--) E[k] = Math.min(E[k], E[k + 1] + sm * st);
        deep = c => { const y = fb(c); if (c < cA || L - c < cB) return y; const k = Math.min(N - 1, Math.floor(c / st)), e = E[k] + (E[k + 1] - E[k]) * (c / st - k); return e >= y ? y : Math.max(e, hasP[0] && !hasT[0] ? (r.rail ? -1e9 : ya - .06 * c) : gA - Math.max(sm, sA) * (c - cA), hasP[1] && !hasT[1] ? (r.rail ? -1e9 : yb - .06 * (L - c)) : gB - Math.max(sm, sB) * (L - c - cB)); }; } }
    const floorAt = env || deep || (r.rail ? lvl : flat ? line : fl);
    const th = low ? low.th : TUN_H; const sub = []; for (let i = 0; i + 3 < p.length; i += 2) { const sl = cum[i / 2 + 1] - cum[i / 2], m = Math.max(1, Math.ceil(sl / 6)); for (let k = 0; k < m; k++) { const t0 = k / m, t1 = (k + 1) / m;
        sub.push([p[i] + (p[i + 2] - p[i]) * t0, p[i + 1] + (p[i + 3] - p[i + 1]) * t0, p[i] + (p[i + 2] - p[i]) * t1, p[i + 1] + (p[i + 3] - p[i + 1]) * t1, floorAt(cum[i / 2] + sl * t0), floorAt(cum[i / 2] + sl * t1)]); } }
    /* Runde 621 (Nutzer: "brauchen Tunneleinfahrten nicht in einer Wand enden"): a mouth at every end with a trough - the ground shader leaves the slope out there */
    const MOU = 30; for (const w of [0, 1]) if (hasT[w] || !r.rail && !low && !hasP[w] /* Runde 722 (Köln, Nord-Süd-Fahrt): the street itself runs down to the tunnel, no trough was dug - the slope behind stood closed across the tube */) { const i = w ? p.length - 2 : 0, j = w ? i - 2 : 2, dx = p[j] - p[i], dz = p[j + 1] - p[i + 1], l = Math.hypot(dx, dz) || 1, y = w ? gB : gA;
      const f = floorAt, fw = c => f(w ? L - c : c); let ux = dx / l, uz = dz / l, SE = sehne(p, w, l, Math.min(MOU + 4, L * .6)), c0 = Math.min(w ? cB : cA, Math.max(0, extW[w] - 1)); /* the drawn street ends where the mapped tunnel begins: the opening starts there at the latest (Berlin Alexanderplatz: a strip of grass between them) */ let len = 0, mth = th; // up to where the ground lies over the ceiling; never deep enough: no mouth
      for (let v = 0; v < 2 && !len; v++) { if (v) { if (!SE) break; [ux, uz] = SE; } for (let c = 1; c <= MOU && c0 + c < Math.min(v ? SE[2] : l, L * .6); c++) { const x = p[i] + ux * (c0 + c), z = p[i + 1] + uz * (c0 + c), sx = -uz * hw * .9, sz = ux * hw * .9; if (low) { if (low.n(w ? L - c0 - c : c0 + c) - fw(c0 + c) > 2.5) { len = c + 1; mth = Math.max(2.3, Math.min(th, low.n(w ? L - c0 - len : c0 + len) - fw(c0 + len) - .15)); break; } continue; } if (terrainH(x, z) - fw(c0 + c) > TUN_H + .1) { if (!len) len = c + 1; if (Math.min(terrainH(x + sx, z + sz), terrainH(x - sx, z - sz)) - fw(c0 + c) > TUN_H + .1) { len = c + 1; break; } } } } if (!len) continue;
      if (!low && r.ger) { const X0 = p[i] + ux * c0, Z0 = p[i + 1] + uz * c0, q = querUeber(X0, Z0, ux, uz, hw, len, fw, c0); if (q < len) { len = q; const g = Math.min(...[-.8, 0, .8].map(o => terrainH(X0 + ux * (len + .5) - uz * hw * o, Z0 + uz * (len + .5) + ux * hw * o))) - fw(c0 + len); if (len < 1 || g < 2.8) { TUN.alt.add(r.ger); return true; } /* no room under it: this tile keeps its tunnels in pieces */ mth = Math.min(mth, g - .25); } }
      const M = { x: p[i] + ux * c0, z: p[i + 1] + uz * c0, ux, uz, hw, y: fw(c0), sl: (fw(c0 + len) - fw(c0)) / len, len, th: mth, w: r.w, sw: r.sw, rail: r.rail }; if (low) M.n = a => low.n(w ? L - c0 - a : c0 + a); if (!TUN.mouths.some(m => m.ux * ux + m.uz * uz > .95 && Math.abs((m.x - M.x) * uz - (m.z - M.z) * ux) < 2 && Math.hypot(m.x - M.x, m.z - M.z) < 6)) TUN.mouths.push(M); }
    const DN = sub.map(q => { const l = Math.hypot(q[2] - q[0], q[3] - q[1]) || 1; return [-(q[3] - q[1]) / l, (q[2] - q[0]) / l]; }), mit = (a, b) => { const x = a[0] + b[0], z = a[1] + b[1], k = 2 / Math.max(.8, x * x + z * z); return [x * k, z * k]; }; // corner direction of two pieces in a bend: walls meet (the sky showed through the gaps)
    for (let qi = 0; qi < sub.length; qi++) { const q = sub[qi], s = [q[0], q[1], q[2], q[3], q[4], q[5], hw, key], i = 0; s.rid = r; s.rail = r.rail; s.w = r.w; s.sw = r.sw; s.th = th; if (low) { let c = 0; for (let k = 0; k < qi; k++) c += Math.hypot(sub[k][2] - sub[k][0], sub[k][3] - sub[k][1]); const l = Math.hypot(q[2] - q[0], q[3] - q[1]); s.n = t => low.n(c + l * t); } s.n0 = qi ? mit(DN[qi - 1], DN[qi]) : DN[qi]; s.n1 = qi + 1 < sub.length ? mit(DN[qi], DN[qi + 1]) : DN[qi]; { const mx = (q[0] + q[2]) / 2, mz = (q[1] + q[3]) / 2; s[8] = (hasT[0] && Math.hypot(mx - p[0], mz - p[1]) < cA + MOU + 6) || (hasT[1] && Math.hypot(mx - p[p.length - 2], mz - p[p.length - 1]) < cB + MOU + 6) ? 1 : 0; }
      TUN.segs.push(s); for (let ix = Math.floor((Math.min(s[0], s[2]) - hw) / 16); ix <= Math.floor((Math.max(s[0], s[2]) + hw) / 16); ix++) for (let iz = Math.floor((Math.min(s[1], s[3]) - hw) / 16); iz <= Math.floor((Math.max(s[1], s[3]) + hw) / 16); iz++) { const k = ix * 100003 + iz; let l = TUN.g.get(k); if (!l) TUN.g.set(k, l = []); l.push(s); } } }
  /* Runde 676 (Karlsruhe): an opening beside a street on the ground ends short of its lane (2.6 m from its middle line) - cars drove over the hole */
  if (TUN.mouths.length) for (const t of tiles.values()) for (const r2 of t.roads || []) { if (r2.k !== 'm') continue; const q = r2.p, b = r2.bb || (r2.bb = tunBox(q));
    for (const m of TUN.mouths) { if (m.rail || m.n || m.x < b[0] - 40 || m.x > b[2] + 40 || m.z < b[1] - 40 || m.z > b[3] + 40) continue;
      for (let i = 0; i + 3 < q.length; i += 2) { const ex = q[i + 2] - q[i], ez = q[i + 3] - q[i + 1], l = Math.hypot(ex, ez); if (l < 1 || Math.abs(ex * m.ux + ez * m.uz) < .95 * l) continue;
        const f = (x, z) => [(x - m.x) * m.ux + (z - m.z) * m.uz, -(x - m.x) * m.uz + (z - m.z) * m.ux], A = f(q[i], q[i + 1]), B = f(q[i + 2], q[i + 3]), a0 = Math.max(1, Math.min(A[0], B[0])), a1 = Math.min(m.len, Math.max(A[0], B[0])); if (a1 - a0 < 1) continue;
        const at = a => Math.abs(A[1] + (B[1] - A[1]) * (a - A[0]) / (B[0] - A[0])), d = Math.min(at(a0), at(a1)); if (d > 3.5 && d < m.hw + 2.6) m.hw = Math.max(2.6, d - 2.6); } } }
  TUN.mouths = tunBoxes(TUN.mouths);
  boxMesh(); tunMeshes(); }
spriteUniforms.uMouA = MOUTH.a; spriteUniforms.uMouB = MOUTH.b; spriteUniforms.uMouT = MOUTH.t; spriteUniforms.uMouN = MOUTH.n; // trees and lamps that stood on the slope cut away
// in the opening of a tunnel mouth: the slope is cut out there, whoever comes along the street follows the tube's floor (cars climbed the slope that is not there any more)
function inMouth(x, z) { for (const m of TUN.mouths || []) { const dx = x - m.x, dz = z - m.z, a = dx * m.ux + dz * m.uz, b = -dx * m.uz + dz * m.ux; if (a > -.5 && a < m.len && Math.abs(b) < m.hw) return true; } return false; }
/* Runde 621 (Nutzer: "Hamburg und Garmisch sehen sehr fragmentiert aus", "Tunnelportale können entfallen"): an entrance is one structure, not a cut that
   follows every cell of the ground: tubes side by side share one rectangular opening; straight side walls whose top is the upper hull of the ground beside
   them, one straight front wall where the ground lies over the ceiling on the whole width. The frames the worker set up at road tunnels are gone */
/* Runde 657 (Köln, Hohenzollernbrücke: thin frames stood on the track field): the tops of the walls stand 25 cm over the ground around an opening - where tracks
   run over the tube there is no opening to see, they end under the gravel */
function railOver(x, z) { const key = Math.floor(x / 16) * 100003 + Math.floor(z / 16); for (const t of tiles.values()) { if (!t.roads) continue; let I = t._lg; if (!I) { I = t._lg = new Map(); for (const r of t.roads) { if (r.k !== 'r') continue; const p = r.p; for (let i = 0; i + 3 < p.length; i += 2) for (let a = Math.floor((Math.min(p[i], p[i + 2]) - 7) / 16); a <= Math.floor((Math.max(p[i], p[i + 2]) + 7) / 16); a++) for (let b = Math.floor((Math.min(p[i + 1], p[i + 3]) - 7) / 16); b <= Math.floor((Math.max(p[i + 1], p[i + 3]) + 7) / 16); b++) { const k = a * 100003 + b; let c = I.get(k); if (!c) I.set(k, c = []); c.push(p[i], p[i + 1], p[i + 2], p[i + 3]); } } }
    const l = I.get(key); if (l) for (let i = 0; i < l.length; i += 4) { const ex = l[i + 2] - l[i], ez = l[i + 3] - l[i + 1], u = Math.max(0, Math.min(1, ((x - l[i]) * ex + (z - l[i + 1]) * ez) / (ex * ex + ez * ez || 1))); if (Math.hypot(l[i] + ex * u - x, l[i + 1] + ez * u - z) < 7) return true; } }
  return false; }
function tunBoxes(A) { const G = [], used = new Set();
  for (const m of A) { if (used.has(m)) continue; const g = [m]; used.add(m); for (let i = 0; i < g.length; i++) for (const o of A) { if (used.has(o) || !o.rail !== !m.rail) continue; const q = g[i], dx = o.x - q.x, dz = o.z - q.z; const cs = q.ux * o.ux + q.uz * o.uz; if ((cs > .93 && Math.abs(-dx * q.uz + dz * q.ux) < q.hw + o.hw + 4 && Math.abs(dx * q.ux + dz * q.uz) < 30 || cs > .8 && Math.min(Math.hypot(dx, dz), Math.hypot(dx + (o.ux - q.ux) * 6, dz + (o.uz - q.uz) * 6)) < (q.hw + o.hw) * .9 /* Runde 728 (Siegen, Wellersbergtunnel: two side ways meet at 30 degrees inside - each had its own box, the wall of one stood in the other, a cone of earth between them): tubes that run into one another share one opening */) && Math.abs(o.y - q.y) < 1.6) { used.add(o); g.push(o); } } G.push(g); }
  /* Runde 626: the ground as it is drawn - straight between the 4 m nodes; asked in between, the trough was taken off a cell that climbs to the hill (a wedge of grass stood in the opening) */
  const NH = new Map(), nodeH = (i, j) => { const k = i * 1000003 + j; let h = NH.get(k); if (h === undefined) NH.set(k, h = terrainH(i * 4, j * 4)); return h; };
  const drawnH = (x, z) => { const i = Math.floor(x / 4), j = Math.floor(z / 4), u = x / 4 - i, v = z / 4 - j; if (u + v <= 1) { const h = nodeH(i, j); return h + (nodeH(i + 1, j) - h) * u + (nodeH(i, j + 1) - h) * v; } const h = nodeH(i + 1, j + 1); return h + (nodeH(i, j + 1) - h) * (1 - u) + (nodeH(i + 1, j) - h) * (1 - v); };
  const R = []; for (const g of G) { let ux = 0, uz = 0; for (const m of g) { ux += m.ux; uz += m.uz; } const l = Math.hypot(ux, uz); ux /= l; uz /= l; const O0 = g[0];
    const T = g.map(m => { const dx = m.x - O0.x, dz = m.z - O0.z, k = m.ux * ux + m.uz * uz; return { m, a: dx * ux + dz * uz, b: -dx * uz + dz * ux, db: (-m.ux * uz + m.uz * ux) / k, hw: m.hw / k }; }); // each tube in the frame of the opening: start, middle line, drift
    const a0 = Math.min(...T.map(t => t.a)), bAt = (t, a) => t.b + t.db * (a - t.a), yAt = (t, a) => t.m.y + t.m.sl * Math.max(0, a - t.a), fN = g.length === 1 && O0.n, H = (a, b) => fN && a > -.5 ? Math.max(fN(a), drawnH(O0.x + ux * a - uz * b, O0.z + uz * a + ux * b)) : drawnH(O0.x + ux * a - uz * b, O0.z + uz * a + ux * b);
    let aC = 0, aH = 0; for (let a = a0 + 1; a <= a0 + 46 && !aH; a++) { const y = Math.max(...T.map(t => yAt(t, a) + t.m.th)) + (fN ? .05 : .15); if (!aC && T.every(t => a > t.a && [0, 3, 6, 9].every(q => H(a + q, bAt(t, a + q)) > y))) aC = a; /* covered for good, not only by a narrow dam (Köln, ramp of the Hohenzollernbrücke) */ if (!aC) continue; if (a >= aC + 6) { aH = a; break; }
      let all = true; for (const t of T) for (const o of [-1, -.5, .5, 1]) if (H(a, bAt(t, a) + o * t.hw) < y) all = false; if (all) aH = a; } if (!aH) continue;
    let b0 = Infinity, b1 = -Infinity; for (const t of T) for (const a of [t.a, aH]) { b0 = Math.min(b0, bAt(t, a) - t.hw); b1 = Math.max(b1, bAt(t, a) + t.hw); }
    const rim = (a, b, q) => !O0.rail && railOver(O0.x + ux * a - uz * b, O0.z + uz * a + ux * b) ? -.25 : q; /* Runde 657 */
    let nR = 0, nB = 0, hi = -Infinity, y0 = Infinity, yH = Infinity, top = -Infinity; for (const t of T) { y0 = Math.min(y0, yAt(t, a0)); yH = Math.min(yH, yAt(t, aH)); top = Math.max(top, yAt(t, aH) + t.m.th + (fN ? .3 : .7)); } for (let b = b0; b <= b1 + .01; b += (b1 - b0) / 6) { top = Math.max(top, H(aH, b) + .25, H(aH + .6, b) + .25); if (rim(aH, b, 0) < 0) { nR++; hi = Math.max(hi, H(aH, b), H(aH + .6, b)); } nB++; } if (nR === nB) top = Math.max(hi - .25, ...T.map(t => yAt(t, aH) + t.m.th + .1));
    let ap = 0; for (let k = -4; k <= 4; k++) { const b = (b0 + b1) / 2 + (b1 - b0) / 8 * k; let q = 0; while (q < 6 && H(a0 - q, b) > y0 + .35 && H(a0 - q, b) >= H(a0 - q - 1, b) + .1) q++; ap = Math.max(ap, q); } /* how far the slope reaches out before the opening (a road coming down to it is no slope) */
    /* Runde 626: the ground climbs over one 4 m cell - its slope may begin before the opening: cut out there too, the side wall begins with it */
    const side = (b, sg) => { let as = a0 - Math.min(5, ap); const P = [[as, Math.max(y0 + .3, H(as, b + sg * .4) + .15)]]; for (let a = as + 1; a < aH; a++) P.push([a, rim(a, b, 0) < 0 ? Math.max(H(a, b + sg * .4), H(a, b + sg * 1.4)) - .25 : Math.max(H(a, b + sg * .4), H(a, b + sg * 1.4)) + .15]); P.push([aH, Math.max(top, H(aH, b + sg * .4) + rim(aH, b, .15))]);
      const U = []; for (const q of P) { while (U.length > 1) { const u = U[U.length - 2], v = U[U.length - 1]; if ((v[1] - u[1]) * (q[0] - u[0]) <= (q[1] - u[1]) * (v[0] - u[0])) U.pop(); else break; } U.push(q); } return U; };
    const bm = (b0 + b1) / 2, len = aH - a0, W = [side(b0, -1), side(b1, 1)], tp = Math.max(top, ...W.flat().map(q => q[1]));
    /* Runde 650 (Köln, Frankenplatz: a lump of ground on the road 10 m behind the opening - the tube dips a metre under the street's old level): as far as the hill lies over it, 10 to 40 m */
    let ext = 10; for (const yc = yH + T[0].m.th + .3; ext < 40 && [b0, (b0 + b1) / 2, b1].every(b => H(aH + ext + 1, b) > yc && H(aH + ext + 5, b) > yc); ext++);
    /* a bridge over the opening: only what lies lower than its deck is left out */ let dk = Infinity; for (let a = a0; a <= aH; a += 2) for (let b = b0; b <= b1 + .01; b += (b1 - b0) / 6) { const d = spanDeck(O0.x + ux * a - uz * b, O0.z + uz * a + ux * b); if (d !== null && d > yAt(T[0], a) + T[0].m.th) dk = Math.min(dk, d); }
    /* Runde 727: the street before the opening carries the hill shade of the slope the tunnel runs into (up to 30 % darker), the floor in the opening did not - a hard edge: the same shade here, fading out to the tunnel's own light */
    const shX = O0.x + ux * (a0 - ap) - uz * bm, shZ = O0.z + uz * (a0 - ap) + ux * bm, shx = (drawnH(shX + 2, shZ) - drawnH(shX - 2, shZ)) / 4, shz = (drawnH(shX, shZ + 2) - drawnH(shX, shZ - 2)) / 4, shl = Math.hypot(shx, 1, shz), SUNL = [-.5515, .7019, -.4512], sh = Math.max(.7, Math.min(1.15, 1 + ((-shx * SUNL[0] + SUNL[1] - shz * SUNL[2]) / shl - SUNL[1]) * 2.6));
    R.push({ sh, ext, dk: dk < Infinity ? dk - 1.1 : 1e4, rail: O0.rail, w: O0.w, sw: O0.sw && g.length === 1, x: O0.x + ux * a0 - uz * bm, z: O0.z + uz * a0 + ux * bm, ux, uz, hw: (b1 - b0) / 2, y: y0, sl: (yH - y0) / len, len, top, tp, ap, th: Math.max(...T.map(t => t.m.th)), W: W.map(U => U.map(q => [q[0] - a0, q[1]])), K: Array.from({ length: Math.ceil((b1 - b0) * 2) + 1 }, (_, i) => { const b = Math.min(b1, b0 + i / 2); return [b - bm, H(a0 - ap - .05, b)]; }) /* Runde 642: the ground's cross-section where the opening begins */, T: T.map(t => ({ w: t.m.w, s: Math.max(0, t.a - a0), b: bAt(t, a0) - bm, db: t.db, hw: t.hw, th: t.m.th, y0: yAt(t, a0), yH: yAt(t, aH) })) }); }
  return R; }
const boxMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
function boxMesh() { const sig = JSON.stringify(TUN.mouths, (k, v) => typeof v === 'number' ? Math.round(v * 20) / 20 : v); if (sig === TUN.boxSig) return; TUN.boxSig = sig; if (TUN.box) { scene.remove(TUN.box); TUN.box.geometry.dispose(); TUN.box = null; } if (!TUN.mouths.length) return;
  const P = [], C = [], Q = (A, B, D, E, c) => { P.push(...A, ...B, ...D, ...A, ...D, ...E); for (let i = 0; i < 6; i++) C.push(c[0], c[1], c[2]); };
  const WL = [.60, .59, .55], CAP = [.72, .71, .66], FR = [.66, .65, .60];
  for (const m of TUN.mouths) { const V = (a, b, y) => [m.x + m.ux * a - m.uz * b, y, m.z + m.uz * a + m.ux * b], h = m.hw, yf = a => m.y + m.sl * a, L = m.len, th = .4;
    const FL = m.rail ? [.46, .45, .42] : TROAD(m.w); /* Runde 630: gravel at a railway portal */
    Q(V(-2.5, -h, yf(0) - .35), V(-2.5, h, yf(0) - .35), V(L, h, yf(L) - .35), V(L, -h, yf(L) - .35), FL); 
    /* Runde 727: carriageways with walkway and median between them, as on the street before it */
    const streifen = (l, r, T) => { const o = []; if (m.rail) return [[l, r, FL]]; let x = l; for (const t of [...T].sort((p, q) => p.b - q.b)) { const a = Math.max(x, t.b - t.w / 2), e = Math.min(r, t.b + t.w / 2); if (e <= a) continue; if (a - x > .35) o.push([x, a - .25, TWALK], [a - .25, a, TCURB]); else if (a > x) o.push([x, a, FL]); o.push([a, e, FL]); x = e; if (r - e > .35) { o.push([e, e + .25, TCURB]); x = e + .25; } } if (r > x) o.push([x, r, o.length && r - x > .05 ? TWALK : FL]); return o; };
    if (m.ap) for (const [l, r, c0] of streifen(-h, h, m.T)) { const c = c0.map(v => v * m.sh); Q(V(-m.ap - .1, l, yf(0) + .07 + m.ap * .03), V(-m.ap - .1, r, yf(0) + .07 + m.ap * .03), V(.1, r, yf(0) + .07), V(.1, l, yf(0) + .07), c); Q(V(-m.ap - .1, l, yf(0) - .3), V(-m.ap - .1, r, yf(0) - .3), V(-m.ap - .1, r, yf(0) + .07 + m.ap * .03), V(-m.ap - .1, l, yf(0) + .07 + m.ap * .03), c); /* Runde 728: its front edge, a few centimetres over the street, was a thin line in the colour of the walls */ } /* Runde 626: the road under the slope cut away before the opening */ /* from under the street's edge on: the step between them is closed */
    /* Runde 651 (Tübingen Schlossbergtunnel: one tube lies 1.4 m higher than its neighbour - a gap before it): it has its own way in, on its own level, closed to the lower one by a wall */
    for (const t of m.T) { if (t.y0 < m.y + .15) continue; const e = m.ap + .1, l = m.T.some(o => o.b < t.b) ? t.b - t.hw : -h, q = m.T.some(o => o.b > t.b) ? t.b + t.hw : h, g = m.K.reduce((p, k) => Math.abs(k[0] - t.b) < Math.abs(p[0] - t.b) ? k : p)[1], A = t.y0 + Math.max(-.3, Math.min(.07 + m.ap * .03, g + .08 - t.y0)), B = t.y0 + .03, y = yf(0) - .3, E = t.s + .1; for (const [l2, q2, c] of streifen(l, q, [t])) Q(V(-e, l2, A), V(-e, q2, A), V(E, q2, B), V(E, l2, B), c.map(v => v * m.sh)), Q(V(-e, l2, Math.max(y, A - .35)), V(-e, q2, Math.max(y, A - .35)), V(-e, q2, A), V(-e, l2, A), c.map(v => v * m.sh)); if (A - .35 > y) Q(V(-e, l, y), V(-e, q, y), V(-e, q, A - .35), V(-e, l, A - .35), WL); for (const b of [l, q]) Q(V(-e, b, y), V(E, b, y), V(E, b, B), V(-e, b, A), WL);
      for (const b of [t.b - t.hw, t.b + t.hw]) { const b2 = b + t.db * L; Q(V(0, b, y), V(L, b2, yf(L) - .3), V(L, b2, t.yH), V(0, b, t.y0), WL); } }
    m.W.forEach((U, k) => { const sg = k ? 1 : -1, bi = sg * h, bo = sg * (h + th); for (let i = 0; i + 1 < U.length; i++) { const [a, ya] = U[i], [b, yb] = U[i + 1], fa = yf(a) - .4, fb = yf(b) - .4;
        Q(V(a, bi, fa), V(b, bi, fb), V(b, bi, yb), V(a, bi, ya), WL); Q(V(a, bi, ya), V(b, bi, yb), V(b, bo, yb), V(a, bo, ya), CAP); Q(V(a, bo, fa), V(b, bo, fb), V(b, bo, yb), V(a, bo, ya), WL); }
      const [a, ya] = U[0]; Q(V(a, bi, yf(a) - .4), V(a, bo, yf(a) - .4), V(a, bo, ya), V(a, bi, ya), WL); });
    /* Runde 642 (Köln, Stuttgart: sky showed through beside the road): a bank running along the road into the opening is cut off there - its cross-section is closed by a wall */
    for (let i = 0; i + 1 < m.K.length; i++) { const [p, hp] = m.K[i], [q, hq] = m.K[i + 1], y = yf(0); if (Math.max(hp, hq) < y + .12) continue; Q(V(-m.ap, p, y - .4), V(-m.ap, q, y - .4), V(-m.ap, q, Math.max(y - .3, hq + .03)), V(-m.ap, p, Math.max(y - .3, hp + .03)), WL); }
    const I = m.T.map(t => ({ l: t.b + t.db * L - t.hw, r: t.b + t.db * L + t.hw, y: t.yH, t })).sort((p, q) => p.l - q.l), e = h + th; let x = -e; // the front wall: over each tube from its ceiling up, beside and between them from the floor up
    const slab = (l, r, y) => { if (r - l < .02) return; Q(V(L, l, y), V(L, r, y), V(L, r, m.top), V(L, l, m.top), FR); Q(V(L, l, m.top), V(L, r, m.top), V(L + .5, r, m.top), V(L + .5, l, m.top), CAP); Q(V(L + .5, l, y), V(L + .5, r, y), V(L + .5, r, m.top), V(L + .5, l, m.top), FR); };
    for (const q of I) { slab(x, q.l, yf(L) - .4); slab(Math.max(x, q.l), q.r, q.y + q.t.th); x = Math.max(x, q.r); } slab(x, e, yf(L) - .4);
    for (let i = 0; i + 1 < I.length; i++) { const p = I[i].t, q = I[i + 1].t, l0 = p.b + p.hw, l1 = I[i].r, r0 = q.b - q.hw, r1 = I[i + 1].l; if (r0 - l0 < .3 || r1 - l1 < .3) continue; const h0 = Math.max(p.y0, q.y0) + .2, h1 = Math.max(p.yH, q.yH) + .2; // the strip between two tubes: a kerb
      Q(V(0, l0, h0), V(0, r0, h0), V(L, r1, h1), V(L, l1, h1), CAP); Q(V(0, l0, yf(0) - .3), V(L, l1, yf(L) - .3), V(L, l1, h1), V(0, l0, h0), WL); Q(V(0, r0, yf(0) - .3), V(L, r1, yf(L) - .3), V(L, r1, h1), V(0, r0, h0), WL); Q(V(0, l0, yf(0) - .3), V(0, r0, yf(0) - .3), V(0, r0, h0), V(0, l0, h0), WL); } }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3)); g.computeVertexNormals(); TUN.box = new THREE.Mesh(g, boxMat); scene.add(TUN.box); }
/* Runde 652: floor of the road tube already built whose way passes within 1.5 m of (x, z), or null */
function tunnelFork(x, z) { const l = TUN.g.get(Math.floor(x / 16) * 100003 + Math.floor(z / 16)); if (!l) return null; let best = null, bd = 1.5; for (const s of l) { if (s.rail) continue; const ex = s[2] - s[0], ez = s[3] - s[1], L2 = ex * ex + ez * ez || 1, u = Math.max(0, Math.min(1, ((x - s[0]) * ex + (z - s[1]) * ez) / L2)), d = Math.hypot(s[0] + ex * u - x, s[1] + ez * u - z); if (d < bd) { bd = d; best = s[4] + (s[5] - s[4]) * u; } } return best; }
/* Runde 652 (Nutzer, Köln: "da fahren Busse oben über die Gleise"): height for a vehicle on the road along hd (sin, cos). One that appears inside a tunnel - or got on
   top of it - belongs on the tunnel's floor, unless a street runs up there in the same direction */
/* Runde 653 (Nutzer: "vielleicht wussten die Spline-Enden nicht, auf welcher Ebene sie sind"): vehicles drive on the height of their own street - r.y from the
   tile build (one value every ~3 m along the line), in a tunnel the floor of the tube in the same direction. Replaces roadH/roadOver, which guessed the level from the ground */
function roadY(r, s) { const y = r.y; if (!y) return null; if (r._T === undefined) { const p = r.p; let T = 0; for (let i = 0; i + 3 < p.length; i += 2) T += Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]); r._T = T; } const n = y.length - 1, f = Math.max(0, Math.min(n, s / (r._T || 1) * n)), k = Math.min(n - 1, Math.floor(f)), u = f - k, a = y[k], b = y[k + 1], h = u < 1e-4 ? a : u > .9999 ? b : a + (b - a) * u; return h === h ? h : null; }
/* Runde 655 (Essen, A 40: streets running out past the edge of their tile have no height there - they took that of the tunnel below, cars jumped 4 m): the last one known */
function roadE(r, s) { const y = r.y; if (!y || !r._T) return null; const n = y.length - 1, k = Math.max(0, Math.min(n, Math.round(s / r._T * n))); for (let d = 0; d <= n; d++) { if (y[k - d] === y[k - d] && k - d >= 0) return y[k - d]; if (k + d <= n && y[k + d] === y[k + d]) return y[k + d]; } return null; }
function tubeY(x, z, ux, uz) { if (TUN.ver !== TILEVER) tunRebuild(); const l = TUN.g.get(Math.floor(x / 16) * 100003 + Math.floor(z / 16)); if (!l) return null; let best = null, bd = Infinity;
  for (const s of l) { if (s.rail) continue; const ex = s[2] - s[0], ez = s[3] - s[1], L2 = ex * ex + ez * ez || 1, u = Math.max(0, Math.min(1, ((x - s[0]) * ex + (z - s[1]) * ez) / L2)), d = Math.hypot(s[0] + ex * u - x, s[1] + ez * u - z); if (d >= s[6] || d >= bd || ux !== undefined && Math.abs(ex * ux + ez * uz) < .8 * Math.sqrt(L2)) continue; bd = d; best = s[4] + (s[5] - s[4]) * u; }
  TUBED = bd; return best; }
let TUBED = 0;
function edgeY(G, a, b, t) { const L = Math.hypot(G.xs[b] - G.xs[a], G.zs[b] - G.zs[a]) || .01, f = Math.max(0, Math.min(1, t / L)), l = G.hp && G.hp.get(a * 1e7 + b);
  if (l) for (let k = 0; k < l.length; k += 3) { const r = l[k]; if (r.k === 't') { const ux = (G.xs[b] - G.xs[a]) / L, uz = (G.zs[b] - G.zs[a]) / L, h = tubeY(G.xs[a] + ux * L * f, G.zs[a] + uz * L * f, ux, uz); if (h !== null) return h; } else { const h = roadY(r, l[k + 1] + (l[k + 2] - l[k + 1]) * f); if (h !== null) { if (l[k].b) return h; const ux = (G.xs[b] - G.xs[a]) / L, uz = (G.zs[b] - G.zs[a]) / L, q = tubeY(G.xs[a] + ux * L * f, G.zs[a] + uz * L * f, ux, uz); return q !== null && q > h && q - h < 1.6 ? q : h; /* the tube begins before the portal, its floor lies on the street */ } } }
  const nY = (n, m) => { const y = G.ny && G.ny[n]; if (y !== undefined && y === y) return y; const q = Math.hypot(G.xs[m] - G.xs[n], G.zs[m] - G.zs[n]) || 1; return tubeY(G.xs[n], G.zs[n], (G.xs[m] - G.xs[n]) / q, (G.zs[m] - G.zs[n]) / q); }, ya = nY(a, b), yb = nY(b, a); /* a short link between two streets: from one to the other */
  const h = ya === null ? yb : yb === null ? ya : ya + (yb - ya) * f; if (!l || l[0].b) return h; const ux = (G.xs[b] - G.xs[a]) / L, uz = (G.zs[b] - G.zs[a]) / L, n = streetY(G.xs[a] + ux * L * f, G.zs[a] + uz * L * f, ux, uz, h === null ? undefined : h); /* past the edge of its own tile: the neighbour's street */ if (n !== null && (h === null || Math.abs(n - h) < 3)) return n;
  const c = streetY(G.xs[a] + ux * L * f, G.zs[a] + uz * L * f, ux, uz, undefined, null, 1); return c === null ? h : c; } /* Runde 657 (Bielefeld, Ostwestfalendamm: cars jumped 3 m): a 100 m piece without heights of its own was driven on the straight line between its ends - the same street in the neighbour's tile, on the same line */
/* a bus of the timetable knows its way, not its street: the street in its direction nearest to it, of several levels the one it drove on last. Index per tile, built once */
/* Runde 654: a train runs on the height of its own track, as the tile drew it - first seen on a bridge it took the ground below and stayed there */
function railY(x, z, hd, yRef) { return TUN.mouths && TUN.mouths.length && inMouth(x, z) ? null : streetY(x, z, Math.sin(hd), Math.cos(hd), yRef, null, Infinity, 'r'); }
function laneY(x, z, hd, yRef) { const ux = Math.sin(hd), uz = Math.cos(hd), best = tubeY(x, z, ux, uz); return streetY(x, z, ux, uz, yRef, best, best === null ? Infinity : TUBED + (yRef === undefined ? 0 : 3 * Math.abs(best - yRef))); }
function streetY(x, z, ux, uz, yRef, best = null, bc = Infinity, K = 'm') { const key = Math.floor(x / 16) * 100003 + Math.floor(z / 16);
  for (const t of tiles.values()) { if (!t.roads) continue; const kI = K === 'm' ? '_li' : '_lr'; let I = t[kI]; if (!I) { I = t[kI] = new Map(); for (const r of t.roads) { if (r.k !== K || !r.y) continue; const p = r.p; let s = 0; for (let i = 0; i + 3 < p.length; i += 2) { const l = Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]); if (l < .05) continue; const e = [r, i, s, l]; s += l;
        for (let a = Math.floor((Math.min(p[i], p[i + 2]) - 7) / 16); a <= Math.floor((Math.max(p[i], p[i + 2]) + 7) / 16); a++) for (let b = Math.floor((Math.min(p[i + 1], p[i + 3]) - 7) / 16); b <= Math.floor((Math.max(p[i + 1], p[i + 3]) + 7) / 16); b++) { const k = a * 100003 + b; let c = I.get(k); if (!c) I.set(k, c = []); c.push(e); } } } }
    const l = I.get(key); if (l) for (const [r, i, s, len] of l) { const p = r.p, ex = (p[i + 2] - p[i]) / len, ez = (p[i + 3] - p[i + 1]) / len; if (Math.abs(ex * ux + ez * uz) < .8) continue; const u = Math.max(0, Math.min(len, (x - p[i]) * ex + (z - p[i + 1]) * ez)), d = Math.hypot(p[i] + ex * u - x, p[i + 1] + ez * u - z); if (d > r.w / 2 + 3 || d >= bc) continue;
      const h = roadY(r, s + u); if (h === null) continue; const c = d + (yRef === undefined ? 0 : 3 * Math.abs(h - yRef)); if (c < bc) { bc = c; best = h; } } }
  return best; }
function tunnelFloor(x, z, yRef) { // floor height of a tunnel tube here, or null
  if (TUN.ver !== TILEVER) tunRebuild(); const l = TUN.g.get(Math.floor(x / 16) * 100003 + Math.floor(z / 16)); if (!l) return null; let best = null, bd = Infinity;
  for (const s of l) { const ex = s[2] - s[0], ez = s[3] - s[1], L2 = ex * ex + ez * ez || 1, u = Math.max(0, Math.min(1, ((x - s[0]) * ex + (z - s[1]) * ez) / L2)), d = Math.hypot(s[0] + ex * u - x, s[1] + ez * u - z);
    if (d >= s[6]) continue; const f = s[4] + (s[5] - s[4]) * u, q = yRef === undefined ? 0 : Math.abs(f + .5 - yRef), e = q > 1.2 ? d + 100 + q * 10 : d; /* Runde 652 (Köln, under the station: tubes cross on several levels - a bus took the floor of the upper one and drove on over the tracks): first the tube on one's own level */
    if (e < bd) { bd = e; TUN.fs = s; TUN.fu = u; best = f; } }
  return best; }
/* Runde 630: a train is still drawn up to 40 m inside a railway portal */
function railTube(x, z) { if (!TUN.mouths || !TUN.mouths.length || tunnelFloor(x, z) === null) return false; for (const m of TUN.mouths) { const dx = x - m.x, dz = z - m.z, a = dx * m.ux + dz * m.uz; if (a > -8 && a < m.len + 40 && Math.abs(-dx * m.uz + dz * m.ux) < m.hw + 3) return true; } return false; }
function underground(x, z, y) { const f = tunnelFloor(x, z, y); return f !== null && y < f + TUN_H - .5 && y < tunGround(x, z) - 1; } /* Runde 388 (Nutzer, Bielefeld Kesselbrink: the garage tunnel showed through the square): at a tube end that ramps up to street level the floor lies at the surface - whoever walks there on the ground is not inside */
const tunMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), tunCeilMat = new THREE.MeshBasicMaterial({ vertexColors: true }); /* Runde 730 (Darmstadt Citytunnel: the upper side of a ceiling 20 cm under the square showed through it as black wedges from afar): one side only, seen from below */
// another tube joins on this side (fork): no wall between them
const tunOpen = (a, b, nx, nz, own) => { const l = Math.hypot(nx, nz) || 1, x = (a[0] + b[0]) / 2 + nx / l * .1, z = (a[2] + b[2]) / 2 + nz / l * .1, y = (a[1] + b[1]) / 2, c = TUN.g.get(Math.floor(x / 16) * 100003 + Math.floor(z / 16)); if (!c) return false;
  for (const s of c) { if (s.rid === own) continue; /* the next piece of the same tube in a bend is no fork (Garmisch: a hole in the wall) */ const ex = s[2] - s[0], ez = s[3] - s[1], L2 = ex * ex + ez * ez || 1, u = ((x - s[0]) * ex + (z - s[1]) * ez) / L2; if (u < 0 || u > 1) continue; if (Math.hypot(x - s[0] - ex * u, z - s[1] - ez * u) < s[6] && Math.abs(s[4] + (s[5] - s[4]) * u - y) < 2) return true; } return false; };
const tunSig = l => { let h = l.length; if (TUN.boxSig && l.some(s => s[8])) for (let i = 0; i < TUN.boxSig.length; i++) h = (h * 31 + TUN.boxSig.charCodeAt(i)) % 1e12; /* Runde 630 (Brandleitetunnel: strips of sky beside the tube): the walls begin where the opening ends - an opening that changes redraws them */ for (const s of l) h = (h * 31 + Math.round(s.th * 10)) % 1e12; for (const s of l) for (let i = 0; i < 9; i++) if (i !== 7) h = (h * 31 + Math.round(s[i] * 10)) % 1e12; return h; }; // Runde 621: a neighbour tile can move a tube's floor - then it is drawn anew
function tunMeshes() { // one mesh per tile: floor, walls, lights (+ ceiling apart: hidden in the x-ray view)
  const byKey = new Map(); for (const s of TUN.segs) { let l = byKey.get(s[7]); if (!l) byKey.set(s[7], l = []); l.push(s); }
  for (const [k, m] of TUN.meshes) { const l = byKey.get(k); if (!l || m.sig !== tunSig(l)) { for (const o of m) { scene.remove(o); o.geometry.dispose(); } TUN.meshes.delete(k); } }
  for (const [k, l] of byKey) { if (TUN.meshes.has(k)) continue; const P = [], C = [], F = [], FC = [], FI = [], /* Runde 630: floors come after the walls - seen through the ground (no depth test) the near wall cut the road in jags */ Pc = [], Cc = [];
    const quad = (A, B, Cq, Dq, col, PP = P, CC = C) => { PP.push(...A, ...B, ...Cq, ...A, ...Cq, ...Dq); for (let i = 0; i < 6; i++) CC.push(...col); };
    let nah = 0; const TBED = [.27, .26, .24], band = (a, b, c, d) => { const m = (u, v, e) => [u[0] + (v[0] - u[0]) * e, u[1] + .03, u[2] + (v[2] - u[2]) * e], k = .5 - .8 / 5; quad(m(a, d, k), m(b, c, k), m(b, c, 1 - k), m(a, d, 1 - k), [.2, .185, .17], F, FC); }; /* Runde 630: gravel and the track as wide as outside */
    const inn = (x, z) => { let v = 1; for (const m of TUN.mouths) { const dx = x - m.x, dz = z - m.z, a = dx * m.ux + dz * m.uz; if (a > -45 && a < m.len + 14 && Math.abs(-dx * m.uz + dz * m.ux) < m.hw + 5) v = Math.min(v, Math.max(0, (a - m.len) / 14)); } return v; };
    /* a piece of road: carriageway, sidewalk strips; offen = no cover over it, daylight */
    const road = (A, B, Cq, Dq, s, offen) => { const n0 = F.length; nah = s[8]; /* Runde 727 (Nutzer, Garmisch: the tunnel floor looked like a plate laid over the street - asphalt from wall to wall, pavement and median broken off at the entrance): every road tube
         has its walkway beside the carriageway; where a branch leaves (no wall on that side) the asphalt runs on */
      const oL = !s.rail && s[6] > s.w / 2 + .1 && tunOpen(A, B, (A[0] - Dq[0]) / 2, (A[2] - Dq[2]) / 2, s.rid), oR = !oL && !s.rail && s[6] > s.w / 2 + .1 && tunOpen(Dq, Cq, (Dq[0] - A[0]) / 2, (Dq[2] - A[2]) / 2, s.rid);
      if (s.rail || s[6] <= s.w / 2 + .1 || oL || oR) quad(A, B, Cq, Dq, s.rail ? TBED : TROAD(s.w), F, FC); else { const e = .5 - s.w / 4 / s[6], mi = (u, v, k) => u.map((c, i) => c + (v[i] - c) * k), a1 = mi(A, Dq, e), a2 = mi(A, Dq, 1 - e), b1 = mi(B, Cq, e), b2 = mi(B, Cq, 1 - e); const k = .25 / (2 * s[6]), c1 = mi(A, Dq, e - k), c2 = mi(A, Dq, 1 - e + k), d1 = mi(B, Cq, e - k), d2 = mi(B, Cq, 1 - e + k); quad(A, B, d1, c1, TWALK, F, FC); quad(c1, d1, b1, a1, TCURB, F, FC); quad(a1, b1, b2, a2, TROAD(s.w), F, FC); quad(a2, b2, d2, c2, TCURB, F, FC); quad(c2, d2, Cq, Dq, TWALK, F, FC); }
      lit(n0, offen); }, lit = (n0, offen) => { for (let i = FI.length * 3; i < F.length; i += 3) { FI.push(offen ? 0 : inn(F[i], F[i + 2])); if (nah) for (const m of TUN.mouths) { const dx = F[i] - m.x, dz = F[i + 2] - m.z, a = dx * m.ux + dz * m.uz; if (a > -8 && a < m.len && Math.abs(-dx * m.uz + dz * m.ux) < m.hw + 1) { const f = m.sh + (1 - m.sh) * Math.max(0, a) / m.len; FC[i] *= f; FC[i + 1] *= f; FC[i + 2] *= f; break; } } } };
    for (const s of l) { const ex = s[2] - s[0], ez = s[3] - s[1], L = Math.hypot(ex, ez) || 1, nx = -ez / L * s[6], nz = ex / L * s[6];
      const h = s[6], N0 = s.n0, N1 = s.n1, a0 = [s[0] - N0[0] * h, s[4], s[1] - N0[1] * h], a1 = [s[0] + N0[0] * h, s[4], s[1] + N0[1] * h], b0 = [s[2] - N1[0] * h, s[5], s[3] - N1[1] * h], b1 = [s[2] + N1[0] * h, s[5], s[3] + N1[1] * h], up = v => [v[0], v[1] + (v.c === undefined ? s.th : v.c), v[2]];
      /* Runde 326 (Nutzer, Köln Hauptbahnhof: "da sieht man Tunnel, die eigentlich drunter durchgehen" - streets under the track viaduct have no
         trough at their ends, the tube lay at street level and its ceiling stood 5 m high in the track field): where the tube does not lie
         under the ground, the structure above is its cover - no walls, ceiling or lights, the road stays */
      if (s[8]) { const cut = [0, 1]; for (const m of TUN.mouths) { const A = (s[0] - m.x) * m.ux + (s[1] - m.z) * m.uz, B = (s[2] - m.x) * m.ux + (s[3] - m.z) * m.uz, b = Math.abs(-(s[0] - m.x) * m.uz + (s[1] - m.z) * m.ux); if (b > m.hw + 6) continue; for (const w of [0, m.len]) if ((A - w) * (B - w) < 0) cut.push((w - A) / (B - A)); }
        cut.sort((a, b) => a - b); const mx = (u, v, t) => u.map((c, i) => c + (v[i] - c) * t), /* Runde 650 (Köln, Trankgasse: a strip of sky beside a tube that bends away): cut off square to the tube its outer wall began behind the opening's end - both edges are taken to the plane of the front wall */
          at = t => { const p = [mx(a0, b0, t), mx(a1, b1, t)]; if (t <= 0 || t >= 1) return p; for (const m of TUN.mouths) { const c = (ex * m.ux + ez * m.uz) / L, dx = s[0] + ex * t - m.x, dz = s[1] + ez * t - m.z; if (Math.abs(dx * m.ux + dz * m.uz - m.len) > .05 || Math.abs(-dx * m.uz + dz * m.ux) > m.hw + 6 || Math.abs(c) < .6) continue;
              return p.map(v => { const d = Math.max(-4, Math.min(4, (m.len - (v[0] - m.x) * m.ux - (v[2] - m.z) * m.uz) / c)); return [v[0] + ex / L * d, v[1] + (s[5] - s[4]) / L * d, v[2] + ez / L * d]; }); } return p; }, gr = t => terrainH(s[0] + ex * t, s[1] + ez * t) - s[4] - (s[5] - s[4]) * t,
          /* Runde 647 (München Varnhagenstraße, 3.6 m high under a low railway dam: the ceiling lay as a black plate over the tracks): the tube ends below the ground over it, where the ground dips the ceiling follows it */
          inBox = (cx, cz, e, w) => TUN.mouths.some(m => { const dx = cx - m.x, dz = cz - m.z, a = dx * m.ux + dz * m.uz; return a > -6 && a < m.len + e && Math.abs(-dx * m.uz + dz * m.ux) < m.hw + w; }),
          atEnd = t => TUN.mouths.some(m => { const dx = s[0] + ex * t - m.x, dz = s[1] + ez * t - m.z; return Math.abs(dx * m.ux + dz * m.uz - m.len) < .05 && Math.abs(-dx * m.uz + dz * m.ux) < m.hw + 6; }),
          cap = t => { const cx = s[0] + ex * t, cz = s[1] + ez * t; if (inBox(cx, cz, -.05, 6)) return s.th; if (s.n) return Math.max(.9, Math.min(s.th, s.n(t) - s[4] - (s[5] - s[4]) * t - .2)); /* in the opening the ceiling belongs to the structure; right behind it (Runde 648, Köln: plates on the lawn behind the portal) only the ground behind it counts */ let g = tunGround(cx, cz); if (g - s[4] - (s[5] - s[4]) * t > s.th + 4) return s.th; for (const d of [-3, 0, 3]) for (const o of [-1, -.4, .4, 1]) { const x = s[0] + ex * (t + d / L) + nx * o, z = s[1] + ez * (t + d / L) + nz * o; if (!d || !inBox(x, z, 1, 1)) g = Math.min(g, tunGround(x, z)); } return Math.max(.8, Math.min(s.th, g - s[4] - (s[5] - s[4]) * t - .2)); };
        for (let q = 0; q + 1 < cut.length; q++) { if (cut[q + 1] - cut[q] < 1e-4) continue; const t = (cut[q] + cut[q + 1]) / 2, [al, ar] = at(cut[q]), [bl, br] = at(cut[q + 1]), box = inMouth(s[0] + ex * t, s[1] + ez * t), ca = cap(cut[q]), cb = cap(cut[q + 1]), ua = v => [v[0], v[1] + ca, v[2]], ub = v => [v[0], v[1] + cb, v[2]]; const flach = !box && Math.min(ca, cb) <= .8 /* Runde 648: no room for a tube under the ground here - the road only */, open = !box && ((gr(t) < 1.5 && !s.n) || flach); /* a hollow in the ground over the tube leaves its walls standing (Garmisch: a hole in the wall) */ if (open && TUN.mouths.some(m => { const dx = s[0] + ex * t - m.x, dz = s[1] + ez * t - m.z, a = dx * m.ux + dz * m.uz; return a <= 0 && a > -45 && Math.abs(-dx * m.uz + dz * m.ux) < m.hw + 3; })) continue; /* before the opening the street itself lies there */
          road(al, bl, br, ar, s, box || open); if (s.rail) { band(al, bl, br, ar); lit(0, box || open); } if (box || open) continue; // in the opening: the floor only, its walls belong to the structure
          if (!tunOpen(al, bl, -nx, -nz, s.rid)) { quad(al, ua(al), ub(bl), bl, [.55, .55, .52]); quad(bl, ub(bl), ua(al), al, [.55, .55, .52]); } if (!tunOpen(ar, br, nx, nz, s.rid)) { quad(ar, br, ub(br), ua(ar), [.5, .5, .47]); quad(br, ar, ua(ar), ub(br), [.5, .5, .47]); }
          /* Runde 724: where the wall is left out for a branch, a lintel over the ceiling - tubes at slightly different heights left a slit with sky */ { const st = Math.min(1.3, Math.min(gr(cut[q]), gr(cut[q + 1])) - Math.max(ca, cb) - .3); if (st > .1 && !s.n && !s.rail) { const o = v => [v[0], v[1] + st, v[2]]; for (const [A, B, sx, sz] of [[al, bl, -nx, -nz], [ar, br, nx, nz]]) if (tunOpen(A, B, sx, sz, s.rid)) { quad(ua(A), o(ua(A)), o(ub(B)), ub(B), [.36, .37, .38], Pc, Cc); quad(ub(B), o(ub(B)), o(ua(A)), ua(A), [.36, .37, .38], Pc, Cc); } } }
          quad(ua(al), ub(bl), ub(br), ua(ar), [.24, .25, .27], Pc, Cc);
          /* Runde 648: from the structure's ceiling down to a lower one behind it */ if (!s.n && ca < s.th - .02 && atEnd(cut[q])) { quad(ua(al), ua(ar), up(ar), up(al), [.3, .31, .33], Pc, Cc); quad(ua(ar), ua(al), up(al), up(ar), [.3, .31, .33], Pc, Cc); } if (!s.n && cb < s.th - .02 && atEnd(cut[q + 1])) { quad(ub(bl), ub(br), up(br), up(bl), [.3, .31, .33], Pc, Cc); quad(ub(br), ub(bl), up(bl), up(br), [.3, .31, .33], Pc, Cc); }
          if (s.n && s.n(t) - terrainH(s[0] + ex * t, s[1] + ez * t) > .1) { const W = 1.6, e = [[cut[q], -W], [cut[q], W], [cut[q + 1], W], [cut[q + 1], -W]].map(([t, o]) => [s[0] + ex * t + nx * o, s.n(t) - .1, s[1] + ez * t + nz * o]); quad(...e, [.80, .775, .67], Pc, Cc);
            /* the tracks across it */ const bx = s[0] + ex * cut[q], bz = s[1] + ez * cut[q], vx = ex / L, vz = ez / L, la = (cut[q + 1] - cut[q]) * L, lb = W * s[6], Y = s.n(t) - .06; for (const t2 of tiles.values()) for (const r of t2.roads || []) if (r.k === 'r') for (let j = 0; j + 3 < r.p.length; j += 2) { const a0 = (r.p[j] - bx) * vx + (r.p[j + 1] - bz) * vz, b0 = -(r.p[j] - bx) * vz + (r.p[j + 1] - bz) * vx, a1 = (r.p[j + 2] - bx) * vx + (r.p[j + 3] - bz) * vz, b1 = -(r.p[j + 2] - bx) * vz + (r.p[j + 3] - bz) * vx, da = a1 - a0, db = b1 - b0; let u0 = 0, u1 = 1; for (const [o, d, h] of [[a0, da, la], [b0 + lb, db, 2 * lb]]) { if (Math.abs(d) < 1e-6) { if (o < 0 || o > h) u1 = -1; continue; } const p = -o / d, q2 = (h - o) / d; u0 = Math.max(u0, Math.min(p, q2)); u1 = Math.min(u1, Math.max(p, q2)); } if (u1 - u0 < 1e-3) continue;
                const l = Math.hypot(da, db) || 1, ox = -(vx * db + vz * da) / l * .9, oz = (vx * da - vz * db) / l * .9, P2 = (u, g) => { const a = a0 + da * u, b = b0 + db * u; return [bx + vx * a - vz * b + ox * g, Y, bz + vz * a + vx * b + oz * g]; }; quad(P2(u0, -1), P2(u0, 1), P2(u1, 1), P2(u1, -1), [.42, .375, .34], Pc, Cc); quad(P2(u0, -1), P2(u1, -1), P2(u1, 1), P2(u0, 1), [.42, .375, .34], Pc, Cc); } } /* the dam's ground over a hole dug into it */ }
        if (!s.rail && s.w >= 7) for (let q = 1.5; q < L; q += 9) { const t = q / L, t2 = Math.min(1, (q + 3) / L); if (!inMouth(s[0] + ex * t, s[1] + ez * t) && gr(t) < s.th) continue; const [a, b] = at(t), [c, d] = at(t2), k = .5 - .08 / (2 * s[6]), mi = (u, v, e) => [u[0] + (v[0] - u[0]) * e, u[1] + .02, u[2] + (v[2] - u[2]) * e]; quad(mi(a, b, k), mi(c, d, k), mi(c, d, 1 - k), mi(a, b, 1 - k), TMARK, F, FC); lit(0, inMouth(s[0] + ex * t, s[1] + ez * t)); } // centre line
        continue; }
      const gM = terrainH((s[0] + s[2]) / 2, (s[1] + s[3]) / 2); { const o = (s[4] + s[5]) / 2 + s.th > gM + .3; road(a0, b0, b1, a1, s, o); if (s.rail) { band(a0, b0, b1, a1); lit(0, o); } /* floor (asphalt), lighter in the open */ if (o) continue; }
      /* Runde 660 (Essen A 40: the ceiling of a shallow tube lay as black plates on the motorway): under the ground over it, like the tubes with a structure (Runde 647) */
      const lo = (a, m, b) => Math.max(.8, Math.min(s.th, Math.min(tunGround(a[0], a[2]), tunGround(m[0], m[1]), tunGround(b[0], b[2])) - a[1] - .2)), cA = lo(a0, [s[0], s[1]], a1), cB = lo(b0, [s[2], s[3]], b1); a0.c = a1.c = cA; b0.c = b1.c = cB;
      if (!tunOpen(a0, b0, -nx, -nz, s.rid)) { quad(a0, up(a0), up(b0), b0, [.55, .55, .52]); quad(b0, up(b0), up(a0), a0, [.55, .55, .52]); } // walls, both faces
      if (!tunOpen(a1, b1, nx, nz, s.rid)) { quad(a1, b1, up(b1), up(a1), [.5, .5, .47]); quad(b1, a1, up(a1), up(b1), [.5, .5, .47]); }
      if (!s.rail) { const st = Math.min(1.3, gM - Math.max(s[4], s[5]) - Math.max(cA, cB) - .3); if (st > .1) { const o = v => [v[0], v[1] + st, v[2]]; for (const [A, B, sx, sz] of [[a0, b0, -nx, -nz], [a1, b1, nx, nz]]) if (tunOpen(A, B, sx, sz, s.rid)) { quad(up(A), o(up(A)), o(up(B)), up(B), [.36, .37, .38], Pc, Cc); quad(up(B), o(up(B)), o(up(A)), up(A), [.36, .37, .38], Pc, Cc); } } } /* Runde 724: lintel, as above */
      quad(up(a0), up(b0), up(b1), up(a1), [.24, .25, .27], Pc, Cc); // ceiling
      for (let q = 6; q < L; q += 12) { const t = q / L, cx = s[0] + ex * t, cz = s[1] + ez * t, cy = s[4] + (s[5] - s[4]) * t + cA + (cB - cA) * t - .05, ux = ex / L * .7, uz = ez / L * .7, vx = -ez / L * .25, vz = ex / L * .25; if (terrainH(cx, cz) < cy + .6) continue; // light strips
        quad([cx - ux - vx, cy, cz - uz - vz], [cx + ux - vx, cy, cz + uz - vz], [cx + ux + vx, cy, cz + uz + vz], [cx - ux + vx, cy, cz - uz + vz], [1, .9, .62]);
        quad([cx - ux - vx, cy, cz - uz - vz], [cx - ux + vx, cy, cz - uz + vz], [cx + ux + vx, cy, cz + uz + vz], [cx + ux - vx, cy, cz + uz - vz], [1, .9, .62]); }
      if (!s.rail && s.w >= 7) for (let q = 3; q < L; q += 9) { const t = q / L, t2 = Math.min(1, (q + 3) / L), y1 = s[4] + (s[5] - s[4]) * t + .02, y2 = s[4] + (s[5] - s[4]) * t2 + .02; // dashed middle line
        const x1 = s[0] + ex * t, z1 = s[1] + ez * t, x2 = s[0] + ex * t2, z2 = s[1] + ez * t2, wx = -ez / L * .08, wz = ex / L * .08;
        quad([x1 - wx, y1, z1 - wz], [x2 - wx, y2, z2 - wz], [x2 + wx, y2, z2 + wz], [x1 + wx, y1, z1 + wz], TMARK, F, FC); lit(0, false); } }
    const mk = (PP, CC, mat) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(PP, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(CC, 3)); g.computeBoundingSphere(); const m = new THREE.Mesh(g, mat); m.renderOrder = 4; scene.add(m); return m; };
    { const fm = mk(F, FC, tunFloorMat); fm.geometry.setAttribute('aIn', new THREE.Float32BufferAttribute(FI, 1)); fm.geometry.computeVertexNormals(); fm.renderOrder = 4.5; const mm = [mk(P, C, tunMat), mk(Pc, Cc, tunCeilMat), fm]; mm.sig = tunSig(l); TUN.meshes.set(k, mm); } } }
// x-ray in the diorama: while the figure or the car is underground, the tube (without ceiling) and the car/figure show through the ground
let carXrayMat = null;
function tunXray() { const yy = DRV.on ? DV.y : P.y, xx = DRV.on ? DV.x : P.x, zz = DRV.on ? DV.z : P.z, on = camMode === 'dio' && TUN.segs.length > 0 && underground(xx, zz, yy) && tunGround(xx, zz) > tunnelFloor(xx, zz) + TUN.fs.th - .5 /* Runde 629: only where the ground closes over the tube - under a railway bridge the road lies open, its deck turns see-through instead (deckBox) */ && !TUN.mouths.some(m => { const dx = xx - m.x, dz = zz - m.z, a = dx * m.ux + dz * m.uz; return a > -30 && a < 1 && Math.abs(-dx * m.uz + dz * m.ux) < m.hw + 3; }); /* Runde 625: not yet on the open road before the entrance */
  if (on === TUN.xray) return; TUN.xray = on; tunMat.depthTest = !on; tunMat.needsUpdate = true; tunFloorMat.depthTest = !on; tunFloorMat.needsUpdate = true; tunCeilMat.visible = !on;
  if (DRV.mesh && DRV.car && DRV.car.fz === undefined) { if (!carXrayMat) { carXrayMat = carMat.clone(); carXrayMat.onBeforeCompile = carMat.onBeforeCompile; carXrayMat.depthTest = false; } DRV.mesh.material = on ? carXrayMat : carMat; DRV.mesh.renderOrder = on ? 6 : 0; }
  if (PLIVE && PLIVE.quad) { const q = PLIVE.quad; q.material.depthTest = !on; q.material.needsUpdate = true; q.renderOrder = on ? 6 : 1; return; } /* Runde 630 (Nutzer: the figure under the tracks was not seen): the figure is one live pixel sprite since Runde 349 - its 3D parts alone brought to the front, it stayed hidden in every tunnel */
  player.traverse(o => { if (o.isMesh) { if (!o.userData.mat0) o.userData.mat0 = o.material; if (on) { o.material = o.userData.mat0.clone(); o.material.depthTest = false; } else o.material = o.userData.mat0; o.renderOrder = on ? 6 : 0; } }); }
setInterval(() => { if (started) { tunRebuild(); tunXray(); } }, 250);
/* Runde 652: before the opening the street lies on the drawn ground, the tube's floor under it (its first metres reach out under the street) does not count */
function porOver(x, z, tf) { const g = dzPor(x, z); return g !== null && g > tf && g < tf + 1.5 && !inMouth(x, z); }
function terrainH(x, z, yRef) {
  if (yRef > 5 && window.HXNH) { const d = HXNH.deck(x, z, yRef); if (d !== null) return d; } /* Runde 701: walkways, platforms and roof terraces of the cyber city */
  if (yRef !== undefined && TUN.segs.length) { const tf = tunnelFloor(x, z, yRef); if (tf !== null && TUN.fs.n && yRef > tf + TUN.fs.th - .6) { if (!inMouth(x, z)) return Math.max(TUN.fs.n(TUN.fu), tunGround(x, z)); } /* Runde 648: on top of a low dam */ else if (tf !== null && yRef < tf + TUN_H - .5 && (yRef - tf < .8 || yRef < tunGround(x, z) - 1 || inMouth(x, z)) && !porOver(x, z, tf)) return tf; } /* Runde 388b (Kesselbrink, by car: the bus fell 3 m into the garage tube): a tube whose ramp starts at street level lies open under the surface - only who already drives in it (floor right below) or is underground follows it, a car crossing it on the surface stays up */ // in a tunnel tube: its floor (Runde 80)
  const h0 = DZ_APP.size ? dzH(x, z) : terrainGrid(x, z), el = ELEV_APP.size && yRef !== undefined ? bridgeElev(x, z) : 0;
  { let best = null; if (el > 0) { const deck = terrainRaw(x, z) + el; if (yRef > deck - 2) best = deck; } // Runde 87: end deck and spanning deck both here (a bridge end inside a longer structure): the one nearest to the car
    if (yRef !== undefined && SPAN_APP.size) { const sd = spanDeck(x, z); if (sd !== null && yRef > sd - 2 && !(sd < yRef - 2.5 && Math.abs(h0 + (RAMP_APP.size ? rampOff(x, z, h0) : 0) + 1 - yRef) < Math.min(1.2, yRef - 1 - sd)) /* Runde 652 (Hamburg: a deck's end 4 m under the street - cars dropped onto it) */ && (best === null || Math.abs(sd - yRef) < Math.abs(best - yRef))) best = sd; }
    if (best !== null) return best; } // on a spanning deck (Runde 83) // on the raised deck when coming from above (the ramp), the street below otherwise; deck = natural terrain + 5.5 m (Runde 79)
  /* Runde 570 (Nutzer, Hamburg Elbbrücken: a car on the road under the bridge approach was lifted onto the approach's ramp and stood on end):
     who is well below a ramp (1.5 m) is on the road under it - the ramp lifts only who comes along it */
  let ro = RAMP_APP.size ? rampOff(x, z, h0) : 0; if (ro > 1 && yRef !== undefined && h0 + ro > yRef + 1) ro = 0; /* Runde 585 (OWD: cars on the street under the ramp 1.3 m up): 1 m - a ramp's edge that high stands on a wall, no one steps onto it */
  const h = h0 + ro; if (ro !== 0) return h; const fe = DZ_APP.size ? dzFein(x, z, yRef) : null; if (!DIPS_APP.size) return fe !== null ? fe : h; /* Runde 581: on a ramp its own height (absolute) - a trough under it is already in it */
  const di = dipInfo(x, z, h); if (!di) return fe !== null ? fe : h;
  if (yRef !== undefined && yRef > h - di.d * .5 && onBridgeLine(x, z)) return h; // Runde 79: on any bridge over a trough (also beside its flat middle)
  if (di.flat && yRef !== undefined && yRef > h - di.d * .5) return h; if (fe !== null) return fe; const g = dzPor(x, z); return g !== null ? g : h - di.d;
}
function terrainRaw(x, z) {
  if (!TERRAIN || TER.h0 === null || !O) return 0;
  const X = x / O.c + O.X0, Y = -z / O.c + O.Y0, n = (1 << TER.z) * 256, px = (X + Math.PI * R) / (2 * Math.PI * R) * n - .5, py = (Math.PI * R - Y) / (2 * Math.PI * R) * n - .5;
  const ix = Math.floor(px), iy = Math.floor(py), u = px - ix, v = py - iy;
  const g = (a, b) => { const t = TER.tiles.get(Math.floor(a / 256) + '_' + Math.floor(b / 256)); return t ? t[(b & 255) * 256 + (a & 255)] : null; };
  const A = g(ix, iy), B = g(ix + 1, iy), C = g(ix, iy + 1), D = g(ix + 1, iy + 1);
  if (A === null || B === null || C === null || D === null) return A !== null ? A - TER.h0 : 0;
  return (A * (1 - u) + B * u) * (1 - v) + (C * (1 - u) + D * u) * v - TER.h0;
}
/* Runde 451: the quay correction raster (Runde 316/322/339) is gone - never sent since the laser terrain (Runde 341). The worker lays the
   ground on a grid of S m (16, 48 on flat tiles), each cell split along its diagonal; gridS gives S at a point */
let gridSF = null; function gridS(x, z) { const f0 = gridSF; if (f0 && x >= f0.x0 && z >= f0.z0 && x < f0.x0 + f0.w * f0.c && z < f0.z0 + f0.h * f0.c) return f0.S || 16;
  for (const f of WFIELDS.values()) if (x >= f.x0 && z >= f.z0 && x < f.x0 + f.w * f.c && z < f.z0 + f.h * f.c) { gridSF = f; return f.S || 16; } return 16; }
/* Runde 350 (Nutzer: passers-by and car tyres sink partly into the street): the worker lays the ground as flat triangles over a grid of
   S m (16, 48 on flat tiles; each cell split along its diagonal) from the heights at the grid points - the game read the fine terrain
   between them and stood up to half a metre below or above the drawn ground. Everything that stands on the ground now takes the same
   triangles (the quay lift of Runde 322 already did). Grid point heights are cached until new terrain arrives. */
const TG_C = new Map(); let TG_GEN = 0; /* raised with every new terrain: level-area node lifts are measured again */
function terrainGrid(x, z) {
  if (!TERRAIN || TER.h0 === null || !O) return 0;
  const S = gridS(x, z), i = Math.floor(x / S), j = Math.floor(z / S), u = x / S - i, v = z / S - j;
  const G = (a, b) => { const k = S * 1e10 + a * 100003 + b; let h = TG_C.get(k); if (h === undefined) { if (TG_C.size > 60000) { TG_C.clear(); TG_GEN++; } h = terrainRaw(a * S, b * S); TG_C.set(k, h); } return h; };
  if (u + v <= 1) { const h00 = G(i, j); return h00 + (G(i + 1, j) - h00) * u + (G(i, j + 1) - h00) * v; }
  const h11 = G(i + 1, j + 1); return h11 + (G(i, j + 1) - h11) * (1 - u) + (G(i + 1, j) - h11) * (1 - v); }
window.terrainH = terrainH; // used by cars.js
function farH(x, z) { // coarse terrain (zoom 11) for the distant hills
  if (TER.h0 === null || !O) return null;
  const X = x / O.c + O.X0, Y = -z / O.c + O.Y0, n = (1 << 11) * 256, px = (X + Math.PI * R) / (2 * Math.PI * R) * n - .5, py = (Math.PI * R - Y) / (2 * Math.PI * R) * n - .5;
  const ix = Math.floor(px), iy = Math.floor(py), u = px - ix, v = py - iy;
  const g = (a, b) => { const t = TER.far.get(Math.floor(a / 256) + '_' + Math.floor(b / 256)); return t ? t[(b & 255) * 256 + (a & 255)] : null; };
  const A = g(ix, iy), B = g(ix + 1, iy), C = g(ix, iy + 1), D = g(ix + 1, iy + 1);
  if (A === null || B === null || C === null || D === null) return null;
  return (A * (1 - u) + B * u) * (1 - v) + (C * (1 - u) + D * u) * v - TER.h0;
}
// far view: one coarse terrain mesh (~110 m cells, up to ~4 km) with the same hillshade, cut out where detailed tiles are loaded
let farMesh = null, farDirty = false, farAt = null;
// own light haze instead of the dense fog: distant hills fade only partly into the fog colour (aerial perspective)
const farMat = new THREE.ShaderMaterial({
  uniforms: { uNebel: { value: 0 }, uFogDensity: spriteUniforms.uFogDensity, uLight: spriteUniforms.uLight, uHaze: spriteUniforms.uFogColor, uPlayer: spriteUniforms.uPlayer, uFarTex: { value: null }, uFarBox: { value: new THREE.Vector3(0, 0, 1) }, uFarOn: { value: 0 }, uFarG: { value: new THREE.Color('#86a060') }, uPend: { value: Array.from({ length: 16 }, () => new THREE.Vector4()) }, uPendN: { value: 0 }, uT: { value: 0 }, tGlyph: { value: null }, uMxA: { value: new THREE.Color('#c8ffd0') }, uMxB: { value: new THREE.Color('#00c853') } },
  vertexColors: true,
  vertexShader: HXWEIT + 'uniform vec3 uPlayer; varying vec3 vC; varying float vD; varying vec2 vW; void main(){ vC = color; vW = position.xz; vD = distance(position.xz, uPlayer.xz); gl_Position = projectionMatrix * viewMatrix * vec4(hxWeit((modelMatrix * vec4(position, 1.0)).xyz), 1.0); }', // haze by distance from the player (the iso camera is far away)
  fragmentShader: 'uniform float uNebel, uFogDensity; uniform vec3 uLight, uHaze, uFarBox, uFarG, uMxA, uMxB; uniform float uFarOn, uPendN, uT; uniform vec4 uPend[16]; uniform sampler2D uFarTex, tGlyph; varying vec3 vC; varying float vD; varying vec2 vW; void main(){ for (int i = 0; i < 16; i++) { if (float(i) >= uPendN) break; vec4 r = uPend[i]; if (vW.x > r.x && vW.x < r.z && vW.y > r.y && vW.y < r.w) { float cs = max(7.0, vD * 0.02); vec2 cell = floor(vW / cs), lp = fract(vW / cs); float h1 = fract(sin(cell.x * 12.9898) * 43758.5); float dy = mod(cell.y + uT * (1.4 + h1 * 2.6) * 1.6 + h1 * 61.0, 26.0), tr = exp(-dy * 0.22); float gi = floor(fract(sin(dot(cell, vec2(41.3, 289.1)) + floor(uT * (dy < 1.0 ? 9.0 : 0.6 + h1))) * 9573.1) * 16.0); vec2 gq = floor(vec2(lp.x, 1.0 - lp.y) * 8.0); float gp = texture2D(tGlyph, vec2((gi * 8.0 + gq.x + 0.5) / 128.0, 1.0 - (gq.y + 0.5) / 8.0)).r; vec3 g = mix(uMxB, uMxA, clamp(tr * 1.3 - 0.25, 0.0, 1.0)) * (0.25 + 1.4 * tr) * gp; gl_FragColor = vec4(uMxB * 0.05 + g * (1.0 - smoothstep(1500.0, 3500.0, vD) * 0.6), 1.0); return; } } vec3 b = vC; vec2 uv = (vW - uFarBox.xy) / uFarBox.z; if (uFarOn > 0.5 && uv.x > 0.0 && uv.y > 0.0 && uv.x < 1.0 && uv.y < 1.0) b = texture2D(uFarTex, uv).rgb * (vC.g / max(uFarG.g, 0.01)); vec3 c = b * uLight * 0.9; gl_FragColor = vec4(mix(c, uHaze, mix(0.25 + 0.45 * smoothstep(250.0, 4500.0, vD), 1.0 - exp(-uFogDensity * uFogDensity * vD * vD), uNebel)), 1.0); }'
});
let FARPEND = false; setInterval(() => { if (FARPEND) { FARPEND = false; farDirty = true; } }, 700); // blocks arrive one by one: refit the far terrain now and then
/* Runde 464: the colours of the land for the far terrain (worker farPaint: 18 m per pixel, ~9 km) - the shade of the slope stays */
function farColours(m) { const U = farMat.uniforms; let t = U.uFarTex.value;
  if (!t || t.image.width !== m.N) { if (t) t.dispose(); t = new THREE.DataTexture(m.data, m.N, m.N, THREE.RGBAFormat); t.magFilter = t.minFilter = THREE.LinearFilter; t.generateMipmaps = false; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; U.uFarTex.value = t; }
  else t.image.data = m.data; t.needsUpdate = true; U.uFarBox.value.set(m.x0, m.z0, m.size); U.uFarOn.value = 1; }
function updateFar() {
  if (!TERRAIN || !TER.far.size || TER.h0 === null) return;
  if (!farDirty && farAt && Math.hypot(P.x - farAt.x, P.z - farAt.z) < 400) return;
  farDirty = false; const N = 72, S = 112, ox = Math.round(P.x / S) * S - N / 2 * S, oz = Math.round(P.z / S) * S - N / 2 * S; farAt = { x: P.x, z: P.z };
  // one box per tile (the union of its 128 m blocks): with the blocks (Runde 41) this compared every grid point with ~1100 boxes,
  // 60-110 ms on every new tile = the stutter on fast drives (Runde 56)
  /* Runde 76 (phone, fast on the motorway: sky through the ground): the boxes were the union of a tile's blocks built so far - with only
     its corner blocks there, the whole tile counted as covered and the far terrain left a hole where blocks were still missing.
     Now per 128 m block, looked up in a grid: a far cell goes only where built blocks cover all of it */
  const BG = new Map(), bk2 = (x, z) => Math.floor(x / 128) * 100003 + Math.floor(z / 128);
  for (const [k, m] of meshes) if (/^m:[^:#]+(#\d+)?$/.test(k)) { const b = m.geometry.boundingBox || (m.geometry.computeBoundingBox(), m.geometry.boundingBox);
    for (let ix = Math.floor(b.min.x / 128); ix <= Math.floor(b.max.x / 128); ix++) for (let iz = Math.floor(b.min.z / 128); iz <= Math.floor(b.max.z / 128); iz++) { const q = ix * 100003 + iz; let l = BG.get(q); if (!l) BG.set(q, l = []); l.push(b); } }
  const inB = (x, z) => { const l = BG.get(bk2(x, z)); return !!l && l.some(b => x >= b.min.x && x <= b.max.x && z >= b.min.z && z <= b.max.z); };
  if (window.HXFERNLI) HXFERNLI.nah(inB); /* Runde 684 */ if (window.HXFERNW) HXFERNW.nah(inB, P.x, P.z, TER.far.size); /* Runde 711 */
  const boxes = { some: f => false };
  const inside = (x, z) => inB(x, z) && inB(x - S / 2 + 6, z - S / 2 + 6) && inB(x + S / 2 - 6, z - S / 2 + 6) && inB(x - S / 2 + 6, z + S / 2 - 6) && inB(x + S / 2 - 6, z + S / 2 - 6);
  const H = new Float32Array((N + 1) * (N + 1)); let ok = 0;
  for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) { const h = farH(ox + i * S, oz + j * S); H[j * (N + 1) + i] = h === null ? NaN : h - 1.2 - (inB(ox + i * S, oz + j * S) ? 30 : 0); if (h !== null) ok++; } // corners under a loaded tile dive 30 m: the coarse far ground never shows through the fine ground or the lowered water (phone test Hamburg)
  if (!ok) return;
  const pos = [], col = [], L = new THREE.Vector3(-0.55, 0.7, -0.45).normalize(), G = new THREE.Color(WELT === 'west' ? '#d8ad74' : WELT === 'cyber' ? '#101018' : '#86a060'), tmp = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  const tri = (a, b, c) => {
    if ([a, b, c].some(p => isNaN(p[1]))) return;
    e1.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]); e2.set(c[0] - a[0], c[1] - a[1], c[2] - a[2]); tmp.crossVectors(e1, e2).normalize(); if (tmp.y < 0) tmp.negate();
    const sh = Math.max(0.55, Math.min(1.3, 1 + Math.round((tmp.dot(L) - L.y) * 2.6 / 0.06) * 0.06));
    for (const p of [a, b, c]) { pos.push(p[0], p[1], p[2]); col.push(G.r * sh, G.g * sh, G.b * sh); }
  };
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const x0 = ox + i * S, z0 = oz + j * S; if (inside(x0 + S / 2, z0 + S / 2)) continue;
    const p = (a, b) => [ox + a * S, H[b * (N + 1) + a], oz + b * S];
    tri(p(i, j), p(i, j + 1), p(i + 1, j)); tri(p(i + 1, j), p(i, j + 1), p(i + 1, j + 1));
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.computeVertexNormals();
  if (farMesh) { scene.remove(farMesh); farMesh.geometry.dispose(); }
  farMesh = new THREE.Mesh(g, farMat); farMesh.position.y = -3; farMesh.updateMatrix(); farMesh.matrixAutoUpdate = false; farMesh.renderOrder = -2; scene.add(farMesh); // 3 m lower: never covers the lowered water of near tiles (phone test: meadow over a harbour basin)
}
function makeWorker(lat, lon) {
  if (worker && workerOrigin && workerOrigin.lat === lat && workerOrigin.lon === lon) return;
  if (worker) worker.terminate(); if (window.HXFERNW) HXFERNW.weg(scene); /* Runde 711 */
  worker = new Worker('worker.js?v=1476' + (self.HX_AUSFALL ? '&ausfall=' + encodeURIComponent(new URLSearchParams(location.search).get('ausfall')) : '') + (new URLSearchParams(location.search).get('sonder') === '0' ? '&sonder=0' : '')); /* Runde 460: the grid ground is the only ground (no ?boden=alt); Runde 208: ?sonder=0 = landmark models off (comparison) */ // Runde 120: simulated outages reach the worker too
  worker.onmessage = onData;
  workerOrigin = { lat, lon };
  worker.postMessage({ type: 'prefetch', lat, lon, terrain: TERRAIN });
}

/* ================================================================ profile */
let profile = store.get('hx.profile');
const qs = new URLSearchParams(location.search);
if (qs.get('lat') && qs.get('lon')) profile = Object.assign({}, profile || {}, { lat: +qs.get('lat'), lon: +qs.get('lon'), label: 'Link-Position' });
let chosen = profile && profile.lat ? { lat: profile.lat, lon: profile.lon, label: profile.label } : null;
// check mode: ?lat=..&lon=..&blick=<degrees, 0 = north>&neigung=<degrees up> shows a street-level view at exactly that point, without HUD,
// to put next to a street photo of the same place
const PRUEF = qs.has('blick') ? +qs.get('blick') : null;
// isometric check mode: ?lat=..&lon=..&iso=<heading in degrees, 0 = looking north>&zoom=<half view height in m>, for comparing with an oblique aerial view
const ISO = qs.has('iso') ? +qs.get('iso') : null;
let isoPitch = qs.has('kipp') ? Math.min(89.5, +qs.get('kipp')) * Math.PI / 180 : .62; // &kipp=90 looks straight down (compare with satellite images)

function showChosen() {
  const el = $('pChosen');
  if (chosen) { el.textContent = 'Start: ' + chosen.label; el.classList.add('ok'); $('pGo').disabled = false; makeWorker(chosen.lat, chosen.lon); }
  else { el.textContent = 'Noch kein Startpunkt gewählt'; el.classList.remove('ok'); $('pGo').disabled = true; }
}
function openProfile() {
  $('profile').hidden = false; $('loader').hidden = true; $('sheet').hidden = true; $('pClose').hidden = !started;
  $('pName').value = (profile && profile.name) || ''; showChosen();
}
$('pGeo').addEventListener('click', () => {
  if (!navigator.geolocation || !window.isSecureContext) { $('pChosen').textContent = 'Standort geht hier nicht (braucht HTTPS). Bitte suche deinen Ort.'; return; }
  $('pChosen').textContent = 'Suche deinen Standort …';
  navigator.geolocation.getCurrentPosition(p => {
    chosen = { lat: +p.coords.latitude.toFixed(6), lon: +p.coords.longitude.toFixed(6), label: 'Mein Standort (' + p.coords.latitude.toFixed(4) + ', ' + p.coords.longitude.toFixed(4) + ')' }; showChosen();
  }, err => { $('pChosen').textContent = err.code === 1 ? 'Standort wurde nicht freigegeben. Bitte suche deinen Ort.' : 'Standort nicht gefunden. Bitte suche deinen Ort.'; },
  { enableHighAccuracy: false, timeout: 12000, maximumAge: 600000 });
});
/* Runde 115 (phone test: the place search hung at "Suche …"): fetch with a time limit; if Nominatim does not answer in time,
   fails or finds nothing, Photon (komoot, also OpenStreetMap data) is asked. Results as [{ name, lat, lon }]. */
async function geocode(q, near) {
  const get = async (url, ms) => { const c = new AbortController(), t = setTimeout(() => c.abort(), ms); try { const r = await fetch(url, { signal: c.signal }); if (!r.ok) throw new Error(r.status); return await r.json(); } finally { clearTimeout(t); } };
  try { const vb = near ? '&viewbox=' + (near[1] - .3) + ',' + (near[0] + .2) + ',' + (near[1] + .3) + ',' + (near[0] - .2) : '';
    const j = await get('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&accept-language=de' + vb + '&q=' + encodeURIComponent(q), 7000);
    if (j.length) return j.map(it => ({ name: it.display_name, lat: +it.lat, lon: +it.lon })); } catch (e) {}
  const j = await get('https://photon.komoot.io/api/?limit=6&lang=de' + (near ? '&lat=' + near[0] + '&lon=' + near[1] : '') + '&q=' + encodeURIComponent(q), 9000);
  return (j.features || []).map(f => { const p = f.properties || {}, c = f.geometry.coordinates;
    const name = [p.name, [p.street, p.housenumber].filter(Boolean).join(' '), [p.postcode, p.city || p.town || p.village].filter(Boolean).join(' '), p.country].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(', ');
    return { name: name || q, lat: c[1], lon: c[0] }; });
}
/* Runde 229: the last 8 places picked in a search are remembered (only on this device, localStorage 'hx.recent') and shown while
   the search field is empty - in the start dialog and on the big map. A tap picks the place like a search result. */
const RECENT = { get: () => (store.get('hx.recent') || []).filter(r => r && r.name && isFinite(r.lat) && isFinite(r.lon)),
  add(name, lat, lon) { if (!name || !isFinite(lat) || !isFinite(lon)) return; const a = RECENT.get().filter(r => r.name !== name); a.unshift({ name, lat: +(+lat).toFixed(6), lon: +(+lon).toFixed(6) }); store.set('hx.recent', a.slice(0, 10)); },
  /* Runde 231: only places that were searched AND then visited - a search pick is held here until one goes there ('Hierhin' / 'Los') */
  pend: null };
/* Runde 265 (Nutzer: the list stood there without the field in use, too long, cut off): at most 5 places, the same place only once
   (also under a second name, within 150 m), and only while the field is in use and empty */
function recentShort() { const out = []; for (const r of RECENT.get()) { if (out.some(q => Math.hypot((q.lat - r.lat) * 111000, (q.lon - r.lon) * 68000) < 150 || q.name.split(',')[0] === r.name.split(',')[0])) continue; out.push(r); if (out.length >= 5) break; } return out; }
function showRecent(box, pick) { box.textContent = ''; delete box.dataset.recent; const a = recentShort(); box.dataset.recent = a.length ? '1' : ''; if (!a.length) return; // Runde 234: no heading line
  for (const it of a) { const b = document.createElement('button'); b.type = 'button'; b.textContent = it.name.split(',').slice(0, 3).join(','); b.addEventListener('pointerdown', e => e.preventDefault()); /* keeps the field in use */ b.addEventListener('click', () => pick(it)); box.appendChild(b); }
  const c = document.createElement('button'); c.type = 'button'; c.className = 'pclear'; c.textContent = 'Zuletzt Besucht leeren'; /* Runde 235 */ c.addEventListener('pointerdown', e => e.preventDefault()); c.addEventListener('click', () => { store.set('hx.recent', []); box.textContent = ''; }); box.appendChild(c); }
function recentOn(inp, box, pick) { const f = () => { if (!inp.value.trim()) showRecent(box, fill); else if (box.dataset.recent) { box.textContent = ''; delete box.dataset.recent; } }; /* Runde 236: the list goes away while typing */ inp.addEventListener('focus', f); inp.addEventListener('input', f);
  inp.addEventListener('blur', () => { if (box.dataset.recent) { box.textContent = ''; delete box.dataset.recent; } }); /* Runde 265: only while the field is in use */
  for (const ev of ['touchstart', 'touchmove', 'pointerdown', 'pointermove', 'wheel']) box.addEventListener(ev, e => e.stopPropagation(), { passive: true }); /* the list scrolls, the map below stays */
  document.addEventListener('pointerdown', e => { if (box.dataset.recent && !box.contains(e.target) && !inp.parentNode.contains(e.target)) { box.textContent = ''; delete box.dataset.recent; inp.blur(); } }, true); /* a tap elsewhere (keyboard already closed) */
  /* Runde 232/233: an x at the right end of the field empties it (only shown while there is text), then the recent places show */
  const w = document.createElement('span'); w.className = 'pwrap'; inp.parentNode.insertBefore(w, inp); w.appendChild(inp);
  const x = document.createElement('button'); x.type = 'button'; x.className = 'pclr'; x.setAttribute('aria-label', 'Suchfeld leeren'); x.textContent = '×'; w.appendChild(x); // Runde 233: right end of the field
  const upd = () => w.classList.toggle('has', !!inp.value); inp.addEventListener('input', upd); upd();
  x.addEventListener('pointerdown', e => e.preventDefault()); // keep the keyboard open
  x.addEventListener('click', () => { inp.value = ''; upd(); inp.focus(); showRecent(box, fill); });
  /* Runde 237: a tap on a recent place puts its name into the field and searches - one picks from the results, the map does not jump */
  const fill = it => { inp.value = it.name; upd(); box.textContent = ''; delete box.dataset.recent; const fm = inp.form; if (fm.requestSubmit) fm.requestSubmit(); else fm.dispatchEvent(new Event('submit', { cancelable: true })); }; }
const pickP = it => { chosen = { lat: +(+it.lat).toFixed(6), lon: +(+it.lon).toFixed(6), label: it.name.split(',').slice(0, 3).join(',') }; $('pResults').textContent = ''; RECENT.pend = { name: it.name, lat: chosen.lat, lon: chosen.lon }; showChosen(); };
recentOn($('pQuery'), $('pResults'), pickP);
$('pSearch').addEventListener('submit', async e => {
  e.preventDefault(); const q = $('pQuery').value.trim(); if (!q) return;
  const box = $('pResults'); box.textContent = 'Suche …';
  try {
    const j = await geocode(q); box.textContent = '';
    if (!j.length) { box.textContent = 'Nichts gefunden.'; return; }
    for (const it of j) {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = it.name;
      b.addEventListener('click', () => pickP(it));
      box.appendChild(b);
    }
  } catch (err) { box.textContent = ''; boxMsg(box, 'Suche gerade nicht erreichbar.'); }
});
document.querySelectorAll('.places .pl[data-lat]').forEach(b => b.addEventListener('click', () => { chosen = { lat: +b.dataset.lat, lon: +b.dataset.lon, label: b.dataset.label }; showChosen(); }));
$('pClose').addEventListener('click', () => { $('profile').hidden = true; }); // Runde 115: close the profile without changing anything
$('pGo').addEventListener('click', () => {
  if (!chosen) return; { const q = RECENT.pend; if (q && q.lat === chosen.lat && q.lon === chosen.lon) RECENT.add(q.name, q.lat, q.lon); } // Runde 231: searched and now chosen as start
  const changed = !profile || profile.lat !== chosen.lat || profile.lon !== chosen.lon;
  profile = { name: $('pName').value.trim(), lat: chosen.lat, lon: chosen.lon, label: chosen.label };
  store.set('hx.profile', profile); store.set('hx.lastPos', null); // new start point: the last position no longer applies
  if (started && changed) { location.href = location.pathname; return; }
  $('profile').hidden = true;
  if (!started) start();
});

/* ================================================================ renderer */
const view = $('view');
/* Runde 129: 'high-performance' (was 'low-power': on laptops with two GPUs the browser took the weak built-in one) */
const renderer = new THREE.WebGLRenderer({ canvas: view, antialias: false, powerPreference: 'high-performance', stencil: false });
renderer.setPixelRatio(1); // Runde 129: the canvas holds one pixel per block (see makeRT), CSS scales it up sharp
const hasDepth = renderer.capabilities.isWebGL2 || !!renderer.extensions.get('WEBGL_depth_texture');
const scene = new THREE.Scene();
scene.background = new THREE.Color('#a8c8e0');
scene.fog = new THREE.FogExp2(0xc4d6e2, .006);
const camera = new THREE.PerspectiveCamera(46, 1, .5, 5000); // far: distant hills of the terrain view
const iso = new THREE.OrthographicCamera(-1, 1, 1, -1, 40, 4500); // camera 1200 m away (wide zooms never clip); orthographic depth is linear, the long range costs no precision // true isometric view, rotatable in 45° steps
let zoomBtns = false, cam = camera, isoZoom = store.get('hx.zoom') || 30, dioYaw = Math.PI * 1.25, dioTarget = dioYaw;
function fitIso() { const a = camera.aspect || 1; iso.top = isoZoom; iso.bottom = -isoZoom; iso.left = -isoZoom * a; iso.right = isoZoom * a; iso.updateProjectionMatrix(); }
const hemi = new THREE.HemisphereLight(0xffffff, 0x444444, .6); scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffffff, .9); scene.add(sun); scene.add(sun.target);
const pLight = new THREE.PointLight(0xffd28a, 0, 26, 2); /* Runde 102: not added to the scene any more - Lambert lights per vertex, so on the big ground
   triangles the lantern drew sharp triangles of light (phone test, night). Its light is added per pixel instead (hxLamp below). */
const HXL = { uHxLP: { value: [new THREE.Vector3(0, -999, 0), new THREE.Vector3(0, -999, 0)] }, uHxLC: { value: [new THREE.Color(0, 0, 0), new THREE.Color(0, 0, 0)] }, uHxLR: { value: [26, 26] },
  /* Runde 244: the beams of the two nearest rotating lighthouses light ground, houses and cars where they sweep: lantern position, (angle, beams per side, spacing, length), colour */
  uHxBP: { value: [new THREE.Vector3(0, -999, 0), new THREE.Vector3(0, -999, 0)] }, uHxBQ: { value: [new THREE.Vector4(0, 0, .3, 0), new THREE.Vector4(0, 0, .3, 0)] }, uHxBC: { value: [new THREE.Color(0, 0, 0), new THREE.Color(0, 0, 0)] },
  /* beam drop from the lantern to the ground at the end of its range; a height map of the buildings round each tower (512 x 512 cells of 4 m) for the shadow test */
  uHxBD: { value: [0, 0] }, uHxBM: { value: [new THREE.Vector4(0, 0, 4, -999), new THREE.Vector4(0, 0, 4, -999)] }, uHxBT0: { value: null }, uHxBT1: { value: null } };
const LH_MAP = [0, 1].map(i => { const d = new Uint8Array(512 * 512), t = new THREE.DataTexture(d, 512, 512, THREE.LuminanceFormat); t.needsUpdate = true; HXL['uHxBT' + i].value = t; return { d, t, g: null, at: -99, ver: -1 }; });
function hxLamp(sh) { // two point lamps computed per pixel: 0 = the figure's lantern, 1 = blue light of the own emergency vehicle (traffic.js)
  sh.uniforms.uHxLP = HXL.uHxLP; sh.uniforms.uHxLC = HXL.uHxLC; sh.uniforms.uHxLR = HXL.uHxLR; sh.uniforms.uHxBP = HXL.uHxBP; sh.uniforms.uHxBQ = HXL.uHxBQ; sh.uniforms.uHxBC = HXL.uHxBC; sh.uniforms.uHxBD = HXL.uHxBD; sh.uniforms.uHxBM = HXL.uHxBM; sh.uniforms.uHxBT0 = HXL.uHxBT0; sh.uniforms.uHxBT1 = HXL.uHxBT1;
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vHxLW;').replace('#include <project_vertex>', '#include <project_vertex>\n{ vec4 hxLw = vec4(transformed, 1.0);\n#ifdef USE_INSTANCING\nhxLw = instanceMatrix * hxLw;\n#endif\nvHxLW = (modelMatrix * hxLw).xyz; }');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vHxLW; uniform vec3 uHxLP[2]; uniform vec3 uHxLC[2]; uniform float uHxLR[2]; uniform vec3 uHxBP[2]; uniform vec4 uHxBQ[2]; uniform vec3 uHxBC[2]; uniform float uHxBD[2]; uniform vec4 uHxBM[2]; uniform sampler2D uHxBT0; uniform sampler2D uHxBT1;\n'
      + 'float hxOcc(sampler2D m, vec4 mo, vec3 a, vec3 b) { for (int i = 1; i < 20; i++) { vec3 p = mix(a, b, float(i) / 20.0); vec2 uv = (p.xz - mo.xy) / (mo.z * 512.0); if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) continue; if (texture2D(m, uv).r * 255.0 + mo.w > p.y + .4) return 0.0; } return 1.0; }')
    .replace('#include <envmap_fragment>', 'for (int hxi = 0; hxi < 2; hxi++) { float hxa = clamp(1.0 - length(vHxLW - uHxLP[hxi]) / uHxLR[hxi], 0.0, 1.0); outgoingLight += diffuseColor.rgb * uHxLC[hxi] * hxa * hxa; }\n'
      + 'for (int hb = 0; hb < 2; hb++) { vec4 q = uHxBQ[hb]; vec3 hd = vHxLW - uHxBP[hb]; float hr = length(hd.xz); if (q.w < 1.0 || hr < 3.0 || hr > q.w) continue;\n'
      + '  float yc = -uHxBD[hb] * hr, hv = 1.5 + hr * .05, vk = 1.0 - smoothstep(hv * .5, hv, abs(hd.y - yc)); if (vk <= 0.0) continue;\n'
      + '  float ph = atan(-hd.z, hd.x), w = .035 + 2.5 / hr, hk = 0.0;\n'
      + '  for (int s = 0; s < 8; s++) { float fs = float(s), fi = mod(fs, 4.0); if (fi >= q.y) continue; float an = q.x + (fs < 4.0 ? 0.0 : 3.14159) + (fi - (q.y - 1.0) * .5) * q.z; float dl = abs(mod(ph - an + 3.14159, 6.28318) - 3.14159); hk = max(hk, 1.0 - smoothstep(w * .35, w, dl)); }\n'
      + '  if (hk <= 0.0) continue;\n'
      + '  vec3 fn = normalize(cross(dFdx(vHxLW), dFdy(vHxLW))), ld = normalize(uHxBP[hb] - vHxLW); float fc = dot(fn, ld) * sign(dot(fn, cameraPosition - vHxLW)); if (fc <= 0.0) continue;\n'
      + '  float oc = hb == 0 ? hxOcc(uHxBT0, uHxBM[0], uHxBP[0], vHxLW) : hxOcc(uHxBT1, uHxBM[1], uHxBP[1], vHxLW);\n'
      + '  outgoingLight += diffuseColor.rgb * uHxBC[hb] * hk * vk * (.35 + .65 * fc) * oc * pow(1.0 - hr / q.w, 1.2); }\n#include <envmap_fragment>'); }
function withLamp(mat) { const f = mat.onBeforeCompile; mat.onBeforeCompile = sh => { if (f) f(sh); hxLamp(sh); }; }

const groundMat = new THREE.MeshLambertMaterial({ vertexColors: true });
const hxStr = { value: 0 }; /* Runde 621: 1 in the drawing style - streets get a light grey tone and an outline */
const hxCov = { value: new THREE.Vector4() }, hxCovD = { value: new THREE.Vector3(0, 1, 0) };
/* Runde 528 (Nutzer: "kann nicht einfach das gesamte Bahnsteigdach ausgeblendet werden, so wie bei den Gebäuden?"): the worker sends each
   platform roof as a row of boxes with a number; standing under one, all boxes of that roof (up to 24) go to the ground shader, which thins
   out everything of the ground layer above the figure's head inside them - the whole roof goes, like a house */
const ROOFS = new Map(), hxRoofA = { value: Array.from({ length: 24 }, () => new THREE.Vector4()) }, hxRoofB = { value: Array.from({ length: 24 }, () => new THREE.Vector3()) }, hxRoofN = { value: 0 };
/* Runde 629 (Nutzer, Köln Ehrenfeldgürtel: "die Figur steht unter Gleisen und die werden nicht durchsichtig"): bridge decks between the
   camera and the figure thin out like a platform roof - one box across all decks side by side, along them 16 m to each side of the figure */
const DECKB = { t: -1e9, b: null, n: -1e9, r: null }; /* n, r: looked for ten times a second only, the answer holds in between */
function deckBox() { const D = hxCovD.value, now = performance.now(), px = DRV.on ? DV.x : P.x, pz = DRV.on ? DV.z : P.z, py = DRV.on ? DV.y : P.y; if (!SPAN_APP.size && !ELEV_APP.size) return null; if (now - DECKB.n < 100) return DECKB.r; DECKB.n = now; return DECKB.r = deckFind(D, now, px, py, pz); }
function deckFind(D, now, px, py, pz) {
  const S = []; for (const [M, w] of [[SPAN_APP, 7], [ELEV_APP, 6]]) for (const a of M.values()) for (let i = 0; i + w <= a.length; i += w) { const ex = a[i + 2] - a[i], ez = a[i + 3] - a[i + 1], l = Math.hypot(ex, ez), mx = (a[i] + a[i + 2]) / 2, mz = (a[i + 1] + a[i + 3]) / 2, hw = Math.abs(a[i + 4]);
      if (l < .5 || Math.abs(mx - px) > 60 + l / 2 || Math.abs(mz - pz) > 60 + l / 2) continue; const y = w === 7 ? (a[i + 5] + a[i + 6]) / 2 : terrainRaw(mx, mz) + a[i + 5]; if (y < py + 2.6) continue; S.push([mx, mz, ex / l, ez / l, l / 2, hw, y]); }
  const hit = S.filter(q => { for (const s of [0, D.y > .15 ? Math.min(60, (q[6] - py - 1) / D.y) : 0]) { const dx = px + D.x * s - q[0], dz = pz + D.z * s - q[1]; if (Math.abs(dx * q[2] + dz * q[3]) < q[4] + .5 && Math.abs(-dx * q[3] + dz * q[2]) < q[5] + .5) return true; } return false; });
  if (!hit.length) return now - DECKB.t < 500 ? DECKB.b : null; const [ux, uz] = [hit[0][2], hit[0][3]];
  const E = []; for (const q of S) { const c = q[2] * ux + q[3] * uz; if (Math.abs(c) < .85) continue; const dx = q[0] - px, dz = q[1] - pz, a = dx * ux + dz * uz, b = -dx * uz + dz * ux; if (Math.abs(a) - q[4] > 16) continue; E.push([b - q[5], b + q[5], a - q[4], a + q[4], hit.includes(q), q[6]]); }
  let lo = Infinity, hi = -Infinity, a0 = Infinity, a1 = -Infinity; for (const e of E) if (e[4]) { lo = Math.min(lo, e[0]); hi = Math.max(hi, e[1]); a0 = Math.min(a0, e[2]); a1 = Math.max(a1, e[3]); }
  if (lo > hi) return null; for (let g = true; g;) { g = false; for (const e of E) if (e[0] < hi + 5 && e[1] > lo - 5 && (e[0] < lo - .01 || e[1] > hi + .01 || e[2] < a0 - .01 || e[3] > a1 + .01)) { lo = Math.min(lo, e[0]); hi = Math.max(hi, e[1]); a0 = Math.min(a0, e[2]); a1 = Math.max(a1, e[3]); g = true; } }
  a0 = Math.max(a0, -16); a1 = Math.min(a1, 16);
  /* Runde 650 (Nutzer, Köln Gereonswall: sky behind the abutment): away from the camera only what hangs over the opening - where the ground reaches up to the deck it is all there is, behind it stood the sky */
  { const c = D.x * ux + D.z * uz, dy = hit[0][6] - 1.2; for (const s of [-1, 1]) if (c * s < .5) for (let o = 1; o <= 16; o++) if (terrainRaw(px + ux * o * s, pz + uz * o * s) > dy) { if (s > 0) a1 = Math.min(a1, o); else a0 = Math.max(a0, -o); break; } }
  if (a1 - a0 < 1) return null; const a = (a0 + a1) / 2, b = (lo + hi) / 2; let yb = Infinity; for (const e of E) if (e[1] > lo && e[0] < hi) yb = Math.min(yb, e[5]); yb -= 1.7; /* from the underside of the lowest deck up: the ground beside a sunken road stays */ DECKB.t = now;
  return DECKB.b = [px + ux * a - uz * b, pz + uz * a + ux * b, ux, uz, (a1 - a0) / 2, (hi - lo) / 2 + .6, yb]; }
function roofUpdate() { let id = 0; hxRoofN.value = 0; if (hxCov.value.w <= 0) return;
  const inBox = (a, i, x, z) => { const ux = x - a[i], uz = z - a[i + 1]; return Math.abs(ux * a[i + 2] + uz * a[i + 3]) < a[i + 4] && Math.abs(-ux * a[i + 3] + uz * a[i + 2]) < a[i + 5]; };
  for (const a of ROOFS.values()) { for (let i = 0; i < a.length; i += 7) if (Math.abs(a[i] - P.x) < 40 && Math.abs(a[i + 1] - P.z) < 40 && inBox(a, i, P.x, P.z)) { id = a[i + 6]; break; } if (id) break; }
  /* Runde 621 (Mannheim: the figure beside a tram stop, its roof between camera and figure stayed solid): a roof the line of sight passes 2.6-6 m over the
     figure's feet goes as well; held for half a second, so it does not flicker at the edge */
  if (!id && ROOFS.size) { const D = hxCovD.value, now = performance.now();
    if (D.y > .15) for (const a of ROOFS.values()) { for (let i = 0; i < a.length && !id; i += 7) { if (Math.abs(a[i] - P.x) > 40 || Math.abs(a[i + 1] - P.z) > 40) continue;
      for (let h = 2.6; h <= 6; h += .4) { const s = (h - 1) / D.y; if (inBox(a, i, P.x + D.x * s, P.z + D.z * s)) { id = a[i + 6]; break; } } } if (id) break; }
    if (id) { ROOFS.sid = id; ROOFS.st = now; } else if (now - (ROOFS.st || -1e9) < 500) id = ROOFS.sid; }
  const dk = deckBox(); if (dk) { hxRoofA.value[0].set(dk[0], dk[1], dk[2], dk[3]); hxRoofB.value[0].set(dk[4], dk[5], dk[6]); hxRoofN.value = 1; }
  if (!id) return;
  /* a roof cut by a tile edge has a number in each tile: the boxes that touch it (end to end, same direction) belong to it too */
  const near = []; for (const a of ROOFS.values()) for (let i = 0; i < a.length; i += 7) if (Math.abs(a[i] - P.x) < 160 && Math.abs(a[i + 1] - P.z) < 160) near.push([a[i], a[i + 1], a[i + 2], a[i + 3], a[i + 4], a[i + 5], a[i + 6]]);
  const set = near.filter(q => q[6] === id), ids = new Set([id]);
  for (let grow = true; grow && set.length < 24;) { grow = false;
    for (const q of near) { if (ids.has(q[6])) continue;
      if (set.some(r => Math.abs(q[2] * r[2] + q[3] * r[3]) > .85 && Math.hypot(q[0] - r[0], q[1] - r[1]) < q[4] + r[4] + 1 && Math.abs(-(q[0] - r[0]) * r[3] + (q[1] - r[1]) * r[2]) < r[5])) { ids.add(q[6]); for (const z of near) if (z[6] === q[6]) set.push(z); grow = true; } } }
  /* Runde 545: a long platform roof is up to 70 pieces of 6 m, the shader takes 24 - pieces in a straight row are joined into one box,
     and when more than 24 remain, the ones nearest the figure go */
  const M = []; for (const q of set) { const m = M[M.length - 1];
    if (m && m[6] === q[6] && Math.abs(q[2] * m[2] + q[3] * m[3]) > .998) { const ux = q[0] - m[0], uz = q[1] - m[1], sa = ux * m[2] + uz * m[3], lat = -ux * m[3] + uz * m[2];
      if (Math.abs(lat) < .4 && Math.abs(sa) < m[4] + q[4] + 1) { const lo = Math.min(-m[4], sa - q[4]), hi = Math.max(m[4], sa + q[4]), c = (lo + hi) / 2; m[0] += m[2] * c; m[1] += m[3] * c; m[4] = (hi - lo) / 2; m[5] = Math.max(m[5], q[5]); continue; } }
    M.push(q.slice()); }
  if (M.length > 24) { const dB = q => { const ux = P.x - q[0], uz = P.z - q[1]; return Math.max(0, Math.abs(ux * q[2] + uz * q[3]) - q[4]) + Math.max(0, Math.abs(-ux * q[3] + uz * q[2]) - q[5]); }; M.sort((a, b) => dB(a) - dB(b)); }
  let n = hxRoofN.value; for (const q of M) { if (n >= 24) break; hxRoofA.value[n].set(q[0], q[1], q[2], q[3]); hxRoofB.value[n].set(q[4], q[5], -1e6); n++; }
  hxRoofN.value = n; }
  /* Runde 527: figure position + radius of the hole in whatever of the ground layer lies over it */
const hxPwOff = { value: (() => { try { return localStorage.getItem('hx.strom') === '0' ? 1 : 0; } catch (e) { return 0; } })() }; /* Runde 589 (Nutzer: Stromleitungen per Menue an und aus): 1 - power lines, towers and contact lines hidden in the ground shader (worker marks them in aThin) */
const hxRH = { value: 258 }; /* Runde 286: render target height for the thin-piece fade (set in makeRT) */
// squares and pedestrian zones: a paving pattern drawn in the shader (no extra geometry); recognised by their sand colour
/* Runde 696: ground patterns of the other worlds (today: nothing). 17 cm grains fade out before they get smaller than a pixel, patches stay */
const WELT_BODEN = WELT === 'heute' ? '' : `{ vec3 wN = normalize(cross(dFdx(vGW), dFdy(vGW))); vec2 wP = vGW.xz, wW = fwidth(wP); float wF = clamp(1.3 - max(wW.x, wW.y) * 8.0, 0.0, 1.0), wK = hxH(floor(wP * 6.0)), wL = step(.6, abs(wN.y));
  vec2 wG = wP / 7.0, wI = floor(wG), wQ = fract(wG); wQ = wQ * wQ * (3.0 - 2.0 * wQ); float wB = mix(mix(hxH(wI), hxH(wI + vec2(1, 0)), wQ.x), mix(hxH(wI + vec2(0, 1)), hxH(wI + vec2(1, 1)), wQ.x), wQ.y); vec3 wC = diffuseColor.rgb;
` + (WELT === 'west' ? `  if (wC.r > wC.b * 1.15) { wC *= 1.0 + (floor(wB * 5.0) / 5.0 - .4) * .2; float wR = sin(wP.x * 1.7 + wP.y * .6 + wB * 9.0); wC *= 1.0 + wF * (step(.93, wK) * -.11 + step(wK, .06) * .07 + step(.86, wR) * .05); }
` : WELT === 'mittel' ? `  if (wC.g > wC.r * 1.03) { wC *= mix(vec3(.9, .97, .86), vec3(1.14, 1.08, .9), floor(wB * 5.0) / 4.0); wC *= 1.0 + wF * (step(.88, wK) * .07 - step(wK, .12) * .06); float wS = hxH(floor(wP * 6.0) + 71.0); if (wF > .5 && wS > .994) wC = wS > .998 ? vec3(.93, .85, .4) : vec3(.95, .93, .92); }
  else if (wC.r > wC.b * 1.02) wC *= 1.0 + (wB - .5) * .16 + wF * (step(.85, wK) * .05 - step(wK, .12) * .06);
` : `  vec2 wZ = floor(wP / 21.0), wO = (vec2(hxH(wZ), hxH(wZ + 9.0)) * .4 + .3) * 21.0 + wZ * 21.0; float wD = max(0.0, 1.0 - length(wP - wO) / 11.0), wH = hxH(wZ + 33.0); wD = floor(wD * 6.0 + .32 + hxH(floor(wP * 6.0)) * .36 * wF) / 6.0; vec3 wNe = wH < .4 ? vec3(1.0, .62, .26) : wH < .62 ? vec3(.2, .75, .85) : wH < .82 ? vec3(.8, .78, .7) : wH < .92 ? vec3(1.0, .3, .36) : vec3(.4, .9, .5); float wSa = smoothstep(1.3, 1.38, wC.r / max(wC.b, .001)); /* open country: sand without neon light */
  float wT = step(.62, wB);  totalEmissiveRadiance += wNe * wL * wD * (1.0 - wSa) * .15 * step(wC.g, max(wC.r, wC.b) * 1.04); wC *= 1.0 + (1.0 - wSa) * ((floor(wB * 5.0) / 5.0 - .4) * .12 + wF * (wK - .5) * .1); wC *= 1.0 + wSa * ((floor(wB * 5.0) / 5.0 - .4) * .16 + wF * (step(.86, sin(wP.x * 1.7 + wP.y * .6 + wB * 9.0)) * .05 - step(.93, wK) * .09));
`) + `  diffuseColor.rgb = mix(diffuseColor.rgb, wC, wL); }
`;
groundMat.onBeforeCompile = sh => {
  sh.uniforms.uFT = waterTime; sh.uniforms.uCausG = { value: causticTex }; sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uFT; uniform sampler2D uCausG;\nfloat hxH(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }');
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vGW; attribute float aThin; varying float vThin; varying float vLat; uniform float uRH; uniform float uPwOff;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvGW = (modelMatrix * vec4(transformed, 1.0)).xyz;')
    .replace('#include <project_vertex>', '#include <project_vertex>\n#ifdef USE_COLOR\nif (abs(color.b * 255.0 - 4.0) < .6) gl_Position.z += 6e-5 * gl_Position.w;\n#endif\nfloat aT = aThin, aPw = 0.0; if (aT > .1 && aT < .2) { aPw = 1.0; aT = 0.0; } else if (aT > .78 && aT < .92) { aPw = 1.0; aT = 1.0; } else if (aT > .3 && aT < .7) aPw = 1.0; if (aPw * uPwOff > .5) gl_Position = vec4(0.0, 0.0, 2.0, 1.0);\nvLat = aT > .3 && aT < .7 ? 1.0 : aT > .02 && aT < .08 ? -1.0 : 0.0; if (vLat < -.5) aT = 0.0; /* Runde 649: -1 a wall over a tunnel opening, not cut out there */ vThin = vLat > .5 ? 0.0 : aT * (projectionMatrix[2][3] != 0.0 ? -mvPosition.z : 1.0) * 2.0 / (projectionMatrix[1][1] * uRH);'); /* metres per render pixel at this corner (0: not thin) */
  sh.uniforms.uMouA = MOUTH.a; sh.uniforms.uMouB = MOUTH.b; sh.uniforms.uMouN = MOUTH.n; sh.uniforms.uMouT = MOUTH.t; sh.uniforms.uMouE = MOUTH.e;
  sh.uniforms.uAOT = hxAOT; sh.uniforms.uAOH = hxAOH; sh.uniforms.uAOB = hxAOB; sh.uniforms.uAOY = hxAOY; sh.uniforms.uAOS = hxAOS; sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nfloat hxKl = .5;\n' + AO_GLSL_DEC).replace('#include <emissivemap_fragment>', WELT_BODEN + '{ vec3 kc = diffuseColor.rgb; float kx = max(kc.r, max(kc.g, kc.b)), kn = min(kc.r, min(kc.g, kc.b)); hxKl = kx - kn < .06 && kx > .2 && kx < .46 && kc.b >= kc.r - .004 ? .56 : kn > .72 && kx - kn < .12 ? .44 : .5; }\n' + AO_GLSL + '\n#include <emissivemap_fragment>'); /* Runde 604; Runde 621 (Nutzer: Zeichenstil - "dass man auch Straßen sieht"): flat ground says what it is in the mark of the picture - asphalt .56, white marking .44, else .5 */
  sh.uniforms.uRH = hxRH; sh.uniforms.uPwOff = hxPwOff; sh.uniforms.uCov = hxCov; sh.uniforms.uCovD = hxCovD; sh.uniforms.uRoofA = hxRoofA; sh.uniforms.uRoofB = hxRoofB; sh.uniforms.uRoofN = hxRoofN;
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vGW; varying float vThin; varying float vLat; uniform vec4 uCov; uniform vec3 uCovD; uniform vec4 uRoofA[24]; uniform vec3 uRoofB[24]; uniform int uRoofN; uniform vec4 uMouA[8]; uniform vec4 uMouB[8]; uniform int uMouN; uniform vec3 uMouT[8]; uniform float uMouE[8];').replace('#include <color_fragment>', `#include <color_fragment>
    /* Runde 621: the slope in front of a tunnel mouth is left out, the street runs on into the tube */
    if (uMouN > 0 && vLat > -.5) for (int i = 0; i < 8; i++) { if (i >= uMouN) break; vec2 md = vGW.xz - uMouA[i].xy; float ma = dot(md, uMouA[i].zw), my = vGW.y - uMouB[i].y - uMouB[i].z * max(ma, 0.0);
      if ((ma > 0.0 ? my > -1.0 : ma > -uMouT[i].z && my > 0.05 - ma * 0.03) && vGW.y < (ma < uMouB[i].w ? uMouT[i].x : uMouT[i].y) && ma < uMouB[i].w + uMouE[i] && abs(dot(md, vec2(-uMouA[i].w, uMouA[i].z))) < uMouB[i].x) discard; } /* behind the front wall only what hangs below the ceiling (München) */
    /* Runde 527 (Nutzer: "die Dächer über den Haltestellen werden nicht durchsichtig, wenn man darunter läuft"): platform roofs, canopies,
       bridge decks and everything else of the ground layer that lies right over the figure (2-9 m above its feet, within a few metres)
       thins out like a house in front of the camera - the figure stays visible under any roof */
    if (uRoofN > 0 && vGW.y > uCov.y + 2.3) { float rb = (mod(floor(gl_FragCoord.x), 2.0) * 2.0 + mod(floor(gl_FragCoord.y), 2.0) + .5) / 4.0; if (rb < .75) for (int i = 0; i < 24; i++) { if (i >= uRoofN) break; vec2 rd = vGW.xz - uRoofA[i].xy; if (vGW.y > uRoofB[i].z && abs(dot(rd, uRoofA[i].zw)) < uRoofB[i].x && abs(dot(rd, vec2(-uRoofA[i].w, uRoofA[i].z))) < uRoofB[i].y) discard; } } /* Runde 528: the whole platform roof */
    /* Runde 544 (Nutzer: "das kreisrunde Unsichtbarwerden bei der Figur kann ganz wieder weg"): the round see-through of Runde 527/532 is gone; whole roofs over the figure (uRoof*) still hide */
    /* Runde 286 (smoother far view, no cost): thin pieces (rails, wires, posts, laths under 0.2 m, thinTri in worker.js) melt away once a
       render pixel covers more than 0.3 m - narrower than half a pixel they only flickered as broken dashes - with the same 2x2 dither */
    if (vLat > .5) { vec3 lN = normalize(cross(dFdx(vGW), dFdy(vGW))); vec2 lT = normalize(vec2(-lN.z, lN.x) + 1e-5); float lu = dot(vGW.xz, lT), ly = vGW.y, lP = 4.5;
      vec3 lc = vec3(lu + ly, lu - ly, ly * 2.0) / lP; vec3 ld = abs(fract(lc + .5) - .5) / max(fwidth(lc), 1e-4); vec3 lf = 1.0 / max(fwidth(lc), 1e-4), lw = max(vec3(.25 / lP) * lf, vec3(.45)); /* lf: pixels per bracing period */
      if (lf.z < 14.0) lw.z = 0.0; if (ld.x > lw.x && ld.y > lw.y && ld.z > lw.z) discard; } /* Runde 555: power tower side faces - X bracing every 4.5 m drawn by the shader, at least ~1 px wide */
    if (vThin > 0.0) { float tb = (mod(floor(gl_FragCoord.x), 2.0) * 2.0 + mod(floor(gl_FragCoord.y), 2.0) + .5) / 4.0; if (vThin > mix(.3, .6, tb)) discard; } /* across the view, not along the face: near rails seen flat stay */
    /* Runde 281 (Nutzer: runway and pitch lines broke into dashes and stairs in the distance - aliasing at the coarse pixel size): thin
       markings (white and yellow lines of runways, taxiways, pitches, roads) melt away once one screen pixel covers more than ~0.6 m of
       ground - with a 2x2 dither from 0.6 to 1.2 m - and the surface below shows; near by nothing changes. Independent of pixel size and view. */
    { vec3 hk = floor(diffuseColor.rgb * 255.0 + .5);
      if (hk == vec3(240., 240., 234.) || hk == vec3(226., 185., 58.) || hk == vec3(242., 242., 238.) || hk == vec3(227., 220., 203.) || hk == vec3(167., 171., 177.) /* Runde 286: tram rails (0.14 m) */) {
        vec2 hw = fwidth(vGW.xz); float hp = max(hw.x, hw.y), hb = (mod(floor(gl_FragCoord.x), 2.0) * 2.0 + mod(floor(gl_FragCoord.y), 2.0) + .5) / 4.0;
        if (smoothstep(.6, 1.2, hp) > hb) discard; } }
    { vec3 pc = normalize(vec3(0.761, 0.71, 0.612)), c = normalize(diffuseColor.rgb + 1e-4);
      if (dot(pc, c) > 0.9995 && abs(normalize(cross(dFdx(vGW), dFdy(vGW))).y) > .4 /* Runde 650: slabs lie - on a wall their joints looked like boards */) { // plaza: 1.2 m stone slabs in a running bond, joints and a slight tone per slab
        vec2 g = vGW.xz / vec2(1.2, 0.8); g.x += mod(floor(g.y), 2.0) * 0.5;
        vec2 f = fract(g), w = fwidth(g) * 1.2;
        float joint = mix((f.x < w.x || f.y < w.y) ? 0.86 : 1.0, .93, smoothstep(.12, .3, max(w.x, w.y))) /* Runde 487: far joints (slab under ~6 pixels) melt into one tone instead of flickering */, tone = 0.95 + 0.08 * fract(sin(dot(floor(g), vec2(12.9, 78.2))) * 43758.5);
        diffuseColor.rgb *= joint * tone;
      } }
    /* Runde 583 (Street View A2 Bielefeld-Ost: Laermschutzwand aus Betonplatten mit Fugen): noise barriers (worker NB colour) get a joint
       every 4 m along the wall and a slight tone per panel - no geometry; melts away once a panel is under ~7 pixels (no flicker) */
    { vec3 nk = floor(diffuseColor.rgb * 255.0 + .5); if (nk == vec3(127., 139., 124.)) { vec3 wn = normalize(cross(dFdx(vGW), dFdy(vGW)));
      if (abs(wn.y) < .3) { vec2 wt = normalize(vec2(-wn.z, wn.x) + 1e-5); float wu = dot(vGW.xz, wt) / 4.0, ww = max(fwidth(wu), 1e-4), fa = 1.0 - smoothstep(.06, .15, ww);
        float jd = abs(fract(wu + .5) - .5) / ww; diffuseColor.rgb *= 1.0 - fa * (.2 * (1.0 - smoothstep(.6, 1.3, jd)) + .07 * (hxH(vec2(floor(wu), 3.0)) - .5)); } } }
    float hxSide = abs(diffuseColor.b * 255.0 - 3.0) < 0.6 ? 1.0 : 0.0; /* Runde 220: slanted edge of a standing crop */
    if ((hxSide > 0.5 || abs(diffuseColor.b * 255.0 - 2.0) < 0.6) && diffuseColor.r < 0.99) { /* Runde 218: field - crop rows, tramlines, wind waves over cereals */
      float crop = floor(diffuseColor.r * 255.0 / 32.0), an = diffuseColor.g * 3.14159;
      vec2 dr = vec2(cos(an), sin(an)), p = vGW.xz; float u = dot(p, vec2(-dr.y, dr.x)), v = dot(p, dr);
      vec3 A = vec3(.74,.64,.33), B = vec3(.6,.5,.24); float sp = 1.4, wave = 1.0;           // 0 wheat
      if (crop > 0.5) { A = vec3(.83,.77,.48); B = vec3(.71,.65,.36); }                          // 1 barley
      if (crop > 1.5) { A = vec3(.8,.72,.2); B = vec3(.62,.62,.2); sp = 1.6; wave = .6; }      // 2 rapeseed
      if (crop > 2.5) { A = vec3(.37,.54,.23); B = vec3(.25,.39,.16); sp = 1.5; wave = .4; }      // 3 maize
      if (crop > 3.5) { A = vec3(.42,.6,.28); B = vec3(.42,.35,.25); sp = 1.0; wave = 0.0; }      // 4 beet on soil
      if (crop > 4.5) { A = vec3(.48,.38,.28); B = vec3(.37,.29,.21); sp = 1.2; wave = 0.0; }     // 5 ploughed
      if (crop > 5.5) { A = vec3(.54,.66,.35); B = vec3(.45,.57,.29); sp = 1.1; wave = 1.0; }     // 6 young cereal
      if (crop > 6.5) { A = vec3(.78,.73,.54); B = vec3(.64,.6,.43); sp = 1.3; wave = .3; }       // 7 stubble
      float q = u / (sp * 1.7), fw = fwidth(q), row = step(.62, fract(q));                      // rows a bit coarser than real, else they alias at pixel size 2
      row = mix(row, .38, smoothstep(.1, .28, fw));                                                // far: rows melt into one tone (no moire)
      vec3 c = mix(B, A, .62 + .38 * row); /* Runde 239: rows calmer (they looked like hard stripes) */
      float n = fract(sin(dot(floor(p / 6.0), vec2(12.9, 78.2)) + crop) * 43758.5);              // patches of slightly different growth
      c *= .95 + .1 * n; c *= .95 + .08 * fract(sin(dot(floor(p * 2.0), vec2(27.1, 61.7))) * 43758.5); /* fine grain, 50 cm */
      if (crop < 1.5 || crop > 5.5) { float tl = abs(fract(u / 18.0) - .5) * 18.0; if (abs(tl - .9) < .3) c *= .82; } // tramlines
      float w = sin(v * .16 + u * .05 - uFT * 1.3) + .6 * sin(v * .07 - u * .11 - uFT * .8);    // wind rolling over the field
      /* Runde 239: no wind bands any more - on the phone they read as moving shadows */
      if (hxSide > 0.5) { float st = fract(sin(floor((p.x + p.y) * 2.5) * 91.7) * 43758.5); c = mix(B, A, .3 + .4 * st) * (.72 + .12 * st); } // stalks
      diffuseColor.rgb = c;
    }
    /* Runde 264: bed of rivers and lakes (code blue 4; red = kind, green = depth / 4 m) - sand with ripples, gravel, mud with water plants,
       stone slabs at quays and canals, rocks in steep streams; deeper = darker and greener, a moving light net in the shallows */
    if (abs(diffuseColor.b * 255.0 - 4.0) < .6) { float ty = floor(diffuseColor.r * 255.0 / 32.0 + .5), dep = diffuseColor.g * 4.0; vec2 p = vGW.xz; vec3 c; /* Runde 285 (Nutzer: like the koi pond): light breaking in the moving surface - the bed pattern sways a little, more where it is deeper */
      p += min(1.0, dep * .8) * .16 * vec2(sin(p.y * 1.7 + uFT * 1.9) + .5 * sin(p.x * 2.9 - uFT * 1.3), cos(p.x * 1.5 + uFT * 1.6) + .5 * cos(p.y * 2.3 + uFT * 1.1));
      float h1 = hxH(floor(p * 4.0)), h2 = hxH(floor(p * 4.0) + 7.3), hb = hxH(floor(p / 1.5));
      if (ty < .5) { float rp = sin(p.x * 2.3 + sin(p.y * .6) * 1.8 + p.y * .4); c = mix(vec3(.80, .72, .52), vec3(.67, .59, .41), .5 + .35 * rp) * (.95 + .08 * h1);
        if (h2 > .93) c = vec3(.55, .52, .46); }
      else if (ty < 1.5) { c = mix(vec3(.60, .57, .50), vec3(.42, .39, .33), h1); if (h2 > .78) c = mix(vec3(.72, .66, .56), vec3(.52, .44, .36), h1); if (h1 < .12) c *= .7;
        vec2 f = fract(p * 4.0); if (min(min(f.x, f.y), min(1.0 - f.x, 1.0 - f.y)) < .1) c *= .82; }
      else if (ty < 2.5) { c = mix(vec3(.33, .29, .19), vec3(.25, .23, .15), h1 * .6 + hb * .4);
        float st = fract(p.x * 2.5 + sin(p.y * 1.7 + hb * 6.0) * .5); if (hb > .45 && st < .3) c = mix(vec3(.18, .34, .15), vec3(.26, .42, .18), h2); }
      else if (ty < 3.5) { vec2 g = p / vec2(1.0, .6); g.x += mod(floor(g.y), 2.0) * .5; vec2 f = fract(g); c = vec3(.50, .49, .45) * (.9 + .12 * hxH(floor(g)));
        if (f.x < .06 || f.y < .1) c *= .7; c = mix(c, vec3(.30, .40, .25), .35 * hxH(floor(p / 2.0))); }
      else { vec2 g = floor(p / 1.1); float hr = hxH(g); vec2 f = fract(p / 1.1) - .5; c = mix(vec3(.55, .53, .48), vec3(.37, .35, .31), hr); if (length(f) > .45) c *= .6; c *= .92 + .1 * h1; }
      if (ty < 1.5 && dep > .9 && hb > .82 && fract(p.x * 3.0 + sin(p.y * 2.0) * .4) < .35) c = vec3(.20, .36, .17); /* a few plants on sand and gravel */
      c = mix(c, vec3(.16, .26, .24), smoothstep(.6, 4.0, dep) * .45);
      float ca = min(texture2D(uCausG, floor(p * 3.0) / 3.0 / 4.5 + vec2(uFT * .03, uFT * .02)).r, texture2D(uCausG, floor(p * 3.0) / 3.0 / 5.5 - vec2(uFT * .025, -uFT * .017)).r);
      c += vec3(.28, .30, .25) * smoothstep(.3, .6, ca) * (1.0 - smoothstep(.3, 2.2, dep));
      diffuseColor.rgb = c; }`);
  /* Runde 283 (Nutzer: dark frames round white lines): flat ground marks itself in the alpha of the picture (0.5) - the post pass draws
     no dark crease between two pixels of flat ground (markings, zebra crossings, pitch and runway lines), house edges keep theirs */
  sh.fragmentShader = sh.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>\n{ vec3 hn = normalize(cross(dFdx(vGW), dFdy(vGW))); if (abs(hn.y) > .9) gl_FragColor.a = hxKl; }');
};
groundMat.extensions = { derivatives: true };
/* Runde 429 (experiment, ?boden=raster): the flat ground of a tile comes as one 4 m grid plus a colour texture (worker.js rasterGround).
   Each tile gets a copy of the ground material with its texture; the shader is the ground shader (with weather and lamps), and where the
   corner colour is the mark (255, 0, shade) the colour comes from the texture - codes (blue 2-4: fields, river bed) unshaded as before */
/* Runde 435: the grid ground is the standard; ?boden=alt brings back the laid ground (for comparisons) */
const RASM = new Map();
const RASB = { value: 6e-5 }; /* Runde 692 (Nutzer, Alfhausen: brown mud and stones around ditch and brook, only from afar): the bed of the waters (groundMat, colour code blue 4) steps back as far as the ground - at 400 m the step is about 10 m, and the bed under the bank showed through the meadow */ /* Runde 468: depth step of the grid ground behind laid pieces (see rasMat) */
function rasMat(key, t) {
  const old = RASM.get(key); if (old) { old.userData.pal.dispose(); old.userData.tex.dispose(); old.dispose(); }
  /* two bytes per texel: number of the colour (in a 256 x 1 palette) and distance to the next edge (0..1 texel) */
  const tex = new THREE.DataTexture(t.img, t.W, t.H, renderer.capabilities.isWebGL2 ? THREE.RGFormat : THREE.LuminanceAlphaFormat, THREE.UnsignedByteType); tex.magFilter = tex.minFilter = THREE.NearestFilter; tex.generateMipmaps = false; tex.flipY = false; tex.unpackAlignment = 1; if (renderer.capabilities.isWebGL2) tex.internalFormat = 'RG8'; tex.needsUpdate = true;
  const pal = new THREE.DataTexture(t.pal, 256, 1, THREE.RGBAFormat, THREE.UnsignedByteType); pal.magFilter = pal.minFilter = THREE.NearestFilter; pal.generateMipmaps = false; pal.needsUpdate = true;
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true }); mat.extensions = { derivatives: true }; mat.userData.gRas = true; mat.userData.tex = tex; mat.userData.pal = pal; mat.userData.tb = [t.x0, t.z0, t.px];
  const U = { uGPal: { value: pal }, uGTex: { value: tex }, uGTB: { value: new THREE.Vector4(t.x0, t.z0, t.W * t.px, t.H * t.px) }, uGTS: { value: new THREE.Vector2(t.W, t.H) }, uRock: { value: rockCol((t.x0 + t.W * t.px / 2), (t.z0 + t.H * t.px / 2)) } };
  mat.onBeforeCompile = function (sh, r) { groundMat.onBeforeCompile.call(this, sh, r); Object.assign(sh.uniforms, U);
    /* Runde 468 (Nutzer: dichte Linien quer über die Fahrbahn in der Ferne): the carriageway and every other laid piece lie a few cm over this
       grid ground; far away depth precision and the different triangles (4 m grid against the road's own) let the grid show through row by
       row. The grid is pushed back in depth by a constant step of the depth scale - nothing near (1-2 mm at 5 m), more with distance, where
       the precision is coarser too */
    sh.uniforms.uRasB = RASB; sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uRasB; varying float vRUp;').replace('#include <project_vertex>', '#include <project_vertex>\nvRUp = normal.y;\n#ifdef USE_COLOR\nif (color.r > .996 && color.g < .004 && color.b > .07) gl_Position.z += uRasB * gl_Position.w;\n#endif');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vRUp; uniform sampler2D uGTex, uGPal; uniform vec4 uGTB; uniform vec2 uGTS; uniform vec3 uRock;\n' + (r.capabilities.isWebGL2 ? '' : '#define GRAS_LA\n') + '#define GSD(t, m) (abs(t.x - (m)) < .002 ? t.y : -t.y)\n#define GPHI(m) (w00 * GSD(t00, m) + w10 * GSD(t10, m) + w01 * GSD(t01, m) + w11 * GSD(t11, m))').replace('#include <color_fragment>', `#include <color_fragment>
    if (vColor.r > .996 && vColor.g < .004 && vColor.b > .07) {
      /* edges from the distance field: each texel knows its colour and its distance to the next edge. For each colour of the four nearest
         texels the distances are interpolated, positive where the texel has that colour, negative where not; the largest sum wins - the
         border lies exactly where it lay in the map, straight and sharp, even with texels of one metre */
      vec2 uv = (vGW.xz - uGTB.xy) / uGTB.zw; if (uv.x < 0. || uv.y < 0. || uv.x > 1. || uv.y > 1.) discard; /* the grid reaches up to 4 m past the tile: the neighbour draws there */
      vec2 ts = uGTS, q = uv * ts - .5, f = fract(q), b0 = (floor(q) + .5) / ts, d = 1.0 / ts;
      vec4 T00 = texture2D(uGTex, b0), T10 = texture2D(uGTex, b0 + vec2(d.x, 0.)), T01 = texture2D(uGTex, b0 + vec2(0., d.y)), T11 = texture2D(uGTex, b0 + d);
#ifdef GRAS_LA
      vec2 t00 = T00.ra, t10 = T10.ra, t01 = T01.ra, t11 = T11.ra;
#else
      vec2 t00 = T00.rg, t10 = T10.rg, t01 = T01.rg, t11 = T11.rg;
#endif
      float w00 = (1. - f.x) * (1. - f.y), w10 = f.x * (1. - f.y), w01 = (1. - f.x) * f.y, w11 = f.x * f.y;
      /* Runde 487 (Nutzer: beim Laufen 'wandern' die Pixelkanten der Straßenränder, es flimmert): the border was decided hard per pixel - a
         slanted border became a staircase that walked along with every sub-pixel move of the camera. Now the second colour is known too and
         the pixel the border crosses gets the mix by how much of it lies on each side (distance in pixels from fwidth) - each pixel still one
         flat colour, the border moves smoothly instead of in steps */
      float ti = t00.x, sm = GPHI(t00.x), t2 = -1., s2 = -1e9; float sq;
#define GTRY(m) sq = GPHI(m); if (abs((m) - ti) > .002) { if (sq > sm) { t2 = ti; s2 = sm; ti = (m); sm = sq; } else if (sq > s2 && abs((m) - t2) > .002) { t2 = (m); s2 = sq; } }
      GTRY(t10.x) GTRY(t01.x) GTRY(t11.x)
      if (ti < .5 / 255.) discard;
      float hs = .7 + (vColor.b * 255.0 - 20.0) / 235.0 * .45;
      vec4 tx = texture2D(uGPal, vec2((ti * 255. + .5) / 256., .5)); vec3 hk = floor(tx.rgb * 255.0 + .5); vec3 gc = (hk.b > 1.5 && hk.b < 4.5) ? tx.rgb : tx.rgb * hs;
      if (t2 > .5 / 255.) { vec2 fw = fwidth(q); float a = clamp(.5 + (sm - s2) / (2.0 * max(fw.x + fw.y, 1e-4)), .5, 1.0);
        if (a < .999) { vec4 tx2 = texture2D(uGPal, vec2((t2 * 255. + .5) / 256., .5)); vec3 hk2 = floor(tx2.rgb * 255.0 + .5);
          /* only between two ordinary surfaces: the codes (fields, river bed, blue 2-4) and markings keep their hard border, the shader reads them by colour */
          if (!(hk.b > 1.5 && hk.b < 4.5) && !(hk2.b > 1.5 && hk2.b < 4.5)) gc = mix(tx2.rgb * hs, gc, a); } }
      /* Runde 656 (Festung Königstein: the cliff under the rampart was a meadow): green ground from 40 degrees on shows rock in patches, from 52 on only rock (an embankment has 34; the Loreley: ribs of rock among bushes) */
      float up = vRUp; if (up < .78 && !(hk.b > 1.5 && hk.b < 4.5) && gc.g > gc.r * 1.03 && gc.g > gc.b * 1.2) { float nz = sin(vGW.x * .21 + vGW.y * .37) * .5 + sin(vGW.z * .27 - vGW.y * .19 + 1.7) * .5 + sin((vGW.x + vGW.z) * .61) * .35, ly = fract(vGW.y / 2.6 + sin(vGW.x * .13 + vGW.z * .17) * .5);
        gc = mix(gc, uRock * hs * (ly < .12 ? .84 : ly < .55 ? 1. : .94), smoothstep(.0, .05, .70 - up + nz * .075)); } /* with the layers of the stone */
      diffuseColor.rgb = gc; }`); };
  mat.customProgramCacheKey = () => (groundMat.customProgramCacheKey ? groundMat.customProgramCacheKey() : '') + 'ras';
  RASM.set(key, mat); return mat; }
/* Runde 604 (Nutzer: "Bodenschatten ... Global-Illumination-maessig, ohne dass die Rechenzeit erhoeht wird"): soft ground shadow at the foot
   of everything that stands - houses, walls, bridges, viaducts, platforms, roofs. The graphics card draws all fixed pieces once from above
   into a height picture (1.5 km round the figure, 2 m a pixel), takes the drawn ground away, and blurs what stands above it into a dark
   halo; the ground shader reads that picture once per pixel. Made again only when tiles come or go (at most every 2 s) or the figure has
   moved 350 m - nothing per frame but one texture read. Strength: a value per mood times the slider "Bodenschatten" */
const AOD = { trees: true, N: 768, px: 2, TN: 192, cx: 1e9, cz: 1e9, base: 0, dirty: true, last: -1e9, rt: null, n: 0, ms: 0 };
const hxAOG = { value: null }, hxAOW = { value: (() => { try { const v = localStorage.getItem('hx.aow'); return v === null ? 1 : Math.max(0, Math.min(2, +v)); } catch (e) { return 1; } })() }, hxAOT = { value: null }, hxAOH = { value: null }, hxAOB = { value: new THREE.Vector4(0, 0, 1, 1) }, hxAOY = { value: 0 }, hxAOS = { value: 0 };
const hxAOU = { v: (() => { try { const v = localStorage.getItem('hx.ao'); return v === null ? 1 : Math.max(0, Math.min(2, +v)); } catch (e) { return 1; } })() };
const AO_GLSL_DEC = 'uniform sampler2D uAOT, uAOH; uniform vec4 uAOB; uniform float uAOY, uAOS;';
const AO_GLSL = `float aSteil = smoothstep(.35, .6, normalize(cross(dFdx(vGW), dFdy(vGW))).y); /* Runde 674: not on undersides (dark patches under a bridge deck) */ /* Runde 614 (cooling towers, chimneys: black stripes): the wall of a tower lies under the tower's own top in the height picture - lying faces only */
    if (uAOS > 0.001) { vec2 auv = vec2((vGW.x - uAOB.x) / uAOB.z, 1.0 - (vGW.z - uAOB.y) / uAOB.z);
      if (auv.x > 0. && auv.y > 0. && auv.x < 1. && auv.y < 1.) { vec4 aq = texture2D(uAOH, auv); float atop = (aq.g * 65280. + aq.b * 255.) / 50. - 200. + uAOY;
        vec4 at = texture2D(uAOT, auv); float ak = aq.a < .5 ? step(vGW.y, atop + 2.0) : vGW.y < atop - 1.5 ? (aq.a < .99 ? 1.0 : at.g) : aq.a < .99 && vGW.y < atop + 1.0 ? min(at.g, 2.6 - 2.5 * aq.a) : 0.0; /* Runde 731 (Bielefeld, slip road of the Ostwestfalendamm: squares of light and shade where the ramp comes down): the top of a low thing, 2-4 m, fades from shaded to clear - the share lies smoothed in g */ diffuseColor.rgb *= mix(1.0, at.r, min(uAOS, 2.0) * aSteil * ak); } } /* Runde 604: not on the top of the thing itself (deck, roof, platform), nor on thin raised pieces the 2 m picture missed (gantries) */`;
function aoSetup() {
  const N = AOD.N, mk = (d, lin) => { const r = new THREE.WebGLRenderTarget(N, N, { minFilter: lin ? THREE.LinearFilter : THREE.NearestFilter, magFilter: lin ? THREE.LinearFilter : THREE.NearestFilter, depthBuffer: d, stencilBuffer: false, generateMipmaps: false }); return r; };
  AOD.rtH = mk(true); AOD.rtA = mk(false); AOD.rtB = mk(false); AOD.rtC = mk(false, true);
  AOD.cam = new THREE.OrthographicCamera(-N * AOD.px / 2, N * AOD.px / 2, N * AOD.px / 2, -N * AOD.px / 2, 1, 4000); AOD.cam.up.set(0, 0, -1); AOD.cam.layers.set(7);
  AOD.hMat = new THREE.ShaderMaterial({ uniforms: { uBase: { value: 0 } }, side: THREE.DoubleSide,
    vertexShader: 'attribute vec3 color; varying float vY, vG; void main() { vG = color.x > .99 && color.y < .004 ? 1. : 0.; /* Runde 667: the ground itself */ vec4 wp = vec4(position, 1.0);\n#ifdef USE_INSTANCING\nwp = instanceMatrix * wp;\n#endif\nwp = modelMatrix * wp; vY = wp.y; gl_Position = projectionMatrix * viewMatrix * wp; }',
    fragmentShader: 'uniform float uBase; varying float vY, vG; void main() { float e = clamp(floor((vY - uBase + 200.) * 50. + .5), 0., 65535.); float hi = floor(e / 256.); gl_FragColor = vec4(hi / 255., (e - hi * 256.) / 255., vG > .5 ? 1. : 0., 1.); }' });
  /* Runde 605 (Nutzer: Bäume auch ins Schattenbild): every tree from the crown-shadow lists (':sprs', iA = x, z, width, height; iB = kind,
     ground*4) is drawn into the height picture as a round disc at crown height - the soft shade then gathers under groups and woods.
     Only trees and bushes (kind < 16); bushes stay under the 2 m step and so cast nothing. No extra work while playing */
  AOD.trMat = new THREE.ShaderMaterial({ uniforms: AOD.hMat.uniforms, side: THREE.DoubleSide,
    vertexShader: 'attribute vec4 iA; attribute vec2 iB; varying float vY; varying vec2 vP; void main() { vP = position.xz * 2.0; float r = iA.z * .4, y = floor(iB.y) * .25 + iA.w * .62;\n' +
      'if (iB.x > 15.5) { gl_Position = vec4(2., 2., 2., 1.); return; } vec4 wp = vec4(iA.x + position.x * 2.0 * r, y, iA.y + position.z * 2.0 * r, 1.0); vY = y; gl_Position = projectionMatrix * viewMatrix * wp; }',
    fragmentShader: 'uniform float uBase; varying float vY; varying vec2 vP; void main() { if (dot(vP, vP) > 1.0) discard; float e = clamp(floor((vY - uBase + 200.) * 50. + .5), 0., 65535.); float hi = floor(e / 256.); gl_FragColor = vec4(hi / 255., (e - hi * 256.) / 255., 0., 1.); }' });
  AOD.tData = new Uint8Array(AOD.TN * AOD.TN * 4); AOD.tTex = new THREE.DataTexture(AOD.tData, AOD.TN, AOD.TN, THREE.RGBAFormat); AOD.tTex.magFilter = AOD.tTex.minFilter = THREE.NearestFilter; AOD.tTex.generateMipmaps = false;
  const quad = (fs, u) => { const m = new THREE.ShaderMaterial({ uniforms: u, depthTest: false, depthWrite: false, vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }', fragmentShader: fs }); const s = new THREE.Scene(); s.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m)); return { m, s }; };
  const DEC = 'float dec(vec4 h) { return (h.r * 65280. + h.g * 255.) / 50. - 200.; }\n';
  /* Runde 667 (Wuppertal, upper street beside the wall of the Bundesallee: the house shade broken off in squares): the ground picture has 8 m a point - beside a wall it lies between the two levels, and the upper street
     counted as something standing. The ground now marks itself in the height picture (b), and what stands less than 2 m over ground within 6 m is no standing thing */
  AOD.occ = quad('uniform sampler2D uH, uT; uniform float uTN; varying vec2 vUv;\n' + DEC + `float stand(vec2 uv, vec4 h) { if (h.b > .5) return 0.; vec2 q = uv * uTN - .5, f = fract(q), b = (floor(q) + .5) / uTN; float d = 1.0 / uTN, y = dec(h);
    float dh = y - mix(mix(dec(texture2D(uT, b)), dec(texture2D(uT, b + vec2(d, 0.))), f.x), mix(dec(texture2D(uT, b + vec2(0., d))), dec(texture2D(uT, b + vec2(d))), f.x), f.y); if (dh <= 2.0) return dh;
    for (int r = 1; r <= 3; r++) for (int k = 0; k < 8; k++) { float w = float(k) * .7853982; vec4 n = texture2D(uH, uv + floor(vec2(cos(w), sin(w)) * 1.42 + .5) * float(r) / ${AOD.N}.); if (n.b > .5 && abs(y - dec(n) - .4) < 1.6) return 0.; } return dh; }
  void main() { vec4 h = texture2D(uH, vUv); if (h.a < .5) { gl_FragColor = vec4(0.); return; }
    float dh = stand(vUv, h); vec4 o = vec4(smoothstep(2.0, 8.0, dh), h.r, h.g, dh > 2.0 ? .6 + .4 * smoothstep(2.0, 4.0, dh) : 0.); float bt = dh > 2.0 ? dec(h) : -1e9;
    /* Runde 604 (Nutzer, Altenbekener Viadukt: Dreiecke an der Kante des Gleisbetts): the top/flag of a 2 m cell on the edge of a deck was
       the ground's - half of the cell is deck, and the deck there got the shadow in steps. A cell with no standing top of its own takes the highest of the 3 x 3 round
       (one with its own keeps it - Wuppertal: a girder 2 m under the next one got shade): the deck keeps no shadow up to its edge, the ground below the edge still gets it (it lies far below that top) */
    if (dh <= 2.0) for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) { vec4 n = texture2D(uH, vUv + vec2(float(i), float(j)) / ${AOD.N}.); if (n.a < .5) continue; float nt = dec(n);
      if (nt > bt) { float ns = stand(vUv + vec2(float(i), float(j)) / ${AOD.N}., n); if (ns > 2.0) { bt = nt; o.g = n.r; o.b = n.g; o.a = .6 + .4 * smoothstep(2.0, 4.0, ns); } } }
    gl_FragColor = o; }`, { uH: { value: null }, uT: { value: AOD.tTex }, uTN: { value: AOD.TN } });
  /* Runde 638 (Berlin Moltkebruecke: the street in front of a bridge lay in the shade of the deck it leads onto, with a hard edge at the deck): the blur also carries the
     mean top of what casts here (g, b of its own pictures were free); ground less than 0.3 m under that top gets no shade, from 2 m on the full one */
  const BL = 'uniform sampler2D uA, uH, uO; uniform vec2 uD; uniform float uK; varying vec2 vUv; float tp(vec4 c) { return c.a > .5 ? (c.g * 65280. + c.b * 255.) : 0.; } void main() { vec4 c = texture2D(uA, vUv); float s = c.r * .2, m = s * tp(c);\n' +
    'for (int i = 1; i <= 4; i++) { float w = i == 1 ? .17 : i == 2 ? .12 : i == 3 ? .07 : .03; vec4 a = texture2D(uA, vUv + uD * float(i)), b = texture2D(uA, vUv - uD * float(i)); s += w * (a.r + b.r); m += w * (a.r * tp(a) + b.r * tp(b)); }\n' +
    'if (s > .001) m /= s; else m = 0.;\n' +
    'if (uK > 0.) { vec4 h = texture2D(uH, vUv); vec4 o = texture2D(uO, vUv); float hy = h.r * 65280. + h.g * 255., k = 1.; if (h.a > .5 && o.a < .99) s *= smoothstep(.3, 2., (m - hy) / 50.);\n' + /* k: 1 - shade falls here, 0 - clear top of something 4 m high; the linear filter carries it over the edge of the cell */
    'if (o.a > .5 && o.a < .99 && abs(tp(o) - hy) < 1.) k = (1. - o.a) * 2.5;\n' +
    'gl_FragColor = vec4(1.0 - uK * s, k, 0., 1.); return; }\n' +
    'float e = floor(m + .5), hi = floor(e / 256.); gl_FragColor = vec4(s, hi / 255., (e - hi * 256.) / 255., m > 0. ? 1. : 0.); }';
      AOD.bh = quad(BL, { uA: { value: null }, uH: { value: null }, uO: { value: null }, uD: { value: new THREE.Vector2(2 / N, 0) }, uK: { value: 0 } });
  AOD.bv = quad(BL, { uA: { value: null }, uH: { value: null }, uO: { value: null }, uD: { value: new THREE.Vector2(0, 2 / N) }, uK: { value: .85 } });
  AOD.qcam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1); AOD.rt = AOD.rtC; }
function aoUpdate(now) {
  if (hxAOS.value <= .001 || !started) return;
  const moved = Math.hypot(P.x - AOD.cx, P.z - AOD.cz) > 350; if (!moved && AOD.tRow === undefined && (!AOD.dirty || now - AOD.last < 2000)) return;
  if (!AOD.rtH) aoSetup(); const N = AOD.N, W = N * AOD.px;
  /* the drawn ground under the window (8 m grid) is read again before each new picture - spread over frames, 16 rows (~1 ms) a frame */
  if (AOD.tRow === undefined) { if (moved) { AOD.ncx = Math.round(P.x / 8) * 8; AOD.ncz = Math.round(P.z / 8) * 8; AOD.nbase = Math.round(terrainH(P.x, P.z)); } else { AOD.ncx = AOD.cx; AOD.ncz = AOD.cz; AOD.nbase = AOD.base; } AOD.tRow = 0; AOD.tms = 0; }
  { const t1 = performance.now(), T = AOD.TN, x0 = AOD.ncx - W / 2, z0 = AOD.ncz - W / 2, je = Math.min(T, AOD.tRow + 16); let j1 = AOD.tRow;
    for (let j = AOD.tRow; j < je && (j < AOD.tRow + 2 || performance.now() - t1 < 2); j++, j1 = j) for (let i = 0; i < T; i++) { /* Runde 668: 2 ms a picture - 16 rows took 15 ms on a phone */ const x = x0 + (i + .5) / T * W, z = z0 + (1 - (j + .5) / T) * W; const e = Math.max(0, Math.min(65535, Math.round((terrainH(x, z) - AOD.nbase + 200) * 50))), o = (j * T + i) * 4; AOD.tData[o] = e >> 8; AOD.tData[o + 1] = e & 255; AOD.tData[o + 3] = 255; }
    AOD.tRow = j1; AOD.tms += performance.now() - t1; if (j1 < T) return; }
  AOD.tRow = undefined; AOD.cx = AOD.ncx; AOD.cz = AOD.ncz; AOD.base = AOD.nbase; AOD.tTex.needsUpdate = true; const t0 = performance.now();
  AOD.dirty = false; AOD.last = now;
  const sv = []; for (const [k, o] of meshes) { if (!o || !(o.isMesh) || !/^(m:\d+\/\d+(#\d+)?|l:\d+(:dach)?(#\d+)?|pd:.*)$/.test(k)) continue; o.layers.enable(7); sv.push([o, o.visible, o.geometry.drawRange.count]); o.visible = true; o.geometry.drawRange.count = Infinity; }
  const r = renderer, oldRT = r.getRenderTarget(), oldBg = scene.background, oldFog = scene.fog, oldCol = r.getClearColor(new THREE.Color()), oldA = r.getClearAlpha();
  scene.background = null; scene.fog = null; scene.overrideMaterial = AOD.hMat; AOD.hMat.uniforms.uBase.value = AOD.base;
  AOD.cam.position.set(AOD.cx, AOD.base + 2000, AOD.cz); AOD.cam.lookAt(AOD.cx, AOD.base, AOD.cz); AOD.cam.updateMatrixWorld();
  r.setClearColor(0x000000, 0); r.setRenderTarget(AOD.rtH); r.clear(); r.render(scene, AOD.cam);
  if (AOD.trees) { const st = []; for (const [k, o] of meshes) { if (!o || !o.isMesh || !/:sprs(#\d+)?$/.test(k) || !o.geometry.attributes.iA) continue; const g = o.geometry; o.layers.enable(6); st.push([o, o.visible, g.instanceCount]); o.visible = true; g.instanceCount = g.attributes.iA.data.count; }
    const ac = r.autoClear; r.autoClear = false; scene.overrideMaterial = AOD.trMat; AOD.cam.layers.set(6); r.render(scene, AOD.cam); AOD.cam.layers.set(7); r.autoClear = ac;
    for (const [o, v, c] of st) { o.visible = v; o.geometry.instanceCount = c; } }
  scene.overrideMaterial = null; scene.background = oldBg; scene.fog = oldFog; for (const [o, v, c] of sv) { o.visible = v; o.geometry.drawRange.count = c; }
  AOD.occ.m.uniforms.uH.value = AOD.rtH.texture; r.setRenderTarget(AOD.rtA); r.render(AOD.occ.s, AOD.qcam);
  AOD.bh.m.uniforms.uA.value = AOD.rtA.texture; r.setRenderTarget(AOD.rtB); r.render(AOD.bh.s, AOD.qcam);
  AOD.bv.m.uniforms.uA.value = AOD.rtB.texture; AOD.bv.m.uniforms.uH.value = AOD.rtH.texture; AOD.bv.m.uniforms.uO.value = AOD.rtA.texture; r.setRenderTarget(AOD.rtC); r.render(AOD.bv.s, AOD.qcam);
  r.setRenderTarget(oldRT); r.setClearColor(oldCol, oldA);
  hxAOT.value = AOD.rtC.texture; hxAOG.value = AOD.tTex; hxAOH.value = AOD.rtA.texture; hxAOB.value.set(AOD.cx - W / 2, AOD.cz - W / 2, W, W); hxAOY.value = AOD.base; AOD.n++; AOD.ms = performance.now() - t0; }
/* Water: one material per map tile with the tile's shore field (distance to the shore, hard or natural shore; 2 m raster).
   Pixel-art water from it: depth bands with dithered edges, waves rolling towards natural banks, foam at the waterline,
   the dark shadow strip of quay walls, short glints on open water, a slow swell. All in this one shader pass. */
const waterTime = { value: 0 }, waterRain = { value: 0 }; // Runde 181: rain rings on the water
const waterIce = { value: new THREE.Vector2() }; // Runde 143: x = frozen (0..1, from the shore outwards), y = snow lying on the ice (wetter.js)
// caustics (video "pixel art water"): a small tiling cell texture instead of a formula - bright lines where two cells meet
const causticTex = (() => { const S = 64, cv = document.createElement('canvas'); cv.width = cv.height = S; const g = cv.getContext('2d'), img = g.createImageData(S, S);
  let sd = 5; const rnd = () => { sd = (sd * 16807) % 2147483647; return (sd - 1) / 2147483646; }; const pts = []; for (let i = 0; i < 11; i++) pts.push([rnd() * S, rnd() * S]);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { let d1 = 1e9, d2 = 1e9;
    for (const [px, py] of pts) for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) { const d = Math.hypot(x - px - u * S, y - py - v * S); if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d; }
    const e = d2 - d1 < 1.6 ? 255 : d2 - d1 < 3 ? 120 : 0, o = (y * S + x) * 4; img.data[o] = img.data[o + 1] = img.data[o + 2] = e; img.data[o + 3] = 255; }
  g.putImageData(img, 0, 0); const t = new THREE.CanvasTexture(cv); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = t.minFilter = THREE.NearestFilter; t.generateMipmaps = false; return t; })();
function waterMat(f) {
  const tex = new THREE.DataTexture(f.data, f.w, f.h, THREE.LuminanceAlphaFormat, THREE.UnsignedByteType);
  tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearFilter; tex.generateMipmaps = false; tex.needsUpdate = true;
  const ftex = new THREE.DataTexture(f.flow || new Uint8Array(f.w * f.h * 2).fill(128), f.w, f.h, THREE.LuminanceAlphaFormat, THREE.UnsignedByteType); // Runde 181: flow direction (x, z)
  ftex.magFilter = ftex.minFilter = THREE.NearestFilter; ftex.generateMipmaps = false; ftex.needsUpdate = true;
  /* Runde 264: bed kind and sight depth per cell - the water is see-through where it is shallow and clear (the bed is real geometry) */
  const clear = !!(f.bed && TERRAIN), btex = new THREE.DataTexture(f.bed || new Uint8Array(f.w * f.h * 2), f.w, f.h, THREE.LuminanceAlphaFormat, THREE.UnsignedByteType);
  btex.magFilter = btex.minFilter = THREE.NearestFilter; btex.generateMipmaps = false; btex.needsUpdate = true;
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, transparent: clear }); mat.uniforms_tex = tex;
  mat.customProgramCacheKey = () => 'hxwater';
  mat.onBeforeCompile = sh => {
    sh.uniforms.uField = { value: tex }; sh.uniforms.uB = { value: new THREE.Vector4(f.x0, f.z0, f.w * f.c, f.h * f.c) }; sh.uniforms.uTime = waterTime; sh.uniforms.uCaus = { value: causticTex }; sh.uniforms.uIce = waterIce; sh.uniforms.uFlow = { value: ftex }; sh.uniforms.uRain = waterRain; sh.uniforms.uBed = { value: btex }; sh.uniforms.uClear = { value: clear ? 1 : 0 };
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vGW;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvGW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vGW; uniform sampler2D uField, uCaus, uFlow, uBed; uniform vec4 uB; uniform float uTime, uRain, uClear; uniform vec2 uIce;' +
      '\nfloat wvn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); float a = fract(sin(dot(i, vec2(12.7, 71.3))) * 4375.5), b = fract(sin(dot(i + vec2(1.0, 0.0), vec2(12.7, 71.3))) * 4375.5),' +
      ' c = fract(sin(dot(i + vec2(0.0, 1.0), vec2(12.7, 71.3))) * 4375.5), e = fract(sin(dot(i + vec2(1.0, 1.0), vec2(12.7, 71.3))) * 4375.5); return mix(mix(a, b, f.x), mix(c, e, f.x), f.y); }' +
      '\nfloat flowCaus(vec2 q, vec2 fv, float t, float sc, float L) { float p1 = fract(t * .08), p2 = fract(t * .08 + .5), w1 = 1.0 - abs(2.0 * p1 - 1.0);' + // flow map: two phases crossfaded, so the drift never tears
      ' return texture2D(uCaus, (q - fv * p1 * L) / sc).r * w1 + texture2D(uCaus, (q - fv * p2 * L + 13.0) / sc).r * (1.0 - w1); }').replace('#include <color_fragment>', `#include <color_fragment>
    { vec2 uv0 = (vGW.xz - uB.xy) / uB.zw;
      // each tile draws its water only inside its own shore field: the strip beyond (map-data buffer) read the clamped edge as 'shore',
      // lay foamy over the neighbour's water at the same height and flickered (phone test, Trave bridge)
      if (uv0.x < 0.0 || uv0.y < 0.0 || uv0.x > 1.0 || uv0.y > 1.0) discard;
      vec2 uv = uv0; vec2 fl = texture2D(uField, uv).ra;
      float d = fl.x * 63.75, hard = fl.y, t = uTime; if (d < .12) d = 3.0; /* Runde 689 (Helgoland, Minden: pale white patches in the water): 0 is land, but also water under a pier or mole - plain water there, the foam runs along its edge */
      vec2 fv = texture2D(uFlow, uv).ra * 2.0 - 1.0; float fln = length(fv); if (fln < .25) { fv = vec2(0.0); fln = 0.0; } // Runde 181: flow of rivers and streams (0 on lakes)
      vec2 px = floor(vGW.xz * 2.0); float n = fract(sin(dot(px, vec2(12.9898, 78.233))) * 43758.5453);
      vec3 b = diffuseColor.rgb;                          // tone of this kind of water (river grey-green, lake blue, harbour dark)
      vec3 deep = b * .66, mid = b * .86, shal = b * 1.1 + vec3(.02, .07, .05), lite = b * 1.28 + vec3(.05, .11, .08), foam = vec3(.90, .96, .95);
      float dd = d + (n - .5) * 1.4 + hard * 7.0;          // dithered band edges; at quay walls the water is deep right away (Landungsbruecken)
      vec3 c = dd < 2.2 ? lite : dd < 6.5 ? shal : dd < 15.0 ? mid : deep;
      // 1 the bottom shows through in the shallows (natural banks): sand and pebbles, tinted by the water, fading with depth;
      //   shifted by a pixel or two with the waves (refraction)
      if (uClear < .5 && hard < .5 && d < 6.5) { /* (only without the real bed of Runde 264) */
        vec2 bp = vGW.xz + vec2(sin(t * 1.6 + vGW.z * 1.7) * .2, cos(t * 1.3 + vGW.x * 1.5) * .12);
        vec2 bc = floor(bp * 3.0); float h1 = fract(sin(dot(bc, vec2(41.3, 289.1))) * 43758.5), h2 = fract(sin(dot(floor(bp * .9), vec2(17.1, 31.7))) * 43758.5);
        vec3 bed = h1 > .8 ? vec3(.30, .29, .26) : h1 > .66 ? vec3(.50, .46, .38) : (h1 > .56 && d > 1.2) ? vec3(.20, .34, .19) : mix(vec3(.76, .70, .52), vec3(.58, .60, .44), h2); // stones, pebbles, seaweed, sand
        bed *= mix(vec3(1.0), b * 1.9, .55);
        float vis = (1.0 - smoothstep(0.0, 6.5, d)) * .75;
        c = mix(c, bed, vis);
      }
      // 2 caustics: a thin, moving net of light on the shallow bottom (20-40 %)
      if (uClear < .5 && d < 8.0) { /* (with the real bed the light net lies on the bottom) */
        vec2 q = floor(vGW.xz * 3.0) / 3.0;                 // on the pixel grid (video: pixelate the distortion)
        float cv = fln > 0.0 ? min(flowCaus(q + vec2(t * .15, t * .09), fv, t, 7.0, 9.0), flowCaus(q - vec2(t * .15, -t * .1), fv, t, 9.0, 12.0)) // drifting downstream
                             : min(texture2D(uCaus, q / 7.0 + vec2(t * .021, t * .013)).r, texture2D(uCaus, q / 9.0 - vec2(t * .017, -t * .011)).r);
        if (cv > .3) c = mix(c, vec3(.88, 1.0, .96), cv * .62 * (1.0 - d / 8.0) * (1.0 - hard * .5));
      }
      // Runde 181: current - short light streaks drifting downstream in lanes (rivers and streams), and on open water a large, slow
      //   third Voronoi layer (soft light cell edges) so wide water is not one flat tone; it drifts with the current too
      float rap = smoothstep(.9, .97, fln); // Runde 457: the worker sets the flow length to 1 where the water falls 4.5 % and more (weir, rapids)
      if (fln > 0.0 && (d > 1.5 || rap > 0.0)) { vec2 fd = fv / fln, pd = vec2(-fd.y, fd.x), pp = floor(vGW.xz * 2.0) / 2.0;
        float s = dot(pp, fd), a = dot(pp, pd), lane = floor(a * (1.2 + rap * 1.3)), hl = fract(sin(lane * 12.9898) * 43758.5);
        float seg = s * (.18 + rap * .3) - t * (.2 + hl * .12 + rap * .5) + hl * 7.0, sid = floor(seg), sh2 = fract(sin((lane * 31.7 + sid) * 3.1) * 4375.5);
        if (sh2 > .62 - rap * .5 && fract(seg) < .22 + rap * .33) c = mix(c, mix(lite * 1.06 + vec3(.04), foam, rap), .32 + rap * .5); }
      float bigNet = 0.0; // Runde 185 (phone test: not visible): two large Voronoi layers drifting against each other - a clear net of light lines; drawn after the sky reflection
      if (d > 5.0) { vec2 qq = floor(vGW.xz * 1.5) / 1.5;
        bigNet = fln > 0.0 ? min(flowCaus(qq + vec2(t * .25, -t * .2), fv, t, 26.0, 14.0), flowCaus(qq - vec2(t * .2, -t * .3), fv, t, 33.0, 18.0))
                           : min(texture2D(uCaus, qq / 26.0 + vec2(t * .009, -t * .006)).r, texture2D(uCaus, qq / 33.0 - vec2(t * .007, t * .008)).r);
        bigNet *= smoothstep(5.0, 9.0, d); }
      // 3 reflection of the bank in broken pixel rows (vegetation at natural banks, the wall at quays)
      { float row = floor(vGW.z * 2.0), sh = sin(row * 1.7 + t * 1.3) * .35;
        if (hard < .5 && d + sh > 1.0 && d + sh < 3.2) c = mix(c, vec3(.17, .27, .16), .42);
        if (hard > .5 && d + sh > 1.3 && d + sh < 3.4) c = mix(c, vec3(.33, .32, .30), .3); }
      if (hard > .5) {
        if (d < 1.3) c = mid * .58;                         // shadow of the quay wall
        else if (d < 1.65 && fract(vGW.x * .7 + vGW.z * .7 + floor(t * 2.0) * .37) < .55) c = mix(c, foam, .55); // broken light line where water meets the wall
        else if (d < 2.0 && fract(t * .6 + n * .3) > .55) c = mix(c, foam, .45); // little slaps against the wall
      } else {
        /* Runde 181: waves run in irregularly (speed, phase and reach vary along the shore), break into foam at the waterline and the
           backwash slides out again; the waterline foam is broken into patches by the Voronoi cells */
        float ns = wvn(vGW.xz * .09), ns2 = wvn(vGW.xz * .21 + 3.7);
        float u = fract(t * (.13 + .05 * ns2) + ns * 2.0), reach = .6 + .9 * ns2;
        float wd = u < .7 ? 6.5 * (1.0 - u / .7) * (1.0 - u / .7) + .4 : .4 + (u - .7) / .3 * 2.2; // running in, slowing down - then the backwash going out
        if (d < 7.0 && abs(d - wd) < (u < .7 ? .35 + .15 * n : .22)) c = mix(c, foam, (u < .7 ? .8 : .4) * (1.0 - d / 7.0));
        float u2 = fract(t * .11 + ns2 * 3.0 + .5), wd2 = 6.5 * (1.0 - u2) * (1.0 - u2) + .4; // a second, weaker set, out of step
        if (d < 7.0 && u2 < .9 && abs(d - wd2) < .25 + .1 * n) c = mix(c, foam, .5 * (1.0 - d / 7.0));
        float br = u > .62 && u < .85 ? 1.0 - abs(u - .72) / .13 : 0.0;   // the moment a wave breaks: the foam reaches up the bank
        float cell = texture2D(uCaus, floor(vGW.xz * 2.0) / 10.0 + vec2(t * .01, 0.0)).r;
        if (d < .7 + reach * max(br, 0.0) * 1.3 + .25 * sin(t * 1.7 + vGW.x * .3 + vGW.z * .2) && (cell < .5 || d < .55)) c = foam; // waterline foam in patches
      }
      // sky in the water at low viewing angles (street view); nearly nothing from the isometric camera above
      { vec3 vv = normalize(cameraPosition - vGW); float fr = isOrthographic ? 0.0 : pow(1.0 - clamp(vv.y, 0.0, 1.0), 6.0);
        vec3 sky = vec3(.74, .85, .93);
        #ifdef USE_FOG
          sky = fogColor;
        #endif
        float dash = fract(sin(floor(vGW.z * 2.0) * 12.9 + floor(vGW.x * .8 + sin(t * .7 + vGW.z) * .6) * 7.7) * 437.5); // broken short dashes, drifting
        c = mix(c, mix(sky, b, .35), fr * (fr > .5 ? .38 : dash < .55 ? .32 : .08)); }
      if (bigNet > .3) c = mix(c, lite * 1.12 + vec3(.05), .28 + .14 * bigNet); // never washes the water out (phone test Jan-Fedder-Promenade) // every other pixel row at medium angles: broken reflection
      vec2 sp = floor(vGW.xz / vec2(1.0, .35));            // glints: rare, short sparkles that come and go (2.4 m bars kept showing up as 'beams' - phone test)
      float ph = floor(t * .9 + fract(sin(dot(sp, vec2(3.7, 9.1))) * 91.0) * 5.0);
      float g = fract(sin(dot(sp, vec2(7.13, 157.1)) + ph * 3.1) * 43758.5);
      if (d > 4.0 && g > .9985) c = mix(c, vec3(.82, .93, .98), .4);
      c *= .965 + .035 * sin(vGW.x * .08 + vGW.z * .05 + t * .6); // slow swell
      if (uRain > .02) { vec2 rq = floor(vGW.xz * 3.0) / 3.0 / 1.1, rid = floor(rq), rf = fract(rq) - .5; // Runde 181: rain rings on the water
        float h = fract(sin(dot(rid, vec2(7.7, 3.1))) * 4375.5), tt = fract(t * (.9 + h * .6) + h), rr = length(rf + (vec2(fract(h * 13.0), fract(h * 29.0)) - .5) * .5);
        if (h < uRain * .8 + .1 && abs(rr - tt * .45) < .05 * (1.0 - tt) + .025) c = mix(c, lite * 1.1 + vec3(.06), .5 * (1.0 - tt)); }
      // Runde 143: black ice - the water freezes from the shore outwards: pale blue ice tinted by the water, a still net of white
      // cracks, darker clear patches further out, rare glints, snow dusting from the weather
      /* Runde 264: see-through by depth - light is swallowed with depth (sight depth per water: pond 0.4 m ... mountain stream 3 m); foam,
         glints and light streaks stay on the surface; more than 16 m from the shore or far below the sight depth the water is opaque */
      float alpha = 1.0;
      if (uClear > .5) { vec2 bi = texture2D(uBed, uv).ra; float ty = floor(bi.x * 255.0 / 32.0 + .5), vis = max(.1, bi.y * 255.0 / 40.0);
        float dep = hard > .5 ? min(4.0, 1.6 + .12 * d) : min(4.0, .12 + .28 * d);
        alpha = ty > 6.5 ? 1.0 : max(.14, 1.0 - exp(-dep / vis));
        alpha = max(alpha, max(smoothstep(6.5, 8.0, d), smoothstep(1.7 * vis, 2.0 * vis, dep)));
        alpha = max(alpha, smoothstep(.7, .9, dot(c, vec3(.33)))); }
      if (uIce.x > 0.0 && uIce.x * 1.25 > n * .2 + .8 * min(d, 16.0) / 16.0) { alpha = 1.0;
        float hn = fract(sin(dot(px, vec2(27.1, 61.7))) * 43758.5), m = fract(sin(dot(floor(vGW.xz * .25), vec2(9.1, 3.7))) * 917.3);
        vec3 ic = mix(vec3(.60, .74, .84), vec3(.78, .87, .93), hn * .4);
        ic = mix(ic, b * 1.2 + vec3(.22, .28, .32), .25);
        if (d > 5.0 && m > .8 && hn > .25) ic *= .88;      // clear, darker ice over deep water (few, ragged patches)
        float ck = texture2D(uCaus, floor(vGW.xz * 3.0) / 33.0).r;
        if (ck > .5) ic = mix(ic, vec3(.93, .97, 1.0), .6); // cracks
        ic = mix(ic, vec3(.92, .94, .97), uIce.y * (.55 + .45 * hn)); // snow on the ice
        if (hn > .992 && fract(t * .4 + hn * 9.0) > .85) ic = vec3(1.0);
        c = ic; }
      diffuseColor.rgb = c; diffuseColor.a = alpha;
      /* Runde 259 (Nutzer: outdoor pool water like a pool - clear, tiled floor visible): basins marked with the outdoor-pool colour show light
         tiles with grout lines through clear water and moving light rings (caustics), no shore foam */
      if (abs(vColor.r - 0.3137) < .006 && abs(vColor.g - 0.7216) < .006) { /* (blue channel: the bank skirt of the water mesh carries a code there - Runde 260: it becomes a tiled wall too) */
        bool wallF = vColor.b < .7; float wa = (vColor.b - .05) / .6 * 3.14159; /* Runde 263 (Nutzer: wall tiles like the floor ones): same 0.5 m squares and colours, along the wall direction */
        vec2 tq = wallF ? vec2(dot(vGW.xz, vec2(cos(wa), sin(wa))) / .5, vGW.y / .5) : vGW.xz / 0.5; float gr = max(step(.9, fract(tq.x)), step(.9, fract(tq.y)));
        vec3 pc = mix(vec3(.47, .80, .90), vec3(.36, .66, .78), gr);
        float ca = texture2D(uCaus, vGW.xz / 3.5 + vec2(t * .03, t * .02)).r * texture2D(uCaus, vGW.xz / 2.7 - vec2(t * .025, -t * .018)).r;
        pc += vec3(.35, .4, .4) * smoothstep(.25, .6, ca);
        if (!wallF && abs(vColor.b - .749) < .02) pc = mix(vec3(.16, .32, .62), pc, .25); /* Runde 263: lane lines on the floor */
        diffuseColor.rgb = pc; diffuseColor.a = 1.0; } } `); // outside the own tile (overlap with the neighbour) the edge value of the field continues (clamped)
  };
  return mat;
}
spriteUniforms.uAtlas.value = makeSpriteAtlas();

/* Runde 263 (Nutzer: pool water see-through, the tiled floor and walls visible below it): the surface of outdoor pools is its own mesh, a light
   turquoise veil with drifting light lines (caustics) - the tiled basin in the water mesh shows through */
const poolWMat = new THREE.MeshBasicMaterial({ color: 0x7fd8ec, transparent: true, opacity: .32, depthWrite: false });
poolWMat.customProgramCacheKey = () => 'hxpoolw';
poolWMat.onBeforeCompile = sh => { sh.uniforms.uCaus = { value: causticTex }; sh.uniforms.uTime = waterTime;
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vGW;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvGW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vGW; uniform sampler2D uCaus; uniform float uTime;').replace('#include <color_fragment>', `#include <color_fragment>
    { float t = uTime; vec2 q = floor(vGW.xz * 3.0) / 3.0;
      float c = min(texture2D(uCaus, q / 4.0 + vec2(t * .03, t * .02)).r, texture2D(uCaus, q / 5.0 - vec2(t * .025, -t * .018)).r);
      float hl = smoothstep(.35, .55, c); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0), hl * .8); diffuseColor.a = mix(diffuseColor.a, .75, hl); } `); };
initCars(scene); // real low-poly cars, one instanced draw per type (cars.js)
/* Runde 555: aviation lights of wind turbines, towers and chimneys - licht.js (shared night rule, UTC clock, blink patterns) */
/* Runde 561 (Nutzer: "das Windrad dreht sich nicht, wenn ich Wind anstelle"): wind turbine rotors - one model (three blades, radius 1, with
   the day marking as parts of the radius: red .7-.8, grey .8-.9, red .9-1 like 6 m bands on a 60 m blade) as an instanced mesh per tile; each
   frame the instances turn about their hub, speed from the wind slider (0 = still; bigger rotors turn slower, like the real ones, 10-15 rpm) */
const ROTS = new Set(), ROTG = [0, 1].map(mk => { const P = [], C = [], col = h => new THREE.Color(h), W = col('#e9ebe9'), RED = col('#c8402e'), GRY = col('#b9bcbb');
  for (let b = 0; b < 3; b++) { const a = b * 2.0944, ca = Math.cos(a), sa = Math.sin(a), wd = r => .035 + (.012 - .035) * (r - .02) / .98, seg = mk ? [[.02, .7, W], [.7, .8, RED], [.8, .9, GRY], [.9, 1, RED]] : [[.02, 1, W]];
    const Q = (r, w) => [ca * r - sa * w, sa * r + ca * w, 0];
    for (const [ra, rb, c] of seg) { const v = [Q(ra, -wd(ra)), Q(rb, -wd(rb)), Q(rb, wd(rb)), Q(ra, wd(ra))]; for (const i of [0, 1, 2, 0, 2, 3]) { P.push(...v[i]); C.push(c.r, c.g, c.b); } } }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3)); g.computeVertexNormals(); return g; }),
  ROTM = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
const ROTK = new Map(); /* own list (not in meshes: that holds ground pieces with a material - v1380 stopped loading there) */
function dropRotors(prefix) { for (const [k, g] of ROTK) if (k.startsWith(prefix)) { scene.remove(g); for (const im of g.children) { ROTS.delete(im); im.dispose(); } ROTK.delete(k); } }
function addRotors(key, r) { const k = key + ':rot'; dropRotors(k); if (!r || !r.length) return;
  const grp = new THREE.Group(); for (const mk of [0, 1]) { const L = []; for (let i = 0; i < r.length; i += 8) if (r[i + 7] === mk) L.push(i); if (!L.length) continue;
    const im = new THREE.InstancedMesh(ROTG[mk], ROTM, L.length); im.frustumCulled = false; im.userData.rot = L.map(i => Array.from(r.slice(i, i + 8))); grp.add(im); ROTS.add(im); }
  scene.add(grp); ROTK.set(k, grp); rotTick(0); }
const _rM = new THREE.Matrix4(), _rB = new THREE.Matrix4(), _rR = new THREE.Matrix4(), _rS = new THREE.Matrix4(); let rotT = 0;
function rotTick(dt) { rotT += dt * Math.max(0, spriteUniforms.uWind.value || 0);
  for (const im of ROTS) { if (!im.parent || !im.parent.parent) { ROTS.delete(im); continue; } const L = im.userData.rot;
    for (let j = 0; j < L.length; j++) { const [x, y, z, fx, fz, R, ph] = L[j];
      _rB.makeBasis(_v3a.set(fz, 0, -fx), _v3b.set(0, 1, 0), _v3c.set(fx, 0, fz)).setPosition(x, y, z); _rR.makeRotationZ(ph + rotT * 1.25 * Math.min(1.6, 45 / Math.max(10, R)) * (.9 + .2 * ((ph * 7.31) % 1))); /* Nutzer: "dass die sich nicht komplett synchron alle drehen" - own start position and own speed (+-10 %) per turbine */ _rS.makeScale(R, R, R);
      im.setMatrixAt(j, _rM.multiplyMatrices(_rB, _rR).multiply(_rS)); }
    im.instanceMatrix.needsUpdate = true; } }
const _v3a = new THREE.Vector3(), _v3b = new THREE.Vector3(), _v3c = new THREE.Vector3();
function addBeacons(key, b) { const k = key + ':bea', old = meshes.get(k); if (old) { scene.remove(old); old.geometry.dispose(); meshes.delete(k); } if (!b || !b.length || !window.HXLICHT) return; const pts = HXLICHT.punkte(b); scene.add(pts); meshes.set(k, pts); }
const lampMat = new THREE.MeshBasicMaterial({ color: '#cfcac0', vertexColors: true }); // street lamp heads and traffic lights: dim by day, glowing at night
/* Runde 621: the heads of lamps and traffic lights standing in the opening of a tunnel go with their poles (ground shader) */
lampMat.onBeforeCompile = sh => { sh.uniforms.uMouA = MOUTH.a; sh.uniforms.uMouB = MOUTH.b; sh.uniforms.uMouN = MOUTH.n; sh.uniforms.uMouT = MOUTH.t;
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vGW;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvGW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vGW; uniform vec4 uMouA[8]; uniform vec4 uMouB[8]; uniform int uMouN; uniform vec3 uMouT[8];').replace('#include <color_fragment>', `#include <color_fragment>
    for (int i = 0; i < 8; i++) { if (i >= uMouN) break; vec2 md = vGW.xz - uMouA[i].xy; float ma = dot(md, uMouA[i].zw); if (ma > 0.0 && ma < uMouB[i].w && abs(dot(md, vec2(-uMouA[i].w, uMouA[i].z))) < uMouB[i].x && vGW.y < uMouT[i].x) discard; }`); };
/* Pixel facade kit: one 128x128 atlas, 16x16 px per module, drawn once at start.
   Channels: R = glass, G = wall shade (128 = unchanged), B = light trim.
   Rows 0-4 = building age (<1919, 1919-48, 1949-78, 1979-2000, 2001+); cols: 0 upper floor, 1 ground floor, 2 shopfront, 3 party wall.
   Row 7 = roofs: 0 tiles, 1 slate, 2 gravel, 3 solar, 4 green roof, 5 metal. */
function makeAtlas() {
  const S = 128, cv = document.createElement('canvas'); cv.width = cv.height = S;
  const g = cv.getContext('2d'), img = g.createImageData(S, S), d = img.data;
  let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const set = (cx, cy, x, y, r, gg, b) => { if (x < 0 || y < 0 || x > 15 || y > 15) return; const o = ((cy * 16 + y) * S + cx * 16 + x) * 4; if (r !== null) d[o] = r; if (gg !== null) d[o + 1] = gg; if (b !== null) d[o + 2] = b; d[o + 3] = 255; };
  const fill = (cx, cy, g0) => { for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) set(cx, cy, x, y, 0, g0, 0); };
  const rect = (cx, cy, x0, y0, x1, y1, r, gg, b) => { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) set(cx, cy, x, y, r, gg, b); };
  const frame = (cx, cy, x0, y0, x1, y1, r, gg, b) => { for (let x = x0; x <= x1; x++) { set(cx, cy, x, y0, r, gg, b); set(cx, cy, x, y1, r, gg, b); } for (let y = y0; y <= y1; y++) { set(cx, cy, x0, y, r, gg, b); set(cx, cy, x1, y, r, gg, b); } };
  const win = (cx, cy, x0, y0, x1, y1) => { rect(cx, cy, x0, y0, x1, y1, 255, 128, 0); if (y1 > y0 + 2) rect(cx, cy, x0, y0, x1, y0, 255, 84, 0); }; /* Runde 694: G also shades the glass - a shadow row under the lintel gives the window depth */
  for (let row = 0; row < 5; row++) for (let col = 0; col < 4; col++) fill(col, row, 128);
  for (let col = 0; col < 8; col++) { fill(col, 5, 128); fill(col, 6, 96); } /* Runde 695: empty cells beside used ones ran into them when made smaller - dark dots along the plinth */
  // 1: Gründerzeit – tall windows, light frames, lintel and cornice
  frame(0, 0, 4, 2, 11, 13, 0, 128, 255); win(0, 0, 5, 3, 10, 12); rect(0, 0, 3, 1, 12, 1, 0, 140, 255); rect(0, 0, 4, 14, 11, 14, 0, 128, 255); rect(0, 0, 0, 15, 15, 15, 0, 112, 0);
  for (let y = 0; y < 16; y += 3) rect(1, 0, 0, y, 15, y, 0, 108, 0); frame(1, 0, 4, 3, 11, 13, 0, 128, 255); win(1, 0, 5, 4, 10, 12);
  // 2: 1919-48 – brick bond, white frames
  // (brick bond is drawn in the shader, only for brick walls)
  for (let c of [0, 1]) { frame(c, 1, 4, 3, 11, 11, 0, 128, 255); win(c, 1, 5, 4, 10, 10); rect(c, 1, 3, 12, 12, 12, 0, 128, 255); }
  // 3: 1949-78 – plain plaster, square windows, sills
  win(0, 2, 4, 5, 11, 11); rect(0, 2, 3, 12, 12, 12, 0, 128, 255); rect(0, 2, 0, 15, 15, 15, 0, 118, 0);
  win(1, 2, 4, 5, 11, 11); rect(1, 2, 3, 12, 12, 12, 0, 128, 255); rect(1, 2, 0, 13, 15, 15, 0, 100, 0);
  // 4: 1979-2000 – wider windows with dark frames
  frame(0, 3, 2, 3, 13, 12, 0, 70, 0); win(0, 3, 3, 4, 12, 11);
  frame(1, 3, 2, 3, 13, 12, 0, 70, 0); win(1, 3, 3, 4, 12, 11); rect(1, 3, 0, 14, 15, 15, 0, 100, 0);
  // 5: 2001+ – large glazing, light floor slabs
  frame(0, 4, 2, 2, 13, 13, 0, 80, 0); win(0, 4, 3, 3, 12, 12); rect(0, 4, 0, 15, 15, 15, 0, 138, 90); /* Runde 695: a little smaller, softer slab line */
  frame(1, 4, 2, 2, 13, 14, 0, 80, 0); win(1, 4, 3, 3, 12, 13);
  // shopfront (all ages): sign band, big shop window
  for (let row = 0; row < 5; row++) { rect(2, row, 0, 1, 15, 3, 0, 80, 0); win(2, row, 1, 5, 14, 14); frame(2, row, 0, 4, 15, 15, 0, 128, 255); }
  // Runde 694: party walls and blank bays plain - the blotches of the old texture stopped around every window
  // variants (col 4 upper floor, col 5 ground floor) and the front door (col 6)
  for (let row = 0; row < 5; row++) for (const col of [4, 5, 6]) {
    fill(col, row, 128);
  }
  // Gründerzeit: paired windows / arched ground floor window
  frame(4, 0, 2, 3, 7, 13, 0, 128, 255); win(4, 0, 3, 4, 6, 12); frame(4, 0, 8, 3, 13, 13, 0, 128, 255); win(4, 0, 9, 4, 12, 12); rect(4, 0, 1, 1, 14, 1, 0, 140, 255); rect(4, 0, 0, 15, 15, 15, 0, 112, 0);
  for (let y = 0; y < 16; y += 3) rect(5, 0, 0, y, 15, y, 0, 108, 0); win(5, 0, 5, 5, 10, 13); rect(5, 0, 6, 4, 9, 4, 255, 60, 0); frame(5, 0, 4, 4, 11, 14, 0, 128, 255); set(5, 0, 4, 4, 0, 128, 0); set(5, 0, 11, 4, 0, 128, 0);
  // 1919-48: window with a white cross
  for (const c of [4, 5]) { frame(c, 1, 4, 3, 11, 11, 0, 128, 255); win(c, 1, 5, 4, 10, 10); rect(c, 1, 5, 7, 10, 7, 0, 128, 255); rect(c, 1, 7, 4, 8, 10, 0, 128, 255); rect(c, 1, 3, 12, 12, 12, 0, 128, 255); }
  // 1949-78: balcony bay of a post-war block (door + window, solid parapet with a shadow below) / ground floor small high windows
  win(4, 2, 2, 3, 6, 12); frame(4, 2, 1, 2, 7, 12, 0, 128, 255); win(4, 2, 9, 4, 13, 9); rect(4, 2, 9, 10, 13, 10, 0, 128, 255);
  rect(4, 2, 0, 10, 15, 10, 0, 100, 0); rect(4, 2, 0, 11, 15, 14, 0, 138, 120); rect(4, 2, 0, 15, 15, 15, 0, 84, 0);
  win(5, 2, 3, 4, 12, 7); rect(5, 2, 3, 8, 12, 8, 0, 128, 255); rect(5, 2, 0, 13, 15, 15, 0, 100, 0);
  // 1979-2000: balcony with railing
  frame(4, 3, 2, 2, 13, 9, 0, 70, 0); win(4, 3, 3, 3, 12, 8); rect(4, 3, 0, 12, 15, 13, 0, 150, 255); for (let x = 0; x < 16; x += 2) set(4, 3, x, 11, 0, 84, 0); rect(4, 3, 0, 10, 15, 10, 0, 84, 0);
  frame(5, 3, 2, 3, 13, 12, 0, 70, 0); win(5, 3, 3, 4, 12, 11); rect(5, 3, 0, 14, 15, 15, 0, 100, 0);
  // 2001+: storey-high glazing with glass balustrade
  win(4, 4, 1, 1, 14, 14); rect(4, 4, 1, 10, 14, 10, 0, 150, 255); rect(4, 4, 0, 15, 15, 15, 0, 150, 255); rect(4, 4, 0, 0, 0, 15, 0, 72, 0); rect(4, 4, 15, 0, 15, 15, 0, 72, 0);
  frame(5, 4, 2, 2, 13, 14, 0, 80, 0); win(5, 4, 3, 3, 12, 13);
  // doors: dark wooden/metal door, light frame, glass transom
  for (let row = 0; row < 5; row++) { const modern = row >= 3;
    frame(6, row, 4, 2, 11, 15, 0, modern ? 72 : 128, modern ? 0 : 255); rect(6, row, 5, 6, 10, 15, 0, modern ? 60 : 70, 0); win(6, row, 5, 3, 10, 4);
    if (!modern) { rect(6, row, 7, 6, 8, 15, 0, 82, 0); set(6, row, 9, 11, 0, 150, 255); } else win(6, row, 6, 7, 9, 13); }
  // Runde 694: sash bars - transom light (before 1919), two unequal casements (after the war)
  rect(0, 0, 5, 6, 10, 6, 0, 128, 255); rect(1, 0, 5, 7, 10, 7, 0, 128, 255); rect(4, 0, 3, 7, 6, 7, 0, 128, 255); rect(4, 0, 9, 7, 12, 7, 0, 128, 255); rect(5, 0, 5, 7, 10, 7, 0, 128, 255);
  for (const cc of [0, 1]) { rect(cc, 2, 8, 6, 8, 11, 150, 128, 110); rect(cc, 3, 8, 5, 8, 11, 120, 90, 0); rect(cc, 4, 6, 4, 6, 12 + cc, 150, 100, 0); }
  rect(5, 3, 8, 5, 8, 11, 120, 90, 0); rect(5, 4, 6, 4, 6, 13, 150, 100, 0);
  // plinth on all ground-floor modules (not the shopfront)
  for (let row = 0; row < 5; row++) for (const c of [1, 5]) rect(c, row, 0, 15, 15, 15, 0, 96, 0);
  // Runde 694: blank bays (col 7 upper floor, row 5 ground floor by age) and the wall beside the door carry the bands of their storey on - they used to stop next to each window
  for (let row = 0; row < 5; row++) for (let y = 0; y < 16; y++) { const at = (cx, x) => { const o = ((row * 16 + y) * S + cx * 16 + x) * 4; return [d[o], d[o + 1], d[o + 2]]; }, up = at(0, 0), gr = at(1, 0);
    if (row === 4) up[0] = gr[0] = 0; rect(7, row, 0, y, 15, y, up[0], up[1], up[2]); rect(row, 5, 0, y, 15, y, gr[0], gr[1], gr[2]);
    rect(6, row, 0, y, 3, y, gr[0], gr[1], gr[2]); rect(6, row, 12, y, 15, y, gr[0], gr[1], gr[2]); if (y < 2) rect(6, row, 4, y, 11, y, gr[0], gr[1], gr[2]); }
  // roofs
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    set(0, 7, x, y, 0, y % 4 === 3 ? 96 : ((x + (y >> 2) % 2 * 4) % 8 === 0 ? 112 : 124 + Math.floor(rnd() * 12)), 0);   // tiles
    set(1, 7, x, y, 0, y % 3 === 2 ? 100 : ((x + y) % 7 === 0 ? 112 : 122 + Math.floor(rnd() * 8)), 0);                   // slate
    set(2, 7, x, y, 0, 122 + Math.floor(rnd() * 14), 0);                                                                  // gravel
    const grid = x % 8 === 0 || y % 5 === 0; set(3, 7, x, y, 0, grid ? 150 : 96, grid ? 255 : 0);                           // solar
    set(4, 7, x, y, 0, 116 + Math.floor(rnd() * 22), 0);                                                                  // green roof
    set(5, 7, x, y, 0, x % 4 === 0 ? 150 : 124, 0);                                                                       // metal
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(cv); t.magFilter = THREE.LinearFilter /* Runde 489: hxAtl holds the coordinate on texel centres, blends only the edge */; t.minFilter = THREE.LinearMipmapLinearFilter /* Runde 489: smaller than a screen pixel the kit pixels are averaged (nearest picked one of them, a different one every frame) */; t.generateMipmaps = true; t.anisotropy = 8; /* Runde 610: walls seen at a slant stay sharp across */ /* Runde 401 (Nutzer: Krisseln/Moiré in der Diorama-Ansicht): mip levels - 16-px cells stay apart down to 1 px per cell; read with textureGrad (hxAtl), so the bay seams pick no wrong level */
  return t;
}
const bldUniforms = { uGlass: { value: new THREE.Color('#46566a') }, uGlow: { value: new THREE.Color(0, 0, 0) }, uAtlas: { value: makeAtlas() },
  uPassA: { value: Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, 0, 0)) }, uPassB: { value: Array.from({ length: 8 }, () => new THREE.Vector2(0, 0)) }, /* Runde 353: gateways */
  uPlayer: { value: new THREE.Vector3() }, uOrg: { value: new THREE.Vector3() }, uOrgCell: { value: new THREE.Vector2() }, uCamRel: { value: new THREE.Vector3() }, uFocusRel: { value: new THREE.Vector3() }, uToCam: { value: new THREE.Vector3(0, 1, 0) }, uCamDist: { value: 1 }, uFocus: { value: new THREE.Vector3() }, uSeeR: { value: 0 }, uSimple: { value: 0 }, uIsoDots: { value: 0 }, uOccFull: { value: 0 },
  uOccA: { value: [0, 1, 2, 3, 4, 5, 6, 7].map(() => new THREE.Vector4(0, 0, 1, 0)) }, uOccB: { value: [0, 1, 2, 3, 4, 5, 6, 7].map(() => new THREE.Vector4(0, 0, 0, 0)) }, uOccG: { value: [0, 1, 2, 3, 4, 5, 6, 7].map(() => new THREE.Vector2(0, 0)) },
  uBurnA: { value: Array.from({ length: 16 }, () => new THREE.Vector4(0, 0, 1, 0)) }, uBurnG: { value: new Array(16).fill(0) }, uBurnB: { value: Array.from({ length: 16 }, () => new THREE.Vector4(0, 0, 0, 0)) }, uBurnC: { value: Array.from({ length: 16 }, () => new THREE.Vector4(0, 0, 0, 0)) }, uBurnD: { value: Array.from({ length: 16 }, () => new THREE.Vector4(1e4, 0, 0, 0)) }, uFireT: { value: 0 } }; /* Runde 399: uBurnD = cut height above ground (1e4 none), drop, tilt of the cut, lean of the fall */ /* Runde 374/376: burning houses (feuer.js) */
/* Cutaway like in The Sims: buildings between camera and player (plus the parts built onto them) are lowered
   to the ground floor; the inside of the walls shows as a dark section, the floor plan becomes visible. */
let TURNF = 0; const SCUT = new Map(); function scutAt(x, z) { for (const it of SCUT.values()) if (x >= it.minx && x <= it.maxx && z >= it.minz && z <= it.maxz && inPoly(x, z, it.p)) return it; return null; } /* Runde 501 */
const OCC = 8, CUT_Y = 2.6, occSlots = [], OCC_HOLD = new Map(), OCC_HOLDH = new Map(), OCC_HOLDG = new Map();
function obb2(p) { // smallest rotated box around a footprint
  let best = null; const n = p.length / 2;
  for (let i = 0; i < n && i < 40; i++) {
    const j = (i + 1) % n, dx = p[j * 2] - p[i * 2], dz = p[j * 2 + 1] - p[i * 2 + 1], L = Math.hypot(dx, dz); if (L < 0.5) continue;
    const c = dx / L, s = dz / L; let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (let k = 0; k < p.length; k += 2) { const u = p[k] * c + p[k + 1] * s, v = -p[k] * s + p[k + 1] * c; if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v; }
    const a = (u1 - u0) * (v1 - v0); if (!best || a < best.a) best = { a, c, s, u0, u1, v0, v1 };
  }
  if (!best) return null;
  const cu = (best.u0 + best.u1) / 2, cv = (best.v0 + best.v1) / 2;
  return { cx: cu * best.c - cv * best.s, cz: cu * best.s + cv * best.c, c: best.c, s: best.s, hu: (best.u1 - best.u0) / 2, hv: (best.v1 - best.v0) / 2 };
}
/* Runde 49: real roof heights of the 3D state data (LoD2) on a 2 m grid - the map footprints often say much lower (phone test Koblenz:
   in the isometric view the line of sight seemed to pass over a six-storey house, only the small hole opened, not the whole house) */
const L2H = new Map(); // LoD2 tile key -> Map(cell -> highest point)
/* Runde 103 (phone test: an invisible wall on a square at night): an OSM footprint inside a shown LoD2 tile whose building LoD2
   does not have (demolished, a low structure under 1.2 m left out) is not drawn - but its outline still blocked. Rule: such a
   footprint blocks only if LoD2 geometry stands on it (a LoD2 vertex cell at a corner or inside, higher than 1.2 m) */
let L2VER = 0; const L2B = new Map();
/* Runde 245: arenas (cx, cz, c, s, half length, half width per entry): LoD2 walls inside give way to the bowl and its entrances */
const ARENA_R = new Map();
/* Runde 570: the station hall over a point as a stand-in footprint (its box hides everything of the hall like a house before the camera) */
const HALLB = new WeakMap();
function hallAt(x, z) { for (const [k, r] of ARENA_R) { if (!k.endsWith(':halle')) continue; for (let i = 0; i < r.length; i += 6) { const u = (x - r[i]) * r[i + 2] + (z - r[i + 1]) * r[i + 3], v = -(x - r[i]) * r[i + 3] + (z - r[i + 1]) * r[i + 2]; if (Math.abs(u) < r[i + 4] && Math.abs(v) < r[i + 5]) {
  let m = HALLB.get(r); if (!m) HALLB.set(r, m = new Map()); let b = m.get(i); if (!b) { const [cx, cz, c, s, hu, hv] = r.slice(i, i + 6), p = []; for (const [a, e] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) p.push(cx + c * hu * a - s * hv * e, cz + s * hu * a + c * hv * e);
    b = { p, h: 1e4, base: -1e4, minx: Math.min(p[0], p[2], p[4], p[6]), maxx: Math.max(p[0], p[2], p[4], p[6]), minz: Math.min(p[1], p[3], p[5], p[7]), maxz: Math.max(p[1], p[3], p[5], p[7]), obb: { cx, cz, c, s, hu: hu - 1.5, hv: hv - 1.5 }, hall: 1 }; m.set(i, b); }
  return b; } } } return null; }
function inArena(x, z) { for (const r of ARENA_R.values()) for (let i = 0; i < r.length; i += 6) { const u = (x - r[i]) * r[i + 2] + (z - r[i + 1]) * r[i + 3], v = -(x - r[i]) * r[i + 3] + (z - r[i + 1]) * r[i + 2]; if (Math.abs(u) < r[i + 4] && Math.abs(v) < r[i + 5]) return true; } return false; }
function itemGhost(it) {
  if ((!it.keep || it.keep === 'teil') && ARENA_R.size && inArena((it.minx + it.maxx) / 2, (it.minz + it.maxz) / 2)) return true; /* Runde 245: also the base-map outline of the whole stadium */
  if (it.keep && !it.l2) return false; /* Runde 501: landmark models */
  if (it.l2) { if (it.keep || !ARENA_R.size) return false; if (it.gv === L2VER) return it.ghost; it.gv = L2VER; return it.ghost = inArena((it.minx + it.maxx) / 2, (it.minz + it.maxz) / 2); } if (it.gv === L2VER) return it.ghost; it.gv = L2VER; it.ghost = false;
  if (it.drawn) return false; /* Runde 479: drawn from the map (no LoD2 house there) */
  const cx = (it.minx + it.maxx) / 2, cz = (it.minz + it.maxz) / 2; let inL2 = false;
  /* Runde 258: a map outline over which a drawn LoD2 house has its own ground plan is no wall any more - the LoD2 plan collides (Nuernberg: the
     outline stood a metre in front of the drawn wall) */
  { const p0 = it.p; let pi = 0, sx = 0, sz = 0; for (let i = 0; i < p0.length; i += 2) { sx += p0[i]; sz += p0[i + 1]; pi++; } const qx = inPoly(cx, cz, p0) ? cx : sx / pi, qz = inPoly(cx, cz, p0) ? cz : sz / pi;
    for (const b of bgrid.get(gk(Math.floor(qx / CELL), Math.floor(qz / CELL))) || []) if (b.l2 && b !== it && qx >= b.minx && qx <= b.maxx && qz >= b.minz && qz <= b.maxz && inPoly(qx, qz, b.p)) return it.ghost = true; }
  for (const b of L2B.values()) if (cx > b[0] && cx < b[1] && cz > b[2] && cz < b[3]) { inL2 = true; break; } if (!inL2) return false;
  /* Runde 479 (Nutzer: "unsichtbare Gebäude"; Köln Heumarkt: an invisible 5 m plate of 114 x 106 m over the square - the station under it in
     the map, not drawn in the LoD2 area): before, one corner touching a LoD2 roof (the houses around the square) kept the whole outline as a
     wall. An outline not drawn from the map is a wall only where LoD2 roofs cover at least half of it - then it is that LoD2 house; else the
     LoD2 houses collide by their own plans and the outline is a ghost */
  const p = it.p; let A2 = 0; for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) A2 += p[j] * p[i + 1] - p[i] * p[j + 1];
  const st = Math.max(1, Math.sqrt(Math.abs(A2) / 2) / 8); let n = 0, cov = 0; /* step by area, not by extent (Dresden: a 2 m wide diagonal outline 50 m long had no sample inside) */
  for (let x = it.minx + st / 2; x <= it.maxx; x += st) for (let z = it.minz + st / 2; z <= it.maxz; z += st) if (inPoly(x, z, p)) { n++; if (lod2Top(x, z) > it.base + 1.2) cov++; }
  if (!n) { n = 1; if (lod2Top(cx, cz) > it.base + 1.2) cov = 1; }
  if (cov >= n * .5) { it.l2cov = cov < n; return false; } /* l2cov: a wall only where a LoD2 roof is drawn (Hamburg Domstrasse: a 5 m outline over a roofless court) */
  return it.ghost = true;
}
/* Runde 479 (Hamburg, Bielefeld: map outlines under big flat LoD2 roofs counted as "not covered", hidden LoD2 houses still counted): the
   2 m height map holds every drawn triangle - the corners as before, and the cells whose centre lies in a roof face at its height there;
   with the shown index only (rebuilt when the block rules hide or show houses) */
const L2SRC = new Map();
function addL2H(key, pos, gid, idx) { const src = { pos, gid }; L2SRC.set(key, src); { let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; for (let i = 0; i < pos.length; i += 3) { if (pos[i] < a) a = pos[i]; if (pos[i] > b) b = pos[i]; if (pos[i + 2] < c) c = pos[i + 2]; if (pos[i + 2] > d) d = pos[i + 2]; } if (pos.length) L2B.set(key, [a + 20, b - 20, c + 20, d - 20]); L2VER++; }
  const m = new Map(), gm = gid ? new Map() : null, put = (k, y, v) => { const o = m.get(k); if (o === undefined || y > o) { m.set(k, y); if (gm) gm.set(k, gid[v]); } };
  if (!idx) for (let i = 0; i < pos.length; i += 3) put(Math.floor(pos[i] / 2) * 100003 + Math.floor(pos[i + 2] / 2), pos[i + 1], i / 3);
  let t = 0; const cut = worldReady && !document.hidden, part = () => { if (L2SRC.get(key) !== src) return; const t0 = performance.now(); /* Runde 668: while playing in steps of 3 ms (75 ms in one piece on a phone); the old map counts until the new one is complete */
  if (idx) for (; t < idx.length; t += 3) { if (cut && !(t % 192) && performance.now() - t0 > 3) { JOBQ[1].push(part); return; } /* behind the ground blocks */ const A = idx[t], B = idx[t + 1], C = idx[t + 2], ax = pos[A * 3], ay = pos[A * 3 + 1], az = pos[A * 3 + 2], bx = pos[B * 3], by = pos[B * 3 + 1], bz = pos[B * 3 + 2], cx = pos[C * 3], cy = pos[C * 3 + 1], cz = pos[C * 3 + 2];
    put(Math.floor(ax / 2) * 100003 + Math.floor(az / 2), ay, A); put(Math.floor(bx / 2) * 100003 + Math.floor(bz / 2), by, B); put(Math.floor(cx / 2) * 100003 + Math.floor(cz / 2), cy, C);
    const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz); if (Math.abs(det) < 1) continue; /* walls and slivers: their corners are enough */
    for (let i = Math.floor(Math.min(ax, bx, cx) / 2), i1 = Math.floor(Math.max(ax, bx, cx) / 2); i <= i1; i++) for (let j = Math.floor(Math.min(az, bz, cz) / 2), j1 = Math.floor(Math.max(az, bz, cz) / 2); j <= j1; j++) {
      const px = i * 2 + 1, pz = j * 2 + 1, u = ((bz - cz) * (px - cx) + (cx - bx) * (pz - cz)) / det, v = ((cz - az) * (px - cx) + (ax - cx) * (pz - cz)) / det, w = 1 - u - v;
      if (u < -.01 || v < -.01 || w < -.01) continue; put(i * 100003 + j, u * ay + v * by + w * cy, A); } }
  { const og = L2G.get(key); if (og) for (const g of new Set(og.values())) L2GC.delete(g); }
  { let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; for (let i = 0; i < pos.length; i += 3) { const x = pos[i], z = pos[i + 2]; if (x < a) a = x; if (x > b) b = x; if (z < c) c = z; if (z > d) d = z; } m.bb = [Math.floor(a / 2), Math.floor(b / 2), Math.floor(c / 2), Math.floor(d / 2)]; }
  if (cut) L2VER++; L2H.set(key, m); if (gm) { L2G.set(key, gm); for (const [k, g] of gm) { let l = L2GC.get(g); if (!l) L2GC.set(g, l = []); l.push(k); } } }; part(); }
const l2in = (m, i, j) => { const b = m.bb; return i >= b[0] && i <= b[1] && j >= b[2] && j <= b[3]; }; /* Runde 668: only the maps the point lies in */
const L2GC = new Map(); // building number -> its 2 m cells
const L2G = new Map(); // 2 m cell -> number of the LoD2 building with the highest point there (Runde 68)
function lod2At(k) { const i = Math.round(k / 100003), j = k - i * 100003; let t = -Infinity, g = 0; for (const [key, m] of L2H) { if (!l2in(m, i, j)) continue; const v = m.get(k); if (v !== undefined && v > t) { t = v; const gm = L2G.get(key); g = gm ? gm.get(k) || 0 : 0; } } return [t, g]; }
const occG = []; let occGKey = '', occGSet = new Set();
function lod2Gid(k) { const i = Math.round(k / 100003), j = k - i * 100003; let t = -Infinity, g = 0; for (const [key, m] of L2H) { if (!l2in(m, i, j)) continue; const v = m.get(k); if (v !== undefined && v > t) { const gm = L2G.get(key); if (gm) { t = v; g = gm.get(k) || 0; } } } return g; }
function lod2Top(x, z) { const i = Math.floor(x / 2), j = Math.floor(z / 2), k = i * 100003 + j; let t = -Infinity; for (const m of L2H.values()) { if (!l2in(m, i, j)) continue; const v = m.get(k); if (v !== undefined && v > t) t = v; } return t; }
let OCC_C = { key: null }; /* Runde 485: the last answer of the rays */
/* Runde 621: upper building parts (they start 1.5 m or more over the ground) hide the figure too, but are no wall - own list, only read by the rays below */
const OBEN = new Map();
function obenSet(key, c) { if (!c || !c.length) { OBEN.delete(key); return; } const G = new Map();
  for (let i = 0; i < c.length;) { const n = c[i], h = c[i + 1], base = c[i + 2], p = Float32Array.from(c.slice(i + 3, i + 3 + n * 2)); i += 3 + n * 2; const it = { p, h, base, minx: Infinity, maxx: -Infinity, minz: Infinity, maxz: -Infinity, tile: key };
    for (let k = 0; k < p.length; k += 2) { it.minx = Math.min(it.minx, p[k]); it.maxx = Math.max(it.maxx, p[k]); it.minz = Math.min(it.minz, p[k + 1]); it.maxz = Math.max(it.maxz, p[k + 1]); }
    for (let a = Math.floor(it.minx / CELL); a <= Math.floor(it.maxx / CELL); a++) for (let b = Math.floor(it.minz / CELL); b <= Math.floor(it.maxz / CELL); b++) { const k = gk(a, b); let l = G.get(k); if (!l) G.set(k, l = []); l.push(it); } }
  OBEN.set(key, G); }
function obenAt(x, z) { let best = null; const k = gk(Math.floor(x / CELL), Math.floor(z / CELL)); for (const G of OBEN.values()) for (const it of G.get(k) || []) if (x >= it.minx && x <= it.maxx && z >= it.minz && z <= it.maxz && (!best || it.h > best.h) && inPoly(x, z, it.p)) best = it; return best; }
function updateOccluders(dt) {
  const found = new Set(), hits = new Set(), foundG = new Set(), cache = new Map();
  /* Runde 485 (phone, diorama zoomed out, standing still: 18 fps, "CPU"): the rays up the line of sight walked up to 220 m in 1.2 m steps with
     three rays each - some 600 house lookups every frame. While the figure, the camera and the loaded data stay the same, so does the answer */
  const tcK = bldUniforms.uToCam.value, okey = PRUEF === null && ISO === null ? [Math.round(P.x * 20), Math.round(P.y * 20), Math.round(P.z * 20), Math.round(tcK.x * 2000), Math.round(tcK.y * 2000), Math.round(tcK.z * 2000), Math.round(bldUniforms.uCamDist.value * 4), DRV.on ? Math.round(P.yaw * 200) : 0, TILEVER, L2VER, bgrid.size, window.HXNOCUT ? 1 : 0].join() : null;
  if (okey && (okey === OCC_C.key || OCC_C.key && DRV.on && frame % 3 && Math.hypot(DV.vx, DV.vz) > 3 /* Runde 668: while driving every third picture; a house found stays see-through 0.6 s anyway */) && COVER === OCC_C.cover && COVERG === OCC_C.coverg) { for (const b of OCC_C.f) found.add(b); for (const b of OCC_C.h) hits.add(b); for (const g of OCC_C.g) foundG.add(g); }
  else if (PRUEF === null && ISO === null) {
    const tc = bldUniforms.uToCam.value, hl = Math.hypot(tc.x, tc.z) || 1e-6, dx = tc.x / hl, dz = tc.z / hl, rise = tc.y / hl;
    // rays from the feet up the line of sight: a house counts as soon as it starts to cut into the figure (roof overhang included)
    // only the figure's own width counts (Handy test: walking along the side of a house must not make it see-through)
    // Runde 67 (phone, delivery van in the diorama: hidden under roofs): the rays start from the whole vehicle - centre, bonnet and tail,
    // across its width - not only from the figure's 1.2 m
    const hl2 = DRV.on && DRV.car ? DRV.car.len / 2 : 0, hx = Math.sin(P.yaw), hz = Math.cos(P.yaw), W = DRV.on ? 1.1 : .6;
    if (COVER && !found.has(COVER)) { found.add(COVER); hits.add(COVER); } if (COVERG) foundG.add(COVERG); /* Runde 371 */
    for (const along of hl2 ? [0, hl2, -hl2] : [0]) { const ox0 = P.x + hx * along, oz0 = P.z + hz * along;
    const sMax = Math.min(220, bldUniforms.uCamDist.value - .4); // only up to the camera: what lies behind it hides nothing (Runde 108, phone test Beckhausstrasse: +2 m reached into the wall the camera leans against - that wall and its whole block, the house in front of the figure included, went see-through)
    for (let s = 0.5; s < sMax && found.size < 3 && !window.HXNOCUT /* Runde 321: test switch for view comparisons - no cutaway */; s += s < 20 ? 0.4 : 1.2) {
      const y = P.y + s * rise;
      if (s < 1.6) continue; // Runde 101 (phone test: standing right at a house front made THAT house see-through - the first ray points lie in its 2 m height cell / its footprint)
      for (const off of [-W, 0, W]) {
        const qx = ox0 + dx * s - dz * off, qz = oz0 + dz * s + dx * off, b1 = OBEN.size ? obenAt(qx, qz) : null, b2 = buildingAt(qx, qz), b0 = b1 && !(b2 && b2.h - b2.base > CUT_Y + .5) ? b1 : b2, b = SCUT.size && !(b0 && b0.h - b0.base > CUT_Y + .5) ? scutAt(qx, qz) || b0 : b0;
        /* Runde 68 ("no hole - whole buildings away"): LoD2 buildings are found by their own number, footprint in OSM or not */
        if (s >= 3 && b) { const ck = Math.floor(qx / 2) * 100003 + Math.floor(qz / 2); /* Runde 256b (phone: looking along a wall made that house see-through - the 2 m cells reach beside the wall): only where the ray point lies inside a real outline */ let r = cache.get(ck); if (!r) cache.set(ck, r = lod2At(ck)); /* Runde 256 (phone, Nuernberg Feuerwache: the house the figure stands beside went see-through - its 2 m cells reach the first metres of the ray): LoD2 houses count from 3 m on */
          if (r[1] && r[0] + 0.6 > y && r[0] > P.y + 1.5) foundG.add(r[1]); }
        if (b && Math.max(b.base + (b.h - b.base) * 1.3, lod2Top(qx, qz)) + 0.6 > y && b.h - b.base > CUT_Y + 0.5 && !found.has(b)) { found.add(b); hits.add(b); } // ×1.3: the footprint height often leaves out the roof
      }
      if (y > P.y + 160 || foundG.size >= 4) break; // above every building (relative to the figure: the terrain may be 100 m above the start)
    } }
    // rows and blocks are several footprints in the data: take the parts built directly onto it as well
    const queue = [...found];
    while (queue.length && found.size < OCC) {
      const b = queue.shift();
      for (let ix = Math.floor((b.minx - 1) / CELL); ix <= Math.floor((b.maxx + 1) / CELL); ix++)
        for (let iz = Math.floor((b.minz - 1) / CELL); iz <= Math.floor((b.maxz + 1) / CELL); iz++)
          for (const it of bgrid.get(gk(ix, iz)) || []) {
            if (found.size >= OCC || found.has(it) || it.h - it.base < CUT_Y + 0.5) continue;
            if (it.maxx < b.minx - .6 || it.minx > b.maxx + .6 || it.maxz < b.minz - .6 || it.minz > b.maxz + .6) continue;
            if (!touches(it.p, b.p)) continue;
            { const tc = bldUniforms.uToCam.value, hl = Math.hypot(tc.x, tc.z) || 1e-6; if ((((it.minx + it.maxx) / 2 - P.x) * tc.x + ((it.minz + it.maxz) / 2 - P.z) * tc.z) / hl < -4) continue; } // Runde 108: an attached house on the far side of the figure (away from the camera) hides nothing
            found.add(it); queue.push(it);
          }
    }
    OCC_C = { key: okey, cover: COVER, coverg: COVERG, f: [...found], h: [...hits], g: [...foundG] };
  }
  /* Runde 117 (phone test: a house wall flickered between solid and dotted): a house at the edge of the line of sight was found
     in one frame and lost in the next, so it kept fading in and out. Hysteresis: a house found once stays hidden for 0.6 s. */
  { const now = performance.now(); for (const b of found) OCC_HOLD.set(b, now); for (const b of hits) OCC_HOLDH.set(b, now); for (const g of foundG) OCC_HOLDG.set(g, now);
    for (const [b, t] of OCC_HOLDH) { if (now - t > 600) OCC_HOLDH.delete(b); else hits.add(b); } /* a house on the line of sight keeps its priority too, else two houses swap one slot every frame */
    for (const [b, t] of OCC_HOLD) { if (now - t > 600) OCC_HOLD.delete(b); else found.add(b); }
    for (const [g, t] of OCC_HOLDG) { if (now - t > 600) OCC_HOLDG.delete(g); else foundG.add(g); } }
  // Handy test (row houses): all slots were taken by houses still fading out, so the house right in front never got one.
  // Houses on the line of sight come first and may take over the slot of a fading or a merely attached house.
  for (const b of found) {
    if (occSlots.some(o => o.b === b)) continue;
    if (!b.obb) b.obb = obb2(b.p); if (!b.obb) continue;
    if (occSlots.length < OCC) { occSlots.push({ b, a: 0 }); continue; }
    let k = occSlots.findIndex(o => !found.has(o.b));
    if (k < 0 && hits.has(b)) k = occSlots.findIndex(o => !hits.has(o.b));
    if (k >= 0) occSlots[k] = { b, a: hits.has(b) ? 0.5 : 0 };
  }
  for (let i = occSlots.length - 1; i >= 0; i--) { // lower / raise smoothly
    const o = occSlots[i]; o.a = Math.max(0, Math.min(1, o.a + (found.has(o.b) ? dt * 5 : -dt * 3))); // fade in / out
    if (!found.has(o.b) && o.a <= 0) occSlots.splice(i, 1);
  }
  // attached LoD2 buildings (annexes, the rest of the row) go with the hit ones: neighbouring 2 m cells with another number
  const gk2 = [...foundG].sort().join(',');
  if (gk2 !== occGKey) { occGKey = gk2; occGSet = new Set(foundG); const queue = [...foundG];
    while (queue.length && occGSet.size < OCC) { const g = queue.shift(), cells = L2GC.get(g); if (!cells) continue;
      for (const k of cells) { const ix = Math.round(k / 100003), iz = k - ix * 100003; // undo ix * 100003 + iz (|iz| < 50000)
        for (const [u, v] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const r = lod2At((ix + u) * 100003 + iz + v), tcv = bldUniforms.uToCam.value; if (((ix + u) * 2 + 1 - P.x) * tcv.x + ((iz + v) * 2 + 1 - P.z) * tcv.z < -4 * (Math.hypot(tcv.x, tcv.z) || 1)) continue; if (r[1] && r[1] !== g && !occGSet.has(r[1]) && r[0] > P.y + CUT_Y && occGSet.size < OCC) { occGSet.add(r[1]); queue.push(r[1]); } } } } }
  for (const g of occGSet) if (!occG.some(o => o.g === g)) { if (occG.length < OCC) occG.push({ g, a: foundG.has(g) ? .5 : 0 }); else { const k = occG.findIndex(o => !occGSet.has(o.g)); if (k >= 0) occG[k] = { g, a: 0 }; } }
  for (let i = occG.length - 1; i >= 0; i--) { const o = occG[i]; o.a = Math.max(0, Math.min(1, o.a + (occGSet.has(o.g) ? dt * 5 : -dt * 3))); if (!occGSet.has(o.g) && o.a <= 0) occG.splice(i, 1); }
  { const U = bldUniforms.uOccG.value; for (let i = 0; i < OCC; i++) { const o = occG[i]; if (o) U[i].set(o.g, o.a); else U[i].set(0, 0); } }
  const A = bldUniforms.uOccA.value, B = bldUniforms.uOccB.value;
  for (let i = 0; i < OCC; i++) {
    const o = occSlots[i];
    if (o) { A[i].set(o.b.obb.cx - P.x, o.b.obb.cz - P.z, o.b.obb.c, o.b.obb.s); B[i].set(o.b.obb.hu + 1.5, o.b.obb.hv + 1.5, o.a, 1); /* 1.5 m around the footprint: LoD2 annexes reaching beyond the map outline go too (Runde 50) */ }
    else B[i].set(0, 0, 0, 0);
  }
}
function touches(p, q) { // does any corner of one footprint lie on or very close to the other one?
  for (let i = 0; i < p.length; i += 2) if (nearPoly(p[i], p[i + 1], q)) return true;
  for (let i = 0; i < q.length; i += 2) if (nearPoly(q[i], q[i + 1], p)) return true;
  return false;
}
function nearPoly(x, z, p) {
  if (inPoly(x, z, p)) return true;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const ax = p[j], az = p[j + 1], bx = p[i], bz = p[i + 1], dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
    if ((ax + dx * t - x) ** 2 + (az + dz * t - z) ** 2 < 0.36) return true;
  }
  return false;
}
const bldMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
bldMat.extensions = { derivatives: true }; // fwidth(): 1-px frames in the facade kit (WebGL 1 needs the extension)
bldMat.onBeforeCompile = sh => {
  Object.assign(sh.uniforms, bldUniforms);
  // position relative to the player is computed in the vertex shader (always full precision); the fragment shader
  // then only works with small numbers, which also stays exact on phone GPUs with reduced precision
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec2 aFac;\nattribute vec3 aWall;\nattribute float aBase;\nvarying float vBase;\nvarying vec2 vFac;\nvarying vec3 vWall;\nvarying vec3 vWNor;\nvarying vec3 vRel;\nvarying float vAlong;\nvarying vec2 vCell29;\nvarying vec2 vRoof;\nuniform vec3 uPlayer;\nuniform vec3 uOrg;\nattribute float aGid;\nuniform vec2 uOccG[8];\nvarying float vGo;\nuniform vec4 uBurnA[16];\nuniform vec4 uBurnB[16];\nuniform vec4 uBurnD[16];\nuniform float uBurnG[16];\nvarying float vDrop;\nvarying float vHxGid;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvDrop=0.0;\nvHxGid=aGid;\n{ vec3 hxW=(modelMatrix*vec4(transformed,1.0)).xyz-uPlayer; for(int i=0;i<16;i++){ if(uBurnD[i].y<=0.0) continue; if(uBurnG[i]>0.5&&abs(aGid-uBurnG[i])>0.5) continue; vec2 bd=hxW.xz-uBurnA[i].xy; vec2 bl=vec2(dot(bd,uBurnA[i].zw),dot(bd,vec2(-uBurnA[i].w,uBurnA[i].z))); if(abs(bl.x)>uBurnB[i].x||abs(bl.y)>uBurnB[i].y) continue; vDrop=max(0.0,uBurnD[i].y+uBurnD[i].w*bl.x); transformed.y-=vDrop; break; } }\nvBase=aBase;\nvFac=aFac;\nvWall=aWall;\nvec3 vWPos=(modelMatrix*vec4(transformed,1.0)).xyz;\nvRel=vWPos-uPlayer;\nvWNor=normalize(mat3(modelMatrix)*objectNormal);\nvec2 hxT=normalize(vec2(-vWNor.z,vWNor.x)+1e-5);\nvAlong=dot(vWPos.xz,hxT)-aWall.x;\nvCell29=(vWPos.xz-uOrg.xz)/29.0;\nvec2 hxS=length(vWNor.xz)>0.05?normalize(vWNor.xz):vec2(0.0,1.0);\nvec3 hxL=vWPos-uOrg;\nvRoof=vec2(dot(hxL.xz,vec2(-hxS.y,hxS.x)),dot(hxL.xz,hxS))/1.6;\nvGo=0.0;\nif(aGid>0.5){for(int i=0;i<8;i++){if(abs(aGid-uOccG[i].x)<0.5)vGo=max(vGo,uOccG[i].y);}}');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform vec4 uBurnA[16];\nuniform vec4 uBurnB[16];\nuniform vec4 uBurnC[16];\nuniform vec4 uBurnD[16];\nuniform float uBurnG[16];\nvarying float vDrop;\nvarying float vHxGid;\nuniform float uFireT;\nfloat hxH3(vec3 p){ p = fract(p * .1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }\nfloat hxVn(vec3 p){ vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(mix(hxH3(i), hxH3(i + vec3(1,0,0)), f.x), mix(hxH3(i + vec3(0,1,0)), hxH3(i + vec3(1,1,0)), f.x), f.y), mix(mix(hxH3(i + vec3(0,0,1)), hxH3(i + vec3(1,0,1)), f.x), mix(hxH3(i + vec3(0,1,1)), hxH3(i + vec3(1,1,1)), f.x), f.y), f.z); }\nuniform vec3 uPlayer;\nvarying float vGo;\nvarying float vAlong;\nvarying vec2 vCell29;\nuniform vec2 uOrgCell;\nvarying vec2 vRoof;\nuniform vec3 uCamRel;\nuniform vec3 uFocusRel;\nvarying float vBase;\nvarying vec2 vFac;\nvarying vec3 vWall;\nvarying vec3 vWNor;\nvarying vec3 vRel;\nuniform vec3 uGlass;\nuniform vec3 uGlow;\nuniform sampler2D uAtlas;\nuniform vec3 uToCam;\nuniform float uCamDist;\nuniform vec3 uFocus;\nuniform float uSeeR;\nuniform float uSimple;\nuniform float uIsoDots;\nuniform float uOccFull;\nuniform vec4 uOccA[8];\nuniform vec4 uOccB[8];\nuniform vec4 uPassA[8];\nuniform vec2 uPassB[8];\nfloat hxB2(vec2 a){a=floor(a);return fract(a.x*0.5+a.y*a.y*0.75);}\nfloat hxBayer(vec2 a){return hxB2(0.5*a)*0.25+hxB2(a);}\nvec4 hxAtl(vec2 c, vec2 q){ vec2 p = (c + fract(q)) / 8.0;\n#if __VERSION__ >= 300\n/* Runde 489 (Nutzer: Flimmern auch an Hausfassaden): close up a kit pixel covers several screen pixels and its edge jumped from one screen pixel to the next while walking - there the edge is blended over one screen pixel (the texture reads linear when magnified, the coordinate is held on the texel centre elsewhere) */\n/* Runde 610 (Nutzer: Fassaden vorne unscharf, hinten Flimmern): each axis on its own - a wall seen at a slant is small along and large across, one small axis made both soft */ vec2 qx = dFdx(q), qy = dFdy(q), t = fract(q) * 16.0, fw = max(sqrt(qx * qx + qy * qy) * 16.0, vec2(1e-4)), fl = floor(t + .5); p = (c * 16.0 + clamp(mix(fl + clamp((t - fl) / fw, -.5, .5), t, step(1.0, fw)), vec2(.5), vec2(15.5))) / 128.0;\n/* Runde 570 (Nutzer: Daecher und Fassaden wurden beim Drehen und von weitem ganz plan - rausnehmen ist die falsche Methode): instead of switching the pattern off while the view turns, it is filtered a step wider wherever a kit pixel is about one screen pixel or smaller (twice the footprint: the texture level above) - what stays is stable under any sub-pixel motion (turning, driving, standing), sharp only where a kit pixel covers several screen pixels */\nfloat gb = 1.0 + .5 * smoothstep(1.0, 1.6, min(fw.x, fw.y)); /* Runde 572 (Nutzer: Fassaden blurry): only when the pattern is small in BOTH directions - a wall seen at a slant is small along and large across, the wider filter blurred its windows */ vec4 r0 = textureGrad(uAtlas, p, dFdx(q) * gb / 8.0, dFdy(q) * gb / 8.0);\n/* Runde 491 (Nutzer: die Struktur auf den Dächern flimmert): roofs are seen at a grazing angle - across the view a tile course is many pixels, along it a fraction of one; the mip level follows the larger step and the pattern crawled along the other. Once a kit pixel is smaller than ~1/2 screen pixel in either direction the module fades to its own mean (level 4: one texel per module) */\nfloat mf = max(fw.x, fw.y); return mf > 1.5 ? mix(r0, textureLod(uAtlas, (c + .5) / 8.0, 4.0), smoothstep(1.5, 4.0, mf)) : r0;\n#else\nreturn texture2D(uAtlas, p, -16.0);\n#endif\n}\n/* Runde 610: share of a pixel (width w round x) covered by the stretch a..b; hxPer: the same for a stretch repeating every 1.0 (exact at any distance) */\nfloat hxBox(float x, float a, float b, float w){ return clamp((min(x + w * .5, b) - max(x - w * .5, a)) / w, 0.0, 1.0); }\nfloat hxPer(float x, float a, float b, float w){ float p = x + w * .5, q = x - w * .5; return clamp(((floor(p) - floor(q)) * (b - a) + clamp(fract(p) - a, 0.0, b - a) - clamp(fract(q) - a, 0.0, b - a)) / w, 0.0, 1.0); }\n/* Runde 694: share of a pixel covered by an arched window of half width r in the middle of every bay (width bw), from y0 to y1 */\nfloat hxArch(float t, float bw, float r, float y0, float y1, float y, vec2 pw){ float a = hxPer(t / bw, .5 - r / bw, .5 + r / bw, pw.x / bw) * hxBox(y, y0, y1, pw.y), yc = y1 - r; if (y > yc) { float ax = abs(fract(t / bw) - .5) * bw; a = min(a, mix(clamp((r - length(vec2(ax, y - yc))) / max(pw.x, pw.y) + .5, 0.0, 1.0), a, smoothstep(.5, .7, pw.x / bw))); } return a; }')
    .replace('#include <color_fragment>', `#include <color_fragment>
      /* Runde 501 (Nutzer: flackernde Flaechen auf Flachdaechern): the underside of an upper building part lies exactly on the roof of the part below
         (OSM building:part, minH = roof height there); drawn double-sided, both fought for the pixel. An underside (normal down) is only drawn
         while the camera is below it - from above one would only see its back. */
      if (vWNor.y < -0.9 && uToCam.y * uCamDist + 1.0 > vRel.y) discard;
      float hxPm = 1.0 / max(max(length(dFdx(vRel)), length(dFdy(vRel))), 1e-4); /* Runde 495 (Nutzer: am Tag keine Fenster sichtbar): pixels per metre along the coarser screen axis - taken here, before the fire loop with its discard/break (derivatives after it were undefined: 0 on the phone and in Chrome, every wall counted as far away) */
      float wy = vRel.y + uPlayer.y - vBase + vDrop; // (Runde 64: no world position varying any more) // height above the house's own ground (terrain)
      /* Runde 353 (Nutzer, Ornbau Oberes Tor: a house across the street): where a street passes through a building the walls open as a gateway -
         a box along the passage (half width x, height y, relative to the player) cuts the building away; passage.js-like lining in passMesh */
      for (int i = 0; i < 8; i++) { if (uPassB[i].y <= 0.0) continue; vec2 a = uPassA[i].xy, e = uPassA[i].zw - a; float l2 = max(dot(e, e), 1e-4), t = dot(vRel.xz - a, e) / l2;
        float ex = .4 / sqrt(l2); if (t < -ex || t > 1.0 + ex) continue; vec2 q = a + e * t - vRel.xz; if (dot(q, q) < uPassB[i].x * uPassB[i].x && wy < uPassB[i].y && wy > -2.0) discard; }
      // buildings hiding the player (rotated box around each footprint, whole connected block)
      float occ = 0.0;
      for (int i = 0; i < 8; i++) {
        vec2 d = vRel.xz - uOccA[i].xy;
        vec2 l = vec2(dot(d, uOccA[i].zw), dot(d, vec2(-uOccA[i].w, uOccA[i].z)));
        if (uOccB[i].w > 0.5 && abs(l.x) < uOccB[i].x && abs(l.y) < uOccB[i].y) occ = max(occ, uOccB[i].z);
      }
      occ = max(occ, vGo); // whole LoD2 building by its number (Runde 68)
      // see-through: the whole block dissolves into a pixel pattern, about 75 % of its pixels are left out
      if (occ > 0.0 && (uOccFull > 0.5 ? occ > 0.3 : hxBayer(gl_FragCoord.xy) < min(occ, 0.72))) discard; // Runde 100 (phone test: houses vanished completely): at most 72 % of the pixels go - the house stays see-through // Runde 68: the whole building goes (dithered only while fading in/out) // Matrix: the house goes completely (the dither pattern lit up as edges)
      bool cutaway = occ > 0.0;
      bool inner = cutaway && dot(normalize(vWNor), normalize(uCamRel - vRel)) < -0.02; // inside of a wall: we look into the house
      // fallback for parts not covered by a footprint: a small dithered hole along the line of sight
      if (uSeeR > 0.0) {
        vec3 rel = vRel - vec3(0.0, 1.0, 0.0);
        float s = dot(rel, uToCam);                       // metres from the player towards the camera
        if (s > 0.3 && s < uCamDist && dot(rel.xz, uToCam.xz) > 0.4) { // only things really in front of the player
          float dl = length(rel - uToCam * s), rad = uSeeR * mix(1.0, 0.3, clamp(s / 40.0, 0.0, 1.0));
          // (smoothstep only with edge0 < edge1: the reversed form is undefined and fails on many phone GPUs)
          if (dl < rad && (uOccFull > 0.5 ? dl < rad * 0.8 : hxBayer(gl_FragCoord.xy) < 0.85 * (1.0 - smoothstep(rad * 0.55, rad, dl)))) discard;
        }
      }
      /* Runde 376 (Nutzer chose "C": burn front with embers, soot plumes over the windows, glowing windows; feuer.js): a box per burning house.
         The front: distance from the ignition point (climbing counts double) against the radius the cell fire has reached, plus soft noise
         in 25 cm pixels - charred behind it, a glowing seam on it while the house burns. Burnt out: no roof. Exploded: walls cut at a noisy
         height 0.8 - 2.7 m with a glowing broken edge. uBurnB.w: 1 charred, 1.3 burning, 2 ruin */
      float hxCh = 0.0, hxRim = 0.0, hxBurning = 0.0; vec4 hxC = vec4(0.0); bool hxIn = false;
      for (int i = 0; i < 16; i++) { if (uBurnB[i].w <= 0.0) continue; if (uBurnG[i] > 0.5 && abs(vHxGid - uBurnG[i]) > 0.5) continue; /* Runde 501: a burning LoD2 building only - not the neighbour its box reaches into */ vec2 bd = vRel.xz - uBurnA[i].xy; vec2 bl = vec2(dot(bd, uBurnA[i].zw), dot(bd, vec2(-uBurnA[i].w, uBurnA[i].z)));
        if (abs(bl.x) > uBurnB[i].x || abs(bl.y) > uBurnB[i].y) continue;
        hxIn = true; hxC = uBurnC[i]; hxBurning = step(1.15, uBurnB[i].w) * step(uBurnB[i].w, 1.5);
        vec3 lp = floor(vec3(bl.x, wy, bl.y) * 4.0) / 4.0;
        float nz = hxVn(lp * .45) * .65 + hxVn(lp * .9 + 7.0) * .35;
        vec3 dd = vec3(vRel.x - hxC.x, vRel.y + uPlayer.y - hxC.y, vRel.z - hxC.z) * vec3(1.0, .55, 1.0);
        float fr = hxC.w - length(dd) + (nz - .5) * 5.0;
        hxCh = smoothstep(0.0, 2.5, fr) * clamp(.45 + uBurnB[i].z, 0.0, 1.0);
        hxRim = hxBurning * (1.0 - smoothstep(0.0, .35, abs(fr - .2))) * (.6 + .4 * hxVn(vec3(lp.xz * 2.0, uFireT * 4.0)));
        vec3 bn = normalize(vWNor);
        if (uBurnD[i].x < 900.0) { float top = uBurnD[i].x + uBurnD[i].z * bl.x + (nz - .5) * 2.4; if (wy > top || wy - vDrop < -0.05) discard; if (uBurnD[i].y > 0.0 || uBurnD[i].x < 6.0) hxCh = max(hxCh, .92); /* a ruin: burnt through, no lit windows */ /* Runde 399: storeys gone / collapsed - cut at a jagged, tilted height, the rest sinks */
          hxCh = max(hxCh, .8 * (1.0 - smoothstep(0.0, 4.0, top - wy))); hxRim = max(hxRim, (1.0 - smoothstep(0.0, .4, top - wy)) * .7); }
        if (uBurnB[i].w > 1.5) { float top = .8 + 1.9 * (hxVn(vec3(lp.xz * .5, 3.0)) * .7 + hxVn(vec3(lp.xz * 1.3, 9.0)) * .3); if (wy > top) discard;
          hxCh = max(hxCh, .92); hxRim = max(hxRim, (1.0 - smoothstep(0.0, .3, top - wy)) * .6); }
        else if (uBurnB[i].z > 0.8 && bn.y > 0.3 && wy > 2.2) discard;
        break; }
      vec3 nn = normalize(vWNor);
      if (abs(nn.y) < 0.3) diffuseColor.rgb *= 1.15; // walls only get side light; lift them so light render reads as light, like on the photos
      float fd = smoothstep(0.3, 0.5, hxPm) * (1.0 - clamp(uSimple - 1.0, 0.0, 1.0)), hxSimp = max(min(uSimple, 1.0), 1.0 - step(2.5, hxPm)), hxKit = uIsoDots > 0.5 ? 1.0 - step(0.5, hxSimp) : (1.0 - min(uSimple, 1.0)) * smoothstep(2.5, 4.5, hxPm); /* Runde 610: street view - plain and detailed kit cross-fade instead of a hard line on the wall */ /* Runde 501: uSimple 1..2 = the view turns - windows fade to the wall's mean */ /* Runde 493 (Nutzer-Bild Unter den Linden, Handy Px 2: helle Flecken auf den Fassaden): at 1-2 render pixels per window the random shutters and lights of each window became blotchy noise - the full window kit only from ~2.5 px per metre, below that the plain kit (one clean window per bay, filtered), below ~1 px per metre the wall's mean */ /* Runde 492 (Nutzer: von Ferne gehen zu viele Details verloren): facade and roof detail by its size on screen instead of a fixed 70-160 m around the focus - drawn while a metre is at least ~1/2 screen pixel; smaller patterns are already filtered to their mean (hxAtl, farW), so nothing crawls */
      vec3 toCam = normalize(uCamRel - vRel);
      float face = abs(dot(toCam, nn));
      if (abs(nn.y) < 0.3 && vFac.x > 0.5) diffuseColor.rgb *= mix(0.92, 1.0, fd * smoothstep(0.03, 0.12, face)); // faded walls keep a hint of windows
      if (abs(nn.y) < 0.3 && vFac.x > 0.5 && vWall.y > 0.05 && mod(floor(vFac.x / 8.0), 2.0) < 0.5) { /* Runde 492 (Nutzer: von weiter weg geht das Leuchten der Fenster verloren): where the window raster is too small to draw a wall glows with its mean - glass share x lit share, the lit share varies per wall like in the detailed raster; one flat value per wall - soft blotches turned into crawling dither dots while the view turned */
        float fw0 = 1.0 - fd * smoothstep(0.03, 0.12, face), lit = 0.3 + 0.5 * fract(sin(floor(vWall.x * 7.0) * 12.9898) * 43758.5);
        float gl = (mod(vFac.x, 8.0) > 5.5 ? 0.12 : 0.35) * lit;
        if (uIsoDots > 0.5 && mod(vFac.x, 8.0) < 5.5) { /* Runde 494 (Nutzer: nur an einem Haus und nur unten Licht): in the isometric view the camera moves in whole render pixels, so even windows of one pixel stay put while walking - far lit windows are drawn as single warm dots on the dark wall (world-anchored cells of 3.2 m x 3 m, about half of them lit) instead of a flat glow */
          vec2 wc = vec2(vAlong / 3.2, (wy - 0.4) / 3.0), wf = fract(wc); float h = fract(sin(dot(floor(wc), vec2(12.9898, 78.233)) + floor(vWall.x * 7.0) * 3.7) * 43758.5453);
          gl = (wf.x > 0.25 && wf.x < 0.75 && wf.y > 0.3 && wf.y < 0.8 && wy > 0.6 && wy < vWall.z - 0.5 && h < lit) ? 0.95 : 0.0; }
        totalEmissiveRadiance += uGlow * gl * fw0 * (1.0 - hxCh); }
      if (fd > 0.0 && abs(nn.y) < 0.3 && vFac.x > 0.5) {
        fd *= smoothstep(0.03, 0.12, face); // only walls seen really edge-on lose the window raster (avoids flicker)
        float era = mod(vFac.x, 8.0);
        float party = mod(floor(vFac.x / 8.0), 2.0);
        float shop = mod(floor(vFac.x / 16.0), 2.0);
        float variant = mod(floor(vFac.x / 32.0), 2.0);
        float gable = mod(floor(vFac.x / 64.0), 2.0);
        float brick = mod(floor(vFac.x / 128.0), 2.0);
        float street = mod(floor(vFac.x / 256.0), 2.0);
        float gabW = step(4095.5, vFac.x), style = floor((vFac.x - gabW * 4096.0) / 512.0); /* Runde 694: 4096 = symmetrical gable */ // 1 church, 2 tower, 3 castle, 4 station/hall, 5 glass, 6 civic
        // window axes as measured on Street View: German residential facades have a window every 2.0-2.6 m
        vec2 bay = era < 1.5 ? vec2(2.2, 3.5) : era < 2.5 ? vec2(2.2, 3.1) : era < 3.5 ? vec2(2.4, 2.85) : era < 4.5 ? vec2(2.6, 2.85) : vec2(3.0, 3.1);
        vec2 tg = normalize(vec2(-nn.z, nn.x) + 1e-5);
        // spread whole window bays over this wall face, and whole storeys up to the eave
        // Runde 137 (40 squares: black triangles on gables): faces without wall data (gable triangles, L = 0) divided by zero -> NaN -> black
        bool noWall = vWall.y < 0.05;
        float L = max(vWall.y, 0.05);
        float nb = max(1.0, floor(L / bay.x + 0.3));
        float u = noWall ? 0.0 : vAlong / (L / nb); // along the wall from its start (Runde 63: precomputed in the vertex shader, small numbers only)
        // storeys: eave minus plinth (raised ground floor/basement) minus knee wall under a pitched roof;
        // the number of storeys comes from OSM building:levels where mapped, otherwise from the height
        float lvOsm = floor(vFac.y / 1000.0), rest = mod(vFac.y, 1000.0);
        float pitchedRoof = step(500.0, rest);
        float eave = max(rest - pitchedRoof * 500.0, 2.5);
        float plinth = min(era < 2.5 ? 0.6 : era < 3.5 ? 0.9 : 0.45, eave * 0.12), knee = pitchedRoof * min(0.9, eave * 0.12); /* Runde 694: low houses have a low plinth, new ones stand nearly level */
        float usable = max(eave - plinth - knee, 2.2);
        float ns = lvOsm > 0.5 ? lvOsm : max(1.0, floor(usable / bay.y + 0.3));
        float sh = usable / ns;
        float v = (wy - plinth) / sh;
        /* Runde 496 (Nutzer: bei manchen Gebäuden fehlen Texturen): round and many-sided buildings are made of faces shorter than a bay - they stayed blank.
           There the bays run on a fixed world grid along the main axis the wall faces, so the windows continue across the facets */
        if (!noWall && L < bay.x * 0.6) { u = (abs(nn.x) > abs(nn.z) ? vRel.z + uPlayer.z : vRel.x + uPlayer.x) / bay.x + 4096.0; nb = 1e5; L = 1e5; }
        vec2 cell = floor(vec2(u, v));
        bool plain = noWall || party > 0.5 || u < 0.0 || u >= nb || v < 0.0, blank = false;
        float hxPeW = fwidth(wy); if (v >= ns) {
          /* Runde 694 (Nutzer, Riester Strasse: windows cut by the roof slope): the knee wall stays plain; inside a symmetrical gable the storeys start again at the eave, a window only where its upper corners keep clear of the slope */
          plain = true;
          if (gabW > 0.5 && style < 0.5 && era < 5.5 && wy > eave) { float gv = (wy - eave) / 2.6, gr = floor(gv), top = max(vWall.z, eave + 0.1);
            v = ns + gv; cell.y = ns + gr; sh = 2.6;
            float off = abs((cell.x + 0.5) * (L / nb) - L * 0.5) + (L / nb) * 0.42, frac = clamp((gr * 2.6 + 2.5) / (top - eave), 0.0, 1.0);
            if (party < 0.5 && wy - eave > 1.5 * hxPeW && u >= 0.0 && u < nb && off <= L * 0.5 * (1.0 - frac)) plain = false; }
        }
        // side and back gables: only every second bay gets a window
        if (gable > 0.5 && street < 0.5 && mod(cell.x, 2.0) < 0.5) blank = true;
        // front door and shops only towards the street; balconies rather on the garden side of newer blocks
        float door = (street > 0.5 && cell.x == floor(nb * 0.5) && nb > 1.5) ? 1.0 : 0.0;
        float alt = era > 2.5 ? (street > 0.5 ? 0.0 : step(0.35, fract(vWall.x * 0.137))) : variant;
        float colI = plain ? 3.0 : blank ? 7.0 : (cell.y < 0.5 ? (shop > 0.5 && street > 0.5 ? 2.0 : (door > 0.5 ? 6.0 : 1.0 + alt * 4.0)) : alt * 4.0);
        vec4 tx; float refl = 0.0, stain = 0.0; vec2 sCell = vec2(-1.0);
        vec2 hxUV = vec2(u, v), hxW = max(sqrt(dFdx(hxUV) * dFdx(hxUV) + dFdy(hxUV) * dFdy(hxUV)), vec2(1e-4));
        if (hxKit < 1.0) {
          // isometric view: a storey is only ~13 screen pixels, the detailed kit would turn into noise.
          // Draw one clean window per bay instead (r = glass, g = shade, b = light trim).
          // pixel-art kit (like the tree sprites): every window gets a 1-px light frame, a reflection pixel top left
          // and a dark shadow pixel row under the lintel; storeys of old houses get a light cornice
          vec2 f = fract(vec2(u, v)), pw = max(fwidth(vec2(u, v)), vec2(1e-4));
          /* Runde 400 (Nutzer: Schimmern/Moiré beim Drehen und Laufen in der Diorama-Ansicht): 1-px frames, reflections, sills and cornices crawl
             once a bay is only a few pixels wide - below ~12 px per bay they are left out, below ~5 px the window becomes its average share of glass */
          float pmx = max(pw.x, pw.y); bool det = pmx < .085; float farW = smoothstep(.5, .7, pmx); /* Runde 495 (Nutzer: am Tag keine Fenster sichtbar): the plain kit now also serves the phone (Px 2) - the iso camera moves in whole render pixels, so a clean window stays put down to ~1.5 px per bay (a dark pixel per window, like classic pixel-art cities); only below that the glass share */
          tx = vec4(0.0, 0.5, 0.0, 1.0);
          if (colI < 0.5 || (colI > 0.5 && colI < 1.5) || (colI > 3.5 && colI < 5.5)) {
            float hw = era < 1.5 ? 0.17 : era < 2.5 ? 0.2 : era < 3.5 ? 0.24 : era < 4.5 ? 0.28 : 0.31;
            float y0 = era > 4.5 ? 0.18 : 0.3, y1 = era < 1.5 ? 0.82 : era > 4.5 ? 0.84 : 0.76;
            float ax = abs(f.x - 0.5);
            if (uIsoDots < 0.5) tx.r = hxPer(u, .5 - hw, .5 + hw, hxW.x) * hxPer(v, y0, y1, hxW.y); /* Runde 610: exact share of glass per pixel - no staircase running along the window edges */
            else if (ax < hw && f.y > y0 && f.y < y1) {
              tx.r = 1.0;
              if (!det) { }
              else if (ax > hw - pw.x * 1.1 || f.y < y0 + pw.y * 1.1) { tx.r = 0.0; tx.b = 0.85; }                 // frame
              else if (f.y > y1 - pw.y * 1.1) { tx.r = 0.0; tx.g = 0.3; }                                       // shadow under the lintel
              else if (f.x - 0.5 + hw < pw.x * 2.2 && y1 - f.y < pw.y * 2.6) refl = 1.0;                       // reflection
            }
            else if (det && ax < hw + pw.x && f.y > y0 - pw.y * 1.2 && f.y <= y0) tx.b = 1.0;                         // sill
            else if (det && ax < hw + pw.x && f.y >= y1 && f.y < y1 + pw.y * 1.2 && era < 2.5) tx.b = 0.7;            // lintel
            /* Runde 497 (Gegenprobe Reichstag: schräg gesehene Wände ganz glatt): each axis on its own - a wall seen at a slant has its storeys still several pixels high
               while the bays shrink below a pixel; there the windows of a storey merge into a calm band instead of the whole wall going flat */
            float farX = smoothstep(.5, .7, pw.x), farY = smoothstep(.5, .7, pw.y);
            if (uIsoDots > 0.5 && farX + farY > 0.0) tx.r = mix(tx.r, mix(step(ax, hw), 2.0 * hw, farX) * mix(step(y0, f.y) * step(f.y, y1), y1 - y0, farY), max(farX, farY));
            if (colI > 3.5 && era > 2.5 && f.y < 0.26) { tx.r = 0.0; tx.b = 0.55; tx.g = 0.55; } // balcony parapet
          } else if (colI > 5.5 && colI < 6.5) {
            if (abs(f.x - 0.5) < 0.17 && f.y < 0.72) tx.g = 0.33; // front door
          } else if (colI > 1.5 && colI < 2.5) {
            if (uIsoDots < 0.5) tx.r = hxPer(u, .06, .94, hxW.x) * hxPer(v, .04, .62, hxW.y); else if (f.x > 0.06 && f.x < 0.94 && f.y > 0.04 && f.y < 0.62) tx.r = 1.0;                  // shop window
          }
          if (cell.y < 0.5 && party < 0.5) tx.g = mix(tx.g, 0.42, clamp((0.07 - f.y) / hxW.y + .5, 0.0, 1.0));                                              // plinth
          if (det && era < 2.5 && cell.y > 0.5 && f.y > 1.0 - pw.y * 1.2) tx = vec4(0.0, 0.5, 0.6, 1.0);   // storey cornice
        }
        if (plain) tx = vec4(0.0, 0.5, 0.0, 1.0); /* Runde 695: a plain wall reads no texture - neighbouring cells showed as dots */ else if (hxKit > 0.0) { vec4 ta = hxAtl(blank && cell.y < 0.5 ? vec2(era - 1.0, 2.0) : vec2(colI, 8.0 - era), vec2(u, v)); tx = hxKit < 1.0 ? mix(tx, ta, hxKit) : ta; }
        /* Runde 694: below the ground floor the plinth goes on down to the ground (a band used to hang 60-90 cm above it, and the door with it); steps lead up to the door */
        if (!noWall && party < 0.5 && v < 0.0 && era < 5.5) { tx = vec4(0.0, 0.376, 0.0, 1.0);
          if (street > 0.5 && nb > 1.5 && shop < 0.5) { float pd = max(fwidth(wy), 1e-3), st = (0.30 + 0.12 * (1.0 - clamp(wy / plinth, 0.0, 1.0))), sc = hxBox(u, floor(nb * 0.5) + 0.5 - st, floor(nb * 0.5) + 0.5 + st, hxW.x) * smoothstep(4.0, 7.0, hxPm); tx = mix(tx, vec4(0.0, 0.5, 1.0 - 0.75 * hxPer(wy / 0.22, 0.0, 0.3, pd / 0.22), 1.0), sc); } }
        // facades by building type (OSM building/amenity/historic): no residential window grid on churches, towers, castles …
        if (style > 0.5 && era < 5.5) {
          /* Runde 694: every edge by its share of the pixel (stone joints, louvres, bars, arches were set per pixel and flickered); whole bays and rows, so no window is cut at the corner or the eave */
          float t0 = vAlong, pwx = max(length(vec2(dFdx(t0), dFdy(t0))), 0.005), pwy = max(length(vec2(dFdx(wy), dFdy(wy))), 0.005), pm = max(pwx, pwy); vec2 pw2 = vec2(pwx, pwy);
          tx = vec4(0.0, 0.5, 0.0, 1.0); colI = 0.0; bool op = party < 0.5 && !noWall;
          if (style < 1.5) { // church: tall arched windows every ~4.5 m, stained glass, light stone surround
            float bw = L / max(1.0, floor(L / 4.5 + 0.3)), y1 = max(4.0, min(eave * 0.78, eave - 1.2));
            if (op && L > 3.0) { float g0 = hxArch(t0, bw, 0.55, 2.2, y1, wy, pw2), g1 = hxArch(t0, bw, 0.78, 1.95, y1 + 0.23, wy, pw2); tx.r = g0; tx.b = max(g1 - g0, 0.0); stain = 1.0; sCell = vec2(floor(t0 / bw), 0.0); }
            tx.g = mix(0.5, 0.42, hxBox(wy, -9.0, 0.7, pwy));
          } else if (style < 2.5) { // tower: narrow slits every ~6 m of height, louvred bell openings below the top
            float ac = t0 - L * 0.5, lw = min(max(0.8, L * 0.2), 1.5), tp = vWall.z;
            if (op) { float sy = hxPer(wy / 6.0, 0.4, 0.66, pwy / 6.0) * step(5.0, wy) * step(wy, tp - 5.5); tx.r = hxBox(ac, -0.3, 0.3, pwx) * sy; tx.b = max(hxBox(ac, -0.5, 0.5, pwx) * sy - tx.r, 0.0);
              float lo = hxBox(ac, -lw, lw, pwx) * hxBox(wy, tp - 3.6, tp - 1.2, pwy); tx.b = max(tx.b, hxBox(ac, -lw - 0.25, lw + 0.25, pwx) * hxBox(wy, tp - 3.85, tp - 0.95, pwy) - lo);
              tx.g = mix(0.5, mix(0.36, 0.26, hxPer(wy / 0.6, 0.0, 0.5, pwy / 0.6)), lo); }
          } else if (style < 3.5) { // castle / palace: dressed stone blocks, small windows with a stone frame
            float by = floor(wy / 0.45), bx2 = (t0 + mod(by, 2.0) * 0.4) / 0.8, bk = 1.0 - smoothstep(0.05, 0.15, pm);
            if (bk > 0.0) tx.g = mix(0.485, mix(0.47 + 0.05 * fract(sin(by * 12.9 + floor(bx2) * 7.3) * 4375.5), 0.42, max(hxPer(wy / 0.45, 0.0, 0.14, pwy / 0.45), hxPer(bx2, 0.0, 0.08, pwx / 0.8))), bk); else tx.g = 0.485;
            float bw = L / max(1.0, floor(L / 3.4 + 0.3)), rh = max(eave - 1.4, 2.2); rh /= max(1.0, floor(rh / 3.6 + 0.3));
            if (op && L > 2.0 && wy > 1.0 && wy < eave - 0.2) { float rv = (wy - 1.0) / rh; sCell = floor(vec2(t0 / bw, rv));
              float g0 = hxPer(t0 / bw, 0.5 - 0.42 / bw, 0.5 + 0.42 / bw, pwx / bw) * hxPer(rv, 0.8 - 1.35 / rh, 0.8, pwy / rh), g1 = hxPer(t0 / bw, 0.5 - 0.62 / bw, 0.5 + 0.62 / bw, pwx / bw) * hxPer(rv, 0.8 - 1.6 / rh, 0.8 + 0.2 / rh, pwy / rh); tx.r = g0; tx.b = max(g1 - g0, 0.0); tx.g = mix(tx.g, 0.5, g1); }
          } else if (style < 4.5) { // station / hall: tall arched glass bays with glazing bars
            float bw = L / max(1.0, floor(L / 6.0 + 0.3)), top = max(min(eave - 1.0, 9.0), 2.4), r = min(min(2.2, bw * 0.38), (top - 0.8) * 0.6);
            if (op && L > 2.5) { float g0 = hxArch(t0, bw, r, 0.8, top, wy, pw2), g1 = hxArch(t0, bw, r + 0.28, 0.55, top + 0.28, wy, pw2), q = (fract(t0 / bw) - 0.5) * bw;
              float bar = max(hxPer(q / 1.1, 0.44, 0.56, pwx / 1.1), hxPer((top - r - wy) / 2.4, 0.0, 0.05, pwy / 2.4)) * 0.8; tx.r = g0 * (1.0 - bar); tx.b = max(g1 - g0, 0.0) + g0 * bar * 0.6; sCell = vec2(floor(t0 / bw), 0.0); }
            tx.g = mix(0.5, 0.42, hxBox(wy, -9.0, 0.5, pwy));
          } else if (style < 5.5) { // glass: storey-high panes between floor slabs, slim posts
            float gx = hxPer(t0 / 1.5, 0.0, 0.07, pwx / 1.5), gy = hxPer(wy / 3.6, 0.0, 0.13, pwy / 3.6);
            stain = 2.0; sCell = floor(vec2(t0 / 3.0, wy / 3.6)); tx.r = (1.0 - gx * 0.75) * (1.0 - gy); tx.g = 0.44; tx.b = gy * 0.35;
          } else { // civic (town hall, museum, theatre): high storeys, tall framed windows with a cross, cornices, a portal to the street
            float bn = max(1.0, floor(L / 3.2 + 0.3)), bw = L / bn, rh = max(eave - 1.5, 2.6), rn = max(1.0, floor(rh / 4.2 + 0.3)); rh /= rn;
            float rv = (wy - 0.9) / rh, wh = min(2.5, rh * 0.68), fv = fract(rv); vec2 cc = floor(vec2(t0 / bw, rv));
            if (op && L > 2.0 && wy < eave - 0.2) { sCell = cc; float mid = floor(bn * 0.5), por = street > 0.5 && bn > 2.5 && cc.x == mid && rv < 1.0 ? 1.0 : 0.0;
              if (por > 0.5) { float q = t0 - (mid + 0.5) * bw, dh = 0.9 + min(rh * 0.72, 3.4), d0 = hxBox(q, -0.85, 0.85, pwx) * hxBox(wy, -9.0, dh, pwy), d1 = hxBox(q, -1.2, 1.2, pwx) * hxBox(wy, -9.0, dh + 0.35, pwy);
                tx.g = mix(0.5, 0.2, d0); tx.b = max(d1 - d0, 0.0); tx.r = d0 * hxBox(wy, dh - 0.75, dh - 0.15, pwy) * 0.9; }
              else if (rv > 0.0) { float g0 = hxPer(t0 / bw, 0.5 - 0.56 / bw, 0.5 + 0.56 / bw, pwx / bw) * hxPer(rv, 0.84 - wh / rh, 0.84, pwy / rh), g1 = hxPer(t0 / bw, 0.5 - 0.78 / bw, 0.5 + 0.78 / bw, pwx / bw) * hxPer(rv, 0.84 - (wh + 0.25) / rh, 0.84 + 0.25 / rh, pwy / rh);
                float bar = max(hxPer(t0 / bw, 0.5 - 0.05 / bw, 0.5 + 0.05 / bw, pwx / bw), hxPer(rv, 0.84 - (wh * 0.32 + 0.05) / rh, 0.84 - (wh * 0.32 - 0.05) / rh, pwy / rh)); tx.r = g0 * (1.0 - bar); tx.b = max(g1 - g0, 0.0) + g0 * bar; } }
            if (op && gabW > 0.5 && wy > eave + 0.4) { float gv = (wy - eave - 0.4) / 3.0, gr = floor(gv), off = abs(cc.x + 0.5 - bn * 0.5) * bw + 0.8; /* big gables: rows as long as the slope leaves room */
              if (off <= L * 0.5 * (1.0 - clamp((gr * 3.0 + 3.0) / max(vWall.z - eave, 0.1), 0.0, 1.0))) { sCell = vec2(cc.x, 40.0 + gr);
                float g0 = hxPer(t0 / bw, 0.5 - 0.5 / bw, 0.5 + 0.5 / bw, pwx / bw) * hxPer(gv, 0.22, 0.78, pwy / 3.0), g1 = hxPer(t0 / bw, 0.5 - 0.7 / bw, 0.5 + 0.7 / bw, pwx / bw) * hxPer(gv, 0.15, 0.85, pwy / 3.0); tx.r = g0; tx.b = max(g1 - g0, 0.0); } }
            if (cc.y > 0.5 && rn > 1.5) tx.b = max(tx.b, 0.7 * hxPer(rv, 0.0, 0.2 / rh, pwy / rh) * step(wy, eave - 0.4));
            tx.g = mix(tx.g, tx.g * 0.8, hxBox(wy, -9.0, 0.9, pwy) * (1.0 - tx.b));
          }
        }
        // pixel-art edges of the whole wall: dark shadow band under the eaves, light parapet edge on flat roofs
        if (era < 5.5 && party < 0.5) {
          float hxWy = max(length(vec2(dFdx(wy), dFdy(wy))), 1e-4);
          if (pitchedRoof > 0.5) tx = mix(tx, vec4(0.0, 0.32, 0.0, 1.0), hxBox(wy, eave - 0.3, eave + 0.05, hxWy));
          if (pitchedRoof < 0.5) tx = mix(tx, vec4(0.0, 0.5, 0.9, 1.0), clamp((wy - vWall.z + 0.35) / hxWy + .5, 0.0, 1.0));
        }
        if (era > 5.5) {
          // hall (industrial/commercial): trapezoidal sheet, a ribbon window above the roller gates towards the street (Runde 694: ribs, gates and posts by their share of the pixel; the gate no longer cuts into the ribbon)
          float t0 = vAlong, hxWh = max(length(vec2(dFdx(wy), dFdy(wy))), 1e-4), hxWt = max(length(vec2(dFdx(t0), dFdy(t0))), 1e-4), rb = clamp(vWall.z - 2.2, 2.6, 4.6);
          tx = vec4(0.0, 0.487 - 0.022 * (hxPer(t0 / 0.9, 0.0, 0.5, hxWt / 0.9) - 0.5), 0.0, 1.0);
          if (L > 8.0 && party < 0.5 && vWall.z > 4.4) { float rib = hxBox(wy, rb, rb + 1.0, hxWh); tx.r = rib * (1.0 - 0.8 * hxPer(t0 / 2.4, 0.0, 0.06, hxWt / 2.4)); }
          sCell = vec2(floor(t0 / 2.4), 0.0);
          if (street > 0.5 && L > 12.0 && party < 0.5) { float gh = min(4.0, rb - 0.3), gn = max(1.0, floor(L / 16.0 + 0.3)), gb2 = L / gn, q = (fract(t0 / gb2) - 0.5) * gb2, g0 = hxBox(q, -2.0, 2.0, hxWt) * hxBox(wy, -9.0, gh, hxWh), g1 = hxBox(q, -2.25, 2.25, hxWt) * hxBox(wy, -9.0, gh + 0.25, hxWh);
            tx.g = mix(tx.g, 0.40, g1); tx.g = mix(tx.g, 0.35 - 0.035 * (hxPer(wy / 0.6, 0.0, 0.3, hxWh / 0.6) - 0.3), g0); }
          tx.g = mix(tx.g, 0.4, hxBox(wy, -9.0, 0.45, hxWh) * (1.0 - step(tx.g, 0.42)));
          tx.g = mix(tx.g, 0.58, hxBox(wy, vWall.z - 0.6, vWall.z + 9.0, hxWh)); tx.r *= step(wy, vWall.z - 0.6);   // light top edge (attic)
        }
        float rnd = fract(sin(dot((sCell.x > -0.5 ? sCell : cell) + mod(floor(vCell29) + uOrgCell, 256.0), vec2(12.9898, 78.233))) * 43758.5453); // Runde 69: rounded per pixel (rounded per corner it smeared across walls: noise in the windows)
        float shade = tx.g * 2.0;
        if (brick > 0.5 && hxKit > 0.0 && tx.r < 0.5 && tx.b < 0.5) { // brick bond: courses and staggered joints in world space
          float bq = mod(floor(vFac.x / 8.0), 2.0) > 0.5 && vWall.y > 25.0 && vWall.z > 12.5 ? 4.0 : 1.0; /* Runde 655: ramparts in big blocks */ float t0 = vAlong, by = floor(wy / (0.26 * bq)), bf = fract(wy / (0.26 * bq));
          float bx = (t0 / bq + mod(by, 2.0) * 0.27) / 0.54;
          float mortar = max(hxPer(wy / (0.26 * bq), 0.0, 0.18, fwidth(wy) / (0.26 * bq)), hxPer(bx, 0.0, 0.09, fwidth(t0) / (0.54 * bq))); /* Runde 694: joints by their share of the pixel */
          float bk = hxKit * (1.0 - smoothstep(0.035, 0.09, max(fwidth(wy), fwidth(t0)) / bq)); /* Runde 489: 26 cm courses below ~4 screen pixels flickered - they fade to their mean */
          shade *= mix(1.03, mix(0.95 + 0.07 * fract(sin(by * 12.9 + floor(bx) * 7.1) * 4375.5), 1.13, mortar), bk);
        }
        vec3 wall = diffuseColor.rgb * shade;
        vec3 trim = mix(mix(diffuseColor.rgb, vec3(0.95, 0.93, 0.88), 0.8), diffuseColor.rgb * vec3(0.74, 0.735, 0.73), smoothstep(0.82, 0.98, min(dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11)), diffuseColor.b * 1.15))); /* Runde 694: on a white wall light frames and sills were invisible - there they are stone grey */ wall = mix(wall, trim, tx.b * smoothstep(3.0, 7.0, hxPm)); /* frames narrower than a pixel fade out - they were the liveliest part of far walls */ // light trim only where a window has room for it (below ~3 px per metre the 1-px frames turned the small windows into pale blocks)
        vec3 glass = uGlass * (0.8 + 0.45 * rnd); if (era > 4.5 && era < 5.5 && style < 0.5) glass = mix(glass, vec3(0.44, 0.55, 0.67), 0.35); /* Runde 695: big new panes mirror the sky - less hard against the white wall */
        glass = mix(glass, vec3(0.82, 0.9, 0.98), refl * 0.65);
        if (stain > 1.5) { vec2 gc = floor(vec2(vAlong / 1.5, wy / 3.6)); float gm = smoothstep(0.25, 0.5, fwidth(vAlong) / 1.5); glass = mix(vec3(0.27, 0.38, 0.50), vec3(0.42, 0.55, 0.67), mix(fract(sin(dot(gc, vec2(3.7, 9.1))) * 437.5), 0.5, gm)) * (0.88 + 0.22 * clamp(wy / max(vWall.z, 3.0), 0.0, 1.0)); } // Runde 694: glass wall in the tone of the sky (was a deep church blue), brighter towards the top, panes to their mean before they get small
        else if (stain > 0.5) { float k = fract(sin(dot(floor(vec2(vAlong, wy) / 0.28), vec2(12.9, 78.2))) * 43758.5);
          glass = k < 0.3 ? vec3(0.2, 0.3, 0.62) : k < 0.55 ? vec3(0.62, 0.18, 0.18) : k < 0.75 ? vec3(0.78, 0.62, 0.22) : vec3(0.25, 0.45, 0.32); glass = mix(mix(glass, vec3(0.40, 0.40, 0.46), smoothstep(0.25, 0.5, max(fwidth(vAlong), fwidth(wy)) / 0.28)), vec3(0.20, 0.26, 0.40), 0.3); glass *= 1.0 - 0.35 * max(hxPer(vAlong / 0.28, 0.0, 0.14, fwidth(vAlong) / 0.28), hxPer(wy / 0.28, 0.0, 0.14, fwidth(wy) / 0.28)); } // stained glass (Runde 694: darker as seen from outside, its mean when small)
        if (stain < 0.5) glass = mix(glass, vec3(0.78, 0.74, 0.66), step(0.86, rnd) * 0.55); // some curtains (Runde 504: not on glass walls and stained glass)
        // roller shutters (very common in Germany): pulled down by a random amount, more often on newer buildings
        float shT = era > 2.5 ? 0.6 : 0.85, closure = max(fract(rnd * 7.31) - shT, 0.0) / (1.0 - shT) * 0.9; /* Runde 694: by day most shutters are up (nearly every window hung half closed, new houses looked grey) */
        float fy = fract(v);
        if ((colI > 1.5 && colI < 2.5) || era > 5.5 || hxKit <= 0.0 || stain > 0.5 || style > 0.5 || colI > 5.5) closure = 0.0; /* Runde 694: nor doors, halls and special buildings */ /* Runde 504 (Nutzer-Bild Center am Potsdamer Platz: graue Stufenbaender auf der Glasfassade): shutters cut per office bay and storey ran across the glass wall - a glass wall and stained glass have none */ // no shutters on shop windows; none in the plain kit either (a closed shutter filled the whole small window light grey: pale blotches at night)
        { float yb = 0.86 - closure * 0.6, sc = clamp((fy - yb) / hxW.y + .5, 0.0, 1.0) * hxKit; // shutter: one flat colour with a dark bottom edge (stripes turned into noise on the phone); Runde 610: its edge blended over one pixel, faded in with the detailed kit
          if (closure > 0.0) glass = mix(glass, vec3(0.80, 0.79, 0.76) * (1.0 - .38 * hxBox(fy, yb, yb + hxW.y * 1.1, hxW.y)), sc); }
        wall = mix(wall, glass * (style > 0.5 || era > 5.5 ? 1.0 : min(tx.g * 2.0, 1.05)), tx.r);
        float signGlow = 0.0;
        if (colI > 1.5 && colI < 2.5) {
          // shops: a colourful sign band and a striped awning; neighbouring bays share one shop
          float shopId = fract(sin(floor(cell.x / 3.0) * 91.7 + floor(vWall.x) * 3.1) * 4375.85);
          vec3 sc = shopId < 0.14 ? vec3(0.85, 0.27, 0.23) : shopId < 0.28 ? vec3(0.91, 0.53, 0.23) : shopId < 0.42 ? vec3(0.95, 0.77, 0.24) : shopId < 0.56 ? vec3(0.25, 0.6, 0.35)
                  : shopId < 0.70 ? vec3(0.18, 0.6, 0.6) : shopId < 0.84 ? vec3(0.23, 0.44, 0.75) : vec3(0.85, 0.35, 0.54);
          /* Runde 610: sign band and awning stripes by their exact share of the pixel (hard edges flickered while walking) */
          float sb = hxBox(fy, 0.8, 0.95, hxW.y), aw = hxBox(fy, 0.62, 0.8, hxW.y); vec3 cream = vec3(0.95, 0.93, 0.88);
          vec3 sg = mix(sc * 0.92, vec3(0.96, 0.94, 0.88), hxPer(u, .22, .78, hxW.x) * hxBox(fy, 0.84, 0.91, hxW.y)), st = mix(cream, sc, hxPer(u * 3.0, .5, 1.0, hxW.x * 3.0)) * (1.0 - .2 * hxBox(fy, 0.62, 0.66, hxW.y));
          wall = wall * (1.0 - min(sb + aw, 1.0)) + sg * sb + st * aw; signGlow = sb;
        }
        if (hxIn && !plain) { /* Runde 376: each window by its own place on the front - burning: glows, burnt out: black hole; soot plume above it */
          float bw2 = L / nb, wcy = plinth + (cell.y + .5) * sh;
          vec2 wc = vRel.xz + tg * ((cell.x + .5 - u) * bw2);
          float cf = hxC.w - length(vec3(wc.x - hxC.x, (vRel.y + uPlayer.y + wcy - wy - hxC.y) * .55, wc.y - hxC.z)) + (hxH3(vec3(cell, 5.0)) - .5) * 3.0;
          if (tx.r > .5 && cf > 0.0) { if (hxBurning > .5 && cf < 6.0) { float fl = .65 + .35 * hxVn(vec3(cell * 3.0, uFireT * 6.0)); wall = vec3(1.0, .55, .18) * fl; totalEmissiveRadiance += vec3(.9, .35, .08) * fl; } else wall = vec3(.06, .05, .05); }
          float ab = fy > .78 ? (fy - .78) * sh : (fy + .22) * sh; vec2 pc = fy > .78 ? cell : cell - vec2(0.0, 1.0);
          float pf = hxC.w - length(vec3(wc.x - hxC.x, (vRel.y + uPlayer.y + plinth + (pc.y + .5) * sh - wy - hxC.y) * .55, wc.y - hxC.z)) + (hxH3(vec3(pc, 5.0)) - .5) * 3.0;
          if (pc.y >= 0.0 && pf > 0.0 && tx.r < .5 && abs(fract(u) - .5) < .17 + ab * .09) wall = mix(wall, vec3(.07, .06, .055), (1.0 - smoothstep(.0, 2.7, ab)) * smoothstep(0.0, 2.0, pf) * .95); }
        diffuseColor.rgb = mix(diffuseColor.rgb, wall, fd);
        totalEmissiveRadiance += (tx.r * step(0.45, rnd) + signGlow * 0.6) * uGlow * fd * (stain > 0.5 && stain < 1.5 ? min(glass * 2.6, vec3(1.0)) : vec3(1.0)); /* Runde 694: stained glass glows in its own colours */
      } else if (fd > 0.0 && nn.y >= 0.3) {
        vec2 sd = length(nn.xz) > 0.05 ? normalize(nn.xz) : vec2(0.0, 1.0);
        vec2 uv = vRoof;
        float rT = vFac.y < 7.5 ? vFac.y : 2.0; /* Runde 247 (Berlin Ostkreuz: the hall roof comes as wall faces and carries the wall code 2003 - the atlas was read far outside and the roof turned black): flat faces with a wall code get the flat-roof tile */
        vec4 tx = uSimple > 2.5 ? vec4(0.0, (rT < 0.5 || rT > 4.5) ? mix(mod(floor(uv.y * 3.0), 2.0) > 0.5 ? 0.5 : 0.46, 0.48, smoothstep(.3, .55, fwidth(uv.y * 3.0))) : 0.5, 0.0, 1.0) // calm tile rows (Runde 400: blend to their mean once a row is under ~2 px - they made moiré)
                                : hxAtl(vec2(rT, 0.0), uv);
        vec3 rc = diffuseColor.rgb * (tx.g * 2.0);
        if (nn.y > 0.985 && rT < 2.5 && uSimple < 2.5 && vFac.x < 7.5) { /* Runde 690: not on a terrace (code 8) */ /* Runde 582 (Nutzer: Flachdaecher sind nur eine graue Flaeche; Google Earth Alexanderplatz: Kies, Bitumen,
             Aufbauten): gravel mottling in 3 m cells and roof units (vents, stair heads) in 10 m cells - anchored in the world and faded to their mean once
             a cell is under ~3 px (fwidth), so nothing swims or flickers; no geometry. The tone per building comes from the worker */
          vec2 wp = vRel.xz + uPlayer.xz; float fw = max(fwidth(wp.x), fwidth(wp.y));
          float mo = fract(sin(dot(floor(wp / 3.0), vec2(12.9898, 78.233))) * 43758.5); rc *= 1.0 + (mo - 0.5) * 0.09 * (1.0 - smoothstep(0.7, 1.2, fw));
          vec2 c7 = floor(wp / 10.0), q = wp - c7 * 10.0; float h7 = fract(sin(dot(c7, vec2(27.1, 61.7))) * 43758.5);
          if (h7 < 0.3) { vec2 sz = vec2(2.0 + 2.0 * fract(h7 * 7.0), 1.4 + 1.4 * fract(h7 * 13.0)); q -= vec2(1.0 + (7.0 - sz.x) * fract(h7 * 17.0), 1.0 + (7.0 - sz.y) * fract(h7 * 31.0));
            float kb = 1.0 - smoothstep(0.6, 1.0, fw);
            if (q.x > 0.0 && q.x < sz.x && q.y > 0.0 && q.y < sz.y) rc = mix(rc, (q.x > sz.x - 0.4 || q.y < 0.4) ? rc * 0.62 : min(rc * 1.22, vec3(0.9)), kb); } }
        rc = mix(rc, mix(diffuseColor.rgb, vec3(0.85), 0.5), tx.b);
        diffuseColor.rgb = mix(diffuseColor.rgb, rc, fd);
      }
      if (hxIn) { /* Runde 376: soot behind the front, the glowing seam on it; inside faces of an open house charred */
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.08, .07, .065), hxCh * .9);
        if (hxCh > .5 && dot(normalize(vWNor), normalize(uCamRel - vRel)) < -0.02) diffuseColor.rgb = vec3(.1, .08, .07);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0, .45, .1), hxRim * .9); totalEmissiveRadiance += vec3(1.0, .4, .08) * hxRim; }
      if (cutaway) {
        if (inner) diffuseColor.rgb = vec3(0.34, 0.29, 0.25);                     // inside of the walls: section colour
        totalEmissiveRadiance *= 0.3;
      }`);
};
/* Runde 606 (Nutzer: der Schatten soll leicht an den Häusern hochgehen): the ground shade carries on up the wall - each wall pixel takes the
   shade of the ground 1.5 m in front of it (x 1.8, the corner is darker than the open ground; at most 60 %) and fades it out over the lowest 2.5 m. One lookup in the existing shade picture, no extra pass */
{ const bOBC = bldMat.onBeforeCompile; bldMat.onBeforeCompile = sh => { bOBC(sh);
  /* Runde 607 (Nutzer: Bleistift - Überstand nur an Gebäuden): buildings mark themselves in the alpha of the picture (0.875; flat ground 0.5, all else 1) */
  sh.fragmentShader = sh.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>\ngl_FragColor.a = .875;');
  sh.uniforms.uAOT = hxAOT; sh.uniforms.uAOB = hxAOB; sh.uniforms.uAOS = hxAOS; sh.uniforms.uAOW = hxAOW; sh.uniforms.uAOG = hxAOG; sh.uniforms.uAOY = hxAOY;
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D uAOT, uAOG; uniform vec4 uAOB; uniform float uAOS, uAOW, uAOY;\nfloat hxAODec(vec2 p) { vec4 h = texture2D(uAOG, p); return (h.r * 65280. + h.g * 255.) / 50. - 200. + uAOY; }').replace('#include <emissivemap_fragment>', `if (uAOS * uAOW > 0.001 && abs(vWNor.y) < 0.5) { float hy = vRel.y + uPlayer.y - vBase + vDrop;
      if (hy < 40.0) { vec2 wxz = vRel.xz + uPlayer.xz + normalize(vWNor.xz + 1e-5) * 1.5, auv = vec2((wxz.x - uAOB.x) / uAOB.z, 1.0 - (wxz.y - uAOB.y) / uAOB.z);
        /* on a slope the house's own ground (its lowest point) is metres below the ground in front of an uphill wall: the height counts from
           the drawn ground in front of the wall (8 m grid of the shade picture, read bilinear) */
        vec2 tq = auv * 192. - .5, tf = fract(tq), tb = (floor(tq) + .5) / 192.; float td = 1.0 / 192.;
        hy = vRel.y + uPlayer.y + vDrop - mix(mix(hxAODec(tb), hxAODec(tb + vec2(td, 0.)), tf.x), mix(hxAODec(tb + vec2(0., td)), hxAODec(tb + vec2(td)), tf.x), tf.y);
        if (hy < 3.0 && auv.x > 0. && auv.y > 0. && auv.x < 1. && auv.y < 1.) diffuseColor.rgb *= 1.0 - min(.6, (1.0 - texture2D(uAOT, auv).r) * 1.8 * min(uAOS * uAOW, 2.0)) * (1.0 - smoothstep(0.0, 2.5, max(hy, 0.0))); } }
    #include <emissivemap_fragment>`); }; }
const ground = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), new THREE.MeshLambertMaterial({ color: '#8fa067' }));
ground.rotation.x = -Math.PI / 2; ground.position.y = -0.06; scene.add(ground); if (TERRAIN) ground.visible = false;

// stars, sun/moon disc
const starGeo = new THREE.BufferGeometry(), sp = [];
for (let i = 0; i < 500; i++) { const u = Math.random() * Math.PI * 2, v = .08 + Math.random() * .9; sp.push(Math.cos(u) * Math.cos(v) * 600, Math.sin(v) * 600, Math.sin(u) * Math.cos(v) * 600); }
starGeo.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
const starMat = new THREE.PointsMaterial({ color: 0xfff6d8, size: 1, sizeAttenuation: false, fog: false, transparent: true, opacity: 0 });
const stars = new THREE.Points(starGeo, starMat); scene.add(stars);
const discMat = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false });
const disc = new THREE.Mesh(new THREE.CircleGeometry(26, 10), discMat); scene.add(disc);

/* player */
const BOX = new THREE.BoxGeometry(1, 1, 1);
function person(coat, hatCol) {
  const g = new THREE.Group(), L = c => new THREE.MeshLambertMaterial({ color: c }), add = (m, sx, sy, sz, x, y, z, p) => { const o = new THREE.Mesh(BOX, m); o.scale.set(sx, sy, sz); o.position.set(x, y, z); (p || g).add(o); return o; };
  const legs = [], arms = [];
  for (const s of [-1, 1]) { const piv = new THREE.Group(); piv.position.set(s * .2, .95, 0); g.add(piv); add(L('#33291f'), .3, .95, .32, 0, -.47, 0, piv); legs.push(piv); }
  const torso = add(L(coat), .85, 1.05, .5, 0, 1.45, 0);
  for (const s of [-1, 1]) { const piv = new THREE.Group(); piv.position.set(s * .55, 1.9, 0); g.add(piv); add(L(coat), .25, .9, .28, 0, -.42, 0, piv); arms.push(piv); }
  add(L('#d11f22'), .75, .2, .55, 0, 1.95, 0); add(L('#d11f22'), .18, .6, .08, .15, 1.65, -.3);
  const head = new THREE.Group(); head.position.set(0, 2.05, 0); g.add(head); // Runde 105: head on a neck pivot (look around, nod)
  add(L('#d8a27a'), .52, .52, .5, 0, .25, 0, head);
  add(L(hatCol), 1, .08, 1, 0, .53, 0, head); add(L(hatCol), .55, .28, .55, 0, .67, 0, head); add(L('#2f4f9a'), .57, .08, .57, 0, .57, 0, head);
  add(L('#5a3a26'), .6, .7, .25, 0, 1.5, -.36);
  g.scale.setScalar(.72); g.userData = { legs, arms, head, torso };
  return g;
}
const player = new THREE.Group(); player.rotation.order = 'YXZ'; scene.add(player); // Runde 106: jointed figure from figur.js (role catalog)
const FMAKE = window.HXFS ? HXFS.make : HXFIG.make, PLIVE = window.HXFS ? HXFS.live(player) : null; /* Runde 349: the player is built from the new figure kit and drawn as a live pixel sprite */
FMAKE(HXFIG.byId(store.get('hx.figur') || 'wanderer'), player);
function setFigur(id) { const d = HXFIG.byId(id); store.set('hx.figur', d.id); FMAKE(d, player); if (!store.get('hx.itemSet')) HAND.id = d.item || 'nichts'; setItem(HAND.id); for (const b of document.querySelectorAll('#figSeg .fzcard')) b.setAttribute('aria-pressed', b.dataset.id === d.id ? 'true' : 'false'); }

/* Runde 105: standing is never frozen, and the figure can hold things.
   Like most games: (1) a base idle that always runs - breathing, a slow weight shift, the head looking around now and then;
   (2) after a few seconds without input an occasional "fidget" (look at the watch, stretch, fix the hat, tap the foot, look at
   the item in the hand); every fidget blends in and out, any movement stops it at once.
   Held item: a small pixel sprite (16 x 16, drawn in code) in the right hand; the right arm holds it in front of the body. */
const USE_LBL = { nichts: 'Benutzen', lupe: 'Ansehen', brief: 'Lesen', karte: 'Karte', lampe: 'Licht', gewehr: 'Schuss', molotow: 'Werfen' };
const LAMP = { on: false, l: null };
const ITEMS = { nichts: null, lupe: 'Lupe', brief: 'Brief', karte: 'Karte', lampe: 'Taschenlampe', gewehr: 'Gewehr', molotow: 'Molotow-Cocktail' };
/* Runde 378: guns and things that get used up are entries in waffen.js (HXWAFFEN) - name, button label, size, picture, sound, supply */
if (window.HXWAFFEN) for (const T of [HXWAFFEN.WAFFEN, HXWAFFEN.DINGE, HXWAFFEN.NAHKAMPF || {}, HXWAFFEN.ZAUBER || {}]) for (const id in T) { if (!(id in ITEMS)) ITEMS[id] = T[id].name; if (T[id].knopf) USE_LBL[id] = T[id].knopf; }
const useLabel = id => { const Wf = window.HXWAFFEN && HXWAFFEN.WAFFEN[id], M = FIRE.mag || {};
  if (Wf && Wf.magazin && performance.now() < ((FIRE.rl || {})[id] || 0)) return 'Lädt nach …'; if (window.HXZAUBER && HXZAUBER.rest(id) > 0) return 'Lädt …';
  const sub = (Wf && Wf.magazin ? (M[id] === undefined ? Wf.magazin : M[id]) + '/' + Wf.magazin : '') + (window.HXWAFFEN && HXWAFFEN.zahl(id) ? (Wf && Wf.magazin ? ' · ' : '') + HXWAFFEN.zahl(id) : '');
  return (USE_LBL[id] || 'Benutzen') + (sub ? '<small>' + sub + '</small>' : ''); }; /* Runde 381: the count on its own small line */
/* Runde 380 (Nutzer: "Nachladesound bei der Shotgun"): guns with a magazine (waffen.js magazin, lade) reload by themselves when it is empty -
   shell by shell (lade s each) and a pump at the end, the button says "Lädt nach …" meanwhile */
function reloadGun(id, Wf, now) { const M = FIRE.mag || (FIRE.mag = {}), RL = FIRE.rl || (FIRE.rl = {}), pre = .55, dur = pre + Wf.magazin * Wf.lade + .45;
  RL[id] = now + dur * 1000; snd.reload(Wf.magazin, Wf.lade, pre); if ($('bUse') && HAND.id === id) $('bUse').innerHTML = useLabel(id);
  setTimeout(() => { M[id] = Wf.magazin; if ($('bUse') && HAND.id === id) $('bUse').innerHTML = useLabel(id); }, dur * 1000 + 20); }
function itemTex(id) { // pixel art, 16 px (the rifle 32 px wide)
  const W = id === 'gewehr' ? 32 : window.HXWAFFEN ? HXWAFFEN.breite(id) : 16, c = document.createElement('canvas'); c.width = W; c.height = 16; const g = c.getContext('2d'), px = (x, y, col) => { g.fillStyle = col; g.fillRect(x, y, 1, 1); };
  if (id === 'lupe') { for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { const d = Math.hypot(x - 6, y - 6); if (d < 4.1) px(x, y, (x < 6 && y < 5 && d > 2) ? '#ffffff' : '#a9d8f5'); else if (d < 5.6) px(x, y, '#3a2a1a'); }
    for (let k = 0; k < 6; k++) { px(10 + k, 10 + k, '#6b4423'); px(11 + k, 10 + k, '#8a5a30'); px(10 + k, 11 + k, '#4a2e17'); } }
  if (id === 'brief') { g.fillStyle = '#7a6a50'; g.fillRect(1, 3, 14, 10); g.fillStyle = '#f2ead8'; g.fillRect(2, 4, 12, 8); for (let k = 0; k < 6; k++) { px(2 + k, 4 + k * .66 | 0, '#b9ab8c'); px(13 - k, 4 + k * .66 | 0, '#b9ab8c'); } g.fillStyle = '#c4262a'; g.fillRect(7, 7, 2, 2); }
  if (id === 'karte') { g.fillStyle = '#d9c896'; g.fillRect(1, 2, 14, 12); g.fillStyle = '#c4b27a'; g.fillRect(5, 2, 1, 12); g.fillRect(10, 2, 1, 12); g.fillStyle = '#5f8a4a'; g.fillRect(2, 4, 3, 3); g.fillRect(11, 9, 3, 3); g.fillStyle = '#4f80a2'; g.fillRect(6, 9, 4, 2); g.fillStyle = '#c4262a'; px(8, 5, '#c4262a'); px(9, 6, '#c4262a'); px(9, 4, '#c4262a'); px(10, 5, '#c4262a'); g.fillStyle = '#6b5a3a'; g.fillRect(1, 2, 14, 1); g.fillRect(1, 13, 14, 1); }
  if (id === 'molotow') { /* Runde 362 (Nutzer): a bottle with a rag in the neck - lighting it comes later */
    g.fillStyle = '#2f5a34'; g.fillRect(5, 7, 6, 8); g.fillRect(6, 6, 4, 1); g.fillStyle = '#3f7a45'; g.fillRect(6, 8, 4, 6); g.fillStyle = '#8fc79a'; g.fillRect(6, 8, 1, 5);
    g.fillStyle = '#c98a2a'; g.fillRect(6, 11, 4, 3); g.fillStyle = '#2f5a34'; g.fillRect(7, 3, 2, 3);
    g.fillStyle = '#e6dcc4'; g.fillRect(7, 1, 2, 3); g.fillRect(9, 0, 2, 2); g.fillRect(5, 2, 2, 2); g.fillStyle = '#b8ab8c'; px(8, 3, '#b8ab8c'); px(10, 1, '#b8ab8c'); px(5, 3, '#b8ab8c'); }
  if (id === 'lampe') { g.fillStyle = '#2b2d33'; g.fillRect(2, 6, 8, 4); g.fillStyle = '#4a4d55'; g.fillRect(2, 6, 8, 1); g.fillStyle = '#8c9096'; g.fillRect(10, 5, 2, 6); g.fillStyle = '#fff3a8'; g.fillRect(12, 5, 2, 6); g.fillStyle = '#c4262a'; g.fillRect(5, 5, 2, 1); }
  if (id === 'gewehr') { g.fillStyle = '#6b4423'; g.fillRect(1, 6, 9, 5); g.fillRect(2, 11, 5, 3); g.fillStyle = '#8a5a30'; g.fillRect(1, 6, 9, 1); g.fillStyle = '#2b2d33'; g.fillRect(9, 6, 8, 4); g.fillRect(17, 7, 14, 2); g.fillStyle = '#4a4d55'; g.fillRect(11, 4, 5, 2); g.fillRect(12, 10, 3, 4); g.fillStyle = '#7a7e86'; g.fillRect(17, 7, 14, 1); }
  if (window.HXWAFFEN && HXWAFFEN.draw[id]) HXWAFFEN.draw[id](g, px); /* Runde 378 */
  { // Runde 107 (pixel art practice: silhouette first): 1 px dark outline around the item, so it reads at any size
    const o = document.createElement('canvas'); o.width = W + 2; o.height = 18; const og = o.getContext('2d'), src = g.getImageData(0, 0, W, 16).data, im = og.createImageData(W + 2, 18);
    const A = (x, y) => x >= 0 && y >= 0 && x < W && y < 16 && src[(y * W + x) * 4 + 3] > 100;
    for (let y = 0; y < 18; y++) for (let x = 0; x < W + 2; x++) { const q = (y * (W + 2) + x) * 4, sx = x - 1, sy = y - 1;
      if (A(sx, sy)) { const k = (sy * W + sx) * 4; im.data[q] = src[k]; im.data[q + 1] = src[k + 1]; im.data[q + 2] = src[k + 2]; im.data[q + 3] = 255; }
      else if (A(sx - 1, sy) || A(sx + 1, sy) || A(sx, sy - 1) || A(sx, sy + 1)) { im.data[q] = 22; im.data[q + 1] = 18; im.data[q + 2] = 16; im.data[q + 3] = 255; } }
    og.putImageData(im, 0, 0); if (self.HXPAL) HXPAL.canvas(o); /* Runde 364: palette */ const t = new THREE.CanvasTexture(o); t.magFilter = t.minFilter = THREE.NearestFilter; t.generateMipmaps = false; return { t, w: (W + 2) / 18 }; }
}
const HAND = { id: store.get('hx.item') || 'nichts', spr: null };
/* Runde 195 (phone: the rifle points sideways): held items are sprites - always facing the camera, drawn pointing right. The rifle now
   follows where the figure looks on screen: turned to the figure's facing direction projected into the picture, mirrored when that
   points left (grip stays in the hand), and shortened when the figure looks towards or away from the camera. */
const _ha = new THREE.Vector3(), _hb = new THREE.Vector3(), _hc = new THREE.Vector3(), _hr = new THREE.Vector3();
/* Runde 201 (phone: the fixed angles never quite fitted - a flat sprite has no perspective): the rifle is an axis billboard - its
   picture lies on an invisible flat quad whose long side runs in 3D along the rifle (where the figure looks, a little outwards and
   up) and which only turns about that axis to face the camera. The camera's own perspective then shortens and turns it: walking
   away it gets short and points slightly ahead, from the side it is long. Top of the picture always up; grip at 25 % / 38 %. */
const _hu = new THREE.Vector3(), _hs = new THREE.Vector3(), _hn = new THREE.Vector3(), _hm = new THREE.Matrix4();
/* Runde 202: every item with a direction uses it - grip point in the picture (gu, gv), size, tilt up (+) or down (-) */
/* Runde 352 (Nutzer: the things in the hand no longer fit the new figures): sizes from the real thing, about 1.5x, so they still read at pixel size
   (the old .72 m suited the slim figures; against a head of ~.32 m a magnifier was as big as the chest) */
const ITEM_SZ = { lupe: .36, brief: .3, karte: .42, lampe: .4, gewehr: .95, molotow: .34 };
const AXIS = { gewehr: { gu: .25, gv: .38, sz: ITEM_SZ.gewehr, up: .12 }, lampe: { gu: .4, gv: .42, sz: ITEM_SZ.lampe, up: -.06 } };
if (window.HXWAFFEN) { for (const [id, w] of Object.entries(HXWAFFEN.WAFFEN)) { ITEM_SZ[id] = w.groesse; if (!AXIS[id]) AXIS[id] = Object.assign({ sz: w.groesse }, w.achse); } for (const [id, d] of Object.entries(HXWAFFEN.DINGE)) if (d.groesse) ITEM_SZ[id] = d.groesse; for (const [id, w] of Object.entries(Object.assign({}, HXWAFFEN.NAHKAMPF, HXWAFFEN.ZAUBER))) { ITEM_SZ[id] = w.groesse; AXIS[id] = Object.assign({ sz: w.groesse }, w.achse); } }
function aimHand(cam) { if (LAMP.on && LAMP.l) LAMP.l.position.set(P.x + Math.sin(P.yaw) * 2, P.y + 1.4, P.z + Math.cos(P.yaw) * 2); const s = HAND.spr, A = AXIS[HAND.id]; if (!s || !A || !s.userData.anchor) return;
  s.visible = player.visible; if (!s.visible) return;
  s.userData.anchor.getWorldPosition(_ha); player.getWorldPosition(_hb); const fx = Math.sin(P.yaw), fz = Math.cos(P.yaw);
  let ox = _ha.x - _hb.x, oz = _ha.z - _hb.z; const along = ox * fx + oz * fz; ox -= fx * along; oz -= fz * along; const ol = Math.hypot(ox, oz) || 1; // outwards: hand side
  if (HAND.swing) { const W = HAND.swing, y = P.yaw + W.yaw; _hu.set(Math.sin(y), W.up, Math.cos(y)).normalize(); } /* Runde 573: the blade follows the strike */
  else _hu.set(fx + ox / ol * .16, A.up, fz + oz / ol * .16).normalize();
  if (cam.isOrthographicCamera) _hc.setFromMatrixColumn(cam.matrixWorld, 2); else _hc.copy(cam.position).sub(_ha); _hc.normalize(); // towards the camera
  _hs.crossVectors(_hc, _hu); if (_hs.lengthSq() < 1e-6) _hs.set(0, 1, 0); _hs.normalize(); if (_hs.y < 0) _hs.negate(); // across the rifle, in the picture, top up
  /* Runde 370 (Nutzer, Bild von oben: "die Proportionen vom Gewehr passen überhaupt nicht"): the flat picture always showed the full side view,
     from above a rifle is a thin stick - the steeper the camera looks down, the thinner (to 35 %) and a little shorter (to 75 %) */
  const top = Math.max(0, Math.min(1, (Math.abs(_hc.y) - .55) / .4)), tk = top * top * (3 - 2 * top);
  _hn.crossVectors(_hu, _hs); const L = s.userData.len * (1 - .25 * tk), H = s.userData.h * (1 - .65 * tk);
  _hm.makeBasis(_hr.copy(_hu).multiplyScalar(L), _hb.copy(_hs).multiplyScalar(H), _hn);
  const gu = .5 - A.gu, gv = .5 - A.gv; _hm.setPosition(_ha.x + _hu.x * L * gu + _hs.x * H * gv, _ha.y + _hu.y * L * gu + _hs.y * H * gv, _ha.z + _hu.z * L * gu + _hs.z * H * gv);
  s.matrix.copy(_hm); s.matrixWorldNeedsUpdate = true; }
function setItem(id) {
  if (!(id in ITEMS)) id = 'nichts'; HAND.id = id; store.set('hx.item', id); if (window.HXWAFFEN && HXWAFFEN.ist(id)) try { snd.probeLoad(); } catch (e) { } /* Runde 406: load the recorded gun sounds */ if (window.HXZAUBER && HXWAFFEN.zauber(id)) HXZAUBER.vorbereiten(); /* Runde 617 */
  if (HAND.spr) { const an = HAND.spr.userData.anchor; if (an) an.parent.remove(an); HAND.spr.parent.remove(HAND.spr); HAND.spr.material.map.dispose(); HAND.spr.material.dispose(); if (HAND.spr.isMesh) HAND.spr.geometry.dispose(); HAND.spr = null; }
  if (AXIS[id]) { const { t, w } = itemTex(id), m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: t, alphaTest: .5, side: THREE.DoubleSide })); // Runde 201: axis billboard, see aimHand
    m.matrixAutoUpdate = false; m.frustumCulled = false; m.userData.len = AXIS[id].sz * w; m.userData.h = AXIS[id].sz; const an = new THREE.Object3D(); an.position.set(0, -.04, .08); player.userData.hand[0].add(an); m.userData.anchor = an; scene.add(m); HAND.spr = m; }
  else if (id !== 'nichts') { const { t, w } = itemTex(id), s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, alphaTest: .5 }));
    const sz = ITEM_SZ[id] || .4; s.scale.set(sz * w, sz, 1); s.position.set(0, -.04, .08); s.center.set(id === 'gewehr' ? .25 : .5, .38); s.userData.w = w; /* Runde 107: held items oversized, like in pixel games */ player.userData.hand[0].add(s); HAND.spr = s; }
  for (const b of document.querySelectorAll('#itemSeg button')) b.setAttribute('aria-pressed', b.dataset.item === id ? 'true' : 'false'); if ($('bUse')) $('bUse').innerHTML = useLabel(id); wheelIcon(); if (LAMP.on && id !== 'lampe') lampSet(false); }
/* Runde 362 (Nutzer: "einen Knopf über dem Springen, wo ich das, was ich in der Hand habe, benutzen kann - das Gewehr schießen; wenn ich nichts
   in der Hand habe, ein allgemeiner Benutzen-Knopf"): one use button above the jump button, named after the item in the hand */
function lampSet(on) { LAMP.on = on; if (on && !LAMP.l) { LAMP.l = new THREE.PointLight(0xfff1c0, 1.4, 16, 1.6); scene.add(LAMP.l); } if (LAMP.l) LAMP.l.visible = on; }
function lookAhead() { const fx = Math.sin(P.yaw), fz = Math.cos(P.yaw); for (let d = 1; d <= 30; d += .5) { if (buildingAt(P.x + fx * d, P.z + fz * d)) return d; } return 0; }
let shotT = 0;
const FIRE = { on: false };
/* Runde 367 (Nutzer: "Dauerfeuer; Zombies abschießen, die zerplatzen; ein bisschen Auto-Aim"): holding the button fires every 0.12 s;
   the shot turns towards the nearest zombie within 14° and 45 m that no house hides (the smaller the angle and the nearer, the better) */
/* Runde 396: zombies of the option and of an outbreak (ausbruch.js) together; each zombie knows its owner (p.own) for the kill */
function zAll() { const a = window.HXZOMBIES && HXZOMBIES.on && HXZOMBIES.list.length ? HXZOMBIES.list : null, b = window.HXAUSBRUCH && HXAUSBRUCH.list.length ? HXAUSBRUCH.list : null; return a && b ? a.concat(b) : a || b; }
function aimYaw(cone, range) { cone = cone || .245; range = range || 45; const ZL = zAll(); if (!ZL || !ZL.length) return P.yaw; let best = null, bs = 1e9;
  for (const p of ZL) { const dx = p.x - P.x, dz = p.z - P.z, d = Math.hypot(dx, dz); if (d > range || d < .5 || Math.abs(p.y - P.y) > 4) continue;
    let da = Math.atan2(dx, dz) - P.yaw; da = Math.abs(Math.atan2(Math.sin(da), Math.cos(da))); if (da > cone) continue; const sc = da * 40 + d; if (sc >= bs) continue;
    let clear = true; for (let s = 1; s < d; s += .8) if (buildingAt(P.x + dx / d * s, P.z + dz / d * s)) { clear = false; break; } if (clear) { bs = sc; best = Math.atan2(dx, dz); } }
  return best === null ? P.yaw : best; }
/* Runde 378 (Nutzer: Uzi schneller und mehr Streuung; Gewehr tötet Zombies erst beim zweiten Treffer, 20 % schon beim ersten; Schrotflinte tötet
   immer, aber nur auf kurze Distanz, auch mehrere nebeneinander): one shot routine for every gun in waffen.js. Each projectile (a shotgun
   has 9) runs its own ray inside the gun's cone (+ bloom while an SMG keeps firing), up to the gun's range; a zombie counts its hits and
   dies at the gun's 'treffer' (or at once with chance 'erster'); one zombie is hit once per shot, so a shotgun blast kills every zombie
   in its cone. A hit that does not kill: a spray of blood, the zombie staggers back. */
function shoot() { const now = performance.now(), Wf = window.HXWAFFEN && HXWAFFEN.WAFFEN[HAND.id]; if (!Wf || now - shotT < Wf.rate) return; const MG = FIRE.mag || (FIRE.mag = {});
  if (Wf.magazin) { if (now < ((FIRE.rl || {})[HAND.id] || 0)) { if (now - (FIRE.leerT || 0) > 400) { FIRE.leerT = now; snd.probe('leer', .35); } return; } /* Runde 406: an empty click while the shells go in */ if (MG[HAND.id] === undefined) MG[HAND.id] = Wf.magazin; if (MG[HAND.id] <= 0) { reloadGun(HAND.id, Wf, now); return; } }
  if (!HXWAFFEN.take(HAND.id)) { FIRE.on = false; return; } shotT = now; HAND.schuss = now; window.HXSTAT && HXSTAT.add('schuss');
  if (Wf.magazin) { MG[HAND.id]--; if (MG[HAND.id] <= 0) reloadGun(HAND.id, Wf, now); else if ($('bUse')) $('bUse').innerHTML = useLabel(HAND.id); }
  const ay = aimYaw(Wf.ziel, Wf.weite), fx0 = Math.sin(ay), fz0 = Math.cos(ay), m = new THREE.Vector3(P.x + fx0 * .9, P.y + 1.25, P.z + fz0 * .9);
  if (HAND.spr && HAND.spr.userData.anchor) { HAND.spr.userData.anchor.getWorldPosition(m); m.x += fx0 * .8; m.z += fz0 * .8; m.y += .05; }
  ramGrid(); const ZL = zAll(), hitZ = new Set(); let carHit = false;
  const spread = Wf.streu + (FIRE.bloom || 0); if (Wf.bloom) FIRE.bloom = Math.min(Wf.bloomMax || .1, (FIRE.bloom || 0) + Wf.bloom);
  for (let k = 0; k < Wf.kugeln; k++) { const a = ay + (Wf.kugeln > 1 ? ((k + Math.random()) / Wf.kugeln * 2 - 1) : (Math.random() + Math.random() - 1)) * spread, /* pellets spread evenly over the cone */ fx = Math.sin(a), fz = Math.cos(a), dy = Wf.kugeln > 1 ? (Math.random() - .5) * spread * .6 : 0;
    let hx = m.x, hy = m.y, hz = m.z, what = null;
    for (let d = .5; d <= Wf.weite; d += .4) { const x = m.x + fx * d, z = m.z + fz * d, y = m.y + dy * d; hx = x; hy = y; hz = z;
      if (terrainH(x, z, y) > y) { what = 'boden'; break; } if (buildingAt(x, z)) { what = 'haus'; break; }
      const l = RAMG.g.get(Math.floor(x / 8) * 100003 + Math.floor(z / 8)); let hit = false;
      if (l) for (let q = 0; q < l.length; q += 2) { const arr = l[q], i = l[q + 1]; if (arr[i + 3] < 0) continue; if (Math.hypot(arr[i] - x, arr[i + 1] - z) < 1.2) { if (!carHit) knock(arr, i, Wf.kugeln > 1 ? 14 : 10, { x: P.x, z: P.z, vx: fx * 7, vz: fz * 7 }); carHit = true; hit = true; break; } }
      if (hit) { what = 'auto'; break; }
      let zh = null; if (ZL) for (const p of ZL) if (Math.abs(p.x - x) < .6 && Math.abs(p.z - z) < .6 && y > p.y - .2 && y < p.y + 2.2) { zh = p; break; }
      if (zh) { what = 'zombie'; if (!hitZ.has(zh)) { hitZ.add(zh); zh.treffer = (zh.treffer || 0) + 1;
          if (zh.treffer >= Wf.treffer || (zh.treffer === 1 && Math.random() < Wf.erster)) (zh.own || HXZOMBIES).shot(zh, fx * 9, fz * 9);
          else { zh.x += fx * .45; zh.z += fz * .45; debris(zh.x, zh.y + 1.3, zh.z, fx * 3, fz * 3, [.55, .05, .06], 7, false); } }
        break; } }
    { const g = new THREE.BufferGeometry().setFromPoints([m.clone(), new THREE.Vector3(hx, hy, hz)]), ln = new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0xffe9a0, transparent: true, opacity: Wf.kugeln > 1 ? .5 : .8 })); scene.add(ln);
      setTimeout(() => { scene.remove(ln); g.dispose(); ln.material.dispose(); }, 70); } // tracer
    if (what && what !== 'zombie' && (k < 3)) { debris(hx - fx * .2, hy, hz - fz * .2, -fx * 2, -fz * 2, what === 'boden' ? [.36, .3, .22] : [.55, .5, .45], 4, true);
      fxPart(false, { x: hx - fx * .3, y: hy, z: hz - fz * .3, vx: -fx * .8, vy: .5, vz: -fz * .8, s0: .3, s1: 1.1, L: .9, t: 0, rot: Math.random() * 6.283, wr: .3, tex: 1, c: what === 'boden' ? [.5, .43, .32] : [.6, .58, .55], g: 0, drag: 1.2, a0: .45 }); } }
  if (!FX.fire) { FX.fire = fxMesh(FX_F, true); FX.smoke = fxMesh(FX_S, false); }
  const B = Wf.blitz; for (let k = 0; k < 3; k++) fxPart(true, { x: m.x, y: m.y, z: m.z, vx: fx0 * (3 + k * 2) * B, vy: 0, vz: fz0 * (3 + k * 2) * B, s0: (.35 - k * .07) * B, s1: .1, L: .07, t: 0, rot: 0, wr: 0, tex: 6, pal: [[1, .97, .75], [1, .75, .3], [.9, .4, .1]], g: 0, drag: 0, a0: 1 }); // muzzle flash
  fxPart(false, { x: m.x, y: m.y, z: m.z, vx: fx0, vy: .6, vz: fz0, s0: .2 * B, s1: .9 * B, L: .7, t: 0, rot: Math.random() * 6.283, wr: .5, tex: 0, c: [.7, .7, .7], g: 0, drag: 1.5, a0: .35 });
  { const echo = []; for (const sd of [1, -1]) { const ex = Math.cos(ay) * sd, ez = -Math.sin(ay) * sd; for (let d = 1; d < 60; d += 1) if (buildingAt(P.x + ex * d, P.z + ez * d)) { echo.push(2 * d / 343); break; } }
    snd.shot(echo, null, Wf.klang); } } /* Runde 372: echo from the house fronts left and right */
/* Runde 573 (Nutzer: Katana/Machete, "in der Nähe von einem Zombie auf Schlagen: dahin gezogen werden, der Zombie wird mit 1 oder 2 Schlägen
   zerschnetzelt, wie bei Hack-and-Slay-Spielen; die Animationen müssen stimmen"). See waffen.js NAHKAMPF for the research. One strike:
   wind-up 0.07 s (blade back, body twisted away; during a lunge it waits there), strike 0.07 s (the blade sweeps through, a crescent slash
   shape for those frames, hit at 0.11 s), hitstop 55-85 ms on a hit (figure and zombie freeze, the blood flies), follow-through held, then
   back. Lunge: the nearest zombie in a cone of +-46 deg up to 'reichweite' (any side when closer than 'nah', no house in between) - the figure
   faces it and is pulled to 1.15 m in front of it in 0.07-0.26 s (ease-out), the zombie is held still meanwhile. Combo: right-left,
   left-right, overhead; pressing again during the strike queues the next one; the third always kills. */
const MEL = { s: -1, combo: 0, last: 0, q: false, dash: null, tgt: null, hit: false, freeze: 0, trail: null, N: null };
const MW = .07, MSW = .14;
function meleeTarget(N) { const ZL = zAll(); if (!ZL || !ZL.length) return null; let best = null, bs = 1e9;
  for (const p of ZL) { const dx = p.x - P.x, dz = p.z - P.z, d = Math.hypot(dx, dz); if (d > N.reichweite || d < .05 || Math.abs(p.y - P.y) > 2.5) continue;
    let da = Math.atan2(dx, dz) - P.yaw; da = Math.abs(Math.atan2(Math.sin(da), Math.cos(da))); if (d > N.nah && da > .8) continue;
    const sc = d + da * 2.5; if (sc >= bs) continue; let clear = true; for (let k = .8; k < d; k += .7) if (buildingAt(P.x + dx / d * k, P.z + dz / d * k)) { clear = false; break; }
    if (clear) { bs = sc; best = p; } }
  return best; }
function slash() { const N = HXWAFFEN.NAHKAMPF[HAND.id]; if (!N) return; if (MEL.s >= 0) { if (MEL.s > MW * .5) MEL.q = true; return; } meleeStart(N); }
function meleeStart(N) { const now = performance.now(); MEL.combo = now - MEL.last < 900 ? MEL.combo % 3 + 1 : 1; MEL.last = now; MEL.N = N; MEL.s = 0; MEL.hit = false; MEL.q = false; MEL.dash = null;
  const t = meleeTarget(N); MEL.tgt = t; window.HXSTAT && HXSTAT.add('schlag');
  if (t) { const dx = t.x - P.x, dz = t.z - P.z, d = Math.hypot(dx, dz); P.yaw = Math.atan2(dx, dz); t.stun = now + 650;
    if (d > 1.5) { const go = d - 1.15; MEL.dash = { vx: dx / d * go, vz: dz / d * go, t: 0, dur: Math.max(.07, Math.min(.26, go / 26)) }; } }
  P.speed = 0; P.hop = null; snd.swoosh(MEL.combo, MEL.dash ? MEL.dash.dur : 0); }
function meleeMove(dt) { const D = MEL.dash, e = k => 1 - (1 - k) * (1 - k), k0 = e(D.t / D.dur); D.t = Math.min(D.dur, D.t + dt); const k1 = e(D.t / D.dur);
  if (D.t >= D.dur) MEL.dash = null; return [D.vx * (k1 - k0), D.vz * (k1 - k0)]; }
function meleeHit(N) { const ZL = zAll(), fx = Math.sin(P.yaw), fz = Math.cos(P.yaw), c = MEL.combo, dir = c === 2 ? -1 : 1, rx = Math.cos(P.yaw) * dir, rz = -Math.sin(P.yaw) * dir; let n = 0, kill = false;
  if (ZL) for (const p of ZL.slice()) { const dx = p.x - P.x, dz = p.z - P.z, d = Math.hypot(dx, dz); if (Math.abs(p.y - P.y) > 2.2) continue;
    if (!(p === MEL.tgt && d < N.schnitt + 1)) { if (d > N.schnitt) continue; let da = Math.atan2(dx, dz) - P.yaw; da = Math.abs(Math.atan2(Math.sin(da), Math.cos(da))); if (da > N.bogen / 2) continue; }
    p.treffer = (p.treffer || 0) + 1; n++; const sx = (c === 3 ? 0 : -rx * 7) + fx * 3, sz = (c === 3 ? 0 : -rz * 7) + fz * 3; /* the pieces fly the way the blade goes */
    if (c === 3 || p.treffer >= N.treffer || (p.treffer === 1 && Math.random() < N.erster)) { kill = true; (p.own || HXZOMBIES).shot(p, sx, sz); }
    else { p.x += fx * .4; p.z += fz * .4; p.stun = performance.now() + 450; debris(p.x, p.y + 1.3, p.z, sx * .6, sz * .6, [.55, .05, .06], 10, false); } }
  if (n) { MEL.freeze = time + (kill ? .085 : .055); snd.slice(kill); MEL.shake = kill ? .5 : .3; } }
/* the slash shape: a crescent in the plane of the strike, brightest at the leading edge, shown for the strike and faded in ~80 ms */
function meleeTrail(N) { const c = MEL.combo, dir = c === 2 ? -1 : 1, n = 14, R0 = .3, R1 = N.schnitt * .8, fx = Math.sin(P.yaw), fz = Math.cos(P.yaw), rx = Math.cos(P.yaw), rz = -Math.sin(P.yaw);
  let ax, ay, az; if (c === 3) { ax = 0; ay = 1; az = 0; } else { const tl = .42 * dir; ax = rx * dir * Math.cos(tl); az = rz * dir * Math.cos(tl); ay = Math.sin(tl); } /* the second axis of the plane: across, tilted (diagonal cut) or up (overhead) */
  const a0 = c === 3 ? 1.45 : 1.35, a1 = c === 3 ? -.9 : -1.35, pos = [], col = [], idx = [], cx = P.x + fx * .2, cy = P.y + (c === 3 ? 1.0 : 1.15), cz = P.z + fz * .2;
  for (let i = 0; i <= n; i++) { const k = i / n, th = a0 + (a1 - a0) * k, co = Math.cos(th), si = Math.sin(th), w = R1 - (R1 - R0) * (.25 + .75 * (1 - k)) * .9;
    for (const r of [w, R1]) pos.push(cx + (fx * co + ax * si) * r, cy + ay * si * r, cz + (fz * co + az * si) * r);
    const al = Math.min(1, .15 + k * 1.1); col.push(.8, .9, 1, al * .7, 1, 1, 1, al); if (i) { const b = (i - 1) * 2; idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2); } }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 4)); g.setIndex(idx);
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide })); m.frustumCulled = false; m.renderOrder = 5; scene.add(m); MEL.trail = { m, t: 0, n: idx.length }; g.setDrawRange(0, 0); }
function meleeTrailTick(dt) { const T = MEL.trail; if (!T) return; T.t += dt; const k = Math.min(1, T.t / (MSW - MW)); T.m.geometry.setDrawRange(0, Math.ceil(k * T.n / 6) * 6);
  const f = (T.t - (MSW - MW)) / .1; T.m.material.opacity = f > 0 ? Math.max(0, 1 - f) : 1; if (f >= 1) { scene.remove(T.m); T.m.geometry.dispose(); T.m.material.dispose(); MEL.trail = null; } }
function meleeUpdate(dt) { meleeTrailTick(time < MEL.freeze ? 0 : dt); if (MEL.s < 0) { HAND.swing = null; return; } const N = MEL.N, ud = player.userData;
  if (time < MEL.freeze) dt = 0; /* hitstop */
  const s0 = MEL.s; MEL.s = MEL.dash ? Math.min(MW, MEL.s + dt) : MEL.s + dt; const s = MEL.s, E = N.takt / 1000;
  if (s0 < MW && s >= MW) meleeTrail(N);
  if (!MEL.hit && s >= .11) { MEL.hit = true; meleeHit(N); }
  if (s >= E || (MEL.q && s >= MSW + .05)) { MEL.s = -1; HAND.swing = null; if (MEL.q && HXWAFFEN.nah(HAND.id)) meleeStart(HXWAFFEN.NAHKAMPF[HAND.id]); return; }
  const ez = k => k * k * (3 - 2 * k), a = s < MW ? -ez(s / MW) : s < MSW ? -1 + 2 * ez((s - MW) / (MSW - MW)) : 1, w = s < MSW + .06 ? 1 : Math.max(0, 1 - (s - MSW - .06) / (E - MSW - .06)), c = MEL.combo, dir = c === 2 ? -1 : 1;
  const L = (o, v) => o + (v - o) * w, two = HAND.id === 'katana';
  if (c === 3) { /* overhead: both arms up behind the head, down through the front, the body bends into it */
    const ux = -2.9 + (a + 1) * 1.05; ud.upper[0].rotation.x = L(ud.upper[0].rotation.x, ux); ud.upper[0].rotation.z = L(ud.upper[0].rotation.z, .15); ud.fore[0].rotation.x = L(ud.fore[0].rotation.x, a < 0 ? -.9 : -.15);
    if (two) { ud.upper[1].rotation.x = L(ud.upper[1].rotation.x, ux); ud.upper[1].rotation.z = L(ud.upper[1].rotation.z, -.15); ud.fore[1].rotation.x = L(ud.fore[1].rotation.x, a < 0 ? -.9 : -.15); }
    ud.chest.rotation.x = L(ud.chest.rotation.x, -.15 + (a + 1) * .25);
    HAND.swing = { yaw: 0, up: L(AXIS[HAND.id].up, a < 0 ? 2.2 - (a + 1) * .6 : 1.6 - (a + 1) * 1.05) }; }
  else { /* diagonal cut: blade from high on one side to low on the other, the chest twists through, the arm sweeps across */
    ud.chest.rotation.y = L(ud.chest.rotation.y, a * dir * .75); ud.hips.rotation.y = L(ud.hips.rotation.y, a * dir * .3);
    ud.upper[0].rotation.x = L(ud.upper[0].rotation.x, -1.55 + a * dir * .35); ud.upper[0].rotation.z = L(ud.upper[0].rotation.z, .25 - a * dir * .85); ud.fore[0].rotation.x = L(ud.fore[0].rotation.x, -.25 - (1 - Math.abs(a)) * .5);
    if (two) { ud.upper[1].rotation.x = L(ud.upper[1].rotation.x, -1.45 + a * dir * .35); ud.upper[1].rotation.z = L(ud.upper[1].rotation.z, -.25 - a * dir * .85); ud.fore[1].rotation.x = L(ud.fore[1].rotation.x, -.5); }
    else { ud.upper[1].rotation.x = L(ud.upper[1].rotation.x, .35); ud.upper[1].rotation.z = L(ud.upper[1].rotation.z, -.35); }
    HAND.swing = { yaw: L(0, -a * dir * 1.5), up: L(AXIS[HAND.id].up, .55 - a * dir * .6) }; }
  ud.thigh[0].rotation.x = L(ud.thigh[0].rotation.x, -.55); ud.thigh[1].rotation.x = L(ud.thigh[1].rotation.x, .4); ud.shin[1].rotation.x = L(ud.shin[1].rotation.x, .45); /* a lunge stance */
  ud.hips.position.y = L(ud.hips.position.y, .84); }
function useItem() { if (DRV.on || P.hold) return; const id = HAND.id;
  if (window.HXZ && HXZ.near) { HXZ.enter(HXZ.near); return; } /* Runde 405 (Nutzer): in front of a phone booth the use button enters it */
  if (window.HXWAFFEN && HXWAFFEN.ist(id)) return shoot(); /* Runde 378: every gun */
  if (window.HXWAFFEN && HXWAFFEN.nah && HXWAFFEN.nah(id)) return slash(); /* Runde 573: katana, machete */
  if (window.HXZAUBER && HXWAFFEN.zauber(id)) { /* Runde 617: frost and fire nova */ const lab = () => { if (HAND.id === id) $('bUse').innerHTML = useLabel(id); }; if (HXZAUBER.wirke(id)) { lab(); setTimeout(lab, HXZAUBER.rest(id) * 1000 + 30); } return; }
  if ((id === 'tnt' || id === 'zuender') && window.HXTNT) return id === 'tnt' ? HXTNT.place() : HXTNT.fire();
  if (id === 'lampe') { lampSet(!LAMP.on); toast(LAMP.on ? 'Taschenlampe an' : 'Taschenlampe aus', 1200); return; }
  if (id === 'molotow') { /* Runde 374: thrown along the look direction (feuer.js) */ if (window.HXFIRE && (!window.HXWAFFEN || HXWAFFEN.hat('molotow') || HXWAFFEN.take('molotow')) && HXFIRE.throw(P.x, P.y, P.z, aimYaw()) && window.HXWAFFEN) HXWAFFEN.take('molotow'); return; }
  if (id === 'karte') { openBig(); return; }
  if (id === 'brief') { toast('Der Brief ist versiegelt. Vielleicht findest du den Empfänger …', 2400); return; }
  const d = lookAhead(), s = streetAt(P.x, P.z, 40); /* Lupe or empty hand: look at what is in front */
  toast(d ? 'Vor dir steht ein Haus, ' + Math.round(d) + ' m entfernt' + (s ? ' – ' + s : '') + '.' : 'Hier gibt es nichts zu benutzen' + (s ? ' (' + s + ')' : '') + '.', 2200); }
for (const id in ITEMS) { const b = document.createElement('button'); b.type = 'button'; b.dataset.item = id; b.textContent = ITEMS[id] || 'Nichts'; b.addEventListener('click', () => { store.set('hx.itemSet', true); setItem(id); }); $('itemSeg').appendChild(b); }
setItem(HAND.id);
for (const r of HXFIG.KATALOG) { const b = document.createElement('button'); b.type = 'button'; b.className = 'fzcard'; b.dataset.id = r.id; b.innerHTML = '<span class="fzpic"><img src="figuren/' + r.id + '.png?v=1476" alt="" onerror="this.remove()"></span><b>' + r.name + '</b><small>' + r.gruppe + '</small>'; b.addEventListener('click', () => setFigur(r.id)); $('figSeg').appendChild(b); }
function addEigenCard() { // Runde 113: the figure made in the editor comes first in the carousel
  const d = store.get('hx.figurEigen'); if (!d) return; let b = document.querySelector('#figSeg [data-id=eigen]');
  if (!b) { b = document.createElement('button'); b.type = 'button'; b.className = 'fzcard'; b.dataset.id = 'eigen'; b.addEventListener('click', () => setFigur('eigen')); $('figSeg').prepend(b); }
  const img = store.get('hx.figurEigenBild'); b.innerHTML = '<span class="fzpic">' + (img ? '<img src="' + img + '" alt="">' : '') + '</span><b>Eigene Figur</b><small>Editor</small>'; }
addEigenCard();
setFigur(store.get('hx.figur') || 'wanderer');
const FIGS = { air: 0, wasAir: false, land: 0 };
const IDLE = { still: 0, next: 5 + Math.random() * 4, act: null, t: 0, dur: 0, look: 0, lookTo: 0, lookNext: 2 };
const IDLE_ACTS = ['uhr', 'strecken', 'hut', 'fuss', 'umschauen'];
function idleLife(dt, amt) {
  const ud = player.userData, still = !DRV.on && P.ground && amt < .05, w = Math.max(0, 1 - amt * 3) * (DRV.on ? 0 : 1);
  const tt = performance.now() / 1000, lerp = (a, b, k) => a + (b - a) * k;
  IDLE.still = still ? IDLE.still + dt : 0;
  if (!still) IDLE.act = null; // any movement ends a fidget at once
  // base idle: breathing, weight shift, look around
  ud.chest.scale.y = 1 + Math.sin(tt * 1.7) * .018 * w; ud.chest.scale.x = ud.chest.scale.z = 1 + Math.sin(tt * 1.7) * .012 * w;
  player.rotation.z = Math.sin(tt * .55) * .025 * w;
  if ((IDLE.lookNext -= dt) <= 0) { IDLE.lookNext = 2.5 + Math.random() * 4; IDLE.lookTo = Math.random() < .35 ? 0 : (Math.random() - .5) * 1.3; }
  IDLE.look = lerp(IDLE.look, IDLE.lookTo * w, Math.min(1, dt * 3));
  let hy = IDLE.look, hx = ud.neck.rotation.x + Math.sin(tt * .9) * .04 * w;
  let a0x = ud.upper[0].rotation.x, a0z = ud.upper[0].rotation.z, a1x = ud.upper[1].rotation.x + Math.sin(tt * 1.7 + 1) * .04 * w, a1z = ud.upper[1].rotation.z, l0x = ud.thigh[0].rotation.x;
  if (HAND.spr) { a0x = lerp(-.55, a0x, .3); ud.fore[0].rotation.x = -.9; } // holding something: right arm in front of the body, the walk swing only a little
  // fidgets: after standing still a while, now and then
  if (still && !IDLE.act && IDLE.still > IDLE.next) { IDLE.act = HAND.spr && HAND.id !== 'gewehr' && Math.random() < .5 ? 'ansehen' : IDLE_ACTS[(Math.random() * IDLE_ACTS.length) | 0]; IDLE.t = 0; IDLE.dur = { uhr: 2.4, strecken: 2.2, hut: 1.8, fuss: 2.4, umschauen: 3, ansehen: 2.8 }[IDLE.act]; }
  if (IDLE.act) { IDLE.t += dt; const k = IDLE.t / IDLE.dur, e = Math.sin(Math.PI * Math.min(1, k)) ** .6; // blend in and out
    if (IDLE.act === 'uhr') { a1x = lerp(a1x, -1.35, e); a1z = -.7 * e; hx = lerp(hx, .35, e); hy = lerp(hy, -.25, e); }
    else if (IDLE.act === 'strecken') { a0x = lerp(a0x, -2.9, e); a1x = lerp(a1x, -2.9, e); a0z = .35 * e; a1z = -.35 * e; hx = lerp(hx, -.25, e); ud.chest.scale.y *= 1 + .05 * e; }
    else if (IDLE.act === 'hut') { a0x = lerp(a0x, -2.7, e); a0z = -.55 * e; hx = lerp(hx, .12, e); hy = lerp(hy, .15, e); }
    else if (IDLE.act === 'fuss') { l0x = -Math.max(0, Math.sin(IDLE.t * 11)) * .28 * e; }
    else if (IDLE.act === 'umschauen') { hy = Math.sin(k * Math.PI * 2) * .9 * e; }
    else if (IDLE.act === 'ansehen') { a0x = lerp(a0x, -1.55, e); a0z = -.35 * e; hx = lerp(hx, .4, e); }
    if (k >= 1) { IDLE.act = null; IDLE.still = 0; IDLE.next = 6 + Math.random() * 8; } }
  ud.upper[0].rotation.x = a0x; ud.upper[0].rotation.z = a0z; ud.upper[1].rotation.x = a1x; ud.upper[1].rotation.z = a1z; ud.thigh[0].rotation.x = l0x;
  ud.neck.rotation.set(hx, hy, 0);
  if (HAND.spr) { const n = Math.max(0, Math.min(1, (cur.lamp || 0) / 1.5)); HAND.spr.material.color.setScalar(1 - n * .55); } // sprites are unlit: darker at night
}

/* orbs + goal beacon */
const orbMat = new THREE.MeshBasicMaterial({ color: 0xffd35c, fog: false });
const orbGeo = new THREE.IcosahedronGeometry(.6, 0);
const orbs = [];
const beacon = new THREE.Group(); scene.add(beacon);
const beamMat = new THREE.MeshBasicMaterial({ color: 0xffd35c, transparent: true, opacity: .32, depthWrite: false, fog: false });
{ const beam = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.2, 90, 8, 1, true), beamMat); beam.position.y = 45; beacon.add(beam);
  const star = new THREE.Mesh(new THREE.OctahedronGeometry(2.4, 0), orbMat); star.position.y = 8; beacon.add(star); beacon.userData.star = star; }

const MX_COL = { gruen: ['#7dff9a', '#00c853'], cyan: ['#b8fbff', '#00b8d4'], gold: ['#fff1b0', '#e0a000'], rot: ['#ffc0b8', '#e01b24'], violett: ['#f0c8ff', '#9c27e0'], weiss: ['#ffffff', '#9aa4b0'], regenbogen: null };
const MX_SET = { katakana: 'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ0123456789', binaer: '01', hex: '0123456789ABCDEF',
  latein: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', runen: 'ᚠᚢᚦᚨᚱᚲᚷᚹᚺᚾᛁᛃᛇᛈᛉᛊᛏᛒᛖᛗᛚᛜᛞᛟ', bloecke: '█▓▒░▀▄▌▐■□▪▫', pfeile: '←↑→↓↖↗↘↙⇐⇑⇒⇓' };

// glyph atlas for the Matrix style: 16 symbols of the chosen set, 8 x 8 px each, white on black (colour comes from the shader)
const mxTex = (() => { const cv = document.createElement('canvas'); cv.width = 128; cv.height = 8; const t = new THREE.CanvasTexture(cv); t.magFilter = t.minFilter = THREE.NearestFilter; t.generateMipmaps = false; return t; })(), mxCv = mxTex.image; let mxDone = false;
function mxAtlas() { const set = MX_SET[store.get('hx.mxSet') || 'katakana'] || MX_SET.katakana, g = mxCv.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, 128, 8); g.fillStyle = '#fff'; g.font = 'bold 9px monospace'; g.textBaseline = 'top';
  for (let i = 0; i < 16; i++) g.fillText(set[(i * 7) % set.length], i * 8, 0);
  // hard pixels: threshold the antialiased glyphs
  const d = g.getImageData(0, 0, 128, 8); for (let i = 0; i < d.data.length; i += 4) { const v = d.data[i] > 45 ? 255 : 0; d.data[i] = d.data[i + 1] = d.data[i + 2] = v; } g.putImageData(d, 0, 0); mxTex.needsUpdate = true;
  const c = MX_COL[store.get('hx.mxColor') || 'gruen'] || ['#c8ffd0', '#00c853']; if (post) { post.uniforms.uMxA.value.set(c[0]); post.uniforms.uMxB.value.set(c[1]); post.uniforms.uMxRb.value = MX_COL[store.get('hx.mxColor')] === null ? 1 : 0; } }
/* ================================================================ post (pixel + palette + edges + Sin City) */
const dummy = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1); dummy.needsUpdate = true;
const post = new THREE.ShaderMaterial({
  uniforms: { tColor: { value: null }, tDepth: { value: dummy }, uRes: { value: new THREE.Vector2(1, 1) }, uPal: { value: new Float32Array(36) },
    uPS: { value: 0 }, uDith: { value: 0 }, uSin: { value: 0 }, uEdge: { value: .4 }, uHasDepth: { value: hasDepth ? 1 : 0 }, uNear: { value: .5 }, uFar: { value: 1000 }, uOrtho: { value: 0 },
    uSat: { value: 1 }, uCon: { value: 1 }, uTint: { value: new THREE.Vector3(1, 1, 1) },
    uMx: { value: 0 }, tGlyph: { value: mxTex }, uTime: waterTime, uMxA: { value: new THREE.Color('#c8ffd0') }, uMxB: { value: new THREE.Color('#00c853') }, uMxRb: { value: 0 }, uVeil: { value: 0 },
    uInvProj: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() }, uCamPos: { value: new THREE.Vector3() }, uFlow: { value: new THREE.Vector2(0, 1) }, uPxW: { value: .002 }, uPxO: { value: .1 }, uFine: { value: 1 },
    /* Runde 519: drawing styles (Zeichenstile) */ uSketch: { value: 0 }, uStr: hxStr, uJit: { value: 1 }, uFill: { value: 0 },
    uPen: { value: new THREE.Vector3(.24, .24, .27) }, uPaper: { value: new THREE.Vector3(.955, .93, .87) }, uThick: { value: .6 }, uOver: { value: 1 }, tEdge: { value: dummy }, tDepthH: { value: dummy }, uOvB: { value: .8 }, uOvO: { value: .1 } },
  vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
  fragmentShader: `
  uniform sampler2D tColor;uniform highp sampler2D tDepth;const float hxDq=1.0/65536.0;uniform vec2 uRes;uniform vec3 uPal[12];
  uniform float uPS,uDith,uSin,uEdge,uHasDepth,uNear,uFar,uSat,uCon,uOrtho,uMx,uTime,uMxRb;uniform vec3 uTint,uMxA,uMxB;uniform sampler2D tGlyph;varying vec2 vUv;
  float lin(float d){if(uOrtho>0.5)return uNear+d*(uFar-uNear);float z=d*2.0-1.0;return (2.0*uNear*uFar)/(uFar+uNear-z*(uFar-uNear));}
  uniform float uVeil;uniform mat4 uInvProj,uCamWorld;uniform vec3 uCamPos;uniform vec2 uFlow;uniform float uPxW,uPxO,uFine;
  vec3 wpos(vec2 p,float d){vec4 v=uInvProj*vec4(p*2.0-1.0,d*2.0-1.0,1.0);v/=v.w;return (uCamWorld*vec4(v.xyz,1.0)).xyz;}
  uniform float uStr,uSketch,uThick,uOver,uJit,uFill,uOvB,uOvO;uniform vec3 uPen,uPaper;uniform sampler2D tEdge;uniform highp sampler2D tDepthH;
  float hsh(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
  float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.0-2.0*f);
    return mix(mix(hsh(i),hsh(i+vec2(1.,0.)),f.x),mix(hsh(i+vec2(0.,1.)),hsh(i+vec2(1.,1.)),f.x),f.y);}
  float b2(vec2 a){a=floor(a);return fract(a.x*0.5+a.y*a.y*0.75);}
  float bayer(vec2 a){return b2(0.5*a)*0.25+b2(a);}
  void main(){
    vec2 px=floor(vUv*uRes);vec2 uv=(px+0.5)/uRes;vec2 t=1.0/uRes;
    vec3 raw=texture2D(tColor,uv).rgb;
    vec3 c=raw*uTint;
    float l=dot(c,vec3(0.299,0.587,0.114));
    c=mix(vec3(l),c,uSat);
    c=(c-0.5)*uCon+0.5;
    float bd=bayer(px)-0.5;
    c=clamp(c+bd*uDith,0.0,1.0);
    vec3 col=c;
    if(uPS>0.001){
      vec3 best=uPal[0];float dist=1e9;
      for(int i=0;i<12;i++){vec3 d=c-uPal[i];float dd=dot(d*d,vec3(0.3,0.59,0.11));if(dd<dist){dist=dd;best=uPal[i];}}
      col=mix(c,best,uPS);
    }
    float e=0.0;
    if(uHasDepth>0.5){
      float d0=lin(texture2D(tDepth,uv).r), dL=lin(texture2D(tDepth,uv-vec2(t.x,0.)).r), dR=lin(texture2D(tDepth,uv+vec2(t.x,0.)).r), dD=lin(texture2D(tDepth,uv-vec2(0.,t.y)).r), dU=lin(texture2D(tDepth,uv+vec2(0.,t.y)).r);
      float m=max(max(dL,dR),max(dD,dU));
      /* Runde 468 (Nutzer: Linien quer über die Straße zum Horizont hin): on a flat street seen flat, each pixel row lies a few % farther than
         the one below - from ~300 m on that alone (and the rounding of the depth) passed the "neighbour 7 % farther" test and drew lines
         across. Now the depth step counts only where it leaves the plane: 1/depth of a plane changes evenly across the screen, so
         2/d0 - 1/dA - 1/dB is ~0 on any flat face and large at a silhouette */
      float pk=max(2.0/d0-1.0/dL-1.0/dR,2.0/d0-1.0/dD-1.0/dU)*d0;
      /* Runde 485 (Nutzer, Handy, von oben weit herausgezoomt und flacher geneigt: Moiré-Streifen über Straßen und Dächer): in the isometric view
         a neighbour 1.2 m farther made a line - but zoomed out each pixel row of a sloping face (ground, roof) lies 1-1.5 m farther than the
         next, so rows flipped across the test. Orthographic depth is linear on a plane: the step must leave the plane (second difference) */
      float po=max(dL+dR-2.0*d0,dD+dU-2.0*d0);
      e=uOrtho>0.5?clamp((min(m-d0,po)-1.2)*0.5,0.0,1.0):clamp((pk-max(0.07,6.0*hxDq/uNear*d0))*6.0,0.0,1.0); // isometric: depth steps in metres
    }
    if(uHasDepth>0.5&&uOrtho<0.5){float dz=lin(texture2D(tDepth,uv).r);e*=1.0-smoothstep(350.0,900.0,dz);} // no outlines far away (stripes at the horizon)
    col*=1.0-uEdge*0.6*e;
    // pixel-art look for houses (like hand-drawn sprites): a dark 1-px line where a face meets a clearly brighter one,
    // and a light rim along upper edges (roof edges, eaves, parapets) where the pixel above lies much farther away
    {
      float l0=dot(raw,vec3(0.299,0.587,0.114));
      float lm=max(max(dot(texture2D(tColor,uv-vec2(t.x,0.)).rgb,vec3(0.299,0.587,0.114)),dot(texture2D(tColor,uv+vec2(t.x,0.)).rgb,vec3(0.299,0.587,0.114))),
                   max(dot(texture2D(tColor,uv-vec2(0.,t.y)).rgb,vec3(0.299,0.587,0.114)),dot(texture2D(tColor,uv+vec2(0.,t.y)).rgb,vec3(0.299,0.587,0.114))));
      float crease=clamp((lm-l0-0.16)*4.0,0.0,1.0);
      { float ga=max(max(max(texture2D(tColor,uv-vec2(t.x,0.)).a,texture2D(tColor,uv+vec2(t.x,0.)).a),max(texture2D(tColor,uv-vec2(0.,t.y)).a,texture2D(tColor,uv+vec2(0.,t.y)).a)),texture2D(tColor,uv).a);
        if(ga<0.75) crease=0.0; } /* Runde 283: all five pixels flat ground - no frame round markings */
      if(uHasDepth>0.5&&uOrtho<0.5){float dz=lin(texture2D(tDepth,uv).r);crease*=1.0-smoothstep(350.0,900.0,dz);}
      col*=1.0-uEdge*0.45*crease;
      if(uHasDepth>0.5){
        float d0=lin(texture2D(tDepth,uv).r),du=lin(texture2D(tDepth,uv+vec2(0.,t.y)).r);
        float dd=lin(texture2D(tDepth,uv-vec2(0.,t.y)).r), rk=(2.0/d0-1.0/dd-1.0/du)*d0; // Runde 468: off the plane, not just farther
        float rim=uOrtho>0.5?clamp((min(du-d0,du+dd-2.0*d0)-2.0)*0.4,0.0,1.0): /* Runde 485: off the plane, as above */clamp((min((du-d0)/d0,rk)-max(0.12,6.0*hxDq/uNear*d0))*5.0,0.0,1.0);
        if(d0>300.0) rim=0.0;
        col=mix(col,min(col*1.28+0.06,vec3(1.0)),uEdge*0.7*rim);
      }
    }
    if(uSin>0.001){
      float sl=dot(raw*uTint,vec3(0.299,0.587,0.114));
      sl=clamp((sl-0.45)*1.7+0.5+bd*0.12,0.0,1.0);
      float q=floor(sl*3.0+0.5)/3.0;
      bool red=raw.r>0.22&&raw.r>raw.g*2.0&&raw.r>raw.b*2.0;
      vec3 sc=red?vec3(0.86,0.05,0.07):vec3(q);
      sc*=1.0-e;
      col=mix(col,sc,uSin);
    }
    if(uMx>0.001){ // Matrix (Runde 58): glyphs live on the surfaces in world space - on walls they fall down, on floors, streets and
      // roofs they stream along towards the camera; edges glow. World position from the depth image, the face direction from the neighbours.
      float dC=texture2D(tDepth,uv).r; vec3 mxc;
      if(uHasDepth<0.5||dC>0.99999){ mxc=uMxB*0.03; } // sky: dark (the scene fills with code as the world loads)
      else {
        vec3 w=wpos(uv,dC), wl=wpos(uv-vec2(t.x,0.),texture2D(tDepth,uv-vec2(t.x,0.)).r), wr=wpos(uv+vec2(t.x,0.),texture2D(tDepth,uv+vec2(t.x,0.)).r);
        vec3 wd=wpos(uv-vec2(0.,t.y),texture2D(tDepth,uv-vec2(0.,t.y)).r), wu=wpos(uv+vec2(0.,t.y),texture2D(tDepth,uv+vec2(0.,t.y)).r);
        vec3 ex=length(wr-w)<length(w-wl)?wr-w:w-wl, ey=length(wu-w)<length(w-wd)?wu-w:w-wd; vec3 n=normalize(cross(ex,ey)+1e-6);
        float dist=length(w-uCamPos), ps=uOrtho>0.5?uPxO:dist*uPxW;
        // edges: a jump to ONE side (silhouette, step) or a fold between faces; a jump to both sides is a single pixel of a
        // see-through house or a sprite fringe - no edge there (else the dissolving house sparkled bright)
        // Runde 59: outer edges only - this pixel lies in front and a neighbour clearly behind it (silhouette against what is
        // behind or the sky); measured in view distance (robust against the coarse depth of phones), one-sided (a slope is not an edge)
        float z0=lin(dC), zL=lin(texture2D(tDepth,uv-vec2(t.x,0.)).r), zR=lin(texture2D(tDepth,uv+vec2(t.x,0.)).r), zD=lin(texture2D(tDepth,uv-vec2(0.,t.y)).r), zU=lin(texture2D(tDepth,uv+vec2(0.,t.y)).r);
        float jx=max(zL,zR)-z0, kx=z0-min(zL,zR), jy=max(zD,zU)-z0, ky=z0-min(zD,zU), th=uOrtho>0.5?1.5:z0*0.08;
        float crease=((jx>th&&jx>kx*4.0)||(jy>th&&jy>ky*4.0))?1.0:0.0;
        if(uOrtho<0.5&&max(2.0/z0-1.0/zL-1.0/zR,2.0/z0-1.0/zD-1.0/zU)*z0<max(0.08,6.0*hxDq/uNear*z0)) crease=0.0; // Runde 468: a flat street far away is no edge (white lines across)
        vec2 q; float pid;
        vec3 wF=uFine>1.5?wpos(vUv,dC):w; // Runde 466: while loading the post pass runs finer than the render pixels - glyphs sit on the finer grid
        if(abs(n.y)>0.7){ q=vec2(dot(wF.xz,uFlow.yx*vec2(-1.,1.)),dot(wF.xz,uFlow)); pid=floor(w.y*2.0); } // floor/roof: streams run towards the camera
        else { vec2 tg=normalize(vec2(-n.z,n.x)+1e-6); q=vec2(dot(wF.xz,tg),wF.y); pid=floor(dot(w.xz,normalize(n.xz+1e-6)))+floor(atan(n.z,n.x)*2.0)*37.0; } // wall: columns fall down
        float cs=uFine>1.5?max(0.25,exp2(ceil(log2(ps/uFine*9.0)))):max(0.55,exp2(ceil(log2(ps*5.0))));                   // a glyph at least 5 render pixels tall; coarser far away (no shimmer)
        vec2 cell=floor(q/cs), lp=fract(q/cs);
        float h1=fract(sin(cell.x*12.9898+pid*78.233)*43758.5), rate=(1.4+h1*2.6)*0.55/cs;
        float dy=mod(cell.y+uTime*rate*cs/0.55+h1*61.0,26.0);           // 0 at the falling head, growing upwards behind it
        float trail=exp(-dy*0.22);
        float gi=floor(fract(sin(dot(cell,vec2(41.3,289.1))+pid*3.1+floor(uTime*(dy<1.0?9.0:0.6+h1)))*9573.1)*16.0);
        vec2 gq=floor(vec2(lp.x,1.0-lp.y)*8.0);
        float gp=texture2D(tGlyph,vec2((gi*8.0+gq.x+0.5)/128.0,1.0-(gq.y+0.5)/8.0)).r;
        float cl=dot(raw*uTint,vec3(0.299,0.587,0.114)), eg=crease*(1.0-smoothstep(250.0,700.0,dist));
        float lev=(0.12+0.4*clamp(cl,0.0,1.0))*(0.22+1.5*trail);
        vec3 cB=uMxB,cA=uMxA; if(uMxRb>0.5){ float hu=fract(cell.x*0.031+pid*0.07+uTime*0.05); cB=clamp(abs(fract(hu+vec3(0.,.333,.667))*6.0-3.0)-1.0,0.0,1.0); cA=mix(cB,vec3(1.0),0.6); }
        vec3 g=mix(cB,cA,clamp(trail*1.3-0.25,0.0,1.0))*lev*gp;
        mxc=g+cB*(0.06*cl)+mix(cB,cA,0.6)*eg*0.85;                      // glyphs + faint surface glow + bright edges
        mxc*=1.0-smoothstep(500.0,1400.0,dist)*0.7;                     // distance: darker
      }
      col=mix(col,mxc,uMx);
    }
    /* Runde 519/520: pencil sketch - outlines only, drawn by hand: thicker in front, running on past the corners by different lengths,
       a slight wobble 4 times a second; the faces stay flat (paper, or a few flat tones / muted colours - uFill). Runde 520 (Nutzer,
       Handy weit herausgezoomt: "alles ein großes Gematsche"): no hatching, no colour edges (windows, markings) - only the shape */
    if(uSketch>0.001){
      vec2 fc=gl_FragCoord.xy;
      float bo=1.7; // Runde 521: the wobble stays put (4 times a second made the whole picture twitch)
      vec3 rawZ=raw;
      if(uHasDepth>0.5){ // a single pixel of the screen-door raster of a see-through object: the face behind it (its neighbour) instead
        float z0=lin(texture2D(tDepthH,uv).r),zl=lin(texture2D(tDepthH,uv-vec2(t.x,0.)).r),zr=lin(texture2D(tDepthH,uv+vec2(t.x,0.)).r),zd=lin(texture2D(tDepthH,uv-vec2(0.,t.y)).r),zu=lin(texture2D(tDepthH,uv+vec2(0.,t.y)).r);
        float th=uOrtho>0.5?1.5:0.05*z0;
        if(abs(zl-z0)>th&&abs(zr-z0)>th&&abs(zd-z0)>th&&abs(zu-z0)>th) rawZ=texture2D(tColor,uv+vec2(t.x,0.)).rgb; }
      bool sky=uHasDepth>0.5&&texture2D(tDepthH,uv).r>0.99999;
      vec3 paper=uPaper*(0.97+0.03*vn(fc*0.03)); // Runde 523: soft paper only - the per-pixel grain made small dots everywhere
      vec3 fill=paper;
      if(!sky){
        // the face's tone from the pixel and its four neighbours: windows and small marks melt into the wall (flat faces)
        vec3 av=rawZ*2.0; // Runde 521: wider (two pixels each way) - tile, brick and paving patterns melt into one tone
        for(int i=0;i<8;i++){ vec2 o=i==0?vec2(1.,0.):i==1?vec2(-1.,0.):i==2?vec2(0.,1.):i==3?vec2(0.,-1.):i==4?vec2(2.,1.):i==5?vec2(-2.,-1.):i==6?vec2(-1.,2.):vec2(1.,-2.); av+=texture2D(tColor,uv+o*t).rgb; }
        av/=10.0;
        float L=dot(av,vec3(0.299,0.587,0.114));
        if(uFill>0.5&&uFill<1.5){ float q=floor(clamp((L-0.12)*1.4,0.0,1.0)*3.0+0.5)/3.0; fill=paper*mix(0.74,1.0,q); }          // 1: three flat greys
        else if(uFill>1.5){ vec3 w=clamp(av/max(L,0.08)*0.9,0.0,1.0); fill=paper*mix(vec3(1.0),w,0.14); }   // 2: a light tint of the hue only - Runde 522: no brightness, so tile and paving patterns vanish
      }
      if(uStr>0.5&&!sky){ float ka=0.0; for(int i=0;i<5;i++){ vec2 o=i==0?vec2(0.):i==1?vec2(.5,0.):i==2?vec2(-.5,0.):i==3?vec2(0.,.5):vec2(0.,-.5); float a=texture2D(tColor,uv+o*t).a; ka+=a>0.53&&a<0.59?1.0:0.0; } fill*=mix(vec3(1.0),vec3(0.885,0.888,0.9),ka/5.0); } /* Runde 621 */
      /* Runde 523 (Nutzer, Handy: "die Linien können noch sehr viel feiner sein"): a line was a whole render pixel (pixel size 2 = 5-6 phone
         pixels). The post pass now runs on a finer grid (twice the render pixels) and draws each stroke as a thin line through the edge
         pixel's centre, across the edge direction; the wobble moves whole render pixels (stays connected) */
      vec2 rp=vUv*uRes;
      vec2 jt=(vec2(vn(floor(rp)*0.05+bo),vn(floor(rp)*0.05+bo+9.0))-0.5)*t*1.3*uJit;
      vec2 ue=vUv+jt;
      vec4 E0=texture2D(tEdge,ue);
      vec2 fp=fract(ue*uRes)-0.5;                                   // where this screen pixel lies inside the render pixel (-0.5..0.5)
      float str0=E0.a<0.5?1.0:0.0, near=1.0-smoothstep(8.0,70.0,(E0.a-0.5*(1.0-str0))/0.49*150.0); // Runde 525: line flag + depth
      float hw=(0.5+0.6*uThick*near)/max(uFine,1.0), aa=0.8/max(uFine,1.0); // half width: about one screen pixel, a little more in front
      vec2 g0=E0.gb*2.0-1.0;
      float dl0=uFine>1.5?abs(dot(fp,g0)):0.0;
      float lineW=E0.r*(1.0-smoothstep(hw,hw+aa,dl0))*mix(0.55,1.0,near)*mix(0.4,1.0,str0);
      float ov=0.0;
      for(int i=0;i<4;i++){ // overshoot: a line runs on past the corner along its own direction
        vec2 dir=i==0?vec2(1.0,0.0):i==1?vec2(0.0,1.0):i==2?vec2(0.7071,0.7071):vec2(0.7071,-0.7071);
        float dp=uFine>1.5?abs(dot(fp,vec2(-dir.y,dir.x))):0.0;
        float thin=1.0-smoothstep(hw,hw+aa,dp);
        for(int k=0;k<6;k++){
          float dist=float(k/2+1)*1.6;
          float sg=mod(float(k),2.0)<0.5?1.0:-1.0;
          vec2 su=ue+dir*sg*dist*t;
          vec4 S=texture2D(tEdge,su);
          vec2 g=S.gb*2.0-1.0;
          float match=smoothstep(0.9,0.985,abs(dot(vec2(-g.y,g.x),dir)));
          float lenT=1.0+4.5*hsh(floor(su*uRes)+3.1);
          /* Runde 607 (Nutzer: Überstand vor allem an Gebäuden, bei Bäumen nur ganz selten): share of strokes that run on - uOvB on a building
             (alpha 0.875, see bldMat), uOvO elsewhere; chosen per 12-pixel patch so a line keeps it whole */
          float ca=texture2D(tColor,su).a; float ok=hsh(floor(su*uRes/12.0)+7.7)<((ca>0.8&&ca<0.95)?uOvB:uOvO)?1.0:0.0;
          ov=max(ov,S.r*match*step(dist,lenT)*(1.0-dist/7.5)*thin*step(S.a,0.5)*ok); // only real lines run on past corners
        }
      }
      float line=clamp(max(lineW,ov*uOver*mix(0.5,1.0,near)),0.0,1.0);
      col=mix(col,mix(fill,uPen,clamp(line*0.75,0.0,1.0)),uSketch); // Runde 521: a lighter stroke
    }
    if(uVeil>0.001){ // loading veil (Runde 59): the classic screen rain over everything, strongest at the very start
      float vc=uFine>1.5?9.0:6.0; vec2 pxV=uFine>1.5?floor(vUv*uRes*uFine):px, cell=floor(pxV/vc), lp=floor(mod(pxV,vc));
      float h1=fract(sin(cell.x*12.9898)*43758.5), rows=uRes.y*max(uFine,1.0)/vc, head=fract(uTime*(0.35+h1*0.6)*0.18+h1*7.0)*(rows+18.0)-9.0;
      float dy=head-(rows-cell.y), tr=dy>=0.0?exp(-dy*0.2):0.0;
      float gi=floor(fract(sin(dot(cell,vec2(41.3,289.1))+floor(uTime*(dy>=0.0&&dy<1.0?9.0:1.5)))*9573.1)*16.0);
      vec2 gq=floor((lp+0.5)/vc*8.0); float gp=texture2D(tGlyph,vec2((gi*8.0+gq.x+0.5)/128.0,1.0-(gq.y+0.5)/8.0)).r;
      vec3 vB=uMxB,vA=uMxA; if(uMxRb>0.5){ float hu=fract(cell.x*0.031+uTime*0.05); vB=clamp(abs(fract(hu+vec3(0.,.333,.667))*6.0-3.0)-1.0,0.0,1.0); vA=mix(vB,vec3(1.0),0.6); }
      vec3 vg=mix(vB,vA,clamp(tr*1.3-0.25,0.0,1.0))*gp*(0.12+1.3*tr);
      col=col*(1.0-0.6*uVeil)+vg*uVeil;
    }
    gl_FragColor=vec4(col,1.0);
  }`,
  depthTest: false, depthWrite: false });
const postScene = new THREE.Scene(), postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
postScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), post));
/* Runde 519: edge pass for the drawing styles, at render-pixel size: line strength (r), line direction (gb), depth / 150 (a). Edges from a
   depth step that leaves the plane (silhouette, Runde 468), a fold of the faces (roof ridges, house corners - second difference of 1/depth,
   in the isometric view of the depth itself, which is linear there) and a colour step */
const edgeMat = new THREE.ShaderMaterial({
  uniforms: { tColor: { value: null }, tDepth: { value: dummy }, uRes: { value: new THREE.Vector2(1, 1) }, uNear: { value: .5 }, uFar: { value: 5000 }, uOrtho: { value: 0 }, uHasDepth: { value: hasDepth ? 1 : 0 }, uPx: { value: 0 }, uStr: hxStr },
  vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
  fragmentShader: `
  /* Runde 522 (Nutzer, Handy: Querstreifen überall, am PC nicht): a sampler without precision is lowp - many phone chips then read the depth with
     ~11 bits (half floats) and every flat face turned into rows of folds. highp for the depth; the fold thresholds also stay above the noise
     of a 16-bit depth (uDq) */
  uniform sampler2D tColor;uniform highp sampler2D tDepth;uniform vec2 uRes;uniform float uStr,uNear,uFar,uOrtho,uHasDepth,uPx;
  float Rk(vec2 q,float e0){float a=texture2D(tColor,q).a;return a<0.41||a>0.59?e0:(a>0.53||a<0.47?1.0:0.0);}varying vec2 vUv; /* Runde 621: road (1) or other ground (0) */
  const float uDq=1.0/65536.0;
  float lin(float d){if(uOrtho>0.5)return uNear+d*(uFar-uNear);float z=d*2.0-1.0;return (2.0*uNear*uFar)/(uFar+uNear-z*(uFar-uNear));}
  float D(vec2 uv){return lin(texture2D(tDepth,uv).r);}
  float Lu(vec2 uv){return dot(texture2D(tColor,uv).rgb,vec3(0.299,0.587,0.114));}
  void main(){
    vec2 t=1.0/uRes;vec2 uv=vUv;
    vec3 c0=texture2D(tColor,uv).rgb,cr=texture2D(tColor,uv+vec2(t.x,0.)).rgb,cu=texture2D(tColor,uv+vec2(0.,t.y)).rgb;
    float d0=1.0,dl=1.0,dr=1.0,dd=1.0,du=1.0;
    if(uHasDepth>0.5){
      d0=D(uv);dl=D(uv-vec2(t.x,0.));dr=D(uv+vec2(t.x,0.));dd=D(uv-vec2(0.,t.y));du=D(uv+vec2(0.,t.y));
      /* the screen-door raster of a see-through object (single pixels): a neighbour that sticks out while the pixel two away lies on this
         face again counts as this face - else every ground pixel beside a raster dot became a fold */
      float th=uOrtho>0.5?1.5:0.05*d0;
      if(abs(dl-d0)>th&&abs(D(uv-vec2(2.0*t.x,0.))-d0)<th) dl=d0;
      if(abs(dr-d0)>th&&abs(D(uv+vec2(2.0*t.x,0.))-d0)<th){ dr=d0; cr=c0; }
      if(abs(dd-d0)>th&&abs(D(uv-vec2(0.,2.0*t.y))-d0)<th) dd=d0;
      if(abs(du-d0)>th&&abs(D(uv+vec2(0.,2.0*t.y))-d0)<th){ du=d0; cu=c0; }
    }
    vec2 g=vec2(Lu(uv+vec2(t.x,0.))-Lu(uv-vec2(t.x,0.)),Lu(uv+vec2(0.,t.y))-Lu(uv-vec2(0.,t.y)));
    float e=0.0,da=0.0;
    if(uHasDepth>0.5){
      float r0=texture2D(tDepth,uv).r;
      float m=max(max(dl,dr),max(dd,du)),eS,eC;
      if(uOrtho>0.5){
        float po=max(dl+dr-2.0*d0,dd+du-2.0*d0);
        float dq=uDq*(uFar-uNear),ts=max(max(1.2,3.0*uPx),8.0*dq),tc=max(max(0.35,1.4*uPx),6.0*dq); // Runde 525: folds a bit coarser (less clutter in crowns) // zoomed out a pixel spans metres: only steps and folds that are large for it
        eS=clamp((min(m-d0,po)-ts)/ts*2.0,0.0,1.0);
        float lap=abs(dl+dr-2.0*d0)+abs(dd+du-2.0*d0);
        eC=clamp((lap-tc)/tc,0.0,1.0);
      } else {
        float pk=max(2.0/d0-1.0/dl-1.0/dr,2.0/d0-1.0/dd-1.0/du)*d0;
        eS=clamp(((m-d0)/d0-0.05)*7.0,0.0,1.0)*clamp((pk-0.04)*20.0,0.0,1.0);
        float i0=1.0/d0;
        float lap=abs(1.0/dl+1.0/dr-2.0*i0)+abs(1.0/dd+1.0/du-2.0*i0);
        float tq=max(0.02,6.0*uDq/uNear*d0); // 16-bit depth noise in 1/depth, relative; Runde 525: 0.012 -> 0.02 (less clutter in crowns and figures)
        eC=clamp((lap/i0-tq)/tq*0.5,0.0,1.0);
        da=d0;
      }
      /* Runde 521 (Nutzer, Handy, von oben nah: "alles voll mit Querlinien"): no colour edges at all - roof tiles, brick and paving patterns
         each became a line; only the shape (steps and folds of the depth) is drawn */
      e=max(eS,eC*0.85);
      if(r0>0.99999) e=0.0;
      { float th=uOrtho>0.5?1.5:0.05*d0; // the screen-door raster of see-through objects (every other pixel) is no line: depth jumps to all four sides
        if(abs(dl-d0)>th&&abs(dr-d0)>th&&abs(dd-d0)>th&&abs(du-d0)>th) e=0.0; }
      if(uOrtho<0.5) e*=1.0-smoothstep(350.0,900.0,d0); // no outlines far away (stripes at the horizon)
      g+=vec2(dr-dl,du-dd)/d0*6.0;
    }
    /* Runde 621: a line where asphalt or a marking meets other flat ground (both carry a ground mark; anything standing on it has none) */
    if(uStr>0.5&&e<0.3){ float a0=texture2D(tColor,uv).a; if(a0>0.41&&a0<0.59){ float k0=a0>0.53||a0<0.47?1.0:0.0;
      float kl=Rk(uv-vec2(t.x,0.),k0),kr=Rk(uv+vec2(t.x,0.),k0),kd=Rk(uv-vec2(0.,t.y),k0),ku=Rk(uv+vec2(0.,t.y),k0);
      if(abs(kl-k0)+abs(kr-k0)+abs(kd-k0)+abs(ku-k0)>0.5){
        g=vec2(kr-kl,ku-kd)*2.0+vec2(Rk(uv+t,k0)-Rk(uv+vec2(-t.x,t.y),k0)+Rk(uv+vec2(t.x,-t.y),k0)-Rk(uv-t,k0),Rk(uv+t,k0)-Rk(uv+vec2(t.x,-t.y),k0)+Rk(uv+vec2(-t.x,t.y),k0)-Rk(uv-t,k0));
        e=max(e,uOrtho>0.5?0.8*(1.0-smoothstep(1.0,2.5,uPx)):0.8*(1.0-smoothstep(90.0,220.0,d0))); } } }
    float gl=length(g); g=gl>1e-5?g/gl:vec2(0.0);
    if(uOrtho>0.5) da=uPx*60.0; // isometric: a pixel's size stands for the distance - zoomed out the lines get thinner
    gl_FragColor=vec4(e,g*0.5+0.5,clamp(da/150.0,0.0,1.0));
  }`,
  depthTest: false, depthWrite: false });
const edgeScene = new THREE.Scene(); edgeScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), edgeMat));
/* Runde 524 (Nutzer: "viele Linien sehen doppelt aus"): an edge marks a pixel on each side of it - a thinning pass keeps only the stronger
   one across the edge (non-maximum suppression), so strokes and overshoots are one pixel row */
const thinMat = new THREE.ShaderMaterial({ uniforms: { tEdge: { value: null }, uRes: { value: new THREE.Vector2(1, 1) } },
  vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
  fragmentShader: `uniform sampler2D tEdge;uniform vec2 uRes;varying vec2 vUv;
  void main(){ vec2 t=1.0/uRes; vec4 E=texture2D(tEdge,vUv); vec2 g=E.gb*2.0-1.0;
    float a=texture2D(tEdge,vUv+g*t).r, b=texture2D(tEdge,vUv-g*t).r;
    if(E.r<a||E.r<=b&&b>0.0) E.r=0.0;
    /* Runde 525 (Nutzer: bei Bäumen, Autos, Menschen kreuzen sich zu viele Linien - Krisseln): a stroke counts as a line only where it goes
       on to both sides along its direction; short bits (crowns, cars, figures) are drawn faint and get no overshoot. Flag in alpha:
       below 0.5 = line, the depth is kept in the rest */
    vec2 tg=vec2(-g.y,g.x); bool str=texture2D(tEdge,vUv+tg*t).r>0.25&&texture2D(tEdge,vUv-tg*t).r>0.25;
    E.a=clamp(E.a,0.0,1.0)*0.49+(str?0.0:0.5);
    gl_FragColor=E; }`, depthTest: false, depthWrite: false });
const thinScene = new THREE.Scene(); thinScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), thinMat));
let rtE = null, rtE2 = null;

let rt = null, userPx = store.get('hx.px') || 3, pxSize = userPx;
/* Runde 286 (smoother edges at no cost): a block is a WHOLE number of device pixels (pxSize * devicePixelRatio rounded; at 125 %
   scaling the browser used to make blocks 3 and 4 pixels wide by turns, which looked jagged and wobbled when moving). The canvas has one
   spare block on every side; the isometric camera moves in whole blocks (no shimmer) and the rest of its move shifts the finished
   picture by device pixels (smooth, see isoShift) - the spare blocks keep the edges filled. */
let blkDev = 1, blkCss = 1, isoSh = '';
/* Runde 466 (Nutzer: die Lade-Matrix viel feiner und schärfer): while the loading Matrix shows, the canvas gets more pixels (up to the
   device pixels, at most ~2.2 MP) and the post pass draws the glyphs on that finer grid; the scene itself stays at the block size */
const FINE = { k: 1, on: 1, w: 1, h: 1 };
function fineSet(on, km) { const f = on ? Math.min(FINE.k, km || 99) : 1; /* Runde 523: km - the pencil sketch needs at most 2 */ if (f === FINE.on) return; FINE.on = f; renderer.setSize(FINE.w * f, FINE.h * f, false); post.uniforms.uFine.value = f; }
/* Runde 489: snapping the chase camera to whole render pixels (counted at the depth of the figure, rest as a shift of the picture, as
   the isometric camera does) was tried and dropped - standing still it was calmer, walking forward the whole picture jumped by pixels
   (measured: 13 times more back-and-forth changes per screen pixel) */
function makeRT() {
  const host = view.parentElement, dpr = devicePixelRatio || 1;
  const w = Math.max(1, (host ? host.clientWidth : innerWidth) | 0), h = Math.max(1, (host ? host.clientHeight : innerHeight) | 0);
  blkDev = Math.max(1, Math.round(pxSize * dpr)); blkCss = blkDev / dpr;
  const rw = Math.ceil(w / blkCss) + 2, rh = Math.ceil(h / blkCss) + 2;
  Object.assign(view.style, { left: -blkCss + 'px', top: -blkCss + 'px', right: 'auto', bottom: 'auto', width: rw * blkCss + 'px', height: rh * blkCss + 'px' });
  isoSh = ''; view.style.transform = '';
  /* Runde 129 (more fps): the post pass (palette, edges, Matrix) used to run for every screen pixel (x1.25 DPR) although it rounds
     to the block grid anyway - every pixel of a block got the same result. Now the canvas is exactly as large as the render target
     and the browser enlarges it without smoothing (#view image-rendering:pixelated): same picture, post work / (pxSize*1.25)^2 */
  renderer.setSize(rw, rh, false);
  camera.aspect = rw / rh; camera.updateProjectionMatrix(); fitIso();
  if (rt) { rt.dispose(); if (rt.depthTexture) rt.depthTexture.dispose(); }
  /* Runde 489 (Nutzer, Bielefeld Queller Straße: "der Rand von der Straße, die da quer von links kommt, flimmert - die Zacken laufen dran
     entlang"): the edges of laid pieces (carriageways, paths over the grid ground), walls and cars are edges of triangles - each render pixel
     was in or out, a slanted edge a staircase that ran along it with every turn. With 4 samples per render pixel (WebGL2) a pixel the edge
     crosses gets the share of each side, the edge moves smoothly; the shader borders inside the ground (Runde 487) did this already */
  const MSAA = renderer.capabilities.isWebGL2 && THREE.WebGLMultisampleRenderTarget ? 4 : 0;
  rt = MSAA ? new THREE.WebGLMultisampleRenderTarget(rw, rh, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, format: THREE.RGBAFormat, depthBuffer: true, stencilBuffer: false }) : new THREE.WebGLRenderTarget(rw, rh, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, format: THREE.RGBAFormat, depthBuffer: true, stencilBuffer: false });
  if (MSAA) rt.samples = MSAA;
  if (hasDepth) { rt.depthTexture = new THREE.DepthTexture(rw, rh); rt.depthTexture.type = THREE.UnsignedIntType; } // 24-bit depth: no striping between flat ground layers
  FINE.k = Math.max(1, Math.min(blkDev, Math.floor(Math.sqrt(2.2e6 / (rw * rh))))); FINE.on = 1; FINE.w = rw; FINE.h = rh; post.uniforms.uFine.value = 1;
  hxRH.value = rh; HXRS.value.set(rw, rh); post.uniforms.tColor.value = rt.texture; post.uniforms.tDepth.value = hasDepth ? rt.depthTexture : dummy; post.uniforms.uRes.value.set(rw, rh);
  if (rtE) rtE.dispose(); // Runde 519: edge image of the drawing styles
  rtE = new THREE.WebGLRenderTarget(rw, rh, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, format: THREE.RGBAFormat, depthBuffer: false, stencilBuffer: false });
  if (rtE2) rtE2.dispose(); rtE2 = rtE.clone(); thinMat.uniforms.tEdge.value = rtE.texture; thinMat.uniforms.uRes.value.set(rw, rh);
  post.uniforms.tEdge.value = rtE2.texture; post.uniforms.tDepthH.value = hasDepth ? rt.depthTexture : dummy; edgeMat.uniforms.tColor.value = rt.texture; edgeMat.uniforms.tDepth.value = hasDepth ? rt.depthTexture : dummy; edgeMat.uniforms.uRes.value.set(rw, rh);
}
addEventListener('resize', makeRT);
/* Runde 354 (Nutzer, Handy: ditch banks see-through, not reproducible on the PC): a line under the version in the settings with what the
   device's graphics really use - WebGL version, chip, depth of the picture, precision of the pixel shaders - to compare phone and PC */
{ const gl = renderer.getContext(), di = gl.getExtension('WEBGL_debug_renderer_info'), hp = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
  const chip = di ? gl.getParameter(di.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER), info = (renderer.capabilities.isWebGL2 ? 'WebGL2' : 'WebGL1') + ' · ' + ((String(chip).match(/ANGLE \([^,]*, ([^,(]*)/) || [])[1] || String(chip)).trim().slice(0, 48)
    + ' · Tiefe ' + (hasDepth ? (renderer.capabilities.isWebGL2 ? '24' : 'Tex') : '16') + ' · hp ' + (hp && hp.precision ? hp.precision : 0);
  window.HX_GPU = info; const el = document.createElement('div'); el.id = 'hxGpu'; el.style.cssText = 'font-size:10px;opacity:.5;margin:-4px 0 6px'; el.textContent = info;
  const h3 = $('hxVer') && $('hxVer').closest('h3'); if (h3) h3.after(el); }

/* ================================================================ moods */
const GRAY = ['#000000', '#1a1a1a', '#333333', '#4d4d4d', '#666666', '#808080', '#999999', '#b3b3b3', '#cccccc', '#e6e6e6', '#ffffff', '#000000'];
const MOODS = [
 { id: 'spielzeug', name: 'Spielzeugstadt', hint: 'Bunt, sonnig, klare Kanten', sky: '#8fcff2', fog: '#bfe4f5', fogD: .0045, hs: '#f4fbff', hg: '#c4b49a', hi: .9, sun: '#fff6e0', si: .95, dir: [.45, .8, .35], glass: '#3f6a9a', glow: '#000000', stars: 0, lamp: 0, disc: '#fffbe8', orb: '#ffcf3c', tint: '#fbfbff', sat: 1.35, con: 1.1, ps: 0, dith: 0, sin: 0, edge: .8, pal: GRAY, sw: ['#e8873a', '#3a6fc0', '#f2c43c', '#3f9a5a', '#d8443a', '#8fcff2'] },
 { id: 'original', name: 'Original', hint: 'Echte Farben, keine Palette', sky: '#a8c8e0', fog: '#c4d6e2', fogD: .0055, hs: '#e6f0ff', hg: '#b8ae9c', hi: .8, sun: '#ffffff', si: .85, dir: [.4, .85, .3], glass: '#46566a', glow: '#000000', stars: 0, lamp: 0, disc: '#fffbe8', orb: '#ffcf3c', tint: '#ffffff', sat: 1, con: 1, ps: 0, dith: 0, sin: 0, edge: .35, pal: GRAY, sw: ['#e8e2d5', '#9e5846', '#4a4e54', '#6f8a4a', '#7fa6b8', '#d9c48f'] },
 { id: 'morgen', name: 'Morgendunst', hint: '6 bis 10 Uhr', sky: '#c9d6dc', fog: '#c9d6dc', fogD: .011, hs: '#dbe6ee', hg: '#7d7a68', hi: .8, sun: '#ffd9b8', si: .7, dir: [-.6, .35, .5], glass: '#56606c', glow: '#000000', stars: 0, lamp: 0, disc: '#fff1dc', orb: '#ffc35c', tint: '#f2f2f5', sat: .85, con: .95, ps: .5, dith: .06, sin: 0, edge: .45,
  pal: ['#1f2a3a', '#3b4a5e', '#5d6f84', '#8aa0b2', '#c3d1d8', '#eef0ea', '#f1c9a8', '#d99a7c', '#9c6b5c', '#6b7a52', '#9db07a', '#d8d3b5'] },
 { id: 'mittag', name: 'Sommermittag', hint: '10 bis 17 Uhr', sky: '#9ec3d6', fog: '#b9d3dc', fogD: .007, hs: '#d6e8ff', hg: '#b0a080', hi: .7, sun: '#fff0d0', si: .95, dir: [.4, .85, .3], glass: '#3c4a5c', glow: '#000000', stars: 0, lamp: 0, disc: '#fffbe8', orb: '#ffcf3c', tint: '#fff8ea', sat: .92, con: 1.05, ps: .45, dith: .05, sin: 0, edge: .5,
  pal: ['#2b2622', '#4a4e54', '#6f6a5f', '#9e5846', '#c27c5a', '#e8e2d5', '#d9c48f', '#a8b06a', '#6f8a4a', '#3f5b3a', '#7fa6b8', '#b9d3dc'] },
 { id: 'gold', name: 'Goldene Stunde', hint: '17 bis 21 Uhr', sky: '#f0b27a', fog: '#e9a27a', fogD: .009, hs: '#ffcf9a', hg: '#5a3f5a', hi: .55, sun: '#ffb066', si: 1.05, dir: [.9, .22, -.3], glass: '#5a4a50', glow: '#6a5030', stars: 0, lamp: .5, disc: '#ffe2a0', orb: '#fff0a0', tint: '#ffe8d0', sat: 1.05, con: 1.05, ps: .55, dith: .07, sin: 0, edge: .5,
  pal: ['#24182a', '#4a2c3f', '#7a3d48', '#b5574a', '#e08a4f', '#f5c56b', '#fbe7b5', '#8c6a8f', '#5a5f8a', '#3d6b5a', '#a3a35a', '#d9a07a'] },
 { id: 'nacht', name: 'Sternennacht', hint: '21 bis 6 Uhr', sky: '#0d1838', fog: '#13204a', fogD: .01, hs: '#4a6ab8', hg: '#0a0c18', hi: .6, sun: '#9fb6ff', si: .35, dir: [-.4, .6, -.6], glass: '#1a2440', glow: '#ffd27a', stars: 1, lamp: 1.8, disc: '#f6e7b0', orb: '#ffe07a', tint: '#c8d4ff', sat: 1.1, con: 1.1, ps: .6, dith: .08, sin: 0, edge: .55,
  pal: ['#070b1f', '#0e1838', '#1b2c5c', '#2d4a8a', '#4a6fb8', '#8fb0e0', '#f6d36b', '#e8a53c', '#3a3d2a', '#1f3a3a', '#5a4a7a', '#c9d6ff'] },
 { id: 'nebel', name: 'Herbstnebel', hint: 'Regentag', sky: '#a9a99a', fog: '#a9a99a', fogD: .02, hs: '#c8c6b6', hg: '#5a4a3a', hi: .85, sun: '#e8dcc0', si: .35, dir: [.2, .7, .4], glass: '#5a5a58', glow: '#3a3020', stars: 0, lamp: .6, disc: '#d8d4c4', orb: '#ffb35c', tint: '#f0ead8', sat: .7, con: .95, ps: .6, dith: .05, sin: 0, edge: .4,
  pal: ['#2a2a26', '#43443c', '#5f5f52', '#7d7a68', '#9c977f', '#bdb8a3', '#dcd8c6', '#8a5a3a', '#b07a45', '#6b5a3a', '#5f6f5a', '#8e9e8a'] },
 { id: 'sincity', name: 'Sin City', hint: 'Schwarz-Weiß, nur Rot bleibt', sky: '#0b0b0b', fog: '#101010', fogD: .012, hs: '#ffffff', hg: '#222222', hi: .5, sun: '#ffffff', si: 1.15, dir: [-.5, .5, .7], glass: '#202020', glow: '#cccccc', stars: .7, lamp: 1.4, disc: '#ffffff', orb: '#ff1a1a', tint: '#ffffff', sat: 1, con: 1.3, ps: 0, dith: 0, sin: 1, edge: 1, pal: GRAY, sw: ['#000000', '#4d4d4d', '#9a9a9a', '#ffffff', '#d10f14'] },
 { id: 'matrix', name: 'Matrix', hint: 'Alles aus Zeichen – Farbe und Zeichen im Profil', sky: '#000000', fog: '#000000', fogD: .006, hs: '#ffffff', hg: '#444444', hi: .9, sun: '#ffffff', si: .9, dir: [.4, .8, .3], glass: '#101010', glow: '#000000', stars: 0, lamp: 0, disc: '#000000', orb: '#ffffff', tint: '#ffffff', sat: 0, con: 1.2, ps: 0, dith: 0, sin: 0, edge: 1, mx: 1, pal: GRAY, sw: ['#000000', '#003b12', '#00c853', '#c8ffd0'] },
 { id: 'handheld', name: 'Handheld', hint: '4 Grüntöne, grobes Raster', sky: '#9bbc0f', fog: '#8bac0f', fogD: .009, hs: '#ffffff', hg: '#555555', hi: .65, sun: '#ffffff', si: .9, dir: [.4, .8, .3], glass: '#306230', glow: '#000000', stars: 0, lamp: 0, disc: '#9bbc0f', orb: '#ffffff', tint: '#ffffff', sat: 0, con: 1.15, ps: 1, dith: .2, sin: 0, edge: .6,
  pal: ['#0f380f', '#306230', '#8bac0f', '#9bbc0f', '#0f380f', '#306230', '#8bac0f', '#9bbc0f', '#0f380f', '#306230', '#8bac0f', '#9bbc0f'], sw: ['#0f380f', '#306230', '#8bac0f', '#9bbc0f'] },
 /* Runde 519/520: pencil sketch - only the post pass changes (hand-drawn outlines, flat faces), px: pixel size 2 */
 { id: 'bleistift', name: 'Bleistift', hint: 'Handgezeichnete Umrisse auf Papier', sky: '#f4efe4', fog: '#f4efe4', fogD: .011, hs: '#ffffff', hg: '#6a6a6a', hi: .75, sun: '#ffffff', si: .95, dir: [.5, .75, .35], glass: '#5a5a5a', glow: '#8a8a8a', stars: 0, lamp: 0, disc: '#f4efe4', orb: '#ffd35c', tint: '#ffffff', sat: 1, con: 1, ps: 0, dith: 0, sin: 0, edge: 0, sketch: 1, fill: 2, thick: .3, over: 1, px: 2, pal: GRAY, sw: ['#f4efe4', '#e8c4a8', '#cfd9a8', '#b4cbd6', '#5c5c62', '#2e2e34'] }
];
/* Runde 696: the other worlds have their own light for the same hours */
{ const M = { west: { morgen: { sky: '#f0c9a4', fog: '#eccaa6', fogD: .006, hs: '#ffe6cc', hg: '#a8764e', sun: '#ffd0a0', si: .8, tint: '#fff2e2', sat: 1.05, ps: .3 },
      mittag: { sky: '#5fc4d0', fog: '#e6cfa4', fogD: .0042, hs: '#e8f6ff', hg: '#c89a66', hi: .72, sun: '#fff0cc', si: 1, tint: '#fff8ec', sat: 1.12, con: 1.06, ps: .28, dith: .04, pal: ['#2c1c16', '#54362a', '#85523a', '#b5523a', '#d88a52', '#f2e6cc', '#e8bc7e', '#c8a05e', '#7f9a56', '#48684a', '#5fa8b4', '#a8d8d8'] },
      gold: { sky: '#f8b87c', fog: '#f0c290', fogD: .005, hs: '#ffeacc', hg: '#b08a68', hi: 1.05, sun: '#ffd49c', si: 1, tint: '#fff4e6', sat: 1.05, ps: .12 },
      nacht: { sky: '#1c2a5a', fog: '#2c3a6c', fogD: .0065, hs: '#8fa6ee', hg: '#5a4668', hi: .84, sun: '#c0ccff', si: .5, tint: '#e0e2ff', ps: .35 } },
    mittel: { morgen: { fogD: .007, sat: 1 }, gold: { sky: '#f8bc88', fog: '#eec8a0', fogD: .005, hs: '#ffeed4', hg: '#a09a72', hi: 1.05, sun: '#ffdca8', si: 1, tint: '#fff6ea', sat: 1.05, ps: .12 }, mittag: { sky: '#8ccbe8', fog: '#c8e0e0', fogD: .005, hs: '#e2f0ff', hg: '#a8a478', hi: .74, si: 1, tint: '#fffaf0', sat: 1.1, con: 1.05, ps: .3, dith: .04, pal: ['#2a2420', '#4c4238', '#7a6a56', '#a8483a', '#cc7a4c', '#f4ead4', '#e6c878', '#b0c060', '#74a048', '#3f6a3c', '#6fa8c0', '#c0dce4'] },
      nacht: { sky: '#16244e', fog: '#24386a', fogD: .0075, hs: '#86a4ea', hg: '#3f4a5c', hi: 1, sun: '#bccaff', si: .5, tint: '#dce4ff', ps: .35 } },
    cyber: { nacht: { sky: '#101a26', fog: '#24323c', fogD: .0075, hs: '#ccd0d0', hg: '#5c5448', hi: 1.5, sun: '#ffd8b0', si: .35, glass: '#24303c', tint: '#fff8f0', sat: 1.12, con: 1.06, ps: .18, dith: .05, lamp: 1.5, pal: ['#0b0e14', '#1b222c', '#343c46', '#5a5f62', '#8c8a84', '#cfcabc', '#46b8cc', '#e8506a', '#ffb35c', '#3f6a4a', '#a8623a', '#f4f0e6'] },
      gold: { sky: '#d88850', fog: '#c08860', hs: '#ffdcb0', hg: '#6a5040', lamp: 1 } } }[WELT];
  if (M) for (const m of MOODS) if (M[m.id]) Object.assign(m, M[m.id]); }
/* Runde 699: every zone of the cyber world has its own light; crossing into another one blends within a few seconds (neostadt.js, zone) */
const NEOM = { 0: { sky: '#12222c', fog: '#3c4d53', hs: '#cfd5d7', tint: '#f4fcff' }, 1: { sky: '#101a22', fog: '#303a3c', hs: '#ceccc7', sun: '#e3a79c' }, 2: { sky: '#241c18', fog: '#4d4135', hs: '#c4b7a5', sun: '#e7bc91', tint: '#fff4e4' }, 3: { sky: '#26241a', fog: '#524e3a', hs: '#bfbaa5', sun: '#ecd0a0', tint: '#fffae4' },
  4: { sky: '#10262a', fog: '#364b46', hs: '#b7cabe', sun: '#f4e4c4', tint: '#f6fff2' }, 5: { sky: '#1c2630', fog: '#52504b', hs: '#d8d0c7', sun: '#f2ddbe', tint: '#fffaec' }, 6: { sky: '#18262c', fog: '#444f4d', hs: '#b6bcb9', tint: '#fbfaf0' }, 7: { sky: '#40505c', fog: '#927762', fogD: .0055, hs: '#e6ddd1', hg: '#7b604b', sun: '#e6b993', si: .55 },
  10: { sky: '#4a5c68', fog: '#a88b6e', fogD: .0045, hs: '#e6ddd1', hg: '#7b604b', hi: 1.3, sun: '#e6b993', si: .7 }, 11: { sky: '#3c5868', fog: '#9f9078', fogD: .0045, hs: '#ece0cd', hg: '#726354', hi: 1.3, sun: '#eed1ab', si: .7 }, 12: { sky: '#2c4448', fog: '#6d755e', fogD: .0055, hs: '#dbe0ca', hg: '#5a5d4a', hi: 1.2, sun: '#f2dfb9', si: .5 },
  13: { sky: '#443c34', fog: '#7f6754', fogD: .007, hs: '#d8d0c7', hg: '#624f40', hi: 1.2, sun: '#e0a57e', si: .55 }, 14: { sky: '#40342c', fog: '#88624a', fogD: .0065, hs: '#ddd1c5', hg: '#6d5040', hi: 1.2, sun: '#dd9a74', si: .6 }, 15: { sky: '#486878', fog: '#98a19e', fogD: .0045, hs: '#d0d3ce', hg: '#6e6c64', hi: 1.0, sun: '#f6e9d5', si: .6 }, 16: { sky: '#58606c', fog: '#ab826a', fogD: .0045, hs: '#e5d9cd', hg: '#815b4b', hi: 1.3, sun: '#e3ac88', si: .8 } };
let neoZo = null, neoT = 0, neoNeu = null, neoN = 0; const neoMood = m => window.HXNEO && m.id === 'nacht' && NEOM[neoZo] ? Object.assign({}, m, NEOM[neoZo]) : m;
function neoLicht(now) { if (!window.HXNEO || !O || now < neoT || !window.HXD || !HXD.toLatLon) return; neoT = now + 500; const l = HXD.toLatLon(P.x, P.z); if (!l) return; const k = l[0] * Math.PI / 180, G = 16384 * 16384, z = HXNEO.zoneBei((l[1] + 180) / 360 * G, (1 - Math.asinh(Math.tan(k)) / Math.PI) / 2 * G);
  if (z === neoZo) { neoN = 0; return; } if (z !== neoNeu) { neoNeu = z; neoN = 0; } if (neoZo !== null && ++neoN < 4) return; const erst = neoZo === null; neoZo = z; neoN = 0; if (moodId !== 'nacht') return; from = clone(cur); to = flat(neoMood(MOODS.find(x => x.id === moodId))); tMix = erst ? .9 : 0; tDau = 4; }
let tDau = 1.4;
const C = new THREE.Color(), rgb = h => { C.set(h); return [C.r, C.g, C.b]; };
function flat(m) { const o = { mx: 0 }; for (const k in m) { const v = m[k];
  if (k === 'pal') { o.pal = []; v.forEach(h => o.pal.push(...rgb(h))); }
  else if (typeof v === 'string' && v[0] === '#') o[k] = rgb(v);
  else if (typeof v === 'number') o[k] = v;
  else if (k === 'dir') o.dir = v.slice(); }
  if (o.ao === undefined) o.ao = ({ nacht: .75, nebel: 1.15, bleistift: 0, matrix: 0, handheld: .8 })[m.id] ?? 1; /* Runde 604: ground shadow strength per mood (blends like the rest); Runde 606 (Nutzer): the drawing style without (outlines on paper - the shade hardly showed and looked smudgy), and nothing is computed then */
  for (const k of ['sketch', 'fill']) if (o[k] === undefined) o[k] = 0; // Runde 519: drawing fields, so every mood blends into them
  if (o.thick === undefined) o.thick = .6; if (o.over === undefined) o.over = 1; if (o.jit === undefined) o.jit = 1;
  if (!o.pen) o.pen = rgb('#3d3d45'); if (!o.paper) o.paper = rgb('#f3eddf'); delete o.px; return o; }
const clone = s => { const o = {}; for (const k in s) o[k] = Array.isArray(s[k]) ? s[k].slice() : s[k]; return o; };
let moodId = store.get('hx.mood') || 'spielzeug';
if (!MOODS.find(m => m.id === moodId)) moodId = 'original';
let cur = flat(MOODS.find(m => m.id === moodId)), from = clone(cur), to = clone(cur), tMix = 1, camMode = 'chase';
function applyMood(s) {
  scene.background.setRGB(...s.sky); scene.fog.color.setRGB(...s.fog); scene.fog.density = s.fogD * VIEW_FOG * (camMode === 'dio' ? .02 : camMode === 'drohne' ? DRONE.fogK : 1); /* Runde 590: the drone high up sees through thinner haze */ // isometric camera sits ~200 m away
  // the mood values were tuned for the placeholder scene; real map colours are brighter, so light is scaled down to stay below white
  hxAOS.value = (s.ao ?? 1) * hxAOU.v; /* Runde 604 */
  hemi.color.setRGB(...s.hs); hemi.groundColor.setRGB(...s.hg); hemi.intensity = s.hi * .95;
  sun.color.setRGB(...s.sun); sun.intensity = s.si * .62; pLight.intensity = s.lamp;
  bldUniforms.uGlass.value.setRGB(...s.glass); bldUniforms.uGlow.value.setRGB(...s.glow);
  const lit = Math.min(1, (s.glow[0] + s.glow[1] + s.glow[2]) * 1.2);
  if (window.HXLICHT) HXLICHT.stimmung(moodId, s.lamp); /* Runde 555 */
  lampMat.color.setRGB(.8 + (Math.max(s.glow[0], .8) - .8) * lit, .78 + (s.glow[1] - .78) * lit, .72 + (s.glow[2] - .72) * lit);
  starMat.opacity = s.stars; stars.visible = s.stars > .02; discMat.color.setRGB(...s.disc); orbMat.color.setRGB(...s.orb); beamMat.color.setRGB(...s.orb);
  const u = post.uniforms; u.uPal.value.set(s.pal); u.uPS.value = s.ps; u.uDith.value = s.dith; u.uSin.value = s.sin; u.uEdge.value = s.edge;
  u.uSat.value = s.sat; u.uCon.value = s.con; u.uTint.value.set(...s.tint); u.uMx.value = s.mx || 0; if (s.mx > 0 && !mxDone) { mxDone = true; mxAtlas(); }
  hxStr.value = s.sketch > 0 ? 1 : 0; u.uSketch.value = s.sketch; u.uFill.value = Math.round(s.fill); u.uThick.value = s.thick; u.uOver.value = s.over; u.uJit.value = s.jit; u.uPen.value.set(...s.pen); u.uPaper.value.set(...s.paper);
  if (window.WX) WX.mood(scene, hemi, sun, post.uniforms); // Runde 141: weather (darker, greyer, more haze in rain and snow)
  lightSprites(hemi, sun, scene.fog);
}
applyMood(cur);

/* ================================================================ UI */
const toastEl = $('toast'); let toastT = 0;
function toast(t, ms) { toastEl.textContent = t; toastEl.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove('on'), ms || 3200); }
const SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
const MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z"/></svg>';
function setMood(id, quiet) {
  const m = MOODS.find(x => x.id === id); if (!m) return;
  moodId = id; store.set('hx.mood', id); from = clone(cur); to = flat(neoMood(m)); tMix = 0; tDau = 1.4;
  document.querySelectorAll('.chip').forEach(c => c.setAttribute('aria-pressed', c.dataset.id === id));
  /* Runde 519: drawing styles draw at pixel size 2 (finer lines); the chosen size is kept in hx.px and comes back with the next mood */
  if (PRUEF === null && ISO === null) { const np = m.px || store.get('hx.px') || 3; if (np !== userPx) { userPx = pxSize = np; if (rt) { makeRT(); markPx(); } } }
  if (!quiet) toast(m.name, 1400);
}
MOODS.forEach(m => {
  const b = document.createElement('button'); b.className = 'chip'; b.dataset.id = m.id; b.type = 'button';
  const sw = m.sw || [0, 2, 4, 6, 8, 10].map(i => m.pal[i]);
  b.innerHTML = '<span class="sw">' + sw.map(c => '<i style="background:' + c + '"></i>').join('') + '</span><b>' + m.name + '</b><small>' + m.hint + '</small>';
  b.addEventListener('click', () => { setAuto(false); setMood(m.id); });
  $('chips').appendChild(b);
});
[2, 3, 4, 5].forEach(n => { const b = document.createElement('button'); b.type = 'button'; b.textContent = n; b.dataset.px = n;
  b.addEventListener('click', () => { userPx = pxSize = n; store.set('hx.px', n); makeRT(); markPx(); }); $('seg').appendChild(b); });
/* Runde 128: FPS display (options -> "FPS-Anzeige", hx.fps): frames per second over the last half second, the slowest frame
   in it and the pixel level - "auto" when the slow-device brake has made it coarser than the chosen one */
{ const el = $('fps'), n = $('fpsN'), pxl = $('fpsPx'), rk = $('fpsRk'), tg = $('tFps'); let on = !!store.get('hx.fps'), cnt = 0, worst = 0, t0 = performance.now(), tl = t0;
  const show = v => { on = v; tg.checked = v; el.hidden = !v; store.set('hx.fps', v); if (v) { cnt = 0; worst = 0; t0 = tl = performance.now(); requestAnimationFrame(tick); } };
  let fl = -1; function tick(t) { if (!on) return; if (frame !== fl) { fl = frame; cnt++; worst = Math.max(worst, t - tl); tl = t; } /* Runde 132: counts drawn frames (game loop), not screen refreshes - matters with the 30 fps cap */
    if (t - t0 >= 500) { const f = cnt * 1000 / (t - t0); n.textContent = Math.round(f); el.dataset.q = f >= (CAP30 ? 28 : 45) ? 'gut' : f >= 24 ? 'mittel' : 'schlecht';
      pxl.textContent = 'Px ' + pxSize + (pxSize > userPx ? ' auto' : '') + (pxNoGain > time ? ' · CPU' : ''); /* Runde 131: CPU = coarser pixels would not help right now */ rk.textContent = worst > 100 ? 'Ruckler ' + Math.round(worst) + ' ms' : ''; cnt = 0; worst = 0; t0 = t;
    }
    requestAnimationFrame(tick); }
  tg.addEventListener('change', e => show(e.target.checked)); show(on); }
function markPx() { document.querySelectorAll('[data-px]').forEach(x => x.setAttribute('aria-pressed', +x.dataset.px === pxSize)); }
markPx();
function moodForHour(h) { return h >= 6 && h < 10 ? 'morgen' : h >= 10 && h < 17 ? 'mittag' : h >= 17 && h < 21 ? 'gold' : 'nacht'; }
let autoTimer = 0;
function setAuto(on) { $('tTime').checked = on; store.set('hx.auto', on); clearInterval(autoTimer);
  if (on) { setMood(moodForHour(new Date().getHours()), true); autoTimer = setInterval(() => { const id = moodForHour(new Date().getHours()); if (id !== moodId) setMood(id); }, 60000); } }
$('tTime').addEventListener('change', e => setAuto(e.target.checked));
$('tTerrain').checked = TERRAIN;
$('tStrom').checked = !hxPwOff.value; $('tStrom').addEventListener('change', e => { hxPwOff.value = e.target.checked ? 0 : 1; try { localStorage.setItem('hx.strom', e.target.checked ? '1' : '0'); } catch (er) { } }); /* Runde 589 */
$('tOutline').checked = store.get('hx.outline') !== false; $('tOutline').addEventListener('change', e => setOutline(e.target.checked)); // Runde 74
$('tLastPos').checked = !!store.get('hx.useLastPos'); $('tLastPos').addEventListener('change', e => store.set('hx.useLastPos', e.target.checked));
{ const lab = v => v <= .001 ? 'Aus' : Math.round(v * 100) + ' %'; $('rAO').value = hxAOU.v; $('rAOL').textContent = lab(hxAOU.v); /* Runde 604: slider "Bodenschatten"; Runde 606 (Nutzer): in per cent */
  $('rAOW').value = hxAOW.value; $('rAOWL').textContent = lab(hxAOW.value); /* Runde 606: "Wandschatten" - how far the ground shade climbs the walls (times the ground slider) */
  $('rAOW').addEventListener('input', e => { hxAOW.value = +e.target.value; $('rAOWL').textContent = lab(hxAOW.value); store.set('hx.aow', hxAOW.value); });
  $('rAO').addEventListener('input', e => { hxAOU.v = +e.target.value; $('rAOL').textContent = lab(hxAOU.v); hxAOS.value = (cur.ao ?? 1) * hxAOU.v; AOD.dirty = true; store.set('hx.ao', hxAOU.v); }); }
$('rView').value = VIEW; $('rViewL').textContent = ['Normal', 'Weit', 'Sehr weit'][VIEW - 1];
$('rView').addEventListener('input', e => { $('rViewL').textContent = ['Normal', 'Weit', 'Sehr weit'][e.target.value - 1]; });
$('rView').addEventListener('change', e => { store.set('hx.view', +e.target.value); location.reload(); });
$('tTerrain').addEventListener('change', e => { store.set('hx.terrain', e.target.checked); location.reload(); });
/* Runde 150: the settings button shows a gear (it opens all settings, not only the mood; sun/moon was mistaken for day/night) */
$('bMood').innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
$('bMood').addEventListener('click', () => { $('sheet').hidden = !$('sheet').hidden; });
$('bClose').addEventListener('click', () => { $('sheet').hidden = true; });
/* Runde 144: map layers (Einstellungen → Karte): what the minimap and the big map show */
const LAYERS = Object.assign({ sights: true, maerkte: true, zellen: true, einrP: true, einrH: true, einrF: true, einrB: true, einrS: true, einrW: true, einrL: true }, store.get('hx.layers') || {}); /* Runde 252c: one switch per kind of public place */
/* Runde 252: public places per map tile (police, hospital, fire station, station, stadium, outdoor pool) - drawn like the castles */
const EINR = new Map();
function einrIcon(g, k, x, y, r) { const L = Math.max(1.5, r * .22); g.lineWidth = L; g.strokeStyle = '#1a1206';
  const bg = k === 'P' ? '#2b5fb4' : k === 'H' ? '#ffffff' : k === 'F' ? '#d0342c' : k === 'B' ? '#3d4650' : k === 'S' ? '#3f8f4a' : k === 'L' ? '#1f3550' : '#3aaed0';
  g.fillStyle = bg; g.beginPath(); g.roundRect ? g.roundRect(x - r, y - r, r * 2, r * 2, r * .3) : g.rect(x - r, y - r, r * 2, r * 2); g.fill(); g.stroke();
  const W = '#ffffff', R = '#d0342c', u = r / 5, px = (cx, cy, w = 1, h = 1, c = W) => { g.fillStyle = c; g.fillRect(x + cx * u, y + cy * u, w * u, h * u); };
  if (k === 'H') { px(-.8, -3.2, 1.6, 6.4, R); px(-3.2, -.8, 6.4, 1.6, R); }
  else if (k === 'P') { px(-.6, -3.4, 1.2, 1.6); px(-3.4, -1.8, 6.8, 1.4); px(-2.2, -.4, 4.4, 1.4); px(-2.8, 1, 1.6, 2.4); px(1.2, 1, 1.6, 2.4); }
  else if (k === 'F') { px(-.6, -3.4, 1.2, 1.4); px(-1.4, -2, 2.4, 1.4); px(-2, -.6, 3.6, 1.4); px(-2.8, .8, 5.6, 1.6); px(-2, 2.4, 4, 1.2); px(-.6, .9, 1.2, 1.4, R); }
  else if (k === 'B') { px(-2.6, -3.2, 5.2, 4.8); px(-1.8, -2.4, 3.6, 1.6, '#3d4650'); px(-2, 2, 1.2, 1.2); px(.8, 2, 1.2, 1.2); }
  else if (k === 'S') { g.strokeStyle = W; g.lineWidth = u * 1.1; g.beginPath(); g.ellipse(x, y, r * .62, r * .42, 0, 0, 7); g.stroke(); px(-.4, -2.1, .8, 4.2); }
  else if (k === 'L') { px(-.7, -3.6, 1.4, 1, '#ffd23f'); px(-1.1, -2.6, 2.2, 1.2, R); px(-1.3, -1.4, 2.6, 1.2); px(-1.5, -.2, 3, 1.2, R); px(-1.7, 1, 3.4, 1.2); px(-1.9, 2.2, 3.8, 1.2, R); px(.8, -3.6, 2.4, .5, '#ffd23f'); px(-3.2, -3.6, 2.4, .5, '#ffd23f'); }
  else { for (const dy of [-1.6, .2, 2]) { g.strokeStyle = W; g.lineWidth = u * .9; g.beginPath(); for (let i = 0; i <= 8; i++) { const xx = x + (-3 + i * .75) * u, yy = y + dy * u + (i % 2 ? -.6 : .6) * u; i ? g.lineTo(xx, yy) : g.moveTo(xx, yy); } g.stroke(); } } }
/* Runde 255 (Nutzer: lettering and logos smooth, not pixel-like - the pixel look comes from the shader): signs of fire stations, police and
   hospitals are planes with a canvas texture (one per kind and word), laid onto the sign boards the worker builds */
const SIGNG = new Map(), SIGNTEX = new Map();
function signTex(id, w, h) { const k = id + '|' + Math.round(w / h * 10); let t = SIGNTEX.get(k); if (t) return t;
  const [kind, word] = id.split(':'), sym = kind === 'sym', K = sym ? word : kind, H = 128, W = sym ? 128 : Math.max(128, Math.round(H * w / h)), c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  const BG = { F: '#c9302c', P: '#2b4f9e', H: '#cf2b2b' }[K], FG = '#ffffff';
  const symbol = (x, y, s, col) => { g.fillStyle = col; g.beginPath();
    if (K === 'H') { g.fillRect(x - s * .16, y - s * .5, s * .32, s); g.fillRect(x - s * .5, y - s * .16, s, s * .32); return; }
    if (K === 'P') { for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? s * .22 : s * .52; g.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r); } g.closePath(); g.fill(); return; }
    g.moveTo(x, y - s * .55); g.bezierCurveTo(x + s * .15, y - s * .25, x + s * .48, y - s * .1, x + s * .42, y + s * .18); g.bezierCurveTo(x + s * .38, y + s * .45, x + s * .15, y + s * .55, x, y + s * .55);
    g.bezierCurveTo(x - s * .15, y + s * .55, x - s * .4, y + s * .45, x - s * .42, y + s * .18); g.bezierCurveTo(x - s * .45, y - s * .05, x - s * .25, y - s * .2, x - s * .12, y - s * .38); g.bezierCurveTo(x - s * .05, y - s * .2, x, y - s * .3, x, y - s * .55); g.fill();
    g.fillStyle = BG; g.beginPath(); g.ellipse(x, y + s * .28, s * .14, s * .2, 0, 0, 7); g.fill(); };
  if (sym) { g.fillStyle = K === 'H' ? '#ffffff' : BG; g.fillRect(0, 0, W, H); if (K === 'H') { g.strokeStyle = '#cf2b2b'; g.lineWidth = 10; g.strokeRect(5, 5, W - 10, H - 10); } symbol(W / 2, H / 2, 80, K === 'H' ? '#cf2b2b' : FG); }
  else { g.fillStyle = K === 'F' ? '#f4f4f0' : BG; g.fillRect(0, 0, W, H); let x0 = W / 2;
    if (K !== 'F') { symbol(H * .55, H / 2, H * .62, K === 'P' ? '#f2c230' : FG); x0 = (W + H * .9) / 2; }
    let fs = H * .62; g.font = '700 ' + fs + 'px "Arial Narrow", Arial, sans-serif'; const avail = W - (K === 'F' ? H * .3 : H * 1.1); while (g.measureText(word).width > avail && fs > 20) { fs -= 4; g.font = '700 ' + fs + 'px "Arial Narrow", Arial, sans-serif'; }
    g.fillStyle = K === 'F' ? '#c9302c' : FG; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(word, x0, H / 2 + fs * .04); }
  t = new THREE.CanvasTexture(c); t.anisotropy = 4; SIGNTEX.set(k, t); return t; }
function setSigns(key, list) { const old = SIGNG.get(key); if (old) { scene.remove(old); old.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); }); SIGNG.delete(key); }
  if (!list || !list.length) return; const grp = new THREE.Group();
  for (const [id, x, y, z, w, h, fx, fz] of list) { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshLambertMaterial({ map: signTex(id, w, h) })); m.position.set(x, y, z); m.rotation.y = Math.atan2(fx, fz); grp.add(m); }
  scene.add(grp); SIGNG.set(key, grp); }
const EINR_NAME = { P: 'Polizei', H: 'Krankenhaus', F: 'Feuerwehr', B: 'Bahnhof', S: 'Stadion', W: 'Freibad', L: 'Leuchtturm' };
/* Runde 707: the places of today (sights, police ...) are layers of today's world only; the other worlds bring their own (welten.js) */
const HEUTE = WELT === 'heute';
document.querySelectorAll('.lyHeute').forEach(el => { el.hidden = !HEUTE; });
function einsatzIcon(g, x, y, r) { // Runde 171: blue and red flashing disc with a white cross-bar - where police and ambulance are
  const on = ((performance.now() / 350) | 0) % 2; g.fillStyle = 'rgba(255,255,255,.95)'; g.beginPath(); g.arc(x, y, r * 1.3, 0, 7); g.fill();
  g.fillStyle = on ? '#2f6bff' : '#e8262f'; g.strokeStyle = '#1a1206'; g.lineWidth = Math.max(1.5, r * .18); g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); g.stroke();
  g.fillStyle = '#fff'; g.fillRect(x - r * .55, y - r * .16, r * 1.1, r * .32); g.fillRect(x - r * .16, y - r * .55, r * .32, r * 1.1); }
/* Runde 146 (phone test: the layers were not found - they are looked for on the map): the same switches in Einstellungen → Karte and
   behind the layers button of the big map, all kept in step */
{ const boxes = () => document.querySelectorAll('input[data-layer]'), sync = () => boxes().forEach(el => { el.checked = !!LAYERS[el.dataset.layer]; });
  document.addEventListener('change', ev => { const el = ev.target; if (!el.matches || !el.matches('input[data-layer]')) return; LAYERS[el.dataset.layer] = el.checked; store.set('hx.layers', LAYERS); sync(); if (!$('bigmap').hidden) drawBig(); }); window.HXLAYSYNC = sync;
  sync();
  const bt = $('bmLay'), box = $('bmLayBox'), show = on => { box.hidden = !on; bt.setAttribute('aria-expanded', on ? 'true' : 'false'); bt.setAttribute('aria-pressed', on ? 'true' : 'false'); };
  bt.addEventListener('click', e => { e.stopPropagation(); show(box.hidden); });
  $('bmClose').addEventListener('click', () => show(false)); }
/* Runde 142: settings in groups that open and close; which ones are open is remembered (hx.grp) */
{ const st = store.get('hx.grp') || {}; document.querySelectorAll('#sheet details.grp').forEach(d => { const k = d.dataset.g; if (k in st) d.open = !!st[k];
    d.addEventListener('toggle', () => { st[k] = d.open; store.set('hx.grp', st); }); }); }
$('bProfile').addEventListener('click', openProfile);
/* Runde 540 (Nutzer: alle Einstellungen vom Startfenster auch im Einstellungsmenü): the switches with data-mirror in the settings mirror
   those of the start window - a change sets the original and fires its own change handler (one source of truth, one place that saves) */
{ const M = [...document.querySelectorAll('#sheet [data-mirror]')];
  const sync = () => { for (const m of M) { const o = $(m.dataset.mirror); if (o && m.checked !== o.checked) m.checked = o.checked; } const t = $('tOepnv'), b = $('oepnvOpts2'); if (t && b) b.classList.toggle('off', !t.checked); };
  for (const m of M) m.addEventListener('change', () => { const o = $(m.dataset.mirror); if (!o) return; o.checked = m.checked; o.dispatchEvent(new Event('change', { bubbles: true })); sync(); });
  for (const id of new Set(M.map(m => m.dataset.mirror))) { const o = $(id); if (o) o.addEventListener('change', sync); }
  setTimeout(sync, 0); setInterval(() => { if (!$('sheet').hidden) sync(); }, 800); }
/* Runde 151: the camera button shows the view the next tap goes to (as the fullscreen button) - a cube for the diorama from above,
   a figure (head and shoulders) for the camera behind the figure; the stack it showed looked like the map layers button */
const CAMICO = { dio: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/></svg>',
  chase: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1"/></svg>' };
CAMICO.ego = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg>';
/* Runde 712 (Nutzer: Ego-Perspektive, auch im Fahrzeug): the button goes round: behind the figure - through its eyes (ego.js) - from above. The ego view is the chase mode with HXEGO.on */
const egoAn = () => !!window.HXEGO && HXEGO.on && camMode === 'chase', naechsteCam = () => camMode !== 'chase' ? 'chase' : window.HXEGO && !HXEGO.on ? 'ego' : 'dio';
function camIcon() { const to = naechsteCam(), b = $('bCam'); b.innerHTML = CAMICO[to]; b.removeAttribute('aria-pressed'); b.setAttribute('aria-label', to === 'dio' ? 'Zur Diorama-Ansicht von oben' : to === 'ego' ? 'Durch die Augen der Figur' : 'Hinter die Figur'); }
camIcon();
function setCam(m) { if (m !== 'drohne' && DRONE.on) droneOff(true); const ego = m === 'ego' && !!window.HXEGO; if (m === 'ego') m = 'chase'; if (window.HXEGO && HXEGO.on !== ego) { HXEGO.an(ego, camera); if (!DRV.on && !RIDE.on) player.visible = !ego; if (DRV.mesh) DRV.mesh.visible = true; look = 0; camYaw = P.yaw; } camMode = m; camIcon();
  cam = m === 'dio' ? iso : camera; fitIso();
  post.uniforms.uNear.value = cam.near; post.uniforms.uFar.value = cam.far; post.uniforms.uOrtho.value = m === 'dio' ? 1 : 0; applyMood(cur);
  $('rot').hidden = m !== 'dio';
  if (!zoomBtns) { zoomBtns = true; /* Runde 239: zoom buttons in the iso view (further out than before: up to 150) */
    $('bZoomOut').addEventListener('click', () => { isoZoom = Math.min(ZMAX, isoZoom * 1.35); store.set('hx.zoom', isoZoom); fitIso(); });
    $('bZoomIn').addEventListener('click', () => { isoZoom = Math.max(14, isoZoom / 1.35); store.set('hx.zoom', isoZoom); fitIso(); }); }
  if (m !== 'drohne') toast(m === 'dio' ? 'Isometrische Ansicht: wischen oder Pfeile zum Drehen' : ego ? 'Ego-Ansicht: wischen zum Umsehen' : 'Verfolger-Ansicht', 1800); }
/* Runde 590 (Nutzer: "baue eine Drohne, die der Spieler sich fliegen kann ... fuer Landschaftsaufnahmen ... die Kamera freier positionieren ...
   evtl. das Objektiv wechseln, damit auch Tele geht"): a camera drone. The figure stays where it stands (the pilot), the view is the drone's
   camera. Joystick / WASD fly forward and sideways in the view direction, Q/E or swiping turn, buttons / Space-R / F-C climb and sink,
   swiping up and down or T/G tilt the camera (gimbal, horizon stays level). Lens 8-400 mm (full-frame equivalent, vertical angle of
   view 2 atan(12 mm / f)) - buttons, mouse wheel, two fingers. Like a camera drone: about 15 m/s (Sport with the run button 25 m/s),
   5 m/s up and down, smooth braking; at most 120 m over the ground under it (EU open category) and 1500 m from the pilot; it never goes
   into the ground or a roof. The world loads around the drone while it flies. "Foto" saves the picture without the buttons (PNG). */
const DRONE = { fogK: 1, on: false, x: 0, y: 0, z: 0, yaw: 0, pitch: -.2, vx: 0, vz: 0, vy: 0, vw: 0, mm: 24, snap: false, infoT: 0, nocut: false };
const DLENS = [8, 10, 12, 14, 18, 24, 35, 50, 85, 135, 200, 400], DMAXH = 120, DMAXD = 1500;
const droneFov = mm => 2 * Math.atan(12 / mm) * 180 / Math.PI;
function droneLens(mm) { DRONE.mm = Math.max(8, Math.min(400, mm)) /* Runde 684 (Nutzer: a wider lens): 8 mm = 113° high; upright on the phone 24 mm shows only 29° in width, 8 mm 75° */; store.set('hx.dlens', Math.round(DRONE.mm)); $('dLens').textContent = Math.round(DRONE.mm) + ' mm'; }
function droneLensStep(s) { const m = DRONE.mm; let i = s > 0 ? DLENS.findIndex(v => v > m + .5) : DLENS.length - 1 - [...DLENS].reverse().findIndex(v => v < m - .5); if (i < 0 || i >= DLENS.length) i = s > 0 ? DLENS.length - 1 : 0; droneLens(DLENS[i]); }
function droneFloor(x, z) { return Math.max(terrainH(x, z), objTop(x, z)) + 1.2; }
function droneOn() { if (DRONE.on) return; if (DRV.on || RIDE.on) { toast('Erst aussteigen, dann die Drohne starten', 1800); return; } if (!started || !P.placed) return;
  const fx = Math.sin(P.yaw), fz = Math.cos(P.yaw); DRONE.x = P.x + fx * 1.5; DRONE.z = P.z + fz * 1.5; DRONE.y = Math.max(P.y + 1.8, droneFloor(DRONE.x, DRONE.z)); DRONE.yaw = P.yaw; DRONE.pitch = -.15;
  DRONE.vx = DRONE.vz = DRONE.vy = DRONE.vw = 0; DRONE.fogK = 1; DRONE.mm = +store.get('hx.dlens') || 24; droneLens(DRONE.mm); P.speed = 0; P.vy = 0;
  DRONE.ego = egoAn(); if (DRONE.ego) setCam('chase'); DRONE.on = true; DRONE.nocut = !!window.HXNOCUT; window.HXNOCUT = true; setCam('drohne'); document.querySelector('.hud').classList.add('drohne'); $('drone').hidden = false;
  toast('Drohne gestartet: Joystick fliegt, wischen dreht, Knöpfe für Höhe und Objektiv', 2600); }
function droneOff(fromCam) { if (!DRONE.on) return; DRONE.on = false; window.HXNOCUT = DRONE.nocut || undefined; document.querySelector('.hud').classList.remove('drohne'); $('drone').hidden = true;
  if (camera.fov !== 46) { camera.fov = 46; camera.updateProjectionMatrix(); } if (!fromCam) setCam(DRONE.ego ? 'ego' : 'chase'); }
const DKEY = { up: false, down: false };
function droneStep(dt, ix, iy) { const D = DRONE, sport = running || keys.shift, vmax = sport ? 25 : 15, zoomK = Math.sqrt(24 / D.mm);
  const turn = (keys.e ? 1 : 0) - (keys.q ? 1 : 0); D.vw += (turn * 1.1 * zoomK - D.vw) * Math.min(1, dt * 5); D.yaw -= D.vw * dt;
  if (keys.t) D.pitch = Math.min(.6, D.pitch + dt * .7 * zoomK); if (keys.g) D.pitch = Math.max(-1.5708, D.pitch - dt * .7 * zoomK);
  const fx = Math.sin(D.yaw), fz = Math.cos(D.yaw), rx = -Math.cos(D.yaw), rz = Math.sin(D.yaw), tvx = (fx * -iy + rx * ix) * vmax, tvz = (fz * -iy + rz * ix) * vmax;
  const up = (DKEY.up || keys[' '] || keys.r || keys.pageup ? 1 : 0) - (DKEY.down || keys.f || keys.c || keys.pagedown ? 1 : 0);
  const a = Math.min(1, dt * 2.2); D.vx += (tvx - D.vx) * a; D.vz += (tvz - D.vz) * a; D.vy += (up * (sport ? 8 : 5) - D.vy) * Math.min(1, dt * 3);
  let nx = D.x + D.vx * dt, nz = D.z + D.vz * dt; const dp = Math.hypot(nx - P.x, nz - P.z);
  if (dp > DMAXD) { const k = DMAXD / dp; nx = P.x + (nx - P.x) * k; nz = P.z + (nz - P.z) * k; if (!D.warnD) { D.warnD = 1; toast('Drohne: 1500 m vom Piloten – weiter geht es nicht', 2000); } } else if (dp < DMAXD - 50) D.warnD = 0;
  if (objTop(nx, nz) > D.y - 1) { D.vx *= -.2; D.vz *= -.2; } else { D.x = nx; D.z = nz; } /* a wall in the way: it stops (bounces back a little) */
  const gr = terrainH(D.x, D.z), fl = droneFloor(D.x, D.z); let ny = D.y + D.vy * dt;
  if (ny > gr + DMAXH) { ny = gr + DMAXH; D.vy = Math.min(0, D.vy); if (!D.warnH) { D.warnH = 1; toast('Drohne: 120 m über Grund – höher darf sie nicht', 2000); } } else if (ny < gr + DMAXH - 5) D.warnH = 0;
  if (ny < fl) { ny = fl; D.vy = Math.max(0, D.vy); } D.y = ny;
  { const fk = Math.max(.25, 1 - (D.y - gr) / 130); if (Math.abs(fk - D.fogK) > .03) { D.fogK = fk; applyMood(cur); } } /* haze: full near the ground, a quarter from about 100 m up */
  if ((D.infoT -= dt) <= 0) { D.infoT = .25; $('dInfo').textContent = 'Höhe ' + Math.round(D.y - gr) + ' m · ' + Math.round(dp) + ' m entfernt · ' + Math.round(Math.hypot(D.vx, D.vz) * 3.6) + ' km/h'; } }
function droneCam() { const D = DRONE, f = droneFov(D.mm); if (Math.abs(camera.fov - f) > .01) { camera.fov = f; camera.updateProjectionMatrix(); }
  COVER = null; COVERG = 0; camera.position.set(D.x, D.y, D.z); const c = Math.cos(D.pitch); camera.lookAt(D.x + Math.sin(D.yaw) * c * 10, D.y + Math.sin(D.pitch) * 10, D.z + Math.cos(D.yaw) * c * 10);
  if (isoSh) { isoSh = ''; view.style.transform = ''; } }
/* Runde 591 (Nutzer: "Der Drohnenknopf soll in dem Kreismenü irgendwo sein"): no own button any more - the drone is the eighth entry of the selection wheel */
const DRONE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="10" width="6" height="4" rx="1"/><path d="M9 11L6 8M15 11l3-3M9 13l-3 3M15 13l3 3"/><ellipse cx="5" cy="7" rx="3" ry="1"/><ellipse cx="19" cy="7" rx="3" ry="1"/><ellipse cx="5" cy="17" rx="3" ry="1"/><ellipse cx="19" cy="17" rx="3" ry="1"/></svg>';
$('dLand').addEventListener('click', () => droneOff());
$('dLensM').addEventListener('click', () => droneLensStep(-1)); $('dLensP').addEventListener('click', () => droneLensStep(1));
$('dFoto').addEventListener('click', () => { DRONE.snap = true; });
for (const [id, k] of [['dUp', 'up'], ['dDown', 'down']]) { const b = $(id), on = e => { DKEY[k] = true; try { b.setPointerCapture(e.pointerId); } catch (er) { } e.preventDefault(); }, off = () => { DKEY[k] = false; };
  b.addEventListener('pointerdown', on); b.addEventListener('pointerup', off); b.addEventListener('pointercancel', off); b.addEventListener('lostpointercapture', off); b.addEventListener('contextmenu', e => e.preventDefault()); }
function droneSnap() { DRONE.snap = false; try { renderer.domElement.toBlob(b => { if (!b) { toast('Foto ging nicht', 1500); return; } const a = document.createElement('a'), d = new Date(), z = n => String(n).padStart(2, '0');
  a.href = URL.createObjectURL(b); a.download = 'hoodexplorer-drohne-' + d.getFullYear() + z(d.getMonth() + 1) + z(d.getDate()) + '-' + z(d.getHours()) + z(d.getMinutes()) + z(d.getSeconds()) + '.png'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); toast('Foto gespeichert', 1400); }, 'image/png'); } catch (e) { toast('Foto ging nicht', 1500); } }
/* Runde 555 (Nutzer: "eine weitere Zoom-Stufe ... auf dem Handy" and "in der ISO-Perspektive die Kamera noch freier positionieren ... Wenn ich
   sie frei drehe, soll sie beliebig positionierbar sein. Und wenn ich dann diese Buttons druecke, dann springt sie wieder normal"): one more
   zoom step out (150 -> 200 m half height), swiping turns freely without snapping back; the arrow buttons step to the next 45 degree view */
const ZMAX = 200;
function rotateIso(steps) { dioTarget = Math.round((dioTarget + steps * Math.PI / 4) / (Math.PI / 4)) * (Math.PI / 4); }
$('bRotL').addEventListener('click', () => rotateIso(-1));
$('bRotR').addEventListener('click', () => rotateIso(1));
{ // swipe on the map to turn the isometric view freely (Runde 555: no snapping on release)
  let did = null, x0 = 0, y0 = 0;
  // swipe up/down (both views): tilt the camera - look up at towers, down at the street; keys R/F, Bild auf/ab
  let tx0 = 0, ty0 = 0, tt0 = 0;
  view.addEventListener('pointerdown', e => { did = e.pointerId; x0 = tx0 = e.clientX; y0 = ty0 = e.clientY; tt0 = performance.now(); try { view.setPointerCapture(did); } catch (err) { } });
  /* Runde 361 (Nutzer: "pinch zoom mit zwei Fingern" in the view from above): two fingers on the picture zoom the diorama like the buttons;
     while two are down the one-finger turning pauses */
  const PIN = new Map(); let pinD = 0, pinA = null;
  const pinDist = () => { const v = [...PIN.values()]; return Math.hypot(v[0][0] - v[1][0], v[0][1] - v[1][1]); };
  view.addEventListener('pointerdown', e => { PIN.set(e.pointerId, [e.clientX, e.clientY]); if (PIN.size === 2) { pinD = pinDist(); pinA = null; } });
  view.addEventListener('pointermove', e => { if (!PIN.has(e.pointerId)) return; PIN.set(e.pointerId, [e.clientX, e.clientY]); if (PIN.size === 2 && camMode === 'drohne') { const d = pinDist(); if (pinD > 20 && d > 20) droneLens(DRONE.mm * d / pinD); pinD = d; return; } /* Runde 590: two fingers change the lens */ if (PIN.size !== 2 || camMode !== 'dio') return;
    const d = pinDist(); if (pinD > 20 && d > 20) { isoZoom = Math.max(14, Math.min(ZMAX, isoZoom * pinD / d)); fitIso(); } pinD = d;
    const v = [...PIN.values()], an = Math.atan2(v[1][1] - v[0][1], v[1][0] - v[0][0]); if (pinA !== null) { let da = an - pinA; if (da > Math.PI) da -= 2 * Math.PI; if (da < -Math.PI) da += 2 * Math.PI; dioTarget -= da; } pinA = an; }); /* Runde 361 (Nutzer): two fingers also turn the view */
  const pinUp = e => { PIN.delete(e.pointerId); if (PIN.size < 2) { pinA = null; if (camMode === 'dio') store.set('hx.zoom', isoZoom); } };
  view.addEventListener('pointerup', pinUp); view.addEventListener('pointercancel', pinUp);
  view.addEventListener('pointermove', e => { if (e.pointerId !== did || PIN.size >= 2) return;
    if (camMode === 'dio') dioTarget -= (e.clientX - x0) * 0.008;
    else if (camMode === 'drohne') DRONE.yaw -= (e.clientX - x0) * 0.006 * Math.sqrt(24 / DRONE.mm); /* Runde 590 */
    else if (egoAn() && (DRV.on || RIDE.on)) HXEGO.dreh((e.clientX - x0) * .006); else if (camMode === 'chase' && !DRV.on && started && P.placed) P.yaw -= (e.clientX - x0) * 0.007; /* Runde 245: swipe sideways in the third-person view turns the figure (and the camera behind it) */
    tilt(-(e.clientY - y0) * 0.004); x0 = e.clientX; y0 = e.clientY; });
  const up = e => { if (e.pointerId !== did) return; did = null;
    if (e.type === 'pointerup' && Math.hypot(e.clientX - tx0, e.clientY - ty0) < 12 && performance.now() - tt0 < 400 && worldReady) tapAt(e.clientX, e.clientY); }; // a tap, not a swipe
  view.addEventListener('pointerup', up); view.addEventListener('pointercancel', up);
  view.addEventListener('wheel', e => { if (camMode === 'drohne') { droneLens(DRONE.mm * (e.deltaY > 0 ? 1 / 1.08 : 1.08)); e.preventDefault(); return; } if (camMode !== 'dio') return; isoZoom = Math.max(14, Math.min(ZMAX, isoZoom * (e.deltaY > 0 ? 1.1 : 0.9))); store.set('hx.zoom', isoZoom); fitIso(); e.preventDefault(); }, { passive: false });
}
$('bCam').addEventListener('click', () => setCam(naechsteCam()));
/* Runde 149 (phone test: the button only switched fullscreen on, never off): it toggles now; the icon and label follow the state,
   also when fullscreen is left another way (back gesture, Esc) */
{ const bt = $('bFull'), D = document, ON = 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5', OFF = 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5';
  const isFull = () => !!(D.fullscreenElement || D.webkitFullscreenElement);
  const show = () => { const f = isFull(); bt.setAttribute('aria-pressed', f ? 'true' : 'false'); bt.setAttribute('aria-label', f ? 'Vollbild beenden' : 'Vollbild'); const pa = bt.querySelector('path'); if (pa) pa.setAttribute('d', f ? ON : OFF); };
  bt.addEventListener('click', () => {
    if (isFull()) { const q = D.exitFullscreen ? D.exitFullscreen() : D.webkitExitFullscreen ? D.webkitExitFullscreen() : null; if (q && q.catch) q.catch(() => { }); return; }
    const el = D.documentElement, q = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen ? el.webkitRequestFullscreen() : undefined;
    if (q && q.catch) q.catch(() => toast('Vollbild geht hier nicht', 1600)); else if (q === undefined && !el.webkitRequestFullscreen) toast('Vollbild geht hier nicht', 1600); });
  D.addEventListener('fullscreenchange', show); D.addEventListener('webkitfullscreenchange', show); show(); }
/* Runde 369 (Nutzer: "das Sprechen-Symbol als allgemeiner Benutzen-Knopf: vor einer Person sprechen, vor einem Auto einsteigen, sonst später
   Benutzen"): one context button. In the car: get out; next to a parked or stopped car: get in; next to a passer-by: talk (the person stops
   and turns round); otherwise: where am I. The separate car button is gone */
const TALK = ['Moin!', 'Schönes Wetter heute, oder?', 'Ich muss weiter, entschuldige.', 'Hast du die Zombies gesehen?', 'Na, auch unterwegs?', 'Kennst du dich hier aus?', 'Pass auf die Autos auf!', 'Hier wohne ich schon ewig.'];
function nearPerson() { const S = window.HXPASS; if (!S || !S.list) return null; let b = null, bd = 2.8; for (const p of S.list) { const d = Math.hypot(p.x - P.x, p.z - P.z); if (d < bd && Math.abs(p.y - P.y) < 2) { bd = d; b = p; } } return b; }
const ACT_ICON = { lift: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M9 10l3-3 3 3M9 14l3 3 3-3"/></svg>', talk: $('bTalk').innerHTML, car: $('bCar').innerHTML, /* Runde 532: at a stop an info sign (i in a circle) */ halt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v6"/><path d="M12 7.5v.01" stroke-width="2.6"/></svg>' };
let actMode = '';
function actUpdate() { const m = RIDE.on ? 'raus' : DRV.on ? 'aus' : window.HXNH && HXNH.nah() ? 'lift' : (DRV.near || DRV.jack) ? 'ein' : nearPerson() ? 'talk' : nearStop() ? 'halt' : 'wo'; if (m === actMode) return; actMode = m; if (m === 'lift' && !HXNH.gesagt) { HXNH.gesagt = true; toast('Fahrstuhl: tippe auf den Knopf mit den Pfeilen', 3500); }
  const b = $('bTalk'); b.innerHTML = m === 'aus' || m === 'ein' || m === 'raus' ? wSym(m === 'raus' && RIDE.pose && RIDE.pose.cat === 'bus' ? '@rausbus' : '@' + m) || ACT_ICON.car : m === 'halt' ? ACT_ICON.halt : m === 'lift' ? ACT_ICON.lift : ACT_ICON.talk; b.classList.toggle('on', m !== 'wo');
  b.setAttribute('aria-label', m === 'aus' || m === 'raus' ? 'Aussteigen' : m === 'ein' ? (DRV.jack ? 'Auto kapern' : 'Einsteigen') : m === 'talk' ? 'Sprechen' : m === 'halt' ? 'Abfahrten' : m === 'lift' ? 'Fahrstuhl' : 'Wo bin ich?'); }
setInterval(() => { if (started) actUpdate(); }, 150);
$('bTalk').addEventListener('click', () => { actMode = ''; if (RIDE.on) return rideExitReq(); if (DRV.on) return leaveCar(); if (window.HXNH && HXNH.nah()) return HXNH.menue(); if (DRV.near || DRV.jack) return enterCar();
  const p = nearPerson(); if (p) { p.h = Math.atan2(P.x - p.x, P.z - p.z); p.wait = Math.max(p.wait || 0, 4); toast('„' + TALK[(Math.random() * TALK.length) | 0] + '“', 2400); return; }
  const hs = nearStop(); if (hs) return abfOpen(hs);
  const s = streetAt(P.x, P.z, 40); toast(s ? 'Du bist hier: ' + s : 'Hier hat die Straße keinen Namen.', 2200); });

/* Runde 529 (Nutzer: "an den Haltestellen eine Art Infopunkt, den man benutzen kann, und dann werden die nächsten Abfahrten angezeigt"):
   next to a stop (stele or shelter from the worker) the context button reads "Abfahrten"; it opens a departures board like the real ones -
   the next departures with line, destination and minutes, counting down. Data: Transitous (open DELFI data, real time where there is
   any) - the nearest stop of the stop search, then its stop times; asked only when the board is opened and at most every 45 s while
   it stays open (sparing use, as agreed for oepnv.js). Closes when walking away, with the X or Escape. */
const STOPS = new Map(), TRN = 'https://api.transitous.org/api/';
function nearStop() { let b = null, bd = 3.4; for (const a of STOPS.values()) for (let i = 0; i < a.length; i += 6) { const d = Math.hypot(a[i] - P.x, a[i + 1] - P.z); if (d < bd) { bd = d; b = [a[i], a[i + 1], a[i + 4]]; } } return b; }
const ABF = { el: null, st: null, id: null, name: '', list: null, last: -1e9, err: '', ids: new Map() };
function abfEl() { if (ABF.el) return ABF.el; const st = document.createElement('style');
  st.textContent = '#abf{position:fixed;left:50%;top:calc(env(safe-area-inset-top) + 64px);transform:translateX(-50%);width:min(92vw,420px);background:#14161a;border:3px solid #2e3238;border-radius:6px;padding:10px 12px 8px;z-index:60;font-family:var(--f-body);color:#ffb020;box-shadow:0 6px 24px rgba(0,0,0,.5);image-rendering:pixelated}'
    + '#abf .k{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;font-size:14px}#abf .k b{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}#abf .u{color:#e09018;font-variant-numeric:tabular-nums}'
    + '#abf .x{background:none;border:0;color:#8a8f96;font-size:20px;line-height:1;padding:0 2px;cursor:pointer}#abf .r{display:flex;align-items:center;gap:8px;padding:3px 0;font-size:14px;border-top:1px solid #23262b}'
    + '#abf .l{min-width:34px;text-align:center;border-radius:3px;font-size:12px;padding:2px 3px;font-weight:500}#abf .z{flex:1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}#abf .m{font-variant-numeric:tabular-nums;white-space:nowrap}'
    + '#abf .m.s{animation:abfb 1s steps(2) infinite}@keyframes abfb{50%{opacity:.3}}#abf .f{color:#8a8f96;font-size:11px;margin-top:6px}#abf .rt{color:#5fd07a}';
  document.head.appendChild(st); const el = document.createElement('div'); el.id = 'abf'; el.hidden = true; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Abfahrten');
  document.body.appendChild(el); return ABF.el = el; }
function abfClose() { if (ABF.el) ABF.el.hidden = true; ABF.st = null; }
function abfOpen(hs) { const el = abfEl(); const same = ABF.st && Math.hypot(ABF.st[0] - hs[0], ABF.st[1] - hs[1]) < 1; ABF.st = hs; el.hidden = false;
  if (!same) { ABF.list = null; ABF.err = ''; ABF.name = ''; ABF.last = -1e9; } abfDraw(); abfLoad(); }
async function abfLoad() { const hs = ABF.st; if (!hs || performance.now() - ABF.last < 45000) return; ABF.last = performance.now();
  try { const [la, lo] = toLatLon(hs[0], hs[1]), key = la.toFixed(4) + ',' + lo.toFixed(4); let hit = ABF.ids.get(key);
    if (!hit) { const r = await fetch(TRN + 'v1/reverse-geocode?place=' + la.toFixed(5) + ',' + lo.toFixed(5) + '&type=STOP'); const A = r.ok ? await r.json() : [];
      let bd = 300; for (const a of A) { if (a.type !== 'STOP') continue; const d = Math.hypot((a.lat - la) * 111320, (a.lon - lo) * 111320 * Math.cos(la * Math.PI / 180)); if (d < bd) { bd = d; hit = { id: a.id, name: a.name }; } }
      if (!hit) { if (ABF.st === hs) { ABF.err = 'Für diese Haltestelle gibt es keine Fahrplandaten.'; abfDraw(); } return; } ABF.ids.set(key, hit); }
    const r2 = await fetch(TRN + 'v5/stoptimes?stopId=' + encodeURIComponent(hit.id) + '&n=8'); if (!r2.ok) throw new Error(r2.status); const d = await r2.json();
    if (ABF.st !== hs) return; ABF.name = hit.name; ABF.list = (d.stopTimes || []).map(t => ({ n: t.routeShortName || t.displayName || '?', z: t.headsign || '', c: t.routeColor, tc: t.routeTextColor, rt: !!t.realTime,
      dep: Date.parse(t.place.departure || t.place.arrival), sch: Date.parse(t.place.scheduledDeparture || t.place.departure || t.place.arrival), mode: t.mode })).filter(t => !isNaN(t.dep)).sort((a, b) => a.dep - b.dep); ABF.err = ''; abfDraw();
  } catch (e) { if (ABF.st === hs) { ABF.err = navigator.onLine === false ? 'Keine Verbindung.' : 'Abfahrten gerade nicht abrufbar.'; ABF.last = performance.now() - 30000; abfDraw(); } } }
function abfDraw() { const el = ABF.el; if (!el || el.hidden) return; const now = Date.now(), city = (ABF.name.split(',')[0] || '').trim(), hh = new Date(now);
  el.textContent = ''; const k = document.createElement('div'); k.className = 'k'; const b = document.createElement('b'); b.textContent = ABF.name ? ABF.name.replace(/^[^,]+,\s*/, '') : 'Haltestelle';
  const u = document.createElement('span'); u.className = 'u'; u.textContent = String(hh.getHours()).padStart(2, '0') + ':' + String(hh.getMinutes()).padStart(2, '0');
  const x = document.createElement('button'); x.className = 'x'; x.type = 'button'; x.setAttribute('aria-label', 'Schließen'); x.textContent = '×'; x.onclick = abfClose; k.append(b, u, x); el.append(k);
  if (ABF.err) { const f = document.createElement('div'); f.className = 'r'; f.textContent = ABF.err; el.append(f); return; }
  if (!ABF.list) { const f = document.createElement('div'); f.className = 'r'; f.textContent = 'Lade Abfahrten …'; el.append(f); return; }
  const L = ABF.list.filter(t => t.dep > now - 30000).slice(0, 6); if (!L.length) { const f = document.createElement('div'); f.className = 'r'; f.textContent = 'Keine Abfahrten in nächster Zeit.'; el.append(f); }
  for (const t of L) { const r = document.createElement('div'); r.className = 'r'; const l = document.createElement('span'); l.className = 'l'; l.textContent = t.n;
    const bg = /^[0-9a-f]{6}$/i.test(t.c || '') ? '#' + t.c : /TRAM|SUBWAY/.test(t.mode) ? '#c8231e' : /RAIL|SUBURBAN/.test(t.mode) ? '#3a6fd8' : '#2f8a3a'; l.style.background = bg;
    l.style.color = /^[0-9a-f]{6}$/i.test(t.tc || '') ? '#' + t.tc : (parseInt(bg.slice(1, 3), 16) * .3 + parseInt(bg.slice(3, 5), 16) * .59 + parseInt(bg.slice(5, 7), 16) * .11 > 150 ? '#111' : '#fff');
    const z = document.createElement('span'); z.className = 'z'; z.textContent = city && t.z.startsWith(city + ',') ? t.z.slice(city.length + 1).trim() : t.z;
    const mi = Math.round((t.dep - now) / 60000), m = document.createElement('span'); m.className = 'm' + (mi <= 0 ? ' s' : ''); m.textContent = mi <= 0 ? 'sofort' : mi + ' min';
    if (t.rt && Math.abs(t.dep - t.sch) >= 60000) { const dl = Math.round((t.dep - t.sch) / 60000); m.title = (dl > 0 ? '+' : '') + dl + ' min'; }
    r.append(l, z, m); el.append(r); }
  const f = document.createElement('div'); f.className = 'f'; f.textContent = 'Fahrplan und Echtzeit: Transitous (DELFI)'; el.append(f); }
setInterval(() => { if (!ABF.st) return; if (Math.hypot(ABF.st[0] - P.x, ABF.st[1] - P.z) > 8 || DRV.on) return abfClose(); abfDraw(); abfLoad(); }, 5000);
addEventListener('keydown', e => { if (e.key === 'Escape' && ABF.st) abfClose(); });

/* input */
const stick = $('stick'), knob = $('knob'); let jx = 0, jy = 0, sid = null;
function smove(e) { const r = stick.getBoundingClientRect(); let dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2); const Rr = r.width * .36, l = Math.hypot(dx, dy); if (l > Rr) { dx *= Rr / l; dy *= Rr / l; }
  knob.style.transform = 'translate(' + dx + 'px,' + dy + 'px)'; jx = dx / Rr; jy = dy / Rr; }
stick.addEventListener('pointerdown', e => { sid = e.pointerId; stick.setPointerCapture(sid); smove(e); e.preventDefault(); });
stick.addEventListener('pointermove', e => { if (e.pointerId === sid) smove(e); });
const send = e => { if (e.pointerId !== sid) return; sid = null; jx = jy = 0; knob.style.transform = ''; };
stick.addEventListener('pointerup', send); stick.addEventListener('pointercancel', send);
const keys = {};
/* Runde 125: while the world is still building in the Matrix style there is no steering - the controls are hidden (.hud.laden)
   and game keys are swallowed here (capture phase, before every other key handler); Tab/Escape and typing in fields still work */
addEventListener('keydown', e => { if (!started || worldReady || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || e.key === 'Tab' || e.key === 'Escape') return; e.stopImmediatePropagation(); if (e.key === ' ' || e.key.startsWith('Arrow')) e.preventDefault(); }, true);
addEventListener('keydown', e => { if (e.target.tagName === 'INPUT') return; const k = e.key.toLowerCase(); keys[k] = true; if (k === ' ') { jump(); e.preventDefault(); } if (k === 'v') DRONE.on ? droneOff() : droneOn(); if (DRONE.on && (k === '+' || k === '-')) droneLensStep(k === '+' ? 1 : -1); if (k === 'k') setCam(naechsteCam()); if (camMode === 'dio' && (k === 'q' || k === 'e')) rotateIso(k === 'q' ? -1 : 1); if (k.startsWith('arrow')) e.preventDefault(); });
addEventListener('keyup', e => { keys[e.key.toLowerCase()] = false; });
const P = { x: 0, z: 0, y: 0, yaw: Math.PI, vy: 0, speed: 0, phase: 0, ground: true, placed: false };
/* Runde 46: solid things one can stand on - house roofs and parked cars (phone test: "jump onto any object in front of you,
   over it when it is narrow"; "I can't get out of the water"). objTop = highest solid top at x/z, -Infinity where there is none. */
const CARG = { ver: -1, g: new Map() };
function carTop(x, z) {
  if (CARG.ver !== carVer) { CARG.ver = carVer; CARG.g.clear(); for (const a of carTiles.values()) for (let i = 0; i < a.length; i += 6) { if (a[i + 3] >= 8 || a[i + 3] < 0 || a[i + 5] < 100 && parkFz(a, i) >= 0) continue; /* boats, aircraft; cars someone got into; motorcycles */
      const k = Math.floor(a[i] / 8) * 100003 + Math.floor(a[i + 1] / 8); let l = CARG.g.get(k); if (!l) CARG.g.set(k, l = []); l.push(a[i], a[i + 1], a[i + 2]); } }
  let top = -Infinity; const ix = Math.floor(x / 8), iz = Math.floor(z / 8);
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const l = CARG.g.get((ix + a) * 100003 + iz + b); if (!l) continue;
    for (let i = 0; i < l.length; i += 3) { const dx = x - l[i], dz = z - l[i + 1], s = Math.sin(l[i + 2]), c = Math.cos(l[i + 2]);
      if (Math.abs(dx * s + dz * c) < 2.0 && Math.abs(dx * c - dz * s) < .9) top = Math.max(top, terrainH(l[i], l[i + 1], parkH(l[i], l[i + 1])) + 1.45); } }
  return top; }
function objTop(x, z) { const b = buildingAt(x, z); return Math.max(b ? b.h : -Infinity, carTop(x, z)); }
/* Runde 723 (Nutzer, Neue Mainbrücke Ochsenfurt: the car stood in the river under the bridge): whoever is set down (getting in and out, back on the road,
   the autopilot's jump, reload, teleport) keeps the height he had (y); over water a bridge's deck always counts, never the river below it */
function setzH(x, z, y) { const h = terrainH(x, z, y); if (waterAt(x, z)) { const d = spanDeck(x, z); if (d !== null && d > h + 1) return d; } return h; }
function parkMerk(x, z, y) { const h = setzH(x, z, y); if (h > terrainH(x, z) + 1) PARKY.set(parkKey(x, z), h); return h; } // a car left on a bridge stays on it
function groundAt(x, z, y) { const w = waterFloor(x, z); return w ? w.y : terrainH(x, z, y); }
// what the figure meets ahead: ground, a railing (as a thin wall ~1 m high) or a solid top - the highest
function surfAhead(x, z, y) { let s = groundAt(x, z, y); const o = objTop(x, z); if (o > s) s = o; if (railAt(x, z)) s = Math.max(s, terrainRaw(x, z) + 1.0); return s; }
// aimed jump: look up to 4.5 m ahead; an obstacle up to 3.2 m high is jumped onto, a narrow one (<= 1.6 m deep) jumped over;
// otherwise the plain 1.3 m jump. Also from the water (a steep bank). Height and distance are worked out so the figure clears the edge.
/* Runde 133: wall dodge (like Unreal Tournament, simplified, no new button): in the air, jump while touching a wall (or right in front
   of one) kicks the figure off it - away from the wall, keeping the sideways motion, up again. Up to 3 per flight, so a narrow alley
   can be climbed zig-zag; the double jump stays available. Costs nothing per frame: the wall contact is the collision test the
   movement does anyway; only the jump press probes one point ahead. */
/* Runde 216: only real walls (house outlines and LoD2 buildings) count - not cars, trees, crates or other things */
function wallTop(x, z) { const b = buildingAt(x, z); return Math.max(b ? b.h : -Infinity, lod2Top(x, z)); }
function wallDodge() {
  if ((P.wd || 0) >= 3) return false;
  let nx = 0, nz = 0; const w = P.wall, fx = Math.sin(P.yaw), fz = Math.cos(P.yaw);
  if (w && time - w.t < .3 && [.5, .8].some(d => wallTop(P.x - w.nx * d, P.z - w.nz * d) > P.y + .45)) { nx = w.nx; nz = w.nz; }
  else for (const d of [.55, .9]) if (wallTop(P.x + fx * d, P.z + fz * d) > P.y + .45) { nx = -fx; nz = -fz; break; } // facing a wall just ahead
  if (!nx && !nz) return false;
  { let sx = 0, sz = 0; for (let k = 0; k < 8; k++) { const h = k * Math.PI / 4, cx = Math.sin(h), cz = Math.cos(h); if (wallTop(P.x + cx * .8, P.z + cz * .8) > P.y + .45) { sx -= cx; sz -= cz; } }
    if (sx * nx + sz * nz > 0) { nx = sx; nz = sz; } } // the wall's real direction (any angle, also corners): away from all blocked sides
  const l = Math.hypot(nx, nz); if (!l) return false; nx /= l; nz /= l;
  const dn = fx * nx + fz * nz, tx = fx - dn * nx, tz = fz - dn * nz; // sideways part of the motion along the wall
  let ox = nx + tx * .8, oz = nz + tz * .8; const ol = Math.hypot(ox, oz); ox /= ol; oz /= ol;
  P.kick = { vx: ox * 9, vz: oz * 9, t: 0 }; P.speed = 0; P.yaw = Math.atan2(ox, oz); P.hop = null;
  P.vy = 7.8; P.wd = (P.wd || 0) + 1; P.wall = null; P.flip = 0; FIGS.land = .12; // a short crouch: the push-off
  return true; }
/* Runde 573: the direction away from a wall near (x, z): 12 probes at radius r, a wall counts where it reaches above y; null when none or when boxed in */
function wallN(x, z, y, r) { let sx = 0, sz = 0, nb = 0; for (let k = 0; k < 12; k++) { const h = k * Math.PI / 6, cx = Math.sin(h), cz = Math.cos(h); if (wallTop(x + cx * r, z + cz * r) > y) { sx -= cx; sz -= cz; nb++; } }
  const nl = Math.hypot(sx, sz); return nb && nb <= 6 && nl > .5 ? { nx: sx / nl, nz: sz / nl } : null; }
function wallRunEnd(cd) { const R = P.wr; if (!R) return; P.wrLast = { nx: R.nx, nz: R.nz, y: R.y }; P.wrCd = time + cd; P.wr = null; }
function jump() { if (DRV.on || P.hold || DRONE.on) return; // P.hold: inside a telephone booth (zellen.js)
  if (P.wr) { const R = P.wr; let ox = R.nx * .9 + R.tx, oz = R.nz * .9 + R.tz; const ol = Math.hypot(ox, oz); ox /= ol; oz /= ol; /* Runde 573: wall jump - away from the wall and onwards */
    P.yaw = Math.atan2(ox, oz); P.speed = R.sp * .8; P.kick = { vx: R.nx * 5, vz: R.nz * 5, t: 0 }; P.vy = 8.4; P.dj = false; P.wd = 0; FIGS.land = .1; wallRunEnd(.28); return; }
  /* Runde 130: double jump - once more in the air (not from the water), with a front flip; reset on landing */
  if (!(P.ground || P.swim || P.wade)) { if (!worldReady || wallDodge()) return; if (P.dj) return; P.dj = true; P.vy = Math.max(P.vy, 0) * .25 + 7.2; P.flip = 0; return; }
  P.dj = false; P.flip = undefined; // a jump from the ground: the double jump is available again
  const G = 22, fx = Math.sin(P.yaw), fz = Math.cos(P.yaw), base = P.y, S = [];
  for (let d = .4; d <= 4.5; d += .2) S.push([d, surfAhead(P.x + fx * d, P.z + fz * d, base + 3.5)]);
  let i1 = S.findIndex(([, s]) => s - base > .35);
  if (i1 < 0 || S[i1][0] > 3.2) { P.vy = P.swim ? 6.5 : 7.5; P.ground = false; return; } // nothing in front: plain jump (from the water a smaller one)
  const d1 = S[i1][0]; let H = S[i1][1], i2 = -1;
  for (let k = i1; k < S.length; k++) { if (S[k][1] > H) H = S[k][1]; if (S[k][1] < H - .5) { i2 = k; break; } }
  const rise = H - base; if (rise > 5.0) { P.vy = 7.5; P.ground = false; return; } // too high: plain jump (Runde 75: up to 5 m - garages, sheds, bus shelters, measured from the lower side)
  const over = i2 >= 0 && S[i2][0] - d1 <= 1.6, dl = over ? Math.min(4.5, S[i2][0] + .6) : d1 + .8, L = over ? surfAhead(P.x + fx * dl, P.z + fz * dl, base) : H;
  let extra = .35, vy = 0, v = 0;
  for (let it = 0; it < 12; it++, extra += .2) { vy = Math.sqrt(2 * G * (rise + extra)); const tl = (vy + Math.sqrt(Math.max(0, vy * vy - 2 * G * (L - base)))) / G,
      tr = (vy - Math.sqrt(Math.max(0, vy * vy - 2 * G * (rise + .1)))) / G; v = dl / tl; if (v * tr <= d1 - .15) break; } // above the edge before reaching it
  P.vy = vy; P.ground = false; P.hop = { vx: fx * v, vz: fz * v, t: 0 }; P.speed = Math.max(P.speed, Math.min(v, 6)); }
$('bJump').addEventListener('pointerdown', e => { e.preventDefault(); jump(); });
$('bUse').addEventListener('pointerdown', e => { e.preventDefault(); useItem(); if (window.HXWAFFEN && HXWAFFEN.ist(HAND.id) && HXWAFFEN.WAFFEN[HAND.id].auto) { FIRE.on = true; try { $('bUse').setPointerCapture(e.pointerId); } catch (_) { } } });
/* Runde 368 (Nutzer: "ein Auswahlrad übers UI, wie bei Battlefield oder GTA; zusätzlich in den Optionen"): hold the small button above
   "Benutzen", slide towards an item, let go = it is in the hand; a short tap leaves the wheel open to tap an item. Key: hold Tab. */
/* Runde 618: symbols from symbole.js; the pixel picture only for a thing without one */
const wSym = id => { const d = (window.HXSYM || {})[id]; return d ? '<svg class="wsym s-' + id.replace('@', '') + '" viewBox="0 0 256 256" aria-hidden="true">' + d + '</svg>' : ''; };
var WICON = {}; function wIcon(id) { if (id === 'nichts') return ''; if (!WICON[id]) WICON[id] = wSym(id); if (!WICON[id]) { const { t } = itemTex(id); WICON[id] = '<img alt="" src="' + t.image.toDataURL() + '">'; t.dispose(); } return WICON[id]; }
function wheelIcon() { if (!WICON) return; const b = $('bWheel'); if (b) b.innerHTML = wIcon(HAND.id); }
{ const w = document.createElement('div'); w.id = 'wheel'; w.hidden = true; w.innerHTML = '<div class="wring"></div><div class="wmid"></div>'; document.body.appendChild(w); }
/* Runde 368 (Nutzer: "damit es weniger Knöpfe werden, auch das Auto herbeirufen und das Sprinten mit ins Auswahlrad"): two actions in the ring */
const WACT = { '@rennen': () => running ? 'Gehen' : 'Rennen', '@auto': () => 'Auto rufen', '@drohne': () => 'Drohne' };
/* Runde 573 (Nutzer: "das Radmenü wird zu voll - unterteilen in Waffen und andere Dinge"). Research (radial menu guides, Apex/GTA-style weapon
   wheels, pie-menu studies): about 8 segments is the most a ring takes and stays fast to hit; more things go into groups - each segment one
   group that carries the thing last chosen in it, sub-items one level deeper. So: the ring shows the groups (hand free, close combat, guns,
   throwing and explosives, tools) and the two actions. Slide onto a group and let go = the thing last used from it (fast, like before);
   stay on a group with several things for a moment (or tap it) = the ring opens that group, slide or tap the thing; the middle goes back. */
const WGRP = [{ id: 'hand', name: 'Hand frei' }, { id: 'nah', name: 'Nahkampf' }, { id: 'schuss', name: 'Schusswaffen' }, { id: 'werfen', name: 'Werfen & Sprengen' }, { id: 'magie', name: 'Zauber' }, { id: 'werkzeug', name: 'Werkzeug' }];
const wGrpOf = id => id === 'nichts' ? 'hand' : !window.HXWAFFEN ? 'werkzeug' : HXWAFFEN.WAFFEN[id] ? 'schuss' : (HXWAFFEN.ZAUBER || {})[id] ? 'magie' : (HXWAFFEN.NAHKAMPF || {})[id] ? 'nah' : HXWAFFEN.DINGE[id] || id === 'molotow' ? 'werfen' : 'werkzeug';
const wGrpItems = g => Object.keys(ITEMS).filter(id => wGrpOf(id) === g);
const WLAST = Object.assign({}, store.get('hx.wgrp') || {});
const wGrpCur = g => { const L = wGrpItems(g), l = g === wGrpOf(HAND.id) ? HAND.id : WLAST[g]; return L.includes(l) ? l : L[0]; };
const WH = { open: false, sel: null, t0: 0, lvl: null, dwell: 0, ids: [] };
const wName = id => WACT[id] ? WACT[id]() : id[0] === '#' ? (WGRP.find(g => g.id === id.slice(1)) || {}).name : (ITEMS[id] || 'Nichts');
const wPic = id => id === '@rennen' ? wSym(running ? '@gehen' : '@rennen') || $('bRun').innerHTML : id === '@auto' ? wSym(id) || $('bCall').innerHTML : id === '@drohne' ? wSym(id) || DRONE_SVG : id[0] === '#' ? (id === '#hand' ? wSym('nichts') || '<b class="whand">✋</b>' : wIcon(wGrpCur(id.slice(1)))) : wIcon(id);
function wheelBuild() { const ring = $('wheel').querySelector('.wring'); ring.querySelectorAll('.wseg').forEach(e => e.remove());
  WH.ids = WH.lvl ? wGrpItems(WH.lvl) : WGRP.map(g => '#' + g.id).concat(Object.keys(WACT));
  WH.ids.forEach((id, k) => { const a = k / WH.ids.length * 6.2832, e = document.createElement('div'), g = id[0] === '#' ? id.slice(1) : null, n = g ? wGrpItems(g).length : 0;
    e.className = 'wseg' + ((g ? g === wGrpOf(HAND.id) : id === HAND.id) ? ' cur' : ''); e.dataset.id = id;
    e.style.left = 150 + Math.sin(a) * 108 + 'px'; e.style.top = 150 - Math.cos(a) * 108 + 'px';
    e.innerHTML = wPic(id) + '<span>' + wName(id) + '</span>' + (n > 1 ? '<i class="wmore">' + n + '</i>' : ''); ring.appendChild(e); });
  $('wheel').classList.toggle('sub', !!WH.lvl); }
function wheelOpen() { WH.lvl = null; wheelBuild(); $('wheel').hidden = false; WH.open = true; WH.sel = null; WH.t0 = performance.now(); wheelMark(null); }
function wheelSub(g) { WH.lvl = g; WH.sel = null; clearTimeout(WH.dwell); wheelBuild(); wheelMark(null); }
function wheelMark(id) { if (id !== WH.sel) { clearTimeout(WH.dwell); if (id && id[0] === '#' && wGrpItems(id.slice(1)).length > 1) WH.dwell = setTimeout(() => { if (WH.open && WH.sel === id) wheelSub(id.slice(1)); }, 420); }
  WH.sel = id; for (const e of $('wheel').querySelectorAll('.wseg')) e.classList.toggle('on', e.dataset.id === id);
  $('wheel').querySelector('.wmid').innerHTML = id ? (id[0] === '#' && id !== '#hand' ? wName(id) + '<small>' + (ITEMS[wGrpCur(id.slice(1))] || '') + '</small>' : wName(id)) : WH.lvl ? '‹ zurück<small>' + wName('#' + WH.lvl) + '</small>' : 'Auswahl'; }
function wheelAt(x, y) { const dx = x - innerWidth / 2, dy = y - innerHeight / 2; if (Math.hypot(dx, dy) < 40) return null; const a = (Math.atan2(dx, -dy) + 6.2832) % 6.2832, n = WH.ids.length; return WH.ids[Math.round(a / 6.2832 * n) % n]; }
function wheelClose(pick) { clearTimeout(WH.dwell); const id = WH.sel;
  if (pick && id) { if (id === '@rennen') { setRun(!running); toast(running ? 'Rennen' : 'Gehen', 900); } else if (id === '@auto') { if (!DRV.on) callCar(); } else if (id === '@drohne') { if (!DRONE.on) droneOn(); }
    else { const it = id[0] === '#' ? wGrpCur(id.slice(1)) : id; WLAST[wGrpOf(it)] = it; store.set('hx.wgrp', WLAST); store.set('hx.itemSet', true); setItem(it); } }
  $('wheel').hidden = true; WH.open = false; WH.lvl = null; }
$('bWheel').addEventListener('pointerdown', e => { e.preventDefault(); if (WH.open) return wheelClose(false); wheelOpen(); WH.sx = e.clientX; WH.sy = e.clientY; WH.slid = false; try { $('bWheel').setPointerCapture(e.pointerId); } catch (_) { } });
$('bWheel').addEventListener('pointermove', e => { if (!WH.open || !e.buttons) return; if (Math.hypot(e.clientX - WH.sx, e.clientY - WH.sy) > 24) WH.slid = true; if (WH.slid) wheelMark(wheelAt(e.clientX, e.clientY)); });
$('bWheel').addEventListener('pointerup', e => { if (!WH.open || !WH.slid) return; const id = wheelAt(e.clientX, e.clientY); if (id) { wheelMark(id); wheelClose(true); } }); /* a tap without sliding keeps the wheel open */
$('wheel').addEventListener('pointermove', e => { if (WH.open) wheelMark(wheelAt(e.clientX, e.clientY)); });
$('wheel').addEventListener('pointerup', e => { if (!WH.open || performance.now() - WH.t0 < 150) return; const id = wheelAt(e.clientX, e.clientY);
  if (!id && WH.lvl) { WH.lvl = null; wheelBuild(); wheelMark(null); return; } /* the middle of a group: back to the groups */
  if (id && id[0] === '#' && !WH.slid && wGrpItems(id.slice(1)).length > 1 && !WH.lvl) { wheelSub(id.slice(1)); return; } /* tapped: open the group */
  if (id) wheelMark(id); wheelClose(!!id); });
addEventListener('keydown', e => { if (e.key === 'Tab' && started && e.target.tagName !== 'INPUT') { e.preventDefault(); if (!e.repeat && !WH.open && !DRV.on) wheelOpen(); } });
addEventListener('keyup', e => { if (e.key === 'Tab' && WH.open) wheelClose(true); });
addEventListener('mousemove', e => { if (WH.open) wheelMark(wheelAt(e.clientX, e.clientY)); });
wheelIcon();
for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) $('bUse').addEventListener(ev, () => { FIRE.on = false; }); $('bUse').addEventListener('click', e => { if (e.detail === 0) useItem(); }); /* Runde 362 */
let running = !!store.get('hx.run');
function setRun(v) { running = v; store.set('hx.run', v); $('bRun').classList.toggle('on', v); $('bRun').setAttribute('aria-pressed', v); }
$('bRun').addEventListener('click', () => { setRun(!running); toast(running ? 'Rennen' : 'Gehen', 900); });
setRun(running);
{ const w = $('rWind'), v = store.get('hx.wind'); w.value = v === null ? 1 : v; spriteUniforms.uWind.value = +w.value;
  w.addEventListener('input', () => { spriteUniforms.uWind.value = +w.value; store.set('hx.wind', +w.value); }); }
$('bJump').addEventListener('click', e => { if (e.detail === 0) jump(); });

/* ================================================================ data from worker */
const meshes = new Map(), tiles = new Map(); let MESHV = 0, GNDV = 0; const isGnd = o => !!o && !!o.geometry && (o.material === groundMat || !!(o.material && o.material.userData && o.material.userData.gRas)); /* Runde 668: GNDV counts ground parts only */ { const st = meshes.set, de = meshes.delete, cl = meshes.clear; meshes.set = function (k, v) { MESHV++; if (isGnd(v) || isGnd(this.get(k))) GNDV++; return st.call(this, k, v); }; meshes.delete = function (k) { MESHV++; if (isGnd(this.get(k))) GNDV++; return de.call(this, k); }; meshes.clear = function () { MESHV++; GNDV++; return cl.call(this); }; } /* Runde 485: counts every change (a swap keeps the size) */
const CELL = 20, bgrid = new Map(), BGK = new Map(); /* Runde 668: tile -> the grid cells holding its outlines; taking a tile out went through all cells of the city each time */
function bgAdd(k, it) { const arr = bgrid.get(k); if (arr) arr.push(it); else bgrid.set(k, [it]); let c = BGK.get(it.tile); if (!c) BGK.set(it.tile, c = new Set()); c.add(k); }
function bgDrop(pre, whole, l2) { for (const [t, c] of BGK) { if (whole ? t !== pre : !t.startsWith(pre)) continue; for (const k of c) { const arr = bgrid.get(k); if (!arr) { c.delete(k); continue; } const b = arr.filter(i => !(i.tile === t && (!l2 || i.l2))); if (b.length !== arr.length) { if (b.length) bgrid.set(k, b); else bgrid.delete(k); } if (!b.some(i => i.tile === t)) c.delete(k); } if (!c.size) BGK.delete(t); } }
const gk = (ix, iz) => ix * 100003 + iz;
/* Runde 668 (Nutzer: "beim Fahren ruckelt es stark", log v1400: 2-3 s without a picture whenever 3D houses came in): while playing, finished parts wait in a row and go in in their order, 5 ms a picture
   (at least one part), more only when many wait. While the world loads and in the background all go in at once as before */
const INQ = [], INQT = /^(ground|bld|trees|roofthings|bedg|poolw|water|lod2idx|lod2|recolour|signs|drop|rescweg|lights|roofs|stops|arena|sights|terrain|terrainH0)$/;
function onData(e) { if (INQ.length || worldReady && !document.hidden) { if (INQT.test(e.data.type)) { if (e.data.type !== 'drop') LOADT.last = performance.now(); e.hxT = performance.now(); INQ.push(e); if (!worldReady || document.hidden) inqAll(); return; } } onPart(e); }
function inqAll() { while (INQ.length) onPart(INQ.shift()); }
function inqStep() { if (!INQ.length) { inqStep.t = performance.now(); return; } if (!worldReady) return inqAll(); const t0 = performance.now(), age = t0 - INQ[0].hxT, dtF = Math.min(120, t0 - inqStep.t || 16), lim = Math.max(5, dtF * .15) * (age > 800 ? 3 : age > 350 ? 2 : 1); /* a share of the picture's time: at 14 pictures a second 5 ms each fell behind (ground missing for 1.7 s, Hamburg) */ inqStep.t = t0; do onPart(INQ.shift()); while (INQ.length && performance.now() - t0 < lim); }
document.addEventListener('visibilitychange', () => { if (document.hidden) inqAll(); });
function onPart(e) {
  const m = e.data;
  if (m.type !== 'status' && m.type !== 'info') LOADT.last = performance.now(); /* Runde 428: last build result (load time in the FPS display) */
  if (window.HXLI) HXLI.msg(m); // Runde 122: loading info panel
  hxLogMsg(m); /* Runde 467 */
  if (m.type === 'ground') {
    farDirty = true;
    addMesh(m.key, m, m.gtex ? rasMat(m.key, m.gtex) : groundMat);
    if (m.glow && m.glow.pos.length) addMesh(m.key + ':glow', m.glow, lampMat);
    addBeacons(m.key, m.bea); addRotors(m.key, m.rot); if (window.HXBUE) HXBUE.add(scene, m.key, m.bue); if (window.HXLEBEN) HXLEBEN.add(scene, m.key, m.amp); /* Runde 567: level crossings */
    addSprites(m.key, m.spr);
    if (m.refl && m.refl.length) { const k = m.key + ':sprr', old = meshes.get(k); if (old) { scene.remove(old); old.geometry.dispose(); } const rm = makeSpriteMesh(m.refl, false); rm.renderOrder = 1; scene.add(rm); meshes.set(k, rm); } // tree reflections on the water
    setCarTile(m.key, m.cars);
    if (window.HXW) window.HXW.tile(m.key, m.welt);
    const t = { key: m.key, names: m.names, samples: m.samples, sqNames: m.sqNames, pedNames: new Set(m.pedNames || []), spawn: m.spawn, start: m.start || m.spawn, blds: [] };
    const c = m.collide, laden = m.map && m.map.laden ? new Set(m.map.laden) : null;
    for (let i = 0; i < c.length;) {
      const n0 = c[i], sh = laden && laden.has(i), n = Math.abs(n0), h = c[i + 1], base = c[i + 2], p = c.subarray(i + 3, i + 3 + n * 2); i += 3 + n * 2; // h: absolute roof height, base: ground level
      let a = Infinity, b = -Infinity, cc = Infinity, d = -Infinity; for (let k = 0; k < p.length; k += 2) { if (p[k] < a) a = p[k]; if (p[k] > b) b = p[k]; if (p[k + 1] < cc) cc = p[k + 1]; if (p[k + 1] > d) d = p[k + 1]; }
      const it = { p, h, base, minx: a, maxx: b, minz: cc, maxz: d, tile: m.key }; t.blds.push(it); if (sh) it.shop = true; if (n0 < 0) it.drawn = true; /* Runde 582 (Mauerprobe Rothenburg: 122 von 170 Mauerproben ohne Kollision): n < 0 - drawn from the map (wall, hedge, monument, fence, tower foot, stilts), no house outline: never a ghost under LoD2 */
      for (let ix = Math.floor(a / CELL); ix <= Math.floor(b / CELL); ix++) for (let iz = Math.floor(cc / CELL); iz <= Math.floor(d / CELL); iz++) bgAdd(gk(ix, iz), it);
    }
    obenSet(m.key, m.map && m.map.ocol); if (m.map && m.map.tcol) addCollide(m.key, Float32Array.from(m.map.tcol), false, 'teil'); /* Runde 621 (Rostock, narrow court: only wall in the picture, no figure): houses drawn from OSM building parts had no outline at all - no wall, no see-through; 'teil': still open in stadiums and station halls */
    if (m.map && m.map.scol) addCollide(m.key, Float32Array.from(m.map.scol), false, true); /* Runde 501: landmark models collide (keep: no ghost over the hidden LoD2) */
    if (m.map && m.map.scut) { const c = m.map.scut; for (let i = 0; i < c.length;) { const n = c[i], p = Float32Array.from(c.slice(i + 3, i + 3 + n * 2)); let a = Infinity, b = -Infinity, cc = Infinity, d = -Infinity; for (let k = 0; k < p.length; k += 2) { a = Math.min(a, p[k]); b = Math.max(b, p[k]); cc = Math.min(cc, p[k + 1]); d = Math.max(d, p[k + 1]); } SCUT.set(m.key + ':' + i, { p, h: c[i + 1], base: c[i + 2], minx: a, maxx: b, minz: cc, maxz: d, tile: m.key }); i += 3 + n * 2; } } /* Runde 501: whole outline of a landmark model - only for the see-through cut (walking through the Brandenburger Tor) */
    t.map = drawTileMap(m.map); t.roads = m.map && m.map.roads; t.areas = m.map && m.map.areas; t.friedhoefe = (m.map && m.map.friedhoefe) || []; addGraves(m.key, m.map && m.map.graves); addHedges(m.key, m.map && m.map.hedges); addPlats(m.key, m.map && m.map.plats); t.stuetzen = (m.map && m.map.stuetzen) || []; t.sonder = (m.map && m.map.sonder) || []; /* Runde 204: fantasy cemeteries, for riddles later */ tiles.set(m.key, t); TILEVER++;
    if (m.dips && m.dips.length) DIPS_APP.set(m.key, m.dips); else DIPS_APP.delete(m.key); DPV++;
    if (m.pass && m.pass.length) PASS_APP.set(m.key, m.pass); else PASS_APP.delete(m.key);
    if (m.pools && m.pools.length) { m.pools.f = m.poolF; POOLS_APP.set(m.key, m.pools); } else POOLS_APP.delete(m.key);
    if (m.einr && m.einr.length) EINR.set(m.key, m.einr); else EINR.delete(m.key); /* Runde 252 */
    if (m.rails && m.rails.length) RAILS.set(m.key, m.rails); else RAILS.delete(m.key);
    if (m.dz) { if (m.dz.por) { const p = m.dz.por, M = m.dz.por = new Map(); for (let i = 0; i < p.length; i += 2) M.set(p[i], p[i + 1]); } if (m.dz.fein) { const p = m.dz.feinA = m.dz.fein, M = m.dz.fein = new Map(); for (let i = 0; i < p.length; i += 51) M.set(p[i], i + 1); } DZ_APP.set(m.key, m.dz); } else DZ_APP.delete(m.key);
    if (m.elev && m.elev.length) ELEV_APP.set(m.key, m.elev); else ELEV_APP.delete(m.key); BRV++;
    if (m.span && m.span.length) SPAN_APP.set(m.key, m.span); else SPAN_APP.delete(m.key);
    rampSet(m.key, m.ramp);
    if (!P.placed) placePlayer();
    loaded.ground = true; checkReady();
  } else if (m.type === 'bld') { addMesh(m.key, m, bldMat); loaded.bld = true; checkReady();
    /* Runde 479: map houses drawn in a LoD2 area keep their outline as a wall (see itemGhost) */
    if (m.resc && m.resc.length) { for (let i = 0; i < m.resc.length; i += 2) { const x = m.resc[i], z = m.resc[i + 1]; for (const b of bgrid.get(gk(Math.floor(x / CELL), Math.floor(z / CELL))) || []) if (!b.l2 && x >= b.minx && x <= b.maxx && z >= b.minz && z <= b.maxz && inPoly(x, z, b.p)) b.drawn = true; } L2VER++; } }
  else if (m.type === 'trees') addMesh(m.key, m, groundMat);
  else if (m.type === 'roofthings') { if (m.pos) addMesh(m.key, m, m.fac ? bldMat : groundMat); else { const o = meshes.get(m.key); if (o) { scene.remove(o); o.geometry.dispose(); meshes.delete(m.key); } } } // AC units, vents, chimneys, dishes on LoD2 roofs (solid)
  else if (m.type === 'wo') { if (m.id === WO.id && m.r) { WO.r = m.r; WO.last = ''; if (!$('bigmap').hidden) hereText(); } }
  else if (m.type === 'maptile') { BIG.pending.delete(m.key); const sc = m.z >= 14 ? .4 : m.z === 13 ? .2 : m.z === 12 ? .1 : .05; const mp = m.map && drawTileMap(m.map, sc); BIG.tiles.set(m.key, mp ? { z: m.z, map: mp } : null);
    if (BIG.tiles.size > 220) { const k0 = BIG.tiles.keys().next().value; BIG.tiles.delete(k0); } drawBig(); }
  else if (m.type === 'bedg') addMesh(m.key, m, groundMat); /* Runde 264: bed of rivers and lakes */
  else if (m.type === 'poolw') { addMesh(m.key, m, poolWMat); const o = meshes.get(m.key); if (o) o.renderOrder = 2; } /* Runde 263: see-through pool water */
  else if (m.type === 'water') { if (m.field) { WFIELDS.set(m.key, m.field); cullSpritesIn(m.key); } const mat = m.field ? waterMat(m.field) : groundMat; addMesh(m.key, m, mat); const o = meshes.get(m.key); if (o && m.field) o.userData.ownMat = true; }
  else if (m.type === 'lod2idx') { // LoD2 buildings replaced by OSM buildings (implausible blocks)
    const o = meshes.get(m.key); if (o) { o.geometry.setIndex(new THREE.BufferAttribute(m.idx, 1)); } { const src = L2SRC.get(m.key); if (src) addL2H(m.key, src.pos, src.gid, m.idx); }
    for (const k of [m.key + ':spr', m.key + ':sprs']) { const s = meshes.get(k); if (s) { scene.remove(s); s.geometry.dispose(); meshes.delete(k); } }
    addSprites(m.key, m.spr);
    /* Runde 479: hidden LoD2 houses no longer collide - the outlines of the houses still shown replace those of this tile */
    if (m.collide) { bgDrop(m.key, true, true); addCollide(m.key, m.collide, true, false, m.collideG); L2VER++; }
  }
  else if (m.type === 'lod2') { addL2H(m.key, m.pos, m.gid, m.idx); if (m.collide) addCollide(m.key, m.collide, true, false, m.collideG); addMesh(m.key, m, bldMat); addSprites(m.key, m.spr); loaded.bld = true; checkReady(); }
  else if (m.type === 'recolour') { const o = meshes.get(m.key); if (o) { const a = o.geometry.attributes; a.color.array.set(m.col); a.color.needsUpdate = true; if (m.fac && a.aFac) { a.aFac.array.set(m.fac); a.aFac.needsUpdate = true; } if (m.wal && a.aWall) { a.aWall.array.set(m.wal); a.aWall.needsUpdate = true; } } }
  else if (m.type === 'signs') setSigns(m.key, m.list); /* Runde 255 */
  else if (m.type === 'rescweg') { for (let i = 0; i < m.weg.length; i += 2) { const x = m.weg[i], z = m.weg[i + 1]; for (const b of bgrid.get(gk(Math.floor(x / CELL), Math.floor(z / CELL))) || []) if (!b.l2 && x >= b.minx && x <= b.maxx && z >= b.minz && z <= b.maxz && inPoly(x, z, b.p)) b.drawn = false; } L2VER++; } /* Runde 706 */
  else if (m.type === 'drop') { AOD.dirty = true; for (const k of [...SIGNG.keys()]) if (k.startsWith(m.prefix)) setSigns(k, null); dropRotors(m.prefix); if (window.HXBUE) HXBUE.drop(m.prefix); if (window.HXLEBEN) HXLEBEN.drop(m.prefix);
    for (const [k, mt] of RASM) if (k.startsWith(m.prefix)) { mt.userData.pal.dispose(); mt.userData.tex.dispose(); mt.dispose(); RASM.delete(k); } /* Runde 429 */
    bgDrop(m.prefix, false, true);
    for (const k of [...L2B.keys()]) if (k.startsWith(m.prefix)) { L2B.delete(k); L2VER++; }
    for (const k of [...L2H.keys()]) if (k.startsWith(m.prefix)) { L2H.delete(k); L2SRC.delete(k); const gm = L2G.get(k); if (gm) for (const g of new Set(gm.values())) L2GC.delete(g); L2G.delete(k); }
    for (const k of [...SIGHTS.keys()]) if (k.startsWith(m.prefix)) SIGHTS.delete(k);
    for (const k of [...LIGHTS.keys()]) if (k.startsWith(m.prefix)) dropLighthouses(k); /* Runde 244 */
    for (const k of [...ROOFS.keys()]) if (k.startsWith(m.prefix)) ROOFS.delete(k); /* Runde 528 */
    for (const k of [...STOPS.keys()]) if (k.startsWith(m.prefix)) STOPS.delete(k); /* Runde 529 */
    for (const k of [...ARENA_R.keys()]) if (k.startsWith(m.prefix)) { ARENA_R.delete(k); L2VER++; } /* Runde 245 */
    farDirty = true;
    dropCarTiles(m.prefix);
    if (window.HXW) window.HXW.drop(m.prefix);
    for (const k of [...WFIELDS.keys()]) if (k.startsWith(m.prefix)) WFIELDS.delete(k);
    for (const [k, o] of meshes) if (k.startsWith(m.prefix)) { scene.remove(o); o.geometry.dispose(); if (o.userData.ownMat) { o.material.uniforms_tex && o.material.uniforms_tex.dispose(); o.material.dispose(); } meshes.delete(k); }
    for (const k of [...DIPS_APP.keys()]) if (k.startsWith(m.prefix)) DIPS_APP.delete(k); DPV++;
    for (const k of [...OBEN.keys()]) if (k.startsWith(m.prefix)) OBEN.delete(k);
    for (const k of [...PASS_APP.keys()]) if (k.startsWith(m.prefix)) PASS_APP.delete(k);
    for (const k of [...POOLS_APP.keys()]) if (k.startsWith(m.prefix)) POOLS_APP.delete(k);
    for (const k of [...EINR.keys()]) if (k.startsWith(m.prefix)) EINR.delete(k);
    for (const k of [...RAILS.keys()]) if (k.startsWith(m.prefix)) RAILS.delete(k);
    for (const k of [...DZ_APP.keys()]) if (k.startsWith(m.prefix)) DZ_APP.delete(k);
    for (const k of [...PLAT_APP.keys()]) if (k.startsWith(m.prefix)) PLAT_APP.delete(k);
    for (const k of [...ELEV_APP.keys()]) if (k.startsWith(m.prefix)) ELEV_APP.delete(k);
    for (const k of [...SPAN_APP.keys()]) if (k.startsWith(m.prefix)) SPAN_APP.delete(k); BRV++;
    for (const k of [...RAMP_APP.keys()]) if (k.startsWith(m.prefix)) RAMP_APP.delete(k);
    for (const k of [...CHUNKS.keys()]) if (k.startsWith(m.prefix)) { CHGEN.set(k, (CHGEN.get(k) || 0) + 1); CHUNKS.delete(k); }
    for (const [k, t] of tiles) if (k.startsWith(m.prefix)) { tiles.delete(k); TILEVER++; for (const [sk, it] of SCUT) if (it.tile === k) SCUT.delete(sk); bgDrop(k, true, false); }
  } else if (m.type === 'status') { LOADT.open = m.loading || 0; /* Runde 122: while loading, the info panel shows the open requests */ $('net').hidden = !m.loading || !started || !worldReady; $('netText').textContent = 'Lade Daten (' + m.loading + ')'; }
  else if (m.type === 'lights') addLighthouses(m.key, m.lights); /* Runde 244 */
  else if (m.type === 'roofs') ROOFS.set(m.key, m.roofs); /* Runde 528 */
  else if (m.type === 'stops') STOPS.set(m.key, m.stops); /* Runde 529 */
  else if (m.type === 'farcol') { farColours(m); if (window.HXFERNW) HXFERNW.farben(m); } /* Runde 464 */
  else if (m.type === 'fernlicht') HXFERNLI.bau(scene, m, farH, farMat); /* Runde 684 */
  else if (m.type === 'pend') { const U = farMat.uniforms; PENDN = Math.min(16, m.r.length); m.r.slice(0, 16).forEach((r, i) => U.uPend.value[i].set(r[0], r[1], r[2], r[3])); } /* Runde 465 */
  else if (m.type === 'arena') { ARENA_R.set(m.key, m.rects); L2VER++; bgDrop(m.key, true, false); addCollide(m.key, m.collide, true, true); } /* Runde 245 */
  else if (m.type === 'sights') { SIGHTS.set(m.key, HEUTE ? m.sights : m.sights.filter(s => s.quiet)); } // Runde 154/707: today's sights only in today's world
  else if (m.type === 'fuell') { const v = m.v; for (let i = 0; i < v.length; i += 4) { const k = v[i] + '_' + v[i + 1], o = v[i + 2], h = v[i + 3]; let q = FU744.get(k); if (!q) FU744.set(k, q = new Map()); if (q.has(o) && q.get(o) >= h) continue; q.set(o, h); const t = TER.tiles.get(k); if (t && t[o] < h) { t[o] = h; carDirty = true; } } TG_C.clear(); TG_GEN++; }
  else if (m.type === 'terrain') { if (m.z === TER.z) { const q = FU744.get(m.tx + '_' + m.ty); if (q) for (const [o, h] of q) if (m.h[o] < h) m.h[o] = h; TER.tiles.set(m.tx + '_' + m.ty, m.h); carDirty = true; TG_C.clear(); TG_GEN++; /* Runde 292 */ } else TER.far.set(m.tx + '_' + m.ty, m.h); farDirty = true; }
  else if (m.type === 'terrainH0') { TER.h0 = m.h0; carDirty = true; TG_C.clear(); TG_GEN++; }
  else if (m.type === 'info') { (window.HXinfo = window.HXinfo || []).push(m.msg); }
  else if (m.type === 'quelle') { // Runde 120: a data source is down - say so (at most every 30 s), the worker keeps retrying
    const now = performance.now(); if (!m.ok && now - (onData.qT || -1e9) > 30000) { onData.qT = now; if (!(window.HXLI && HXLI.note('Kartendienst antwortet nicht – neuer Versuch läuft …'))) toast(worldReady ? 'Kartendaten gerade nicht erreichbar – neuer Versuch läuft' : 'Kartendaten nicht erreichbar – neuer Versuch läuft …', 4000); } }
  else if (m.type === 'warn') { console.warn('[HoodExplorer]', m.msg); (window.HXlog = window.HXlog || []).push(m.msg); }
}
const BINS = new Map();
/* Runde 273 (Nutzer: a tree in the pond by Freibad Gadderbaum - 'maybe a tile border'): each tile removes plants standing in its own water only;
   a pond lying across a tile border was missing in the neighbour's data, so the neighbour's trees stood in it. Plants (kinds below 16) are now
   also checked against the water of all other loaded tiles - when they arrive and when a neighbour's water arrives later */
function inOtherWater(tile, x, z) { for (const [fk, f] of WFIELDS) { if (fk.startsWith(tile + ':')) continue; const cx = Math.floor((x - f.x0) / f.c), cz = Math.floor((z - f.z0) / f.c);
    if (cx < 0 || cz < 0 || cx >= f.w || cz >= f.h) continue; const i = cz * f.w + cx; if (f.data[i * 2] > 0 && !(f.dry && f.dry[i]) && !poolDeck(x, z)) return true; } return false; }
function cullSpritesIn(fieldKey) { const tile = fieldKey.split(':water')[0], f = WFIELDS.get(fieldKey); if (!f) return;
  for (const [k, o] of meshes) { if (!/:sprs?(#\d+)?$/.test(k) || k.startsWith(tile + ':')) continue; const a = o.geometry && o.geometry.attributes.iA; if (!a) continue; const A = a.data.array; let ch = false;
    for (let i = 0; i < A.length; i += 6) { if (A[i + 4] >= 16 || A[i + 2] === 0) continue; const cx = Math.floor((A[i] - f.x0) / f.c), cz = Math.floor((A[i + 1] - f.z0) / f.c); if (cx < 0 || cz < 0 || cx >= f.w || cz >= f.h) continue;
      const j = cz * f.w + cx; if (f.data[j * 2] > 0 && !(f.dry && f.dry[j]) && !poolDeck(A[i], A[i + 1])) { A[i + 2] = 0; ch = true; } }
    if (ch) a.data.needsUpdate = true; } }
const STATIC_PPL = new Map(); window.HX_STATIC = STATIC_PPL;
/* Runde 471 (Nutzer, Köln Frankenwerft: ein Baum schwebt): along a bank the drawn ground lies up to 1.4 m under the terrain model the worker
   stood the trees on - near water they stand on the drawn ground (the same as the figure, bankGround); only lowered, in 0.25 m steps */
function bankSprites(arr, i0, i1) { if (!TERRAIN || !WFIELDS.size) return; for (let i = i0; i < i1; i += 6) { if (arr[i + 4] >= 16) continue; const s5 = arr[i + 5], h = Math.floor(s5) * .25, g = bankGround(arr[i], arr[i + 1], h);
    if (g < h - .2) arr[i + 5] = Math.floor(g / .25) + (s5 - Math.floor(s5)); } }
/* Runde 486 (Nutzer, Handy: Einbrüche beim schnellen Fahren): a tile's sprites went in as one piece (20 000 trees in Berlin: 30-50 ms on the PC,
   several times that on a phone). Now in steps through the job queue: the bank lowering 1200 sprites a step, the blocks 40 a step, all swapped
   in together at the end (no gap in between); a newer call for the same tile stops the older one */
const SPR_TOK = new Map();
function addSprites(key, arr, now) { // trees, bushes and props of one tile: one instanced draw for the sprites, one for their shadows
  if (!arr || !arr.length) return;
  if (!now && BLOCKS && /^m:/.test(key)) { const tok = (SPR_TOK.get(key) || 0) + 1; SPR_TOK.set(key, tok); const live = () => tiles.has(key) && SPR_TOK.get(key) === tok; let i0 = 0; // after ground and houses
    const bank = () => { if (!live()) return; const t0 = performance.now(), i9 = Math.min(arr.length, i0 + 1200 * 6); while (i0 < i9 && performance.now() - t0 < 2) { const i1 = Math.min(i9, i0 + 50 * 6); bankSprites(arr, i0, i1); i0 = i1; } /* Runde 668: by time, not by number */ JOBQ[2].push(i0 < arr.length ? bank : () => { if (live()) addSprites(key, arr, tok); }); };
    JOBQ[2].push(bank); return; }
  if (now === true || !(BLOCKS && /^m:/.test(key))) bankSprites(arr, 0, arr.length);
  // all as sprites (bushes too: they now turn properly from 16 directions, see sprites.js); ground patches for all but ducks and birds
  { const b = []; for (let i = 0; i < arr.length; i += 6) if (arr[i + 4] === 16) b.push(arr[i], arr[i + 1]); if (b.length) BINS.set(key, b); else BINS.delete(key); } // wheelie bins: rats (Runde 82)
  { const t = []; for (let i = 0; i < arr.length; i += 6) if (arr[i + 4] < 16) t.push(arr[i], arr[i + 1]); (window.HX_TREES = window.HX_TREES || new Map()).set(key, t); } // Runde 383b: trees and bushes, market stalls keep clear (markt.js)
  /* Runde 350 (Nutzer: the old drawn people standing about): with the figure kit the worker's standing people (props 18-21, at squares
     and shop fronts) become real figures - passanten.js stands sprite figures on these spots while the player is near */
  if (window.HXFS) { const st = []; for (let i = 0; i < arr.length; i += 6) if (arr[i + 4] >= 18 && arr[i + 4] <= 21) st.push(arr[i], arr[i + 1]); if (st.length) STATIC_PPL.set(key, st); else STATIC_PPL.delete(key); }
  const sp = [], sh = []; for (let i = 0; i < arr.length; i += 6) { const t = arr[i + 4]; if (t < 16 && WFIELDS.size && inOtherWater(key, arr[i], arr[i + 1])) continue; /* Runde 273 */ if (window.HXFS && t >= 18 && t <= 21) continue; sp.push(arr[i], arr[i + 1], arr[i + 2], arr[i + 3], arr[i + 4], arr[i + 5]); if (t !== 28 && t !== 30 && t !== 38 && !(t >= 42 && t <= 47)) /* Runde 210: no shadow under grave sprites */ sh.push(arr[i], arr[i + 1], arr[i + 2], arr[i + 3], arr[i + 4], arr[i + 5]); } // ducks swim, birds fly: no ground patch under them
  if (BLOCKS && /^m:/.test(key)) { // in 128 m blocks like the ground (culled outside the picture and in the fog)
    const todo = []; for (const [list, shadow, suf] of [[sp, false, ':spr#'], [sh, true, ':sprs#']]) { const g = new Map();
      for (let i = 0; i < list.length; i += 6) { const k = Math.floor(list[i] / CHUNK) * 100003 + Math.floor(list[i + 1] / CHUNK); let a = g.get(k); if (!a) g.set(k, a = []); for (let q = 0; q < 6; q++) a.push(list[i + q]); }
      const B = new Map(); for (const a of g.values()) { if (shadow) { todo.push([a, shadow, suf]); continue; } const fx = Math.floor(a[0] / FELD) * FELD, fz = Math.floor(a[1] / FELD) * FELD, fk = fx * 100003 + fz; let f = B.get(fk); if (!f) B.set(fk, f = [[], [fx, fz]]); for (let i = 0; i < a.length; i += 6) if (a[i + 4] < 16) for (let q = 0; q < 6; q++) f[0].push(a[i + q]); todo.push([a, shadow, suf, f[1]]); }
      for (const [a, f] of B.values()) if (a.length) todo.push([a, false, ':sprf#', f]); } /* Runde 615: the trees of a 512 m field once more in one piece, for far away */
    const made = [], swap = () => { dropChunks(key + ':sprites'); for (const suf of [':spr', ':sprs', ':sprb']) { const old = meshes.get(key + suf); if (old) { scene.remove(old); old.geometry.dispose(); meshes.delete(key + suf); } }
      const keys = []; for (const [sm, suf] of made) { const ck = key + suf + keys.length; scene.add(sm); meshes.set(ck, sm); keys.push(ck); } CHUNKS.set(key + ':sprites', keys); AOD.dirty = true; /* Runde 605: trees go into the ground shade */ };
    const build = n => { for (let e = Math.min(todo.length, made.length + n); made.length < e;) { const [a, shadow, suf] = todo[made.length], sm = makeSpriteMesh(new Float32Array(a), shadow); sm.geometry.boundingSphere.radius += 25; /* birds circle up to 26 m */ if (shadow) sm.userData.fernD = SPR_FERN; else { sm.userData.feld = todo[made.length][3]; sm.userData.buendel = suf === ':sprf#'; } made.push([sm, suf]); } };
    if (typeof now !== 'number') { build(todo.length); swap(); return; }
    const tok = now, step = () => { if (!tiles.has(key) || SPR_TOK.get(key) !== tok) { for (const [sm] of made) sm.geometry.dispose(); return; } build(40); if (made.length < todo.length) JOBQ[2].push(step); else swap(); };
    step(); return; }
  dropChunks(key + ':sprites');
  const parts = [[':spr', sp.length ? makeSpriteMesh(new Float32Array(sp), false) : null], [':sprs', sh.length ? makeSpriteMesh(new Float32Array(sh), true) : null], [':sprb', null]]; // ':sprb' (old cross bushes) only gets cleared
  for (const [suf, sm] of parts) { const k = key + suf, old = meshes.get(k); if (old) { scene.remove(old); old.geometry.dispose(); meshes.delete(k); } if (sm) { scene.add(sm); meshes.set(k, sm); } }
}
function addMesh(key, m, mat) {
  if (/^(m:\d+\/\d+$|l:\d+|pd:)/.test(key)) AOD.dirty = true; /* Runde 604 */
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(m.pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(m.nor, 3, m.nor instanceof Int8Array));
  g.setAttribute('color', new THREE.BufferAttribute(m.col, 3, m.col instanceof Uint8Array)); // 8-bit from the worker (Runde 56)
  if (m.fac) g.setAttribute('aFac', new THREE.BufferAttribute(m.fac, 2));
  if (m.wal) g.setAttribute('aWall', new THREE.BufferAttribute(m.wal, 3));
  if (m.gid) g.setAttribute('aGid', new THREE.BufferAttribute(m.gid, 1));
  if (m.thin) g.setAttribute('aThin', new THREE.BufferAttribute(m.thin, 1, true)); /* Runde 286 */
  if (m.fac) g.setAttribute('aBase', new THREE.BufferAttribute(m.base && m.base.length ? m.base : new Float32Array(m.pos.length / 3), 1));
  if (m.idx) g.setIndex(new THREE.BufferAttribute(m.idx, 1));
  dropChunks(key);
  if (BLOCKS && /^m:/.test(key) && (mat === groundMat || mat.userData.gRas || mat === bldMat || mat === lampMat)) { addChunks(key, g, mat, m.det, m.cidx, m.cinfo); return; }
  g.computeBoundingSphere();
  const old = meshes.get(key); if (old) { scene.remove(old); old.geometry.dispose(); }
  const mesh = new THREE.Mesh(g, mat); mesh.matrixAutoUpdate = false; scene.add(mesh); meshes.set(key, mesh);
}
/* Blocks (idea of Nanite's clusters, without the GPU part): a tile (up to ~1.5 M triangles) was drawn whole as soon as a corner of it
   was in view. Now each tile mesh is split into 128 m blocks that share the vertex buffers, each with its own index and bounding
   sphere - three.js skips blocks behind the camera and outside the picture, chunkCull() those lying entirely in the fog. */
const BLOCKS = !/[?&]bloecke=0/.test(location.search), CHUNK = 128, CHUNKS = new Map(); // tile key -> block keys
/* Runde 215: graves as instances (worker: map.graves, 12 floats each) in 32 m blocks: one mesh for curbs and beds (shown up to 45 m from
   the figure), one for the stones (up to 85 m); the boxes share one geometry, colour per instance. Blocks go with their tile. */
const GRAVE_BOX = new THREE.BoxGeometry(1, 1, 1).translate(0, .5, 0), GRAVE_MAT = new THREE.MeshLambertMaterial({ color: 0xffffff });
/* Runde 221: the grave surround is no extra box any more: one flat plate per grave, the shader draws the stone curb (15 cm) around the bed
   (instance colour) with a few soil/leaf dots. Hedges: instanced boxes with a leaf shader - 20 cm leaf pixels, holes, darker foot. */
const PLOT_MAT = new THREE.MeshLambertMaterial({ color: 0xffffff });
PLOT_MAT.onBeforeCompile = sh => {
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vPL; varying vec2 vPH;').replace('#include <begin_vertex>', `#include <begin_vertex>
    { float sx = length(instanceMatrix[0].xyz), sz = length(instanceMatrix[2].xyz); vPL = vec3(position.x * sx, normal.y, position.z * sz); vPH = vec2(sx, sz) * .5; }`);
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vPL; varying vec2 vPH;').replace('#include <color_fragment>', `#include <color_fragment>
    { float d = min(vPH.x - abs(vPL.x), vPH.y - abs(vPL.z)); vec3 curb = vec3(.72, .7, .66) * (.92 + .1 * fract(sin(dot(vPH, vec2(41.3, 17.1))) * 9137.3));
      float n = fract(sin(dot(floor(vPL.xz * 6.0), vec2(12.9, 78.2))) * 43758.5);
      if (vPL.y < .5 || d < .15) diffuseColor.rgb = curb * (d < .04 && vPL.y > .5 ? .85 : 1.0); else diffuseColor.rgb *= .9 + .2 * n; }`);
};
/* Runde 223: more variety - six kinds (hornbeam, yew, thuja, copper beech, privet, hornbeam in autumn), each its own leaf size and
   pattern (thuja in upright streaks, yew fine and dark, privet with white flower dots, autumn hornbeam with brown leaves), a ragged top
   edge and ends (pixels cut away), bare stems at the foot, light from above on the top, slow bulges along the hedge. */
const HEDGE_MAT = new THREE.MeshLambertMaterial({ color: 0xffffff });
HEDGE_MAT.onBeforeCompile = sh => {
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aKind, aEnd; varying vec3 vHW, vHL, vHS; varying float vHK, vHN, vHE, vHX;').replace('#include <begin_vertex>', `#include <begin_vertex>
    { vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0); vHW = w.xyz - normalize(mat3(modelMatrix * instanceMatrix) * normal) * .05;
      vHS = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz)); vHL = position * vHS; vHK = aKind; vHN = normal.y; vHE = aEnd; vHX = abs(normal.x); }`);
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vHW, vHL, vHS; varying float vHK, vHN, vHE, vHX;\nfloat hxH(vec3 p) { return fract(sin(dot(p, vec3(12.9, 78.2, 37.7))) * 43758.5); }').replace('#include <color_fragment>', `#include <color_fragment>
    { float k = vHK, sc = k < .5 ? 5.0 : k < 1.5 ? 7.5 : k < 2.5 ? 6.0 : k < 3.5 ? 4.5 : k < 4.5 ? 8.0 : 5.0;
      vec3 cell = k > 1.5 && k < 2.5 ? floor(vec3(vHW.x * sc, vHW.y * sc * .3, vHW.z * sc)) : floor(vHW * sc);   // thuja: upright streaks
      float n = hxH(cell), m = hxH(floor(vHW * 1.3) + 3.1), col = hxH(vec3(floor(vHW.xz * sc), 7.0));
      float top = vHS.y - vHL.y, isEnd = vHL.x < 0.0 ? mod(vHE, 2.0) : step(1.5, vHE), endD = isEnd > .5 ? vHS.x * .5 - abs(vHL.x) : 9.0; // Runde 225: ragged only at the real ends
      if (vHN < .5 && top < .14 * col) discard;                                                   // ragged top edge
      if (vHN > .5 && vHS.z * .5 - abs(vHL.z) < .1 * col) discard;
      /* Runde 227: no ragged ends any more - the cut pixels let one see through the hedge (slits on the phone) */   // Runde 226: not on the end face itself (it was cut away whole - hedges open at the ends)                               // ragged ends
      float bulge = .9 + .14 * sin(vHW.x * .9 + vHW.z * .7) * sin(vHW.x * .37 - vHW.z * .53);   // slow bulges along the hedge
      diffuseColor.rgb *= (.74 + .44 * n) * (.86 + .22 * m) * bulge * (vHN > .5 ? 1.18 : .62 + .38 * smoothstep(.3, 1.0, vHL.y));
      if (n < .1) diffuseColor.rgb *= .5; if (n > .94) diffuseColor.rgb *= 1.3;
      if (vHN < .5 && vHL.y < .6 && hxH(vec3(floor(vHW.xz * sc * 1.5), floor(vHW.y * 2.0))) < .4) diffuseColor.rgb = vec3(.22, .17, .12) * (.8 + .4 * m);  // bare stems at the foot
      if (k > 3.5 && k < 4.5 && n > .965) diffuseColor.rgb = vec3(.92, .92, .86);                   // privet flowers
      if (k > 4.5 && hxH(cell + 9.0) > .78) diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.55, .36, .16), .75); } // autumn leaves
    `);
};
/* Runde 599 (Nutzer, Bielefeld Stadtbahn: "die figur sinkt darin ein"): railway platforms are walkable - per tile their outlines in 16 m cells,
   platTop = height of the platform top above the ground (0.3 / 0.76 / 0.9 m) or 0; the figure steps up onto it like onto a step */
const PLAT_APP = new Map();
function addPlats(key, g) { PLAT_APP.delete(key); if (!g || !g.length) return; const cells = new Map();
  for (let i = 0; i < g.length;) { const n = g[i], h = g[i + 1], p = Float32Array.from(g.slice(i + 2, i + 2 + n * 2)); i += 2 + n * 2; let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let k = 0; k < p.length; k += 2) { x0 = Math.min(x0, p[k]); x1 = Math.max(x1, p[k]); z0 = Math.min(z0, p[k + 1]); z1 = Math.max(z1, p[k + 1]); } const it = { p, h, x0, x1, z0, z1 };
    for (let a = Math.floor(x0 / 16); a <= Math.floor(x1 / 16); a++) for (let b = Math.floor(z0 / 16); b <= Math.floor(z1 / 16); b++) { const q = a * 100003 + b; let l = cells.get(q); if (!l) cells.set(q, l = []); l.push(it); } }
  PLAT_APP.set(key, cells); }
/* Runde 659: a height + 10 marks a platform that runs on over a bridge - it counts on the deck (and on the ground beside it), not on the street below */
function platTop(x, z, y) { if (!PLAT_APP.size) return 0; const q = Math.floor(x / 16) * 100003 + Math.floor(z / 16); let h = 0;
  for (const cells of PLAT_APP.values()) { const l = cells.get(q); if (l) for (const it of l) if (it.h > h && x >= it.x0 && x <= it.x1 && z >= it.z0 && z <= it.z1 && inPoly(x, z, it.p)) h = it.h; } if (h >= 10) { h -= 10; if (y !== undefined && terrainH(x, z, 1e4) > terrainH(x, z, y) + 2.5) h = 0; } return h; }
function addHedges(key, g) {
  dropChunks(key + ':heck'); if (!g || !g.length) return;
  const cells = new Map(); for (let i = 0; i < g.length; i += 10) { const k = Math.floor(g[i] / 40) * 100003 + Math.floor(g[i + 2] / 40); let a = cells.get(k); if (!a) cells.set(k, a = []); a.push(i); }
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), V = new THREE.Vector3(), S = new THREE.Vector3(), C = new THREE.Color(), Y = new THREE.Vector3(0, 1, 0), keys = [];
  const HCOL = [[.26, .42, .18], [.12, .25, .13], [.33, .45, .15], [.36, .17, .15], [.3, .48, .22], [.3, .38, .16]];
  const HK2 = key + ':heck', gen = CHGEN.get(HK2); CHUNKS.set(HK2, keys);
  for (const list of cells.values()) JOBQ[2].push(() => { if (CHGEN.get(HK2) !== gen) return; const geo = GRAVE_BOX.clone(), ak = new Float32Array(list.length), ae = new Float32Array(list.length); geo.setAttribute('aKind', new THREE.InstancedBufferAttribute(ak, 1)); geo.setAttribute('aEnd', new THREE.InstancedBufferAttribute(ae, 1));
    const m = new THREE.InstancedMesh(geo, HEDGE_MAT, list.length); m.frustumCulled = false; m.matrixAutoUpdate = false; let cx = 0, cz = 0;
    list.forEach((i, j) => { const x = g[i], y = g[i + 1], z = g[i + 2]; cx += x; cz += z; Q.setFromAxisAngle(Y, Math.atan2(-g[i + 4], g[i + 3])); M.compose(V.set(x, y - .3, z), Q, S.set(g[i + 5], g[i + 7] + .3, g[i + 6])); m.setMatrixAt(j, M);
      const r = Math.abs(Math.sin(g[i + 7] * 917.3 + g[i + 8] * 13.1)) % 1, kk = g[i + 8] | 0, /* Runde 227: one colour per hedge (its height is the same for all pieces) - overlapping pieces flickered */ hc = HCOL[kk] || HCOL[0]; ak[j] = kk; ae[j] = g[i + 9]; m.setColorAt(j, C.setRGB(hc[0] * (.94 + r * .12), hc[1] * (.94 + r * .12), hc[2] * (.94 + r * .12))); });
    m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true;
    m.userData.bs = new THREE.Sphere(new THREE.Vector3(cx / list.length, g[list[0] + 1], cz / list.length), 32); m.userData.maxD = 320;
    const k = key + ':heck#' + keys.length; scene.add(m); meshes.set(k, m); keys.push(k); });
}
function addGraves(key, g) {
  dropChunks(key + ':grab'); if (!g || !g.length) return;
  const cells = new Map(); for (let i = 0; i < g.length; i += 12) { const k = Math.floor(g[i] / 32) * 100003 + Math.floor(g[i + 2] / 32); let a = cells.get(k); if (!a) cells.set(k, a = []); a.push(i); }
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), V = new THREE.Vector3(), S = new THREE.Vector3(), C = new THREE.Color(), Y = new THREE.Vector3(0, 1, 0), keys = [];
  const col = v => C.setRGB((v >> 16 & 255) / 255, (v >> 8 & 255) / 255, (v & 255) / 255);
  /* Runde 224: one 32 m block per job (the queue of small things, ~3 ms per frame) - no jolt when a cemetery arrives */
  const GK = key + ':grab', gen = CHGEN.get(GK); CHUNKS.set(GK, keys);
  for (const list of cells.values()) JOBQ[2].push(() => { if (CHGEN.get(GK) !== gen) return;
    const flat = [], stones = []; let cx = 0, cz = 0;
    for (const i of list) { const x = g[i], y = g[i + 1], z = g[i + 2], ux = g[i + 3], uz = g[i + 4], w = g[i + 5], kind = g[i + 8], sw = g[i + 9], sh = g[i + 10], vx = -uz, vz = ux, hx = x - vx * 2.4, hz = z - vz * 2.4; /* Runde 218: ~1.7x */
      cx += x; cz += z; const rot = Math.atan2(-uz, ux);
      flat.push([x, y, z, rot, w + .34, .12, 4.9, g[i + 7]]); /* Runde 221: one plate, curb in the shader */
      const st = (ox, oy, oz, a, b, c2, cc) => stones.push([ox, y + oy, oz, rot, a, b, c2, cc]), sc = g[i + 11], cu = g[i + 6];
      if (kind === 0) st(hx, 0, hz, sw, sh, .32, sc);
      else if (kind === 1) { st(hx, 0, hz, sw + .25, .4, .52, cu); st(hx, .4, hz, sw, sh, .3, sc); }
      else if (kind === 2) { st(hx, 0, hz, sw, sh * .8, .32, sc); st(hx, sh * .8, hz, sw * .55, sh * .18, .32, sc); }
      else if (kind === 3) { st(hx, 0, hz, .26, sh + 1, .26, sc); st(hx, (sh + 1) * .62, hz, 1.35, .25, .25, sc); }
      else if (kind === 4) st(hx + vx * .75, .16, hz + vz * .75, 1.3, .1, 1.0, sc);
      else if (kind === 5) st(hx, 0, hz, .85, 4 + sh * .6, .85, sc);
      else { st(hx, 0, hz, 1.25, 1.25, 1.0, cu); st(hx, 1.25, hz, .6, 2.5, .55, 0xe2e0da); } }
    cx /= list.length; cz /= list.length;
    /* Runde 217 (graves only near the figure looked like single fields): stones near up to 70 m, and in the distance (70-160 m) only every
       third stone - the scaled/fewer trick: from afar the cemetery reads as full, at a third of the cost */
    const farSt = stones.filter((_, j) => j % 3 === 0);
    for (const [arr, maxD, suf, minD] of [[flat, 40, 'f', 0], [stones, 70, 's', 0], [farSt, 160, 'w', 70]]) { if (!arr.length) continue;
      const m = new THREE.InstancedMesh(GRAVE_BOX.clone(), suf === 'f' ? PLOT_MAT : GRAVE_MAT, arr.length); m.frustumCulled = false; m.matrixAutoUpdate = false;
      arr.forEach(([x, y, z, r, a, b, c2, cc], j) => { Q.setFromAxisAngle(Y, r); M.compose(V.set(x, y, z), Q, S.set(a, b, c2)); m.setMatrixAt(j, M); m.setColorAt(j, col(cc)); });
      m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true;
      m.userData.bs = new THREE.Sphere(new THREE.Vector3(cx, list.length ? g[list[0] + 1] : 0, cz), 26); m.userData.maxD = maxD; m.userData.minD = minD;
      const k = key + ':grab#' + keys.length + suf; scene.add(m); meshes.set(k, m); keys.push(k); } });
}
function dropChunks(key) { CHGEN.set(key, (CHGEN.get(key) || 0) + 1); const l = CHUNKS.get(key); if (!l) return; for (const k of l) { const o = meshes.get(k); if (o) { scene.remove(o); o.geometry.dispose(); meshes.delete(k); } } CHUNKS.delete(key); }
/* blocks are made a few per frame (at most ~3 ms), not all in the frame the tile arrives (Runde 56) */
/* Runde 58: the world fills in layers - ground and streets first (all tiles that arrived), then houses, then trees and the
   small things: three queues, always the lowest one first, ~3 ms per frame */
/* Runde 428: load times for the FPS display - ready (world playable) and all (nothing left to build around: no open request, no job,
   no new result for 3 s; the time of the last result counts) */
const LOADT = { ready: 0, all: 0, last: 0, open: 0 };
/* Runde 467 (Nutzer: die Ladezeit nicht neben den fps, sondern ein Protokoll in den Optionen - Version, Ort, Ablauf, Ladedetails, zum
   späteren Auswerten, nicht dauerhaft gespeichert): the steps of this session in memory only (at most ~500 lines), shown and copied in the
   settings group "Lade-Protokoll" */
const HXLOG = { lines: [], seen: new Set(), pend: -1 };
function hxLog(s, merge) { const L = HXLOG.lines, k = s.split(':')[0], now = performance.now(); // repeats of the same kind of note within 2 s: one line with a count
  if (merge && HXLOG.lk === k && now - HXLOG.lt < 2000 && L.length) { HXLOG.ln++; L[L.length - 1] = L[L.length - 1].replace(/( ×\d+)?$/, ' ×' + HXLOG.ln); HXLOG.lt = now; return; } HXLOG.lk = k; HXLOG.lt = now; HXLOG.ln = 1;
  HXLOG.lines.push((performance.now() / 1000).toFixed(1).padStart(6) + ' s  ' + s); if (HXLOG.lines.length > 500) HXLOG.lines.splice(0, 100); }
/* Runde 586: Handy-Protokoll v1380 zeigte 866 s 'Lege Straßenbänder' (PC 0,4 s) und 'Welt frei nach 4960 s' bei Protokollzeit 962 s - die Seite lag im Hintergrund, das Gerät schlief (performance.now steht im Tiefschlaf, Date.now nicht). Jetzt steht beides im Protokoll. */
{ let hT = 0, hD = 0; document.addEventListener('visibilitychange', () => { if (document.hidden) { hT = performance.now(); hD = Date.now(); hxLog('Seite im Hintergrund'); }
  else if (hT) { const a = (performance.now() - hT) / 1000, b = (Date.now() - hD) / 1000; hxLog('Seite wieder vorne nach ' + b.toFixed(0) + ' s' + (b - a > 5 ? ' (Gerät schlief ' + (b - a).toFixed(0) + ' s, Bauzeiten bis hier ungültig)' : ' (Bauzeiten bis hier gedrosselt)')); hT = 0; } }); }
const LOGT = { ground: 'Boden', bld: 'Häuser', lod2: 'LoD2-Häuser', water: 'Wasser', trees: 'Bäume', sights: 'Sehenswürdigkeiten' };
function hxLogMsg(m) { const lt = LOGT[m.type];
  if (lt && m.key) { const tk = String(m.key).match(/^[a-z]+:[^:_]+/), id = m.type + '|' + (tk ? tk[0] : m.key); if (!HXLOG.seen.has(id)) { HXLOG.seen.add(id); hxLog(lt + ' ' + (tk ? tk[0] : m.key)); } }
  else if (m.type === 'warn') hxLog('Warnung: ' + m.msg); else if (m.type === 'info') { if (!/^[A-Z0-9_]{4,}\b/.test(m.msg) && !/[\[{]/.test(m.msg)) hxLog(m.msg.split(':')[0] + (m.msg.includes(':') ? ':' + m.msg.split(':').slice(1).join(':').slice(0, /^Bauzeit /.test(m.msg) ? 200 : 80) : ''), true); } /* no raw debug lines; Runde 511: the build times whole */ else if (m.type === 'farcol') hxLog('Fernlandschaft eingefärbt');
  else if (m.type === 'terrainH0') hxLog('Gelände da (Höhe ' + Math.round(m.h0) + ' m)');
  else if (m.type === 'drop') { hxLog('Abgebaut ' + m.prefix); for (const id of [...HXLOG.seen]) if (id.endsWith('|' + m.prefix)) HXLOG.seen.delete(id); }
  else if (m.type === 'pend' && m.r.length !== HXLOG.pend) { HXLOG.pend = m.r.length; hxLog('Kacheln im Bau: ' + m.r.length); } }
setInterval(() => { const t = performance.now(); // "all loaded": nothing open, nothing waiting, nothing new for 3 s
  if (LOADT.ready && !LOADT.all && !LOADT.open && !JOBQ[0].length && !JOBQ[1].length && !JOBQ[2].length && t - LOADT.last > 3000) { LOADT.all = LOADT.last; hxLog('Alles geladen (letztes Teil bei ' + (LOADT.all / 1000).toFixed(1) + ' s)'); }
  const pre = $('hxLogTxt'); if (pre && pre.offsetParent) { const txt = hxLogText(); if (pre.textContent !== txt) pre.textContent = txt; } }, 1000);
function hxLogText() { const f = (v, d = 1) => (v / 1000).toFixed(d).replace('.', ','), N = (window.HXLI && HXLI.state.N) || {};
  const ver = ((document.querySelector('script[src*="app.js"]') || {}).src || '').match(/v=(\d+)/), ll = O ? toLatLon(P.x, P.z) : null, st = O ? streetAt(P.x, P.z, 40) : '';
  const gl = renderer.getContext(), di = gl.getExtension('WEBGL_debug_renderer_info'), chip = String(di ? gl.getParameter(di.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  return ['HoodExplorer v' + (ver ? ver[1] : '?') + ' · ' + new Date().toLocaleString('de-DE') + ' · Welt ' + WELT,
    'Gerät: ' + (navigator.hardwareConcurrency || '?') + ' Kerne · ' + (navigator.deviceMemory || '?') + ' GB · DPR ' + devicePixelRatio + ' · ' + innerWidth + '×' + innerHeight + ' · Px ' + pxSize + ' · ' + (renderer.capabilities.isWebGL2 ? 'WebGL2' : 'WebGL1') + ' ' + ((chip.match(/ANGLE \([^,]*, ([^,(]*)/) || [])[1] || chip).trim().slice(0, 40),
    'Start: ' + (HXLOG.start ? HXLOG.start : '–'),
    'Jetzt: ' + (ll ? ll[0].toFixed(5) + ', ' + ll[1].toFixed(5) : '–') + (st ? ' · ' + st : '') + ' · x ' + Math.round(P.x) + ' z ' + Math.round(P.z) + ' · Ansicht ' + (store.get('hx.view') || 1),
    'Laden: Welt frei ' + (LOADT.ready ? f(LOADT.ready) + ' s' : '–') + ' · alles ' + (LOADT.all ? f(LOADT.all) + ' s' : 'noch nicht') + ' · Anfragen offen ' + LOADT.open + ' · Warteschlange ' + JOBQ[0].length + '/' + JOBQ[1].length + '/' + JOBQ[2].length,
    'Inhalt: ' + (N.tiles || 0) + ' Kacheln · ' + Math.round((N.roads || 0) / 100) / 10 + ' km Straßen · ' + (N.houses || 0) + ' Häuser · ' + (N.trees || 0) + ' Baumgruppen · ' + meshes.size + ' Teile',
    '', 'Ablauf:', ...HXLOG.lines].join('\n'); }
$('bLogCopy').addEventListener('click', () => { const t = hxLogText(); (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => toast('Protokoll kopiert', 1800), () => toast('Kopieren nicht möglich – Text markieren', 2500)); });
const JOBQ = [[], [], []], CHGEN = new Map(), JOBS = { push: f => JOBQ[0].push(f) };
function runJobs() { inqStep(); const t0 = performance.now(); for (const q of JOBQ) while (q.length && performance.now() - t0 < 3) q.shift()(); }
function addChunks(key, g, mat, det, cidx, cinfo) {
  const old = meshes.get(key); if (old) { scene.remove(old); old.geometry.dispose(); meshes.delete(key); }
  if (cinfo) { const gen = (CHGEN.get(key) || 0) + 1; CHGEN.set(key, gen); const keys = []; CHUNKS.set(key, keys);
    const Q = JOBQ[mat === bldMat ? 1 : 0]; for (let c = 0; c < cinfo.length; c += 11) Q.push(() => { if (CHGEN.get(key) !== gen) return; const start = cinfo[c], nBase = cinfo[c + 1], nMid = cinfo[c + 2], nAll = cinfo[c + 3]; /* Runde 286: + thin pieces */
      const gg = new THREE.BufferGeometry(); for (const n in g.attributes) gg.setAttribute(n, g.attributes[n]); gg.setIndex(new THREE.BufferAttribute(cidx.subarray(start, start + nAll), 1));
      gg.boundingBox = new THREE.Box3(new THREE.Vector3(cinfo[c + 4], cinfo[c + 5], cinfo[c + 6]), new THREE.Vector3(cinfo[c + 7], cinfo[c + 8], cinfo[c + 9])); gg.boundingSphere = gg.boundingBox.getBoundingSphere(new THREE.Sphere());
      const mesh = new THREE.Mesh(gg, mat); mesh.matrixAutoUpdate = false; mesh.userData.nBase = nBase; mesh.userData.nMid = nMid; mesh.userData.nAll = nAll; mesh.userData.nFern = cinfo[c + 10]; scene.add(mesh); const ck = key + '#' + keys.length; meshes.set(ck, mesh); keys.push(ck); if (mat === groundMat || mat.userData.gRas) FARPEND = true; });
    return; }
  const p = g.attributes.position.array, ix = g.index ? g.index.array : null, nt = (ix ? ix.length : p.length / 3) / 3, groups = new Map();
  for (let t = 0; t < nt; t++) { const a = ix ? ix[t * 3] : t * 3, b = ix ? ix[t * 3 + 1] : t * 3 + 1, c = ix ? ix[t * 3 + 2] : t * 3 + 2;
    const cx = Math.floor((p[a * 3] + p[b * 3] + p[c * 3]) / 3 / CHUNK), cz = Math.floor((p[a * 3 + 2] + p[b * 3 + 2] + p[c * 3 + 2]) / 3 / CHUNK), k = cx * 100003 + cz;
    let l = groups.get(k); if (!l) groups.set(k, l = [[], [], []]); l[det ? det[t] || 0 : 0].push(a, b, c); }
  const big = p.length / 3 > 65535, keys = [];
  for (const [k, l2] of groups) { const nBase = l2[0].length, nMid = nBase + l2[1].length, l = l2[0].concat(l2[1], l2[2]); const gg = new THREE.BufferGeometry(); /* base first, details last: far blocks draw only the base */ for (const n in g.attributes) gg.setAttribute(n, g.attributes[n]);
    gg.setIndex(new THREE.BufferAttribute(big ? new Uint32Array(l) : new Uint16Array(l), 1));
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const v of l) { const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z; }
    gg.boundingBox = new THREE.Box3(new THREE.Vector3(x0, y0, z0), new THREE.Vector3(x1, y1, z1)); gg.boundingSphere = gg.boundingBox.getBoundingSphere(new THREE.Sphere());
    const mesh = new THREE.Mesh(gg, mat); mesh.matrixAutoUpdate = false; mesh.userData.nBase = nBase; mesh.userData.nMid = nMid; mesh.userData.nAll = l.length; if (key.endsWith(':bed')) mesh.userData.fernD = 500; scene.add(mesh); const ck = key + '#' + keys.length; meshes.set(ck, mesh); keys.push(ck); }
  CHUNKS.set(key, keys);
}
const LOD_NEAR = 120; // m from the camera to the nearest edge of a block: beyond, small pieces (< 0.5 m^2, sub-pixel there) are left out
/* Runde 286 (no flicker far away): thin pieces (rails, wires, posts, laths < 0.2 m, see thinTri in worker.js) already go where 0.15 m is
   narrower than half a render block - they could only flicker there. Follows the block size (Px setting, automatic Px, screen height). */
function thinNear(cam) { if (!rt || !cam.isPerspectiveCamera) return LOD_NEAR; return Math.min(LOD_NEAR, .15 * rt.height / Math.tan(cam.fov * Math.PI / 360)); }
const SPR_FERN = 350; // Runde 615: beyond, only trees and bushes of a block are drawn (benches, lamps, bins are smaller than a pixel) and no ground patches under them; these trees come in fields of 512 m (one draw call instead of 16)
const FELD = 512;
const CCC = { cam: null, far: 0, tn: 0, x: 0, z: 0, px: 0, pz: 0, t: 0 }, CCL = []; let CCV = -1, CCN = -1; /* Runde 668: the parts in a row, looked up again only when parts came or went */
function chunkCull(cam) { // blocks lying entirely in the fog (> 99 %) are not drawn
  const d = scene.fog ? scene.fog.density : 0, far = d > 0 && !(HXDUNST.klar(d) > .001) ? 2.3 / d : Infinity /* Runde 615: in clear air all loaded blocks in the picture */, cp = cam.position, tn = thinNear(cam);
  /* Runde 668: the picture hardly changes within 4 m; new parts are drawn whole until then, at most 0.15 s */
  const tnow = performance.now(), neu = CCV !== MESHV || CCN !== CHUNKS.size; if (cam === CCC.cam && far === CCC.far && Math.abs(tn - CCC.tn) < 1 && (cp.x - CCC.x) ** 2 + (cp.z - CCC.z) ** 2 < 16 && (P.x - CCC.px) ** 2 + (P.z - CCC.pz) ** 2 < 16 && tnow - CCC.t < (neu ? 150 : 1000)) return;
  CCC.cam = cam; CCC.far = far; CCC.tn = tn; CCC.x = cp.x; CCC.z = cp.z; CCC.px = P.x; CCC.pz = P.z; CCC.t = tnow;
  if (neu) { CCV = MESHV; CCN = CHUNKS.size; CCL.length = 0; for (const l of CHUNKS.values()) for (const k of l) { const o = meshes.get(k); if (o) CCL.push(o); } }
  for (const o of CCL) { const s = o.userData.bs || o.geometry.boundingSphere;
    const dd = Math.hypot(s.center.x - cp.x, s.center.z - cp.z) - s.radius; o.visible = dd < (o.userData.fernD && cam === camera ? Math.min(far, o.userData.fernD) : far) && (!o.userData.maxD || ((dp => dp < o.userData.maxD && dp + 2 * s.radius >= (o.userData.minD || 0))(Math.hypot(s.center.x - P.x, s.center.z - P.z) - s.radius))); /* Runde 215: graves only near the figure */
    const F = o.userData.feld; if (F) { const fern = cam === camera && Math.hypot(Math.max(F[0] - cp.x, 0, cp.x - F[0] - FELD), Math.max(F[1] - cp.z, 0, cp.z - F[1] - FELD)) > SPR_FERN; if (fern !== o.userData.buendel) o.visible = false; continue; } if (!o.userData.nAll) continue; const n = cam !== camera ? o.userData.nAll : dd > SPR_FERN && o.userData.nFern !== undefined ? o.userData.nFern : dd > LOD_NEAR ? o.userData.nBase : dd > tn && o.userData.nMid !== undefined ? o.userData.nMid : o.userData.nAll; /* isometric view: same scale everywhere, all details */ if (!n) { o.visible = false; continue; } if (o.geometry.drawRange.count !== n) o.geometry.setDrawRange(0, n); } }
function addCollide(key, c, l2, keep, cg) { // outlines for walls, standing and jumping: [n, roof height, ground, x,z ...]; l2: derived from LoD2 (Runde 75)
  let gi = 0; for (let i = 0; i < c.length;) { const face = c[i] < 0, n = Math.abs(c[i]), h = c[i + 1], base = c[i + 2], p = c.subarray(i + 3, i + 3 + n * 2); i += 3 + n * 2; /* face: a roof face of a stepped LoD2 roof (Runde 479) */
    let a = Infinity, b = -Infinity, cc = Infinity, d = -Infinity; for (let k = 0; k < p.length; k += 2) { if (p[k] < a) a = p[k]; if (p[k] > b) b = p[k]; if (p[k + 1] < cc) cc = p[k + 1]; if (p[k + 1] > d) d = p[k + 1]; }
    const it = { p, h, base, minx: a, maxx: b, minz: cc, maxz: d, tile: key, l2: !!l2, keep: keep || false, face, g: cg ? cg[gi] : undefined }; gi++; /* Runde 501: g = LoD2 building (fire) */
    for (let ix = Math.floor(a / CELL); ix <= Math.floor(b / CELL); ix++) for (let iz = Math.floor(cc / CELL); iz <= Math.floor(d / CELL); iz++) bgAdd(gk(ix, iz), it); } }
/* Runde 248 (Bielefeld Nikolaus-Duerkopp-Strasse): a street or path that runs through a building (as the game holds it, LoD2 included) for
   2-40 m and goes on outside on both sides passes under it - the building lets figure and cars through there. Found again whenever
   tiles or buildings change (at most every 2 s). */
/* Runde 486b (Nutzer, Handy: es ruckelt beim schnellen Fahren noch; Long-Animation-Frame-Messung: dieser Zeitgeber 95-110 ms alle 2 s): it went
   along all roads of the loaded map in 2 m steps on every new tile. Passages are only used around the figure (walking through, cars, minimap,
   gateways within 150 m): now only the roads within 500 m, found again after 200 m */
const PASSC = { a: -1, b: -1, c: -1, t: 0, x: 1e9, z: 1e9 };
/* Runde 722 (Köln, Nord-Süd-Fahrt: the car hung at the tunnel mouth): a house often stands over the end of a tunnel where the floor still lies at
   ground height, and over the street that comes out of it - there it counted as a wall. A stretch under a house that touches a tunnel end is a
   gateway too (list 'tun': no back wall, the tunnel goes on behind it). */
const flachT = (x, z) => { const f = tubeY(x, z); return f === null /* Runde 723 (Rostock, Kuhstraße): under 20 m a tunnel gets no tube, it is a way through the house */ || f > tunGround(x, z) - 1.3; };
let JOINT = new Map(); const joint = (x, z) => JOINT.get(Math.round(x * 2) + '/' + Math.round(z * 2)) > 1;
function passTun(r, out) { const p = r.p, n = p.length, hw = (r.w || 4) / 2 + .6, t = r.k === 't', tA = t || tubeY(p[0], p[1]) !== null, tE = t || tubeY(p[n - 2], p[n - 1]) !== null, A = tA || joint(p[0], p[1]), E = tE || joint(p[n - 2], p[n - 1]); /* Runde 723 (Trier, Ulm, Meißen): a way through a house is often cut in two under it, neither piece came from the open and went out again */ if (!A && !E) return; let run = null, von = false, x = 0, z = 0, raus = false;
  const zu = am => { if (run && (von || am) && (von && tA || am && tE || (raus || r.w >= 5) && Math.hypot(x - run[0], z - run[1]) <= 40) && Math.hypot(x - run[0], z - run[1]) >= 1) out.push(run[0], run[1], x, z, hw); run = null; };
  for (let i = 0; i + 3 < n; i += 2) { const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1], l = Math.hypot(dx, dz); if (l < .05) continue; const ox = -dz / l * hw * .8, oz = dx / l * hw * .8;
    for (let u = 0, k = Math.max(1, Math.ceil(l / 2)); u <= k; u++) { const X = p[i] + dx * u / k, Z = p[i + 1] + dz * u / k, inB = (!t || flachT(X, Z)) && [0, 1, -1].some(q => { const b = rawBuildingAt(X + ox * q, Z + oz * q); return b && b.h - b.base > 2.5; });
      if (inB) { if (!run) { run = [X, Z]; von = t || A && i === 0 && u === 0; } x = X; z = Z; } else { raus = true; zu(t); } }
    if (run && i + 5 < n) { const w = von; zu(true); run = [p[i + 2], p[i + 3]]; von = w; x = run[0]; z = run[1]; } } /* one piece per bend */
  zu(E); }
function passRoad(r, out) { const p = r.p, hw = (r.w || 4) / 2 + .6; let run = null, seenOut = false;
    for (let i = 0; i + 3 < p.length; i += 2) { const l = Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]); if (l < .05) continue;
      for (let u = 0; u <= l; u += 2) { const x = p[i] + (p[i + 2] - p[i]) * u / l, z = p[i + 1] + (p[i + 3] - p[i + 1]) * u / l, b = rawBuildingAt(x, z), ox = -(p[i + 3] - p[i + 1]) / l * (r.w || 4) * .4, oz = (p[i + 2] - p[i]) / l * (r.w || 4) * .4, inB = !!(b && b.h - b.base > 2.5) && sameHouse(x - ox, z - oz, x + ox, z + oz); /* Runde 356: one house over the whole way */
        if (inB) { if (!run) run = [x, z]; } else { if (run && seenOut) { const L = Math.hypot(x - run[0], z - run[1]); if (L >= 2 && L <= 40) out.push(run[0], run[1], x, z, hw); } run = null; seenOut = true; } } }
    if (run && seenOut) { const ex = p[p.length - 2], ez = p[p.length - 1], L = Math.hypot(ex - run[0], ez - run[1]); if (L >= 6 && L <= 40) out.push(run[0], run[1], ex, ez, hw); } } /* Runde 249 (Earth: Alsterarkaden, Hofeinfahrten in Bielefeld, Bruecke in ein Hamburger Kontorhaus): a street that runs 6-40 m into a building and ends there is a passage too */
/* Runde 488 (still 60 ms now and then where many paths are, Tiergarten): the roads are gone through in steps of 2 ms through the job queue,
   the old passages stay until the new list is complete; a newer search stops the older one */
function updPassages() { const now = performance.now(); if (now - PASSC.t < 2000 || PASSC.busy) return; PASSC.t = now; const px = DRV.on ? DV.x : P.x, pz = DRV.on ? DV.z : P.z;
  if (PASSC.a === TILEVER && PASSC.b === L2VER && PASSC.c === bgrid.size && Math.hypot(px - PASSC.x, pz - PASSC.z) < 200) return;
  PASSC.a = TILEVER; PASSC.b = L2VER; PASSC.c = bgrid.size; PASSC.x = px; PASSC.z = pz; const out = [], tun = [], near = [px, pz, 500], list = [];
  for (const t of tiles.values()) for (const r of t.roads || []) { if (r.k !== 'm' && r.k !== 'p' && (r.k !== 't' || r.rail)) continue; if (roadNear(r, near)) list.push(r); }
  { const J = JOINT = new Map(); for (const r of list) { const p = r.p, n = p.length; for (const i of [0, n - 2]) { const k = Math.round(p[i] * 2) + '/' + Math.round(p[i + 1] * 2); J.set(k, (J.get(k) || 0) + 1); } } }
  let i = 0; PASSC.busy = true;
  const job = () => { const t0 = performance.now(); try { while (i < list.length && performance.now() - t0 < 2) { const q = list[i++]; if (q.k !== 't') passRoad(q, out); if (q.k !== 'p') passTun(q, tun); } } catch (e) { PASSC.busy = false; throw e; }
    if (i < list.length) { JOBQ[2].push(job); return; } PASSC.busy = false; if (tun.length) PASS_APP.set('tun', Float32Array.from(tun)); else PASS_APP.delete('tun'); if (out.length) PASS_APP.set('auto', Float32Array.from(out)); else PASS_APP.delete('auto'); };
  JOBQ[2].push(job); }
/* Runde 353 (Nutzer, Ornbau: "ein Haus quer über der Straße" - the Oberes Tor, mapped as tunnel=building_passage): passages were open to walk
   through but drawn shut. Now the nearest 8 within 150 m open as a gateway: the building shader cuts a box (road half width + .3 m, height
   min(3.8 m, 60 % of the house)) reaching 1.5 m out past both ends, and a lining of side walls and a vault ceiling is drawn inside.
   A passage that ends inside the house (court entrance) gets a back wall. */
const PASSV = window.HX_PASS = { list: [], key: '', t: 0, mesh: null }, PASSMAT = new THREE.MeshLambertMaterial({ color: 0x7a7066, side: THREE.DoubleSide });
function passFrame() { mouthFrame(DRV.on ? DV.x : P.x, DRV.on ? DV.z : P.z); const now = performance.now(), A = bldUniforms.uPassA.value, B = bldUniforms.uPassB.value;
  if (now - PASSV.t > 1000) { PASSV.t = now; const c = [];
    for (const [pk, a] of PASS_APP) for (let i = 0; i + 4 < a.length; i += 5) { const mx = (a[i] + a[i + 2]) / 2, mz = (a[i + 1] + a[i + 3]) / 2, d = Math.hypot(mx - P.x, mz - P.z); if (d < 150) c.push([d, a[i], a[i + 1], a[i + 2], a[i + 3], a[i + 4], pk === 'auto' || pk === 'tun', pk === 'tun']); }
    c.sort((u, v) => u[0] - v[0]); const L = [];
    /* Runde 355 (Nutzer, Ornbau Altstadt 5: "hier ragt etwas in die Straße"): the lining stood up to 3.5 m out of the house (ends found in 2 m
       steps, plus 1.5 m), and a house that only clips the edge of the street got a gateway. Now the ends are searched in 0.25 m steps, the
       lining stays inside the house, and a gateway needs the house over the whole street: both road edges inside it along most of the run */
    for (const [, ax0, az0, bx0, bz0, hw0, auto, tun] of c) { if (L.length >= 8) break; const l0 = Math.hypot(bx0 - ax0, bz0 - az0) || 1, ux = (bx0 - ax0) / l0, uz = (bz0 - az0) / l0, hw = Math.min(hw0 - .3, 4.5);
      /* Runde 356 (Nutzer, Oberes Tor from the north: a low annex of the gate stood across the street): the drawn LoD2 house has no
         collision outline for its low parts, and the map outline there is a ghost (Runde 258) - for the gateway it still marks house */
      const inB = (x, z) => { for (const it of bgrid.get(gk(Math.floor(x / CELL), Math.floor(z / CELL))) || []) if (x >= it.minx && x <= it.maxx && z >= it.minz && z <= it.maxz && it.h - it.base > 2.5 && inPoly(x, z, it.p)) return !tun || rawBuildingAt(x, z) !== null || lod2Top(x, z) > terrainH(x, z) + 2.5; return false; };
      let t0 = null, t1 = null; for (let t = -2.5; t <= l0 + 2.5; t += .25) if (inB(ax0 + ux * t, az0 + uz * t)) { if (t0 === null) t0 = t; t1 = t; } if (t0 === null) continue; if (t0 <= -2.25) while (t0 > -25 && inB(ax0 + ux * (t0 - .25), az0 + uz * (t0 - .25))) t0 -= .25; /* Runde 356: a gate part in front of the mapped passage (Oberes Tor: a low annex on the bridge side) is opened too - the run of house is followed back */ const shut = !tun && t1 >= l0 + 2.4; if (tun) t1 = Math.min(t1, l0 + .5); if (shut) t1 = l0; if (t1 - t0 < (tun ? 4 : 1.5)) continue;
      let both = 0, n = 0; for (let t = t0; t <= t1; t += .5) { n++; const x = ax0 + ux * t, z = az0 + uz * t; if (auto && !tun ? sameHouse(x - uz * hw * .9, z + ux * hw * .9, x + uz * hw * .9, z - ux * hw * .9) : inB(x, z)) both++; /* Runde 359 (Ornbau Unteres Tor: the mapped line runs along the east wall of the gate tower): a mapped passage only needs its middle in the house - its house is often several LoD2 parts and the line off centre */ } if (both < n * .6) continue;
      /* Runde 629 (Nutzer, Köln Ehrenfeldgürtel: brown tubes stuck out of the tracks): the outline over a footway under the railway is not drawn (a ghost without a LoD2 house) - no gateway without a house that is really there */
      { let dr = 0; for (let t = t0; t <= t1; t += .5) { const x = ax0 + ux * t, z = az0 + uz * t; if (rawBuildingAt(x, z) || lod2Top(x, z) > terrainH(x, z) + 2.5) dr++; } if (dr < n * .3) continue; }
      /* Runde 359 (Nutzer + Street View, Ornbau Unteres Tor: the mapped line runs along the east wall of the gate tower, the real arch is in its
         middle, where the bridge arrives): the house is measured across the run (up to 6 m past the opening). A compact house gets the
         gateway in its middle, a long row just far enough in that the opening fits (at most 4 m); the lining's walls stop at the house edge */
      const R = auto ? hw : hw + 6, DL = [], DR = []; for (let t = t0; t <= t1; t += .5) { const x = ax0 + ux * t, z = az0 + uz * t; if (!inB(x, z)) continue; let d = 0; while (d < R && inB(x - uz * (d + .25), z + ux * (d + .25))) d += .25; DL.push(d); d = 0; while (d < R && inB(x + uz * (d + .25), z - ux * (d + .25))) d += .25; DR.push(d); }
      const q25 = A => A.length ? A.sort((u, v) => u - v)[Math.floor(A.length * .25)] : R; let hl = q25(DL), hr = q25(DR); /* lower quartile: the ends of a house are often slanted */
      let sh = 0; if (!auto && Math.min(hl, hr) < hw) sh = Math.max(hl, hr) < R ? (hl - hr) / 2 : hl < hw ? -(hw - hl) : hw - hr; sh = Math.max(-4, Math.min(4, sh)); hl = Math.min(hw, Math.max(.6, hl - sh)); hr = Math.min(hw, Math.max(.6, hr + sh));
      const ox = -uz * sh, oz = ux * sh, ax = ax0 + ux * t0 + ox, az = az0 + uz * t0 + oz, bx = ax0 + ux * t1 + ox, bz = az0 + uz * t1 + oz, b = rawBuildingAt((ax + bx) / 2, (az + bz) / 2), hh = b ? b.h - b.base : 8, top = Math.max(2.6, Math.min(3.8, hh * .6));
      L.push([ax, az, bx, bz, hw, top, shut, hl, hr]); }
    const key = L.map(v => v.slice(0, 4).map(n => n.toFixed(1)).join()).join(';');
    if (key !== PASSV.key) { PASSV.key = key; PASSV.list = L; passLining(L); } }
  /* Runde 356 (Nutzer: "the house above turns see-through, this tunnel not"): while the figure is in a gateway (or 2 m before it) the lining
     is hidden - the house around it fades as usual */
  if (PASSV.mesh) { let inside = false; for (const v of PASSV.list) { const ex = v[2] - v[0], ez = v[3] - v[1], l = Math.hypot(ex, ez) || 1, t = ((P.x - v[0]) * ex + (P.z - v[1]) * ez) / l;
      if (t > -2 && t < l + 2 && Math.abs((P.x - v[0]) * ez - (P.z - v[1]) * ex) / l < v[4] + 1) { inside = true; break; } } PASSV.mesh.visible = !inside; }
  const L = PASSV.list; for (let i = 0; i < 8; i++) { const v = L[i]; if (v) { A[i].set(v[0] - P.x, v[1] - P.z, v[2] - P.x, v[3] - P.z); B[i].set(v[4], v[5]); } else B[i].set(0, 0); } }
function passLining(L) { if (PASSV.mesh) { scene.remove(PASSV.mesh); PASSV.mesh.geometry.dispose(); PASSV.mesh = null; } if (!L.length) return;
  const pos = [], Q = (a, b, c, d) => pos.push(...a, ...b, ...c, ...a, ...c, ...d);
  for (const [ax, az, bx, bz, hw, top, shut, hl = hw, hr = hw] of L) { const kL = hl / hw, kR = hr / hw; const l = Math.hypot(bx - ax, bz - az) || 1, nx = -(bz - az) / l * hw, nz = (bx - ax) / l * hw, ya = terrainH(ax, az), yb = terrainH(bx, bz);
    const pt = (x, z, y0, k, h) => [x + nx * k, y0 + h, z + nz * k];
    for (const k of [-kR, kL]) Q(pt(ax, az, ya, k, -.3), pt(bx, bz, yb, k, -.3), pt(bx, bz, yb, k, top), pt(ax, az, ya, k, top)); /* side walls (Runde 359: at the house edge at most) */
    const n = 6, mid = (kL - kR) / 2, half = (kL + kR) / 2; for (let j = 0; j < n; j++) { const f0 = -1 + 2 * j / n, f1 = -1 + 2 * (j + 1) / n, h0 = top + .45 * (1 - f0 * f0), h1 = top + .45 * (1 - f1 * f1); /* a flat vault */
      Q(pt(ax, az, ya, mid + f0 * half, h0), pt(bx, bz, yb, mid + f0 * half, h0), pt(bx, bz, yb, mid + f1 * half, h1), pt(ax, az, ya, mid + f1 * half, h1)); }
    if (shut) Q(pt(bx, bz, yb, -kR, -.3), pt(bx, bz, yb, kL, -.3), pt(bx, bz, yb, kL, top + .45), pt(bx, bz, yb, -kR, top + .45)); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.computeVertexNormals();
  PASSV.mesh = new THREE.Mesh(g, PASSMAT); PASSV.mesh.frustumCulled = false; scene.add(PASSV.mesh); }
function buildingAt(x, z, y) {
  if (PASS_APP.size && WELT !== 'mittel' && WELT !== 'west' && inPassage(x, z)) return null; /* Runde 696: no gateways through the houses of the kit */ /* Runde 248: through a building passage */
  return rawBuildingAt(x, z, y);
}
/* Runde 356 (Nutzer, Ornbau Altstadt 4/5 against Google Earth: an open lane between two houses became a gateway - the left edge lay in one
   house, the right edge in the next): a passage needs ONE house over both edges. Any outline over 2.5 m counts (ghosts too: they mark LoD2) */
function sameHouse(ax, az, bx, bz) { for (const it of bgrid.get(gk(Math.floor(ax / CELL), Math.floor(az / CELL))) || []) if (it.h - it.base > 2.5 && ax >= it.minx && ax <= it.maxx && az >= it.minz && az <= it.maxz && bx >= it.minx && bx <= it.maxx && bz >= it.minz && bz <= it.maxz && inPoly(ax, az, it.p) && inPoly(bx, bz, it.p)) return true; return false; }
function rawBuildingAt(x, z, y) { /* y: only what stands in the way at this height (Runde 723) */
  const arr = bgrid.get(gk(Math.floor(x / CELL), Math.floor(z / CELL))); if (!arr) return null; let best = null;
  for (const it of arr) { if (x < it.minx || x > it.maxx || z < it.minz || z > it.maxz) continue; if (y !== undefined && (it.h < y + .6 || it.base > y + 2.2)) continue; if (inPoly(x, z, it.p) && (!best || it.h > best.h) && !itemGhost(it) && !(it.l2cov && !(lod2Top(x, z) > it.base + 1.2))) best = it; }
  return best;
}
function ladenAt(x, z) { for (const it of bgrid.get(gk(Math.floor(x / CELL), Math.floor(z / CELL))) || []) if (it.shop && x >= it.minx && x <= it.maxx && z >= it.minz && z <= it.maxz && inPoly(x, z, it.p)) return true; return false; } /* Runde 718 */
function inPoly(x, z, p) { let ins = false; for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) { const xi = p[i], zi = p[i + 1], xj = p[j], zj = p[j + 1]; if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) ins = !ins; } return ins; }
const WFIELDS = new Map(); // shore fields per tile (also on the CPU): where is open water
// water under the player: distance to the shore (m) or null; bridges and piers count as dry
function waterProbe(x, z) { // Runde 181 (water sounds): {d: distance to the shore, hard: quay, flow: 0..1} or null
  for (const f of WFIELDS.values()) { const cx = Math.floor((x - f.x0) / f.c), cz = Math.floor((z - f.z0) / f.c); if (cx < 0 || cz < 0 || cx >= f.w || cz >= f.h) continue;
    const i = cz * f.w + cx, v = f.data[i * 2]; if (!(v > 0)) return null; const fx = f.flow ? f.flow[i * 2] - 128 : 0, fz = f.flow ? f.flow[i * 2 + 1] - 128 : 0;
    return { d: v / 4, hard: f.data[i * 2 + 1] > 127, flow: Math.hypot(fx, fz) > 40 ? 1 : 0 }; }
  return null;
}
function waterInfo(x, z) {
  for (const f of WFIELDS.values()) { const cx = Math.floor((x - f.x0) / f.c), cz = Math.floor((z - f.z0) / f.c); if (cx < 0 || cz < 0 || cx >= f.w || cz >= f.h) continue;
    const i = cz * f.w + cx; if (f.dry && f.dry[i]) return null; const v = f.data[i * 2]; if (!(v > 0) || poolDeck(x, z)) return null; waterInfo.hard = f.data[i * 2 + 1] > 127; return v / 4; }
  return null;
}
// wading and swimming: near the shore the bed slopes down to hip depth, further out the figure swims (only head and shoulders out)
// height of the drawn water surface: the worker lays the water on a coarse terrain grid (16/48 m, each cell split along its diagonal);
// the fine terrain differs from it by metres in a gorge (phone test, Poellat: the figure stood far below the surface, wake and rings under it)
/* Runde 454: the water level comes from the worker's water field (8 m level raster, bilinear; the same as worker.js lvField) */
function lvField(f, x, z) { const v = hxLv(f, x, z); return v === v ? v : terrainRaw(x, z); } /* Runde 462: gemeinsam.js */
function waterSurf(x, z) {
  let S = 16, F = null; for (const f of WFIELDS.values()) if (x >= f.x0 && z >= f.z0 && x < f.x0 + f.w * f.c && z < f.z0 + f.h * f.c) { S = f.S || 16; F = f; break; }
  const G = (i, j) => lvField(F, i * S, j * S), i = Math.floor(x / S), j = Math.floor(z / S), u = x / S - i, v = z / S - j; /* the worker drapes the water on the same triangles */
  let h; if (u + v <= 1) { const h00 = G(i, j); h = h00 + (G(i + 1, j) - h00) * u + (G(i, j + 1) - h00) * v; } else { const h11 = G(i + 1, j + 1); h = h11 + (G(i, j + 1) - h11) * (1 - u) + (G(i + 1, j) - h11) * (1 - v); }
  return h - (TERRAIN ? (POOLS_APP.size && inPool(x, z, 1) ? POOLM_APP.surf : HX_WL - .02) : -.02); /* Runde 262: outdoor-pool water just below the edge; Runde 462: the drop from gemeinsam.js */
}
window.hxWaterSurf = waterSurf; /* Runde 462: for cars.js (boats) - app.js runs in its own scope, v1105/v1106 left the boats at land height */
/* Runde 469 (Nutzer, Köln Trankgassenwerft: am Ufer sinkt die Figur ins Gras ein): on a steep bank the drawn ground (the 4 m grid with its
   edge sunk under the water) and the height the figure walks on (terrain model) differ by up to 1.2 m, and the water area of the map reaches
   up the grass - the figure swam 3 m under the lawn or stood in it. Near water the figure stands on what is drawn: the highest ground
   surface under it (cached per half metre), and where that lies above the water it is land */
const DG = new Map(), DGray = new THREE.Raycaster(), DGdown = new THREE.Vector3(0, -1, 0), DGo = new THREE.Vector3(); let DGn = -1;
/* Runde 485 (Nutzer, Handy: Einbrüche beim Laufen und Fahren am Tiergarten; gemessen 350-580 ms am Stück beim Einsetzen der Bäume einer Kachel):
   drawnGround went through all ~5000 meshes for every point (bankGround asks it for each tree near water, 20 000 trees a tile there). The ground
   pieces are now kept in 64 m cells, rebuilt when the meshes change */
const DGI = new Map(); let DGIn = -1;
function dgIndex() { if (DGIn === GNDV) return; DGIn = GNDV; DGI.clear();
  for (const o of meshes.values()) { if (!o.geometry || !(o.material === groundMat || (o.material.userData && o.material.userData.gRas))) continue; const g = o.geometry; if (!g.boundingBox) g.computeBoundingBox(); const b = g.boundingBox;
    if (!isFinite(b.min.x)) continue; for (let ix = Math.floor(b.min.x / 64); ix <= Math.floor(b.max.x / 64); ix++) for (let iz = Math.floor(b.min.z / 64); iz <= Math.floor(b.max.z / 64); iz++) { const k = ix * 100003 + iz; let l = DGI.get(k); if (!l) DGI.set(k, l = []); l.push(o); } } }
/* the triangles of one ground piece in 4 m cells (built once per geometry): a height is a few triangle tests instead of a ray through
   all of them (0.28 ms a point). undefined = piece is moved or turned - the ray as before */
function dgTriHeight(o, x, z) { const e = o.matrixWorld.elements; if (e[0] !== 1 || e[5] !== 1 || e[10] !== 1 || e[1] || e[2] || e[4] || e[6] || e[8] || e[9]) return undefined;
  const g = o.geometry, ox = e[12], oy = e[13], oz = e[14]; let G = g.userData.dgg;
  if (!G) { const P = g.attributes.position.array, I = g.index ? g.index.array : null, n = I ? I.length : P.length / 3; G = g.userData.dgg = new Map();
    for (let t = 0; t + 2 < n; t += 3) { const a = I ? I[t] : t, b = I ? I[t + 1] : t + 1, c = I ? I[t + 2] : t + 2, ax = P[a * 3], az = P[a * 3 + 2], bx = P[b * 3], bz = P[b * 3 + 2], cx = P[c * 3], cz = P[c * 3 + 2];
      if (Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) < 1e-6) continue;
      for (let ix = Math.floor(Math.min(ax, bx, cx) / 4); ix <= Math.floor(Math.max(ax, bx, cx) / 4); ix++) for (let iz = Math.floor(Math.min(az, bz, cz) / 4); iz <= Math.floor(Math.max(az, bz, cz) / 4); iz++) { const k = ix * 100003 + iz; let l = G.get(k); if (!l) G.set(k, l = []); l.push(a, b, c); } } }
  const lx = x - ox, lz = z - oz, l = G.get(Math.floor(lx / 4) * 100003 + Math.floor(lz / 4)); if (!l) return null; const P = g.attributes.position.array; let best = null;
  for (let i = 0; i < l.length; i += 3) { const a = l[i] * 3, b = l[i + 1] * 3, c = l[i + 2] * 3, ax = P[a], az = P[a + 2], bx = P[b], bz = P[b + 2], cx = P[c], cz = P[c + 2];
    const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz), u = ((bz - cz) * (lx - cx) + (cx - bx) * (lz - cz)) / d, v = ((cz - az) * (lx - cx) + (ax - cx) * (lz - cz)) / d, w = 1 - u - v;
    if (u < -1e-6 || v < -1e-6 || w < -1e-6) continue; const y = u * P[a + 1] + v * P[b + 1] + w * P[c + 1] + oy; if (best === null || y > best) best = y; }
  return best; }
function drawnGround(x, z) { if (meshes.size !== DGn) { DG.clear(); DGn = meshes.size; } const k = Math.round(x * 2) * 1e6 + Math.round(z * 2); if (DG.has(k)) return DG.get(k);
  let best = null; DGray.set(DGo.set(x, 500, z), DGdown); DGray.far = 1000; dgIndex();
  for (const o of DGI.get(Math.floor(x / 64) * 100003 + Math.floor(z / 64)) || []) { const b = o.geometry.boundingBox;
    if (x < b.min.x || x > b.max.x || z < b.min.z || z > b.max.z) continue; const y = dgTriHeight(o, x, z); if (y === undefined) { for (const h of DGray.intersectObject(o, false)) if (best === null || h.point.y > best) best = h.point.y; } else if (y !== null && (best === null || y > best)) best = y; }
  if (DG.size > 5000) DG.clear(); DG.set(k, best); return best; }
/* Runde 471 (Nutzer, Köln Frankenwerft: "ich stecke fest"): the feet stood on the drawn ground (up to 1.4 m under the terrain model at the
   edge of the bank), the wall test still asked the terrain model - every step looked like a wall of more than 1.2 m. Both ask this now */
function bankGround(x, z, h) { if (!TERRAIN || !(waterInfo(x, z) !== null || waterInfo(x + 10, z) !== null || waterInfo(x - 10, z) !== null || waterInfo(x, z + 10) !== null || waterInfo(x, z - 10) !== null)) return h;
  const g = drawnGround(x, z); return g !== null && Math.abs(g - h) < 2.5 ? g : h; }
function waterFloor(x, z) { const d = waterInfo(x, z); if (d === null) return null; const surf = waterSurf(x, z);
  if (TERRAIN && !(POOLS_APP.size && inPool(x, z, 1))) { const g = drawnGround(x, z); if (g !== null && g > surf + .05) return null; } /* Runde 469: a bank inside the water area is land */
  if (waterIce.value.x * 1.25 > .1 + .8 * Math.min(d, 16) / 16) return { y: surf + .03, swim: false, ice: true }; // Runde 143: frozen - one walks on the ice wherever it is drawn (from the shore outwards, as in the shader)
  if (POOLS_APP.size && inPool(x, z, 1)) return { y: surf - Math.min(1.25, POOLM_APP.depth - .07), swim: true }; /* (the tiled floor lies 1.32 m below the surface) */ /* Runde 262: a pool basin is deep at once */
  if (!TERRAIN) return d < 2.5 && !waterInfo.hard ? { y: surf - Math.min(.95, .2 + d * .32), swim: false } : { y: surf - 1.5, swim: true };
  const dep = bedDepth(d, waterInfo.hard); /* Runde 264: on the real bed while it is shallow, swimming above it further out */
  return dep < 1.1 ? { y: surf - dep, swim: false } : { y: surf - Math.min(1.5, dep), swim: true }; } /* Runde 266 (Nutzer: 'I do not start swimming' - at 1.25 m the shoulders stood out like wading): swimming 1.5 m deep as before, never below the bed */
const bedDepth = hxBedDepth; /* Runde 462: gemeinsam.js */
function waterDepth(x, z) { const d = waterInfo(x, z); if (d === null) return 0; if (POOLS_APP.size && inPool(x, z, 1)) return POOLM_APP.depth; return TERRAIN ? bedDepth(d, waterInfo.hard) : 1; } // at a quay wall the water is deep at once
function waterAt(x, z) {
  for (const f of WFIELDS.values()) { const cx = Math.floor((x - f.x0) / f.c), cz = Math.floor((z - f.z0) / f.c); if (cx < 0 || cz < 0 || cx >= f.w || cz >= f.h) continue; if (f.dry && f.dry[cz * f.w + cx]) continue; if (f.data[(cz * f.w + cx) * 2] > 4) return !poolDeck(x, z); /* more than 1 m from the shore: ditches and the waterline stay walkable */ }
  return false;
}
function walkBlocked(x, z) { return !!(buildingAt(x, z) || buildingAt(x + .35, z) || buildingAt(x - .35, z) || buildingAt(x, z + .35) || buildingAt(x, z - .35)); } // on foot water is no obstacle any more (wading, swimming)
function blocked(x, z) { return !!(waterAt(x, z) || buildingAt(x, z) || buildingAt(x + .35, z) || buildingAt(x - .35, z) || buildingAt(x, z + .35) || buildingAt(x, z - .35)); }
/* Runde 137 (40 squares: on a square the name of a street beside it was shown): a named square area wins; standing on a pedestrian
   area, the nearest pedestrian way (a square is mapped as one) wins over the nearest street, within a wider radius */
function inRing(x, z, r, o, n) { let ins = false; for (let i = 0, j = n - 1; i < n; j = i++) { const xi = r[o + i * 2], zi = r[o + i * 2 + 1], xj = r[o + j * 2], zj = r[o + j * 2 + 1]; if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) ins = !ins; } return ins; }
function streetAt(x, z, rmax) {
  let plaza = false;
  for (const t of tiles.values()) { const q = t.sqNames; if (q) for (let o = 0; o < q.length;) { const id = q[o], n = q[o + 1]; if (inRing(x, z, q, o + 2, n)) return t.names[id]; o += 2 + n * 2; }
    if (!plaza) for (const a of t.areas || []) if (a.k === 'p' && inRing(x, z, a.rings[0], 0, a.rings[0].length / 2)) { plaza = true; break; } }
  let best = null, bd = rmax * rmax, pb = null, pd = (rmax * 2.5) ** 2;
  for (const t of tiles.values()) { const s = t.samples; for (let i = 0; i < s.length; i += 3) { const d = (s[i] - x) ** 2 + (s[i + 1] - z) ** 2; if (d < bd) { bd = d; best = t.names[s[i + 2]]; } if (plaza && d < pd && t.pedNames && t.pedNames.has(s[i + 2])) { pd = d; pb = t.names[s[i + 2]]; } } }
  return pb || best; }
// nearest free point in the middle of a real street (not a footpath, no house within 2 m)
function freeStreetPoint(x0, z0, maxD) {
  let best = null, bd = maxD * maxD;
  for (const t of tiles.values()) { const s = t.start; for (let i = 0; i < s.length; i += 2) {
    const d = (s[i] - x0) ** 2 + (s[i + 1] - z0) ** 2;
    if (d < bd && !blocked(s[i], s[i + 1]) && !buildingAt(s[i] + 2, s[i + 1]) && !buildingAt(s[i] - 2, s[i + 1]) && !buildingAt(s[i], s[i + 1] + 2) && !buildingAt(s[i], s[i + 1] - 2)) { bd = d; best = [s[i], s[i + 1]]; } } }
  return best;
}
/* Runde 689 (Zugspitze: no street far and wide, the figure stood inside the summit building in a dark gap): the nearest open ground - no house within 10 m, the most level place of the first ring that has one */
function freeSpot(x0, z0) { for (let r = 8; r <= 200; r += 8) { let best = null, bs = 1e9; const n = Math.max(8, Math.round(r * .8)); for (let i = 0; i < n; i++) { const a = i / n * 6.2832, x = x0 + Math.cos(a) * r, z = z0 + Math.sin(a) * r; if (blocked(x, z)) continue;
    const h = terrainH(x, z); let s = 0, ok = true; for (let k = 0; k < 8 && ok; k++) { const u = x + Math.cos(k * .7854) * 10, v = z + Math.sin(k * .7854) * 10; if (buildingAt(u, v)) ok = false; else s = Math.max(s, Math.abs(terrainH(u, v) - h)); } if (ok && s < bs) { bs = s; best = [x, z]; } } if (best) return best; } return null; }
/* Runde 690 (Heidelberger Schloss: the nearest street was 50 m further down in the town): a street point more than 12 m higher or lower gives way to open ground close by at about the same height */
function nearSpot(x0, z0, maxD) { const s = freeStreetPoint(x0, z0, maxD); if (!s) return null; const h = terrainH(x0, z0), a = Math.abs(terrainH(s[0], s[1]) - h); if (a <= 12) return s; const f = freeSpot(x0, z0); return f && Math.hypot(f[0] - x0, f[1] - z0) < Math.hypot(s[0] - x0, s[1] - z0) && Math.abs(terrainH(f[0], f[1]) - h) < a ? f : s; }
let placeTries = 0, placeWait = 0;
function placePlayer(last) {
  const best = nearSpot(0, 0, 400);
  /* Runde 719 (Münster: one start in three stood 220 m away behind a house wall): the first tile that came in was a neighbour, and its nearest street was taken.
     A street more than 25 m off counts only when the tile of the place itself, and the ones up to 60 m around it, are there */
  if (!last && PRUEF === null && ISO === null) { const d = best ? Math.hypot(best[0], best[1]) : 60, m = Math.min(d, 60); if (d > 25 && ++placeWait < 14 && ![[0, 0], [m, 0], [-m, 0], [0, m], [0, -m]].every(q => goalLoaded(q[0], q[1]))) return; }
  if (!best && !last && ++placeTries < 4 && PRUEF === null && ISO === null) return; // wait for more map tiles before giving up
  if (LASTPOS && !(REISE && best) && PRUEF === null && ISO === null) { P.x = 0; P.z = 0; P.yaw = LASTPOS.yaw || 0; // exactly where the last session ended
    /* Runde 538 (Nutzer: Tab geschlossen während der Fahrt - dann ist die Fahrt weg; ausgestiegen auf sicherem Platz): the last position was the
       vehicle's (road, rails, above a tunnel) - stand where getting out would put the figure: a pavement, no house, tunnel or courtyard */
    if (LASTPOS.ride && !(exitOk(0, 0) && !onRoadAt(0, 0))) { const q = exitPoint({ x: 0, z: 0, dx: 0, dz: 1, tun: true, cat: 'bahn', mode: '' }); if (q) { P.x = q[0]; P.z = q[1]; } } }
  else if (best && PRUEF === null && ISO === null) { P.x = best[0]; P.z = best[1]; } else if (PRUEF === null && ISO === null && walkBlocked(P.x, P.z)) { const f = freeSpot(P.x, P.z); if (f) { P.x = f[0]; P.z = f[1]; } } P.placed = true; P.y = setzH(P.x, P.z, LASTPOS && LASTPOS.hoch && !P.x && !P.z ? terrainH(0, 0) + LASTPOS.hoch : undefined); P.vy = 0; // stands on the ground right away
  camera.position.set(P.x, 12, P.z + 16);
}

/* minimap: one canvas per vector tile, drawn once */
const MS = 0.4, MS0 = MS;
function drawTileMap(md, sc) {
  const MS = sc || MS0; // pixels per metre of this little map canvas
  let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity;
  const ext = p => { for (let i = 0; i < p.length; i += 2) { if (p[i] < a) a = p[i]; if (p[i] > b) b = p[i]; if (p[i + 1] < c) c = p[i + 1]; if (p[i + 1] > d) d = p[i + 1]; } };
  for (const r of md.roads) ext(r.p); for (const ar of md.areas) ext(ar.rings[0]); for (const bl of md.blds) ext(bl);
  if (!isFinite(a)) return null;
  const cv = document.createElement('canvas'); cv.width = Math.min(1024, Math.ceil((b - a) * MS) + 2); cv.height = Math.min(1024, Math.ceil((d - c) * MS) + 2);
  const g = cv.getContext('2d'); paintMap(g, md, MS, x => (x - a) * MS, z => (z - c) * MS);
  return { cv, x0: a, z0: c, s: MS, w: b - a, h: d - c, md };
}
/* Runde 280 (Nutzer: the big map was blurred blocks when zoomed in - a 0.4 px/m picture blown up): the painting itself, usable for the
   little tile pictures and, zoomed in, straight onto the big map in screen resolution (MS = screen pixels per metre) */
function paintMap(g, md, MS, X, Y) {
  const path = p => { g.moveTo(X(p[0]), Y(p[1])); for (let i = 2; i < p.length; i += 2) g.lineTo(X(p[i]), Y(p[i + 1])); };
  for (const ar of md.areas) { g.fillStyle = ar.k === 'w' ? '#5f93b0' : ar.k === 'f' ? '#3f5e30' : ar.k === 'p' ? '#c9bc9e' : '#4d6b37'; g.beginPath(); for (const r of ar.rings) { path(r); g.closePath(); } g.fill('evenodd'); }
  g.lineCap = 'round'; g.lineJoin = 'round';
  for (const r of md.roads) { g.strokeStyle = r.k === 'r' ? '#6b6258' : r.k === 'p' ? '#b8a888' : '#e2d4ad'; g.lineWidth = Math.max(1, r.w * MS); /* Runde 361 (Nutzer: on the map houses reached into the streets): streets at their true width, as in the game (was 1.4×) */ g.beginPath(); path(r.p); g.stroke(); }
  if (md.graves) { g.fillStyle = '#9fa592'; const gs = Math.max(1, 2 * MS); for (let i = 0; i < md.graves.length; i += 12) g.fillRect(X(md.graves[i]) - gs / 2, Y(md.graves[i + 2]) - gs / 2, gs, gs); } // Runde 221: grave fields
  if (md.hedges) { g.strokeStyle = '#1f3a1c'; g.lineCap = 'butt'; const h = md.hedges; for (let i = 0; i < h.length; i += 10) { g.lineWidth = Math.max(1.2, h[i + 6] * MS * 1.6); const dx = h[i + 3] * h[i + 5] / 2, dz = h[i + 4] * h[i + 5] / 2;
    g.beginPath(); g.moveTo(X(h[i] - dx), Y(h[i + 2] - dz)); g.lineTo(X(h[i] + dx), Y(h[i + 2] + dz)); g.stroke(); } g.lineCap = 'round'; } // hedges, so one finds the way through
  g.fillStyle = '#8a7462'; for (const bl of md.blds) { g.beginPath(); path(bl); g.closePath(); g.fill(); }
}
const mini = $('mini'), mctx = mini.getContext('2d');
/* sights (from the map's points of interest): info card when the player comes close, counted as discovered */
const SIGHTS = new Map(), seen = new Set(store.get('hx.seen') || []);
const SIGHT_TYPE = { attraction: 'Sehenswürdigkeit', place_of_worship: 'Kirche / Gotteshaus', church: 'Kirche', cathedral: 'Dom', monument: 'Denkmal', memorial: 'Gedenkstätte',
  christian: 'Kirche', catholic: 'Kirche', protestant: 'Kirche', muslim: 'Moschee', jewish: 'Synagoge', buddhist: 'Tempel', castle: 'Burg / Schloss', museum: 'Museum', town_hall: 'Rathaus', theatre: 'Theater', viewpoint: 'Aussichtspunkt', ruins: 'Ruine', fort: 'Festung', zoo: 'Zoo', artwork: 'Kunstwerk' };
let sightNow = null;
function checkSights() {
  let best = null, bd = 32;
  for (const list of SIGHTS.values()) for (const s of list) { if (s.quiet) continue; const d = Math.hypot(s.x - P.x, s.z - P.z); if (d < bd) { bd = d; best = s; } }
  if (!best) { if (sightNow) { $('sight').hidden = true; sightNow = null; } return; }
  if (sightNow === best) return; sightNow = best;
  const first = !seen.has(best.name);
  if (first) { seen.add(best.name); store.set('hx.seen', [...seen].slice(-500)); }
  $('sightType').textContent = (SIGHT_TYPE[best.cls] || SIGHT_TYPE[best.cls.split(' ')[0]] || 'Sehenswürdigkeit') + (first ? ' · neu entdeckt +3' : '');
  $('sightName').textContent = best.name;
  $('sightLink').href = 'https://de.wikipedia.org/w/index.php?search=' + encodeURIComponent(best.name);
  $('sightCount').textContent = seen.size + ' entdeckt';
  $('sight').hidden = false;
}
/* Runde 92: Oberflächen-Themes. CSS-Tokens über <html data-ui>, die Minimap und die große Karte lesen ihre Farben hier:
   bg Hintergrund, f Filter auf die Kartenkacheln, me Pfeil der Spielfigur, ms dessen Rand, ring Puls (r,g,b), nb/ni Nordmarke,
   s / ss Sehenswürdigkeit neu / gesehen, r Route */
const UIT = {
  klassik: { name: 'Klassik', bg: '#3b4a2c', f: 'none', me: '#f2c46b', ms: '#1a1206', ring: '242,196,107', nb: 'rgba(12,15,26,.85)', ni: '#f3ead6', s: '#7fd3ff', ss: '#9ea6b8', r: '#4fc3ff' },
  neutral: { name: 'Neutral', bg: '#4a4d50', f: 'saturate(.45) brightness(1.04)', me: '#ffffff', ms: '#1b1d20', ring: '169,188,207', nb: 'rgba(27,29,32,.88)', ni: '#eceef0', s: '#a9bccf', ss: '#7d838b', r: '#a9bccf' },
  noir: { name: 'Noir', bg: '#111111', f: 'grayscale(1) contrast(1.25) brightness(.92)', me: '#e0262b', ms: '#000000', ring: '224,38,43', nb: 'rgba(0,0,0,.9)', ni: '#ffffff', s: '#ffffff', ss: '#666666', r: '#e0262b' },
  papier: { name: 'Papier', bg: '#d9ccae', f: 'sepia(.75) saturate(.8) brightness(1.08)', me: '#a8442a', ms: '#3b2a1a', ring: '168,68,42', nb: 'rgba(239,230,210,.94)', ni: '#3b2a1a', s: '#2f6f8f', ss: '#9a8a70', r: '#a8442a' },
  neon: { name: 'Neon', bg: '#140a24', f: 'saturate(1.6) hue-rotate(250deg) brightness(.9) contrast(1.2)', me: '#ff3fd2', ms: '#0d0618', ring: '0,229,255', nb: 'rgba(13,6,24,.88)', ni: '#f6e9ff', s: '#00e5ff', ss: '#7a5a9a', r: '#00e5ff' },
  wald: { name: 'Wald', bg: '#2a3a24', f: 'saturate(.85) sepia(.25)', me: '#d6a84a', ms: '#0f1a12', ring: '214,168,74', nb: 'rgba(15,26,18,.88)', ni: '#efe8cf', s: '#9fd18a', ss: '#6f7a60', r: '#d6a84a' }
};
let UI = UIT[store.get('hx.ui')] ? store.get('hx.ui') : 'klassik';
function setUI(id) { if (!UIT[id]) return; UI = id; store.set('hx.ui', id); if (id === 'klassik') delete document.documentElement.dataset.ui; else document.documentElement.dataset.ui = id;
  for (const b of document.querySelectorAll('#uiSeg button')) b.setAttribute('aria-pressed', b.dataset.ui === id ? 'true' : 'false'); }
for (const id in UIT) { const b = document.createElement('button'); b.className = 'pl'; b.type = 'button'; b.dataset.ui = id; b.textContent = UIT[id].name; b.addEventListener('click', () => setUI(id)); $('uiSeg').appendChild(b); }
setUI(UI);
const miniOut = (x, z) => { const R = window.HXMINIR; return !!R && (Math.abs(x - R[0]) > R[2] || Math.abs(z - R[1]) > R[2]); }; /* Runde 485 */
let MINI = null; // Runde 710: how the little map lies right now [turn, scale]
function drawMini(viewYaw) {
  const c = mini.width / 2, zoom = 84 / (140 * MS), rot = -Math.PI / 2 - Math.atan2(Math.cos(viewYaw), Math.sin(viewYaw)); MINI = [rot, zoom * MS];
  mctx.save(); mctx.clearRect(0, 0, mini.width, mini.height); mctx.beginPath(); mctx.arc(c, c, c, 0, 7); mctx.clip();
  const T = UIT[UI]; mctx.fillStyle = T.bg; mctx.fillRect(0, 0, mini.width, mini.height);
  mctx.translate(c, c); mctx.rotate(rot); mctx.scale(zoom, zoom); mctx.translate(-P.x * MS, -P.z * MS);
  mctx.imageSmoothingEnabled = false;
  { const rw = c / (zoom * MS) + 2; /* Runde 485: only the map tiles under the little disc (zoomed out, many tiles are loaded; a canvas filter per tile is slow on phones) */
    window.HXMINIR = [P.x, P.z, rw];
    mctx.filter = T.f; for (const t of tiles.values()) { const m = t.map; if (!m || m.x0 > P.x + rw || m.z0 > P.z + rw || m.x0 + m.w < P.x - rw || m.z0 + m.h < P.z - rw) continue; mctx.drawImage(m.cv, m.x0 * MS, m.z0 * MS); } mctx.filter = 'none'; }
  drawRouteMini(mctx, MS);
  if (window.HXZ) HXZ.drawMini(mctx, MS); // Runde 144: telephone booths (layer)
  if (window.HXMARKT && HXMARKT.drawMini && LAYERS.maerkte) HXMARKT.drawMini(mctx, MS); // Runde 383c: markets (layer)
  if (window.HXAUSBRUCH && HXAUSBRUCH.on) HXAUSBRUCH.drawMini(mctx, MS); // Runde 396: outbreak area
  if (HEUTE) for (const a of EINR.values()) for (const e of a) { if (!LAYERS['einr' + e[0]] || miniOut(e[1], e[2])) continue; mctx.fillStyle = 'rgba(255,248,224,.95)'; mctx.beginPath(); mctx.arc(e[1] * MS, e[2] * MS, 19, 0, 7); mctx.fill(); einrIcon(mctx, e[0], e[1] * MS, e[2] * MS, 12); } // Runde 252: like the castles
  if (!HEUTE && window.HXW) HXW.drawMini(mctx, MS); // Runde 707
  if (LAYERS.sights) for (const list of SIGHTS.values()) for (const s of list) { if (s.quiet || miniOut(s.x, s.z)) continue; mctx.fillStyle = 'rgba(255,248,224,.95)'; mctx.beginPath(); mctx.arc(s.x * MS, s.z * MS, 12, 0, 7); mctx.fill(); mctx.fillStyle = seen.has(s.name) ? T.ss : T.s; mctx.strokeStyle = '#1a1206'; mctx.lineWidth = 2.5; mctx.beginPath(); mctx.arc(s.x * MS, s.z * MS, 9, 0, 7); mctx.fill(); mctx.stroke(); } // Runde 163: larger, light halo, dark rim
  mctx.restore(); if (!HEUTE && window.HXW) HXW.drawRand(mctx, c, zoom * MS, rot); // Runde 709
  if (window.HXGORE && HXGORE.scene) { /* Runde 171/178: the current emergency scene - from the moment the cars set off; outside the little map it sits
      on its rim in the direction of the place, with the distance, so one can go there after missing them */
    const S = HXGORE.scene, dx = (S.x - P.x) * MS * zoom, dz = (S.z - P.z) * MS * zoom, cr = Math.cos(rot), sr = Math.sin(rot); let sx = dx * cr - dz * sr, sy = dx * sr + dz * cr;
    const L = Math.hypot(sx, sy), lim = c - 20, out = L > lim; if (out) { sx *= lim / L; sy *= lim / L; }
    einsatzIcon(mctx, c + sx, c + sy, out ? 12 : 14);
    if (out) { const m = Math.round(Math.hypot(S.x - P.x, S.z - P.z)), txt = m >= 1000 ? (m / 1000).toFixed(1).replace('.', ',') + ' km' : m + ' m';
      mctx.font = '600 12px sans-serif'; mctx.textAlign = 'center'; mctx.textBaseline = 'middle'; mctx.lineWidth = 3; mctx.strokeStyle = '#1a1206'; mctx.fillStyle = '#fff';
      const tx = c + sx * (lim - 26) / lim, ty = c + sy * (lim - 26) / lim; mctx.strokeText(txt, tx, ty); mctx.fillText(txt, tx, ty); } }
  const pa = Math.atan2(Math.cos(P.yaw), Math.sin(P.yaw)) + rot + Math.PI / 2;
  { const ph = (performance.now() / 1200) % 1; mctx.strokeStyle = 'rgba(' + T.ring + ',' + (1 - ph).toFixed(2) + ')'; mctx.lineWidth = 3; mctx.beginPath(); mctx.arc(c, c, 12 + ph * 18, 0, 7); mctx.stroke();
    mctx.fillStyle = 'rgba(' + T.ring + ',.4)'; mctx.beginPath(); mctx.arc(c, c, 13, 0, 7); mctx.fill(); } // own position: pulsing gold ring
  mctx.save(); mctx.translate(c, c); mctx.rotate(pa); mctx.fillStyle = T.me; mctx.strokeStyle = T.ms; mctx.lineWidth = 2.5;
  mctx.beginPath(); mctx.moveTo(0, -14); mctx.lineTo(10, 11); mctx.lineTo(0, 5); mctx.lineTo(-10, 11); mctx.closePath(); mctx.fill(); mctx.stroke(); mctx.restore();
  const na = -Math.PI / 2 + rot, nx = c + Math.cos(na) * (c - 15), ny = c + Math.sin(na) * (c - 15);
  mctx.fillStyle = T.nb; mctx.beginPath(); mctx.arc(nx, ny, 11, 0, 7); mctx.fill();
  mctx.fillStyle = T.ni; mctx.font = '600 14px "Pixelify Sans", monospace'; mctx.textAlign = 'center'; mctx.textBaseline = 'middle'; mctx.fillText('N', nx, ny + 1);
  return rot;
}

/* big map: tap the minimap (or the place name) – pan, zoom, search an address, pick a point and jump there */
const bm = { cx: 0, cz: 0, s: 0.5, sel: null, ptr: new Map(), moved: 0, pinch: 0, rot: 0, ang: null }; /* Runde 361: rot = turn of the map (two fingers) */
const bigCv = $('bigCv'), bctx = bigCv.getContext('2d');
setInterval(() => { if (!$('bigmap').hidden) drawBig(); }, 120); // pulse of the own position
/* Runde 135: the own position as text in the big map: street (own street data), nearest house number, neighbourhood/district and town
   (vector map tiles, via the worker). Updated while the map is open and the figure or car moves; looked up again only after 40 m */
const WO = { id: 0, at: null, r: null, last: '' };
function hereText() {
  const x = DRV.on ? DV.x : P.x, z = DRV.on ? DV.z : P.z, d2 = (a, b) => (a[0] - x) ** 2 + (a[1] - z) ** 2;
  if (!WO.at || Math.hypot(WO.at[0] - x, WO.at[1] - z) > 40) { WO.at = [x, z]; const id = ++WO.id; worker.postMessage({ type: 'wo', id, x, z }); }
  const st = streetAt(x, z, 40), parts = [];
  let num = null; if (WO.r && HEUTE) { let bd = 22 * 22; for (const h of WO.r.nums) { const d = d2(h); if (d < bd) { bd = d; num = h[2]; } } }
  parts.push(st ? st + (num ? ' ' + num : '') : num ? 'bei Hausnummer ' + num : 'abseits der Straßen');
  if (WO.r) { const near = (cls, maxD) => { let b = null, bd = maxD * maxD; for (const p of WO.r.places) if (cls.includes(p[2])) { const d = d2(p); if (d < bd) { bd = d; b = p[3]; } } return b; };
    const clean = v => v && v.replace(/^(Stadtbezirk|Stadtteil|Ortsteil|Bezirk|Ortschaft)\s+/, '');
    const town = near(['city', 'town', 'village'], 15000), quarter = clean(near(['neighbourhood', 'quarter', 'hamlet', 'isolated_dwelling'], 900) || near(['suburb'], 2500)); // the smaller name first
    if (quarter && quarter !== town && quarter !== st) parts.push(quarter); if (town) parts.push(town); }
  const t = parts.join(' · '); if (t !== WO.last) { WO.last = t; $('bmHereT').textContent = t; } $('bmHere').hidden = false;
}
setInterval(() => { if (!$('bigmap').hidden && P.placed) hereText(); }, 1000);
/* Runde 710: three ways to the picked place - on foot (within the loaded map), with the own car, at once. In a vehicle or with the drone as before */
const LAUFWEIT = 1500;
function wege() { const zu = !worldReady || DRV.on || RIDE.on || DRONE.on, s = bm.sel; $('bmLauf').hidden = $('bmFahr').hidden = zu; $('bmFahr').disabled = !s; $('bmLauf').disabled = !s || Math.hypot(s.x - P.x, s.z - P.z) > LAUFWEIT; }
const oben = () => { if (!(window.HXNH && HXNH.deck(P.x, P.z, P.y) !== null)) return false; toast('Fahr erst mit dem Fahrstuhl nach unten', 2200); return true; };
$('bmLauf').addEventListener('click', () => { const s = bm.sel; if (!s) return; $('bigmap').hidden = true; if (!oben()) laufZu(s.x, s.z, $('bmInfo').textContent.split(' · ')[0], s.ort); });
$('bmFahr').addEventListener('click', () => { const s = bm.sel; if (!s) return; $('bigmap').hidden = true; if (!oben() && boardHere()) driveTo(s.x, s.z, $('bmInfo').textContent.split(' · ')[0]); });
function openBig(search) {
  bm.drive = DRV.on; $('bmGo').textContent = DRV.on ? 'Hinfahren' : 'Teleport'; /* Runde 78: in the car the map picks the destination (no extra button) */ bm.cx = P.x; bm.cz = P.z; bm.s = 0.6; bm.sel = null; bm.moved = 0; ZW.used = false; ZW.z = null; clearTimeout(ZW.t); bm.ptr.clear(); $('bmGo').disabled = true; $('bmInfo').textContent = DRV.on ? 'Ziel suchen oder auf die Karte tippen' : 'Tippe auf ein Symbol oder einen Punkt'; $('bmRes').textContent = '';
  bm.sel = null; wege(); $('bigmap').hidden = false; sizeBig(); drawBig(); if (P.placed) hereText();
  if (search) setTimeout(() => $('bmQuery').focus(), 50);
}
function sizeBig() { const r = bigCv.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1); bigCv.width = Math.max(1, r.width * d | 0); bigCv.height = Math.max(1, r.height * d | 0); }
const toScr0 = (x, z) => [(x - bm.cx) * bm.s * bigCv.width / bigCv.clientWidth + bigCv.width / 2, (z - bm.cz) * bm.s * bigCv.width / bigCv.clientWidth + bigCv.height / 2];
/* Runde 361 (Nutzer: "drehen moeglich machen mit zwei Fingern"): the map picture is painted unturned (toScr0) under a canvas turn; marks,
   taps and the figure go through toScr / toWorld, which include the turn */
const toScr = (x, z) => { const [a, b] = toScr0(x, z), W2 = bigCv.width / 2, H2 = bigCv.height / 2, c = Math.cos(bm.rot), s = Math.sin(bm.rot), u = a - W2, v = b - H2; return [W2 + u * c - v * s, H2 + u * s + v * c]; };
const toWorld = (sx, sy) => { const k = bm.s * bigCv.width / bigCv.clientWidth, W2 = bigCv.width / 2, H2 = bigCv.height / 2, c = Math.cos(bm.rot), s = Math.sin(bm.rot), u = sx * bigCv.width / bigCv.clientWidth - W2, v = sy * bigCv.width / bigCv.clientWidth - H2;
  return [bm.cx + (u * c + v * s) / k, bm.cz + (-u * s + v * c) / k]; };
function drawBig() {
  if ($('bigmap').hidden) return;
  const g = bctx, W = bigCv.width, H = bigCv.height, k = bm.s * W / bigCv.clientWidth;
  const T = UIT[UI]; g.fillStyle = T.bg; g.fillRect(0, 0, W, H); g.save(); g.translate(W / 2, H / 2); g.rotate(bm.rot); g.translate(-W / 2, -H / 2); g.filter = T.f; const EX = (Math.hypot(W, H) - Math.min(W, H)) / 2; /* turned: the picture reaches into the corners */
  g.strokeStyle = 'rgba(255,255,255,.05)'; g.lineWidth = 1; const step = 100 * k; // 100 m grid where no map is loaded yet
  for (let x = ((W / 2 - bm.cx * k) % step + step) % step - Math.ceil(EX / step) * step; x < W + EX; x += step) { g.beginPath(); g.moveTo(x, -EX); g.lineTo(x, H + EX); g.stroke(); }
  for (let y = ((H / 2 - bm.cz * k) % step + step) % step - Math.ceil(EX / step) * step; y < H + EX; y += step) { g.beginPath(); g.moveTo(-EX, y); g.lineTo(W + EX, y); g.stroke(); }
  g.imageSmoothingEnabled = false;
  bigTilesFor(W, H); // light map tiles of the whole view, loaded on demand (also where the game has not been yet)
  /* Runde 280: blown up more than 1.5 times, a tile is painted from its map data in screen resolution (only tiles on screen) */
  const ox = W / 2 - bm.cx * k, oz = H / 2 - bm.cz * k, X = x => x * k + ox, Y = z => z * k + oz;
  const put = mp => { if (!mp) return; const [x, y] = toScr0(mp.x0, mp.z0), w = mp.cv.width * k / mp.s, h = mp.cv.height * k / mp.s; if (x > W + EX || y > H + EX || x + w < -EX || y + h < -EX) return;
    if (mp.md && k / mp.s > 1.5) { g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip(); paintMap(g, mp.md, k, X, Y); g.restore(); } else g.drawImage(mp.cv, x, y, w, h); };
  for (const t of BIG.tiles.values()) if (t && t.z === BIG.z) put(t.map);
  if (BIG.z >= 14) for (const t of tiles.values()) put(t.map);
  g.filter = 'none'; g.restore();
  const mark = (x, z, col, r) => { const [sx, sy] = toScr(x, z); g.fillStyle = col; g.strokeStyle = '#1a1206'; g.lineWidth = 2; g.beginPath(); g.arc(sx, sy, r, 0, 7); g.fill(); g.stroke(); };
  if (window.HXZ) HXZ.drawBig(g, toScr, W / bigCv.clientWidth, bm.s); // Runde 144
  if (window.HXMARKT && HXMARKT.drawBig && LAYERS.maerkte) HXMARKT.drawBig(g, toScr, W / bigCv.clientWidth, bm.s); // Runde 383c
  if (window.HXAUSBRUCH && HXAUSBRUCH.on) HXAUSBRUCH.drawBig(g, toScr, W / bigCv.clientWidth); // Runde 396
  if (window.HXGORE && HXGORE.scene) { const d = W / bigCv.clientWidth, [sx, sy] = toScr(HXGORE.scene.x, HXGORE.scene.z); einsatzIcon(g, sx, sy, 11 * d); g.font = '600 ' + (12 * d) + 'px sans-serif'; g.textAlign = 'center'; g.lineWidth = 3 * d; g.strokeStyle = '#1a1206'; g.fillStyle = '#f3ead6'; g.strokeText('Einsatz', sx, sy + 24 * d); g.fillText('Einsatz', sx, sy + 24 * d); g.textAlign = 'start'; } // Runde 171
  if (HEUTE && bm.s >= .03) { const d = W / bigCv.clientWidth; for (const a of EINR.values()) for (const e of a) { if (!LAYERS['einr' + e[0]]) continue; const [sx, sy] = toScr(e[1], e[2]); g.fillStyle = 'rgba(255,248,224,.95)'; g.beginPath(); g.arc(sx, sy, 17 * d, 0, 7); g.fill(); einrIcon(g, e[0], sx, sy, 12 * d); /* Runde 252: as big as the castles - small ones were lost between the telephone booths */
      if (bm.s >= .12) { const t = e[3] || EINR_NAME[e[0]]; g.font = '600 ' + (11 * d) + 'px sans-serif'; g.textAlign = 'center'; g.lineWidth = 3 * d; g.strokeStyle = '#1a1206'; g.fillStyle = '#f3ead6'; g.strokeText(t, sx, sy + 30 * d); g.fillText(t, sx, sy + 30 * d); g.textAlign = 'start'; } } }
  if (!HEUTE && window.HXW) HXW.drawBig(g, toScr, W / bigCv.clientWidth, bm.s); // Runde 707
  if (bm.s >= .05 && LAYERS.sights) { const r = 6 * Math.max(.5, Math.min(1, bm.s / .25)); for (const list of SIGHTS.values()) for (const s of list) if (!s.quiet) mark(s.x, s.z, seen.has(s.name) ? '#9ea6b8' : '#7fd3ff', r); } // Runde 162: visible far out too, smaller dots
  /* Runde 371 (Nutzer: "die Position vom Pfeil passt nicht ganz" - in a building passage the arrow sat inside the house, the path under it was
     painted over): passages are drawn over the houses, light with dashed edges, so the position reads as "under the house, on the path" */
  if (PASS_APP.size) { const [ax, az] = toScr(0, 0), [bx] = toScr(1, 0), mpx = Math.abs(bx - ax) || 1; g.save(); g.lineCap = 'butt';
    for (const a of PASS_APP.values()) for (let i = 0; i + 4 < a.length; i += 5) { const [x0, y0] = toScr(a[i], a[i + 1]), [x1, y1] = toScr(a[i + 2], a[i + 3]), w = Math.max(2, a[i + 4] * 2 * mpx);
      g.setLineDash([]); g.strokeStyle = 'rgba(232,219,180,.82)'; g.lineWidth = w; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
      if (w > 8) { g.setLineDash([w * .3, w * .25]); g.strokeStyle = 'rgba(60,45,30,.55)'; g.lineWidth = Math.max(1, w * .08); const dx = (y1 - y0), dy = -(x1 - x0), l = Math.hypot(dx, dy) || 1, ox = dx / l * w / 2, oy = dy / l * w / 2;
        for (const sgn of [1, -1]) { g.beginPath(); g.moveTo(x0 + ox * sgn, y0 + oy * sgn); g.lineTo(x1 + ox * sgn, y1 + oy * sgn); g.stroke(); } } }
    g.restore(); }
  drawRouteBig(g, toScr); if (window.HXORT && HXORT.draw) HXORT.draw(g, toScr, W / bigCv.clientWidth);
  { const [sx, sy] = toScr(P.x, P.z), d = W / bigCv.clientWidth, ph = (performance.now() / 1200) % 1; // own position: pulsing ring, arrow, label
    g.strokeStyle = 'rgba(' + T.ring + ',' + (1 - ph).toFixed(2) + ')'; g.lineWidth = 3 * d; g.beginPath(); g.arc(sx, sy, (14 + ph * 26) * d, 0, 7); g.stroke();
    g.fillStyle = 'rgba(' + T.ring + ',.35)'; g.beginPath(); g.arc(sx, sy, 15 * d, 0, 7); g.fill();
    g.save(); g.translate(sx, sy); g.rotate(Math.PI - P.yaw + bm.rot); g.fillStyle = T.me; g.strokeStyle = T.ms; g.lineWidth = 2.5 * d;
    g.beginPath(); g.moveTo(0, -17 * d); g.lineTo(12 * d, 13 * d); g.lineTo(0, 6 * d); g.lineTo(-12 * d, 13 * d); g.closePath(); g.fill(); g.stroke(); g.restore();
    g.font = '600 ' + (13 * d) + 'px sans-serif'; g.textAlign = 'center'; g.lineWidth = 3 * d; g.strokeStyle = '#1a1206'; g.fillStyle = '#fff7e0'; g.strokeText('Du', sx, sy + 32 * d); g.fillText('Du', sx, sy + 32 * d); g.textAlign = 'start'; }
  if (bm.sel) { const [sx, sy] = toScr(bm.sel.x, bm.sel.z); g.fillStyle = '#f2c46b'; g.strokeStyle = '#2a1d08'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(sx, sy); g.lineTo(sx - 9, sy - 16); g.arc(sx, sy - 20, 10, Math.PI * .8, Math.PI * .2); g.closePath(); g.fill(); g.stroke(); }
  // scale bar
  const m = [50, 100, 200, 500, 1000, 2000, 5000].find(v => v * bm.s > 70) || 5000, px = m * k, d = W / bigCv.clientWidth;
  g.fillStyle = 'rgba(12,15,26,.75)'; g.fillRect(12 * d, H - 150 * d, px + 16 * d, 26 * d);
  g.fillStyle = '#f3ead6'; g.fillRect(20 * d, H - 132 * d, px, 3 * d); g.font = (12 * d) + 'px sans-serif'; g.fillText(m >= 1000 ? m / 1000 + ' km' : m + ' m', 20 * d, H - 137 * d);
}
// which light map tiles the big map needs: zoom level from the map scale, at most 6 requests at a time
const BIG = { tiles: new Map(), pending: new Set(), z: 14 };
function bigTilesFor(W, H) {
  if (!worker || !O) return;
  const z = bm.s >= .3 ? 14 : bm.s >= .1 ? 13 : bm.s >= .04 ? 12 : 11; BIG.z = z;
  const n = 1 << z, til = (x, zz) => { const ll = toLatLon(x, zz); return [Math.floor((ll[1] + 180) / 360 * n), Math.floor((1 - Math.log(Math.tan(ll[0] * Math.PI / 180) + 1 / Math.cos(ll[0] * Math.PI / 180)) / Math.PI) / 2 * n)]; };
  const cw = bigCv.clientWidth, ch = bigCv.clientHeight, cs = [toWorld(0, 0), toWorld(cw, 0), toWorld(0, ch), toWorld(cw, ch)].map(q => til(q[0], q[1])), t0 = [Math.min(...cs.map(q => q[0])), Math.min(...cs.map(q => q[1]))], t1 = [Math.max(...cs.map(q => q[0])), Math.max(...cs.map(q => q[1]))]; /* Runde 361: all four corners (turned map) */
  const need = [];
  for (let x = Math.min(t0[0], t1[0]); x <= Math.max(t0[0], t1[0]); x++) for (let y = Math.min(t0[1], t1[1]); y <= Math.max(t0[1], t1[1]); y++) {
    const key = z + '/' + x + '/' + y; if (BIG.tiles.has(key) || BIG.pending.has(key)) continue; need.push([x, y, key]); }
  const cx = (t0[0] + t1[0]) / 2, cy = (t0[1] + t1[1]) / 2; need.sort((p, q) => Math.hypot(p[0] - cx, p[1] - cy) - Math.hypot(q[0] - cx, q[1] - cy)); // middle first
  for (const [x, y, key] of need) { if (BIG.pending.size >= 6) break; BIG.pending.add(key); worker.postMessage({ type: 'maptile', z, x, y }); }
}
/* Runde 674 (Nutzer: the picked place may switch to and fro - not loading ahead each time): only a place that stayed picked for 2 s, and one per opened map
   (on foot, at rest, within the 30 km the world reaches); picking another one takes it back */
let sendPos = () => { }; const ZW = { t: 0, z: null, used: false }; const zielWahl = () => ZW.z && worldReady && !$('bigmap').hidden && ZW.z === bm.sel ? [bm.sel.x, bm.sel.z] : null;
function zielMerk() { clearTimeout(ZW.t); if (ZW.z) { ZW.z = null; sendPos(); } if (ZW.used) return; ZW.t = setTimeout(() => { const s = bm.sel; if (!s || !worldReady || $('bigmap').hidden || DRV.on || RIDE.on || DRONE.on || Math.hypot(s.x, s.z) > 30000 || Math.hypot(s.x - P.x, s.z - P.z) < 1500) return; ZW.z = s; ZW.used = true; sendPos(); }, 2000); }
function selectAt(x, z, label, ort) {
  bm.sel = { x, z, ort }; zielMerk();
  const near = streetAt(x, z, 60), dist = Math.hypot(x - P.x, z - P.z);
  $('bmInfo').textContent = (label || near || 'Gewählter Punkt') + ' · ' + (dist < 1000 ? Math.round(dist) + ' m' : (dist / 1000).toFixed(1) + ' km') + ' entfernt';
  $('bmGo').disabled = false; wege(); if ((!label || ort) && window.HXORT && HXORT.tap) HXORT.tap(x, z); /* Runde 140: route editor */ drawBig();
}
function jumpTo(x, z, ort) { stopGoCar();
  // up to 30 km from the start the world can simply continue there; farther away a new start point keeps the numbers small
  if (Math.hypot(x, z) > 30000) { const ll = toLatLon(x, z); profile = Object.assign({}, profile, { lat: +ll[0].toFixed(6), lon: +ll[1].toFixed(6), label: $('bmInfo').textContent.split(' · ')[0] }); store.set('hx.profile', profile); store.set('hx.lastPos', null); location.href = location.pathname; return; }
  const f = ort && ort.ex !== undefined && !walkBlocked(ort.ex, ort.ez) ? [ort.ex, ort.ez] : freeStreetPoint(x, z, 150); if (ort && f) P.yaw = Math.atan2(x - f[0], z - f[1]); /* Runde 710: in front of the booth or the lift itself, looking at the place */ P.x = f ? f[0] : x; P.z = f ? f[1] : z; P.y = setzH(P.x, P.z); P.vy = 0; P.speed = 0;
  if (worker) worker.postMessage({ type: 'pos', x: P.x, z: P.z });
  /* Runde 466 (Nutzer: Matrix beim Teleport): where the world is not built yet, the jump loads like the start - Matrix, card, no steering */
  { const ll = toLatLon(P.x, P.z); hxLog('Teleport nach ' + ll[0].toFixed(5) + ', ' + ll[1].toFixed(5) + ' (' + ($('bmInfo').textContent.split(' · ')[0] || '') + ')' + (worldReady && groundAround(150) < 9 ? ' – noch nicht gebaut, lädt' : ' – schon gebaut')); }
  if (worldReady && groundAround(150) < 9) { worldReady = false; if (worker) worker.postMessage({ type: 'frei', on: false }); /* Runde 505 */ mxIntro = 1; veil = .5; readyTimer = Date.now(); $('stick').closest('.hud').classList.add('laden'); }
  $('bigmap').hidden = true; toast('Unterwegs zu ' + ($('bmInfo').textContent.split(' · ')[0]), 2200);
}
/* Runde 689 (Königsstuhl: the chalk cliff was brown): the colour of steep rock by region - chalk on Rügen, red sandstone on Heligoland, grey limestone in the Alps, else the brown-grey of before */
function rockCol(x, z) { const [la, lo] = toLatLon(x, z); return la > 54.45 && la < 54.75 && lo > 13.3 && lo < 13.75 ? new THREE.Vector3(.93, .92, .86) : la > 54.1 && la < 54.25 && lo > 7.8 && lo < 7.97 ? new THREE.Vector3(.62, .42, .34) : la < 47.72 ? new THREE.Vector3(.66, .65, .61) : new THREE.Vector3(.62, .565, .46); }
function toLatLon(x, z) { const X = x / O.c + O.X0, Y = -z / O.c + O.Y0; return [Math.atan(Math.sinh(Y / R)) * 180 / Math.PI, X / R * 180 / Math.PI]; }
/* Runde 710 (Nutzer: "kann man es so machen, dass man die Punkte in der Minimap generell anwählen kann, um dort hinzukommen?"): every symbol that
   is drawn - of all layers, in all worlds - as { x, z, name, ex, ez (where one stands to use it) }; s = scale of the big map, none = little map */
function karteOrte(s) { const L = [], big = s !== undefined, on = (x, z, name, ex, ez) => L.push({ x, z, name, ex, ez });
  if (LAYERS.zellen && window.HXZ && !(big && s < .03)) for (const b of HXZ.list) on(b.x, b.z, 'Telefonzelle', b.x + Math.sin(b.yaw) * 1.5, b.z + Math.cos(b.yaw) * 1.5);
  if (LAYERS.maerkte && window.HXMARKT && HXMARKT.sites && !(big && s < .03)) for (const m of HXMARKT.sites) on(m.x, m.z, m.name || 'Markt');
  if (HEUTE && !(big && s < .03)) for (const a of EINR.values()) for (const e of a) if (LAYERS['einr' + e[0]]) on(e[1], e[2], e[3] || EINR_NAME[e[0]]);
  if (!HEUTE && window.HXW && HXW.orte) for (const [x, z, q, t] of HXW.orte(big)) { let l = null, bd = 16; if ((q[0] === 'lift' || q[0] === 'halt') && window.HXNH) for (const i of HXNH.lifte) { const d = Math.hypot(i.x - x, i.z - z); if (d < bd) { bd = d; l = i; } } on(x, z, t, l ? l.L[0].x : undefined, l ? l.L[0].z : undefined); }
  if (LAYERS.sights && !(big && s < .05)) for (const l of SIGHTS.values()) for (const q of l) if (!q.quiet) on(q.x, q.z, q.name);
  if (window.HXGORE && HXGORE.scene) on(HXGORE.scene.x, HXGORE.scene.z, 'Einsatz');
  return L; }
function ortUnter(list, px, py, pos, r) { let b = null, bd = r; for (const o of list) { const [x, y] = pos(o), d = Math.hypot(x - px, y - py); if (d < bd) { bd = d; b = o; } } return b; }
$('bMap').addEventListener('click', ev => { if (!started) return; let o = null; const q = mini.getBoundingClientRect();
  if (MINI && P.placed && ev.detail && q.width) { const k = mini.width / q.width, c = mini.width / 2, cr = Math.cos(MINI[0]), sr = Math.sin(MINI[0]), am = c - 18; // what sits on the rim is hit there; other things only where they are drawn
    const rand = n => window.HXW && HXW.rand && n.x === HXW.rand[0] && n.z === HXW.rand[1] || n.name === 'Einsatz';
    o = ortUnter([...karteOrte(), { x: P.x, z: P.z }], (ev.clientX - q.left) * k - c, (ev.clientY - q.top) * k - c, n => { const dx = (n.x - P.x) * MINI[1], dz = (n.z - P.z) * MINI[1]; let x = dx * cr - dz * sr, y = dx * sr + dz * cr; const l = Math.hypot(x, y); if (l > am) { if (!rand(n)) return l > c ? [1e6, 1e6] : [x, y]; x *= am / l; y *= am / l; } return [x, y]; }, 20 * k); }
  openBig(false); if (o && o.name) { /* nearer to the figure than to any symbol: just the map */ const d = Math.hypot(o.x - P.x, o.z - P.z); bm.cx = (o.x + P.x) / 2; bm.cz = (o.z + P.z) / 2; bm.s = Math.max(.03, Math.min(1.6, 230 / Math.max(1, d))); selectAt(o.x, o.z, o.name, o); } });
$('street').addEventListener('click', () => { if (started) openBig(true); });
$('bmClose').addEventListener('click', () => { $('bigmap').hidden = true; });
$('bmGo').addEventListener('click', () => { if (!bm.sel) return; { const q = RECENT.pend; if (q && q.x === bm.sel.x && q.z === bm.sel.z) RECENT.add(q.name, q.lat, q.lon); } /* Runde 231: only a place picked in the search and then gone to */ if (bm.drive && DRV.on) { $('bigmap').hidden = true; driveTo(bm.sel.x, bm.sel.z, $('bmInfo').textContent.split(' · ')[0]); } else jumpTo(bm.sel.x, bm.sel.z, bm.sel.ort); });
$('bmIn').addEventListener('click', () => { bm.s = Math.min(8, bm.s * 1.6); drawBig(); });
$('bmOut').addEventListener('click', () => { bm.s = Math.max(0.03, bm.s / 1.6); drawBig(); });
$('bmMe').addEventListener('click', () => { bm.cx = DRV.on ? DV.x : P.x; bm.cz = DRV.on ? DV.z : P.z; drawBig(); }); /* to the figure (or its car) */
$('bmNorth').addEventListener('click', () => { bm.rot = 0; $('bmNorth').hidden = true; drawBig(); }); /* Runde 361: turned map back to north */
/* Runde 361 (Nutzer: "zum aktuellen GPS-Standort"): the phone's own position (asked by the browser, used only here on the device) - the
   map goes there and offers it as the point to jump to */
$('bmGps').addEventListener('click', () => { if (!navigator.geolocation) { $('bmInfo').textContent = 'Standort nicht verfügbar'; return; } $('bmInfo').textContent = 'Suche Standort …';
  navigator.geolocation.getCurrentPosition(pos => { const t = toLocal(pos.coords.latitude, pos.coords.longitude); bm.cx = t.x; bm.cz = t.z; bm.s = Math.max(bm.s, 0.6); selectAt(t.x, t.z, 'Dein Standort'); drawBig(); },
    () => { $('bmInfo').textContent = 'Standort nicht freigegeben'; }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 }); });
addEventListener('resize', () => { if (!$('bigmap').hidden) { sizeBig(); drawBig(); } });
bigCv.addEventListener('wheel', e => { e.preventDefault(); const [wx, wz] = toWorld(e.offsetX, e.offsetY); bm.s = Math.max(0.03, Math.min(8, bm.s * (e.deltaY < 0 ? 1.2 : 1 / 1.2))); const [nx, nz] = toWorld(e.offsetX, e.offsetY); bm.cx += wx - nx; bm.cz += wz - nz; drawBig(); }, { passive: false });
bigCv.addEventListener('pointerdown', e => { try { bigCv.setPointerCapture(e.pointerId); } catch (err) { } bm.ptr.set(e.pointerId, { x: e.offsetX, y: e.offsetY }); bm.moved = 0; if (bm.ptr.size === 2) { const [a, b] = [...bm.ptr.values()]; bm.pinch = Math.hypot(a.x - b.x, a.y - b.y); } });
bigCv.addEventListener('pointermove', e => {
  const p = bm.ptr.get(e.pointerId); if (!p) return; const dx = e.offsetX - p.x, dy = e.offsetY - p.y;
  if (bm.ptr.size === 1) { const c = Math.cos(bm.rot), sn = Math.sin(bm.rot); bm.cx -= (dx * c + dy * sn) / bm.s; bm.cz -= (-dx * sn + dy * c) / bm.s; bm.moved += Math.abs(dx) + Math.abs(dy); }
  p.x = e.offsetX; p.y = e.offsetY;
  if (bm.ptr.size === 2) { const [a, b] = [...bm.ptr.values()], d = Math.hypot(a.x - b.x, a.y - b.y); if (bm.pinch) bm.s = Math.max(0.03, Math.min(8, bm.s * d / bm.pinch)); bm.pinch = d; const an = Math.atan2(b.y - a.y, b.x - a.x); if (bm.ang !== null) { let da = an - bm.ang; if (da > Math.PI) da -= 2 * Math.PI; if (da < -Math.PI) da += 2 * Math.PI; bm.rot += da; } bm.ang = an; bm.moved += 99; $('bmNorth').hidden = Math.abs(Math.sin(bm.rot / 2)) < .02; }
  drawBig();
});
const bmUp = e => { bm.ptr.delete(e.pointerId); if (bm.ptr.size < 2) { bm.pinch = 0; bm.ang = null; } };
bigCv.addEventListener('click', e => { if (bm.moved < 8) { const [x, z] = toWorld(e.offsetX, e.offsetY), o = ortUnter(karteOrte(bm.s), x, z, n => [n.x, n.z], 18 / bm.s); /* Runde 710: a symbol under the finger is the goal itself */ if (o) selectAt(o.x, o.z, o.name, o); else selectAt(x, z); } bm.moved = 0; }); // a tap (not a drag) picks the point
bigCv.addEventListener('pointerup', bmUp); bigCv.addEventListener('pointercancel', bmUp);
$('bmSearch').addEventListener('submit', async e => {
  e.preventDefault(); const q = $('bmQuery').value.trim(); if (!q) return; $('bmQuery').blur();
  const box = $('bmRes'); box.textContent = 'Suche …';
  try {
    const ll = toLatLon(P.x, P.z); // prefer results near the player
    const j = await geocode(q, ll); box.textContent = '';
    if (!j.length) { box.textContent = 'Nichts gefunden.'; return; }
    for (const it of j) {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = it.name;
      b.addEventListener('click', () => pickBM(it));
      box.appendChild(b);
    }
  } catch (err) { // Runde 120 (simulated outage of Nominatim and Photon): search what the game already knows - loaded streets and sights
    const loc = localSearch(q); box.textContent = ''; boxMsg(box, loc.length ? 'Suchdienst gerade nicht erreichbar – Treffer aus der geladenen Umgebung:' : 'Suchdienst gerade nicht erreichbar, in der geladenen Umgebung nichts gefunden.');
    for (const it of loc) { const b = document.createElement('button'); b.type = 'button'; b.textContent = it.name;
      b.addEventListener('click', () => { box.textContent = ''; bm.cx = it.x; bm.cz = it.z; bm.s = Math.max(bm.s, 0.6); selectAt(it.x, it.z, it.name); const ll = toLatLon(it.x, it.z); RECENT.pend = { name: it.name, lat: ll[0], lon: ll[1], x: it.x, z: it.z }; }); box.appendChild(b); } }
});
function pickBM(it) { $('bmRes').textContent = ''; const t = toLocal(it.lat, it.lon); bm.cx = t.x; bm.cz = t.z; bm.s = Math.max(bm.s, 0.6); selectAt(t.x, t.z, it.name.split(',').slice(0, 2).join(',')); RECENT.pend = { name: it.name, lat: it.lat, lon: it.lon, x: t.x, z: t.z }; }
recentOn($('bmQuery'), $('bmRes'), pickBM); // Runde 229
function boxMsg(box, t) { const d = document.createElement('div'); d.className = 'pmsg'; d.textContent = t; box.appendChild(d); }
function localSearch(q) { // loaded sights and street names that contain the words, nearest first
  const w = q.toLowerCase().replace(/str(\.|a(ss|ß)e)/g, 'str').split(/[\s,]+/).filter(Boolean), ok = n => { const s = n.toLowerCase().replace(/stra(ss|ß)e/g, 'str'); return w.every(x => s.includes(x)); }, out = new Map();
  for (const list of SIGHTS.values()) for (const s of list) if (s.name && ok(s.name)) { const d = Math.hypot(s.x - P.x, s.z - P.z); const o = out.get(s.name); if (!o || d < o.d) out.set(s.name, { name: s.name, x: s.x, z: s.z, d }); }
  for (const t of tiles.values()) { if (!t.names || !t.samples) continue; for (let i = 0; i < t.samples.length; i += 3) { const n = t.names[t.samples[i + 2]]; if (!n || !ok(n)) continue;
    const x = t.samples[i], z = t.samples[i + 1], d = Math.hypot(x - P.x, z - P.z), o = out.get(n); if (!o || d < o.d) out.set(n, { name: n, x, z, d }); } }
  return [...out.values()].sort((a, b) => a.d - b.d).slice(0, 6);
}


/* Loading screen: pixel-art digital rain (the world builds up hidden behind it, the figure stands on the ground from the start).
   Colour and symbol set chosen in the settings; drawn on a canvas at 1/3 resolution, scaled up without smoothing. */
const mx = { run: false, raf: 0 };
function matrixStart() {
  const cv = $('mxCanvas'); if (!cv || mx.run) return; mx.run = true;
  const col = MX_COL[store.get('hx.mxColor') || 'gruen'], set = MX_SET[store.get('hx.mxSet') || 'katakana'] || MX_SET.katakana;
  const sc = 3, fs = 8; let W = 0, H = 0, drops = [], g = cv.getContext('2d'), last = 0;
  const resize = () => { W = cv.width = Math.ceil(innerWidth / sc); H = cv.height = Math.ceil(innerHeight / sc); g.fillStyle = '#000'; g.fillRect(0, 0, W, H); drops = Array.from({ length: Math.ceil(W / fs) }, () => -Math.random() * H / fs); };
  resize(); addEventListener('resize', resize);
  const frame = t => { if (!mx.run) return; mx.raf = requestAnimationFrame(frame); if (t - last < 55) return; last = t;
    g.fillStyle = 'rgba(0,0,0,.14)'; g.fillRect(0, 0, W, H); g.font = fs + 'px monospace'; g.textBaseline = 'top';
    for (let i = 0; i < drops.length; i++) { const y = drops[i] * fs, ch = set[Math.floor(Math.random() * set.length)];
      const c = col || ['hsl(' + ((i * 11 + t * .05) % 360) + ',100%,85%)', 'hsl(' + ((i * 11 + t * .05) % 360) + ',100%,50%)'];
      g.fillStyle = c[1]; g.fillText(set[Math.floor(Math.random() * set.length)], i * fs, y - fs); // the trail character
      g.fillStyle = c[0]; g.fillText(ch, i * fs, y);                                            // bright head
      drops[i] += 1; if (y > H && Math.random() > .975) drops[i] = -Math.random() * 6; } };
  mx.raf = requestAnimationFrame(frame);
}
function matrixStop() { mx.run = false; cancelAnimationFrame(mx.raf); }
$('mxColor').value = store.get('hx.mxColor') || 'gruen'; $('mxSet').value = store.get('hx.mxSet') || 'katakana';
$('mxColor').addEventListener('change', e => { store.set('hx.mxColor', e.target.value); mxAtlas(); });
$('mxSet').addEventListener('change', e => { store.set('hx.mxSet', e.target.value); mxAtlas(); });
$('bMxPrev').addEventListener('click', () => { // preview in its own overlay, so the game's loader state stays untouched
  let ov = $('mxPrev'); if (!ov) { ov = document.createElement('div'); ov.id = 'mxPrev'; ov.className = 'loader'; ov.innerHTML = '<canvas id="mxPrevC" style="position:absolute;inset:0;width:100%;height:100%;image-rendering:pixelated"></canvas>'; document.body.appendChild(ov); }
  ov.hidden = false; ov.classList.remove('done'); const real = $('mxCanvas'); matrixStop(); real.id = 'mxCanvasOff'; $('mxPrevC').id = 'mxCanvas'; matrixStart();
  setTimeout(() => { ov.classList.add('done'); setTimeout(() => { ov.hidden = true; matrixStop(); $('mxCanvas').id = 'mxPrevC'; real.id = 'mxCanvas'; }, 1300); }, 3500); });
/* ================================================================ game */
let started = false, O = null, GOAL = { x: 0, z: 0, name: 'Startpunkt' };
const loaded = { ground: false, bld: false }; let readyTimer = 0;
function toLocal(lat, lon) { const m = merc(lat, lon); return { x: (m.X - O.X0) * O.c, z: -(m.Y - O.Y0) * O.c }; }
// no loading screen: the figure is there at once, the world builds up piece by piece in the Matrix style (moving is allowed);
// once streets and buildings are in, the Matrix style fades into the chosen style (mxIntro 1 -> 0)
let worldReady = false, mxIntro = 1, veil = 1, PENDN = 0;
function groundAround(R) { // how many of 9 points (figure + 8 around it at R m) lie on built ground blocks
  const boxes = []; for (const o of meshes.values()) if ((o.material === groundMat || o.material.userData.gRas) && o.geometry) { const g = o.geometry; if (!g.boundingBox) g.computeBoundingBox(); boxes.push(g.boundingBox); }
  let n = 0; for (let k = -1; k < 8; k++) { const x = P.x + (k < 0 ? 0 : Math.cos(k * Math.PI / 4) * R), z = P.z + (k < 0 ? 0 : Math.sin(k * Math.PI / 4) * R);
    if (boxes.some(b => x >= b.min.x && x <= b.max.x && z >= b.min.z && z <= b.max.z)) n++; }
  return n; }
setInterval(() => { if (started && !worldReady) checkReady(); }, 300); // blocks appear frame by frame, not with a message
/* Runde 120 (simulated map outage in the middle of a game: the figure walked on into a sky-blue void without any ground): where no
   ground block lies under and around the figure, the plain meadow plane stands in at the figure's height until the tiles arrive */
setInterval(() => { if (!TERRAIN || !worldReady) return; const v = groundAround(25) === 0; ground.visible = v; ground.position.y = v ? P.y - .06 : -.06; }, 500);
function checkReady() {
  if (!started || worldReady) return;
  /* Runde 66 (phone: the Matrix veil left too early, an unfinished world showed, streets came clearly later): the first ground message
     is not enough - its blocks are built over many frames and the tile under the figure may still be missing. Ready only when ground
     blocks really cover the figure and ~100 m around it and no blocks are waiting to be built (or after 30 s at the latest) */
  const waited = Date.now() - readyTimer;
  if (!loaded.ground && waited > 15000 && !checkReady.slow) { checkReady.slow = true; if (!(window.HXLI && HXLI.note('Die Kartendaten kommen gerade langsam – einen Moment Geduld …'))) toast('Kartendaten kommen gerade langsam – einen Moment Geduld …', 5000); }
  if (!loaded.ground) return; // Runde 120 (simulated map outage): without a single ground tile the world is not shown - the veil stays, a toast says why
  /* Runde 465 (Nutzer: man konnte schon laufen, sah aber nur graue und grüne Fernlandschaft, der Rest kam viel später): ready only when
     built ground really lies under the figure and all around it (150 m, every point) and no blocks wait; the 30 s limit no longer
     lets an empty world through - after 45 s the near ground (60 m) is enough, after 120 s it is shown anyway */
  if (waited < 120000 && !(loaded.ground && (loaded.bld || WELT !== 'heute' /* Runde 696: no LoD2 there - the houses come with the ground; it always waited the full 8 s */ && !(window.HXW && HXW.offen) || waited > 8000) && JOBQ[0].length + JOBQ[1].length < 4 && groundAround(150) >= 9) && !(waited > 45000 && groundAround(60) >= 7)) return;
  {
    hxLog('Welt frei nach ' + ((Date.now() - readyTimer) / 1000).toFixed(1) + ' s (Boden 150 m: ' + groundAround(150) + '/9, wartend ' + JOBQ[0].length + '/' + JOBQ[1].length + ')');
    if (!P.placed) placePlayer(true); worldReady = true; if (worker) worker.postMessage({ type: 'frei', on: true }); /* Runde 505 */ if (!LOADT.ready) LOADT.ready = performance.now(); $('stick').closest('.hud').classList.remove('laden'); // Runde 125: controls fade in
    const hi = profile.name ? 'Hallo ' + profile.name + '! ' : '';
    const lab = (profile.label || '').split(',')[0].trim(), wo = lab && !/^link/i.test(lab) && !LASTPOS ? 'in ' + lab : (() => { const st = streetAt(P.x, P.z, 40); return st ? 'rund um ' + st : ''; })(); // Runde 92: greeting instead of the lights game
    setTimeout(() => toast(hi + 'Willkommen' + (wo ? ' ' + wo : '') + '! ' + ({ west: 'Willkommen im Wilden Westen – schau dich zu Fuß um.', cyber: 'Neonstadt bei Nacht – zu Fuß oder mit dem Auto.', mittel: 'Eine Stadt im Mittelalter – schau dich zu Fuß um.' }[WELT] || 'Schau dich um – zu Fuß, mit dem Auto oder mit Bus und Bahn.'), 4200), 500);
  }
}
// option: continue at the last position (saved every 3 s) - the world is centred there and the figure stands exactly there
/* Runde 707: a journey to another world (HXREISE, welten.js) goes on at the same place, on the nearest street */
const REISE = (() => { const r = store.get('hx.reise'); return !!r && Date.now() - r.t < 6e5; })(); window.HX_REISE = REISE;
const LASTPOS = (() => { const lp = store.get('hx.lastPos'); return (store.get('hx.useLastPos') || REISE) && !qs.get('lat') && lp && isFinite(lp.lat) && isFinite(lp.lon) ? lp : null; })();
function start() {
  started = true; $('stick').closest('.hud').classList.add('laden'); // Runde 125: no steering while the world builds
  const org = LASTPOS || profile;
  HXLOG.start = (+org.lat).toFixed(5) + ', ' + (+org.lon).toFixed(5) + (LASTPOS ? ' (letzter Standort)' : ''); hxLog('Start bei ' + HXLOG.start);
  makeWorker(org.lat, org.lon);
  worker.postMessage({ type: 'init', pool: new URLSearchParams(location.search).get('pool'), welt: WELT, lat: org.lat, lon: org.lon, terrain: TERRAIN, view: VIEW, eben: new URLSearchParams(location.search).get('eben') !== '0', verbinden: new URLSearchParams(location.search).get('verbinden') !== '0', breiten: new URLSearchParams(location.search).get('breiten') !== '0', kerboff: new URLSearchParams(location.search).get('kerb') === '0', reprio: new URLSearchParams(location.search).get('reprio') !== '0', gassen: new URLSearchParams(location.search).get('gassen') !== '0', hc: +new URLSearchParams(location.search).get('hc') || 0 }); // ?eben=0: streets follow the slope (comparison)
  const o = merc(org.lat, org.lon); O = { X0: o.X, Y0: o.Y, c: Math.cos(org.lat * Math.PI / 180) };
  const spar = { lat: 52.01436, lon: 8.52763 };
  const s = toLocal(spar.lat, spar.lon), home = toLocal(profile.lat, profile.lon);
  GOAL = Math.hypot(s.x - home.x, s.z - home.z) < 3500 ? { x: s.x, z: s.z, name: 'Sparrenburg' } : { x: home.x, z: home.z, name: 'Dein Startpunkt' };
  beacon.visible = false;
  $('whoami').textContent = (profile.name || 'Ohne Name') + ' · ' + (profile.label || '');
  $('loader').hidden = true; mxAtlas(); readyTimer = Date.now(); checkReady();
  setInterval(checkReady, 1000);
  sendPos = () => { if (worker) worker.postMessage({ type: 'pos', x: DRONE.on ? DRONE.x : P.x, z: DRONE.on ? DRONE.z : P.z, vx: DRONE.on ? DRONE.vx : DRV.on ? DV.vx : RIDE.on && RIDE.pose ? RIDE.pose.dx * RIDE.pose.v : Math.sin(P.yaw) * P.speed, vz: DRONE.on ? DRONE.vz : DRV.on ? DV.vz : RIDE.on && RIDE.pose ? RIDE.pose.dz * RIDE.pose.v : Math.cos(P.yaw) * P.speed, ah: RIDE.on && RIDE.key && window.OEPNV && OEPNV.ahead ? OEPNV.ahead(RIDE.key, [15, 30, 45, 60, 75, 90]) : null, zl: zielWahl() }); /* Runde 551: riding - where the vehicle will be in 15-90 s, along its line */ /* Runde 546: riding sent speed 0 - no loading ahead; now the vehicle's speed along its line */ }; setInterval(sendPos, 1200);
  /* Runde 553 (Nutzer nach der Fahrt Bielefeld - Herford: "wo genau etwas gefehlt hat, weiß ich nicht mehr"): while riding or driving, the
     load log notes where the map tile under the figure had no ground yet, and for how long - so a log after the ride shows every gap */
  { let gap = null; setInterval(() => { if (!O || !(RIDE.on || DRV.on)) { gap = null; return; } const ll = toLatLon(P.x, P.z), n = 16384, lr = ll[0] * Math.PI / 180;
    const k = 'm:' + Math.floor((ll[1] + 180) / 360 * n) + '/' + Math.floor((1 - Math.log(Math.tan(lr) + 1 / Math.cos(lr)) / Math.PI) / 2 * n), t = performance.now();
    if (!tiles.has(k)) { if (!gap) { gap = { t, k }; hxLog('Lücke: kein Boden bei ' + ll[0].toFixed(5) + ',' + ll[1].toFixed(5) + ' (' + k + ')'); } }
    else if (gap) { hxLog('Lücke vorbei nach ' + ((t - gap.t) / 1000).toFixed(0) + ' s (' + gap.k + ')'); gap = null; } }, 1000); }
  setInterval(() => { if (!P.placed || PRUEF !== null || ISO !== null) return; const x = DRV.on ? DV.x : P.x, z = DRV.on ? DV.z : P.z, ll = toLatLon(x, z); store.set('hx.lastPos', { lat: +ll[0].toFixed(7), lon: +ll[1].toFixed(7), yaw: DRV.on ? DV.h : P.yaw, ride: RIDE.on ? 1 : 0, hoch: RIDE.on ? 0 : +Math.max(0, (DRV.on ? DV.y : P.y) - terrainH(x, z)).toFixed(1) }); }, 3000); /* Runde 538: ride: the figure sat in a bus or train */
}

function spawnOrbs() {
  if (!P.placed) return;
  let tries = 0;
  while (orbs.length < 8 && tries++ < 40) {
    const arr = [...tiles.values()].filter(t => t.spawn.length); if (!arr.length) return;
    const t = arr[Math.floor(Math.random() * arr.length)], i = Math.floor(Math.random() * t.spawn.length / 2) * 2, x = t.spawn[i], z = t.spawn[i + 1];
    const d = Math.hypot(x - P.x, z - P.z); if (d < 35 || d > 260) continue;
    if (orbs.some(o => Math.hypot(o.x - x, o.z - z) < 30)) continue;
    const m = new THREE.Mesh(orbGeo, orbMat); m.position.set(x, 1.3, z); scene.add(m); orbs.push({ m, x, z, i: Math.random() * 6, y0: terrainH(x, z) });
  }
}

/* camera with collision ("spring arm"): never let a building sit between camera and player */
function freeDistance(px, py, pz, dx, dy, dz, maxD) {
  for (let s = 1.2; s < maxD; s += .7) { const x = px + dx * s, y = py + dy * s, z = pz + dz * s; const b = buildingAt(x, z); if (b && b !== COVER && b.h + 0.8 > y) return Math.max(1.5, s - 1.2); }
  return maxD;
}
/* Runde 371 (Nutzer, Ornbau Altstadt 5: "durch eine Unterführung, das Gebäude müsste ausgeblendet sein"): while the figure walks through a
   building passage, the house over it is hidden like a house in front of the camera, and the camera arm does not collide with it */
let COVER = null, COVERG = 0; const _covV = new THREE.Vector3();
function coverUpdate() { COVER = null; COVERG = 0;
  /* Runde 527 (Nutzer: roofs over stops stay solid): a mapped roof or shelter the figure stands under (outline at its feet, top above its head,
     not on top of it) is hidden like a house in front of the camera - also low ones the cutaway otherwise leaves (under 3.1 m) */
  /* Runde 570 (Nutzer: Bahnhöfe sollen unsichtbar werden, wenn sie verdecken): under a station hall (Runde 248, the figure walks through it)
     the hall's LoD2 body over the figure goes like a house in front of the camera - in the view from above the figure stayed hidden under the roof */
  { const hb = hallAt(P.x, P.z); if (hb) { COVER = hb; const r = lod2At(Math.floor(P.x / 2) * 100003 + Math.floor(P.z / 2)); if (r && r[1] && r[0] > P.y + 2) COVERG = r[1]; return; } }
  if (!PASS_APP.size || DRV.on || !inPassage(P.x, P.z)) { const b = rawBuildingAt(P.x, P.z); if (b && b.h > P.y + 1.9 && b.base > P.y - 1 && (b.base > P.y + 1.2 || b.h - b.base <= CUT_Y + .5 && (b.maxx - b.minx) * (b.maxz - b.minz) < 80)) COVER = b; return; }
  const b = rawBuildingAt(P.x, P.z); if (b && b.h > P.y + 2) COVER = b;
  const r = lod2At(Math.floor(P.x / 2) * 100003 + Math.floor(P.z / 2)); if (r && r[1] && r[0] > P.y + 2) COVERG = r[1]; }
let armD = 16, armPitch = .42, armHold = .42, armLowT = 0, look = 0; // look: -1 (down onto the street) … 0 (normal) … 1 (up at the sky)
function tilt(d) { // positive = look up
  if (camMode === 'drohne') { DRONE.pitch = Math.max(-1.5708, Math.min(.6, DRONE.pitch + d * .6 * Math.sqrt(24 / DRONE.mm))); return; } /* Runde 590: drone gimbal, finer with a long lens */
  if (camMode === 'dio') isoPitch = Math.max(0.3, Math.min(1.45, isoPitch - d * 0.9));
  else look = Math.max(-1, Math.min(1, look + d));
}
const lerpA = (a, b, t) => { const d = ((b - a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI; return a + d * t; };
let camYaw = P.yaw, last = performance.now(), time = 0, frame = 0, score = 0, carry = 0, shown = {}, ftAcc = 0, ftN = 0, ftBad = 0, ftGood = 0, pxT = 0, pxUpT = -99, pxBan = new Map(), pxTry = null, pxNoGain = -1, streetT = 0, lastStreet = '';

/* Wake and ripples (video "Pixel Art Water Trails", Godot): a ribbon along the last positions of the swimming / wading figure,
   wider and fainter towards the tail, a V of ripples running along it (sine over the distance from the middle and along the trail,
   quantised to 3 steps, dithered); its tail collapses when the trail is short. Plus two rings spreading from the figure.
   The low-res render pixelates it for free (the video needed an extra low-res texture for that). ~50 triangles. */
const WAKE_N = 13, wakePts = [];
const wakeGeo = new THREE.BufferGeometry();
wakeGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(WAKE_N * 2 * 3), 3));
wakeGeo.setAttribute('aUV', new THREE.BufferAttribute(new Float32Array(WAKE_N * 2 * 2), 2));
{ const I = []; for (let i = 0; i < WAKE_N - 1; i++) { const a = i * 2; I.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); } wakeGeo.setIndex(I); }
const WAKE_GLSL_DITHER = 'float hxB2(vec2 a){a=floor(a);return fract(a.x*0.5+a.y*a.y*0.75);} float hxBayer(vec2 a){return hxB2(0.5*a)*0.25+hxB2(a);}';
const wakeMat = new THREE.ShaderMaterial({ uniforms: { uTime: waterTime, uLight: spriteUniforms.uLight, uStr: { value: 1 } }, side: THREE.DoubleSide, depthWrite: false,
  vertexShader: 'attribute vec2 aUV; varying vec2 vUV; void main(){ vUV = aUV; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }',
  fragmentShader: 'uniform float uTime, uStr; uniform vec3 uLight; varying vec2 vUV; ' + WAKE_GLSL_DITHER + ` void main(){
    float v = abs(vUV.y), u = vUV.x;                                     // u: 0 at the figure, 1 at the tail; v: 0 middle, 1 edge
    float r = 0.5 + 0.5 * sin((v * 2.2 + u * 5.0) * 6.2832 - uTime * 7.0); // ripples travel outwards along the V
    float k = r * (1.0 - u) * (1.0 - v * v);                             // fade towards tail and edges
    k = min(1.0, k * uStr); k = floor(k * 3.0 + 0.2) / 3.0; if (k < 0.3) discard;               // quantised: pixel-art steps
    if (hxBayer(gl_FragCoord.xy) > k * 0.75) discard;
    gl_FragColor = vec4(mix(vec3(0.62, 0.80, 0.84), vec3(0.93, 0.98, 1.0), k) * uLight, 1.0); }` });
wakeMat.transparent = true; /* Runde 268: drawn after the see-through water (Runde 264), not under it */
const wakeMesh = new THREE.Mesh(wakeGeo, wakeMat); wakeMesh.frustumCulled = false; wakeMesh.renderOrder = 2; wakeMesh.visible = false; scene.add(wakeMesh);
const ringGeo = new THREE.RingGeometry(.86, 1, 28, 1); ringGeo.rotateX(-Math.PI / 2);
const rings = [0, .5].map(ph => { const m = new THREE.Mesh(ringGeo, new THREE.ShaderMaterial({ uniforms: { uA: { value: 1 }, uLight: spriteUniforms.uLight }, depthWrite: false, transparent: true,
    vertexShader: 'void main(){ gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform float uA; uniform vec3 uLight; ' + WAKE_GLSL_DITHER + ' void main(){ if (hxBayer(gl_FragCoord.xy) > uA) discard; gl_FragColor = vec4(vec3(0.85, 0.95, 0.98) * uLight, 1.0); }' }));
  m.userData.ph = ph; m.renderOrder = 2; m.visible = false; scene.add(m); return m; });
let wakeAcc = 0;
function updateWake(dt) {
  const wf = !DRV.on && waterFloor(P.x, P.z), inW = !!wf && !wf.ice;
  // trail points: the figure's path on the water surface, a new point every 0.35 m; leaving the water lets the trail run out
  wakeAcc += dt;
  const last = wakePts[0];
  while (wakePts.length && (time - wakePts[wakePts.length - 1][3] > .9 || wakePts.length > 12)) wakePts.pop(); // short trail: every point fades after 0.9 s, at most ~7 m
  if (inW && (!last || Math.hypot(P.x - last[0], P.z - last[1]) > .6)) { wakePts.unshift([P.x, P.z, waterSurf(P.x, P.z) + .06, time]); if (wakePts.length > WAKE_N) wakePts.pop(); wakeAcc = 0; }
  else if ((Math.abs(P.speed) < .4 || !inW) && wakeAcc > .12 && wakePts.length) { wakePts.pop(); wakeAcc = 0; } // only standing still (or out of the water): slow swimming adds a point only every ~0.25 s          // standing still: the trail shrinks away
  const n = wakePts.length; wakeMesh.visible = n >= 3; wakeMat.uniforms.uStr.value = P.swim ? 1.9 : .9; // swimming: clear lines behind, wading: faint
  if (n >= 3) {
    const pos = wakeGeo.attributes.position.array, uv = wakeGeo.attributes.aUV.array, len = Math.min(1, n / 10); // short trail: the tail collapses
    for (let i = 0; i < WAKE_N; i++) { const j = Math.min(i, n - 1), p = wakePts[j], q = wakePts[Math.min(j + 1, n - 1)], o = wakePts[Math.max(j - 1, 0)];
      let dx = q[0] - o[0], dz = q[1] - o[1]; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
      const u = j / (WAKE_N - 1), w = (0.3 + 1.3 * u) * len * (waterInfo(p[0], p[1]) === null ? 0 : 1);
      for (const [k, sd] of [[0, -1], [1, 1]]) { const b = (i * 2 + k) * 3; pos[b] = p[0] - dz * w * sd; pos[b + 1] = p[2]; pos[b + 2] = p[1] + dx * w * sd; uv[(i * 2 + k) * 2] = u; uv[(i * 2 + k) * 2 + 1] = sd; } }
    wakeGeo.attributes.position.needsUpdate = true; wakeGeo.attributes.aUV.needsUpdate = true; }
  // rings spreading from the figure while it is in the water (larger and calmer when it stands still)
  for (const m of rings) { m.visible = inW; if (!inW) continue; const t = (time * (P.swim ? .55 : .7) + m.userData.ph) % 1, s = .5 + t * (Math.abs(P.speed) < .5 ? 2.6 : 1.6);
    m.position.set(P.x, waterSurf(P.x, P.z) + .07, P.z); m.scale.set(s, 1, s); m.material.uniforms.uA.value = (1 - t) * .7; }
}
/* Runde 132: option "Bildrate auf 30 begrenzen" (hx.cap30) - like consoles: 30 even frames instead of jumping between 60 and 35; the
   phone stays cooler (no thermal throttling) and the battery lasts longer. Frames in between are skipped (60, 90, 120 Hz screens) */
let CAP30 = !!store.get('hx.cap30');
{ const t = $('tCap'); t.checked = CAP30; t.addEventListener('change', e => { CAP30 = e.target.checked; store.set('hx.cap30', CAP30); ftAcc = 0; ftN = 0; ftBad = 0; ftGood = 0; }); }
/* Runde 465: the zone still being built shows the Matrix code (same glyphs and colours as the loading veil) */
farMat.uniforms.tGlyph.value = mxTex; farMat.uniforms.uMxA = post.uniforms.uMxA; farMat.uniforms.uMxB = post.uniforms.uMxB;
function step(now) {
  requestAnimationFrame(step);
  if (CAP30 && now - last < 1000 / 30 - 4) return;
  let dt = Math.min(.05, (now - last) / 1000); last = now; time += dt; frame++; waterTime.value = time; if (window.HXLEBEN) try { HXLEBEN.tick(dt); } catch (e) { if (!window.LBERR) { window.LBERR = 1; console.error('Leben', e); } } if (window.HXLICHT) HXLICHT.takt(renderer.getPixelRatio()); if (window.HXFERNW) HXFERNW.tick(scene, farH, farMat, started && worldReady, camMode !== 'dio', HXDUNST.klar(scene.fog.density)); if (window.HXFERNLI) HXFERNLI.tick(scene, worker, workerOrigin, P.x, P.z, started && worldReady, camMode !== 'dio', HXDUNST.klar(scene.fog.density), rotT, renderer.domElement); /* Runde 684 */ if (ROTS.size) rotTick(dt); if (window.HXBUE) HXBUE.tick(dt, window.OEPNV && OEPNV.items); farMat.uniforms.uT.value = time; waterRain.value = window.WX && WX.state ? WX.state.rain || 0 : 0;
  updateWrecks(dt);
  if (!rt) makeRT();
  if (started && P.placed && $('profile').hidden) {
    let ix = jx, iy = jy;
    if (sid === null) { ix = (keys.d || keys.arrowright ? 1 : 0) - (keys.a || keys.arrowleft ? 1 : 0); iy = (keys.s || keys.arrowdown ? 1 : 0) - (keys.w || keys.arrowup ? 1 : 0); }
    if (DRV.on) driveStep(dt, ix, iy); else if (RIDE.on) rideStep(dt); else if (window.HXNH && HXNH.fahrt(dt)) { /* Runde 701: in a lift */ } else if (DRONE.on) droneStep(dt, ix, iy); else {
    let tgt;
    const wf0 = waterFloor(P.x, P.z); P.swim = !!(wf0 && wf0.swim); P.wade = !!(wf0 && !wf0.swim && !wf0.ice); P.ice = !!(wf0 && wf0.ice);
    const BW = P.swim ? HXBODEN.schwimmen : P.wade ? HXBODEN.waten : null; /* Runde 276/277: speeds in the water from the ground table (boden.js) */
    const vmax = (BW ? (running || keys.shift ? BW.sprint : BW.lauf) : running || keys.shift ? 16 : 5.5) * (window.WX ? WX.walkV : 1); // walk / run (toggle button or Shift); slow in the water; Runde 141: deep snow slows down
    const gh = goCarStep(dt, ix, iy);
    if (gh !== null) { P.yaw = lerpA(P.yaw, gh, Math.min(1, dt * 8)); tgt = vmax; }
    else if (camMode === 'chase') { P.yaw -= ix * 2.3 * dt; tgt = -iy * (iy < 0 ? vmax : 4); }
    else { const fx = Math.sin(dioYaw), fz = Math.cos(dioYaw), rx = -Math.cos(dioYaw), rz = Math.sin(dioYaw);
      const vx = rx * ix + fx * (-iy), vz = rz * ix + fz * (-iy), l = Math.hypot(vx, vz); tgt = Math.min(1, l) * vmax;
      P.want = l > .08 ? Math.atan2(vx, vz) : null; if (l > .08) P.yaw = lerpA(P.yaw, Math.atan2(vx, vz), Math.min(1, dt * 10)); }
    if (P.hold) tgt = 0;
    P.speed += (tgt - P.speed) * Math.min(1, dt * 6 * (window.WX ? WX.walkA : 1) * (P.ice ? HXBODEN.eis.rutsch : 1)); // Runde 141: on ice the figure slides on
    if (P.hop && (P.ground && P.hop.t > .05 || (P.hop.t += dt) > 3)) P.hop = null; // aimed jump: fixed flight until it lands
    let mx = P.hop ? P.hop.vx * dt : Math.sin(P.yaw) * P.speed * dt, mz = P.hop ? P.hop.vz * dt : Math.cos(P.yaw) * P.speed * dt;
    /* Runde 573 (Nutzer: "Wallrunning: in einem bestimmten Winkel an eine Wand springen und weiterlaufen, ohne Doppelsprung, dann an der Wand
       entlanglaufen und von der Wand wegspringen"). Research (Titanfall wiki: about double the sprint speed, a natural end, regrab only lower
       than the last grab; Roblox/Unity/Wayline tutorials: ray probes to the side, wall = normal with y ~ 0, reduced gravity while running,
       wall jump along the normal): in the air, before a double jump, still pushing forward at >= 3 m/s, a house wall at least 1.8 m above the
       feet within 0.75 m whose direction is 0-55 deg off the motion (head-on stays the wall dodge) -> run along it at >= 7.5 m/s, a little
       lift, gravity 20 % for 0.6 s then 55 %, at most 1.6 s; ends at the wall's end, on letting go or steering away, on landing. Jump while on
       the wall: off it (away and onwards) with the double jump available again. The same wall again only lower than the last grab. */
    if (!P.wr && !P.ground && !P.swim && !P.wade && !P.dj && !P.hop && !P.kick && MEL.s < 0 && P.speed > 3 && tgt > 2 && P.vy > -6 && time > (P.wrCd || 0) && worldReady) {
      const WN = wallN(P.x, P.z, P.y + 1.8, .75); if (WN) { const nx = WN.nx, nz = WN.nz, hx = Math.sin(P.yaw), hz = Math.cos(P.yaw), dn = hx * nx + hz * nz, L = P.wrLast;
        if (dn > -.82 && dn < .05 && !(L && L.nx * nx + L.nz * nz > .9 && P.y > L.y - .3)) { let tx = hx - dn * nx, tz = hz - dn * nz; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
          P.wr = { nx, nz, tx, tz, t: 0, y: P.y, sp: Math.max(P.speed, 7.5), off: 0 }; P.vy = Math.max(P.vy, 2.6); P.wall = null; } } }
    if (P.wr) { const R = P.wr; R.t += dt; const steerOff = P.want != null && Math.sin(P.want) * R.nx + Math.cos(P.want) * R.nz > .55;
      R.off = tgt < 1 ? R.off + dt : 0; const WN = wallN(P.x, P.z, P.y + 1.2, 1.05), wallOn = !!WN && WN.nx * R.nx + WN.nz * R.nz > .5;
      if (wallOn) { R.nx = WN.nx; R.nz = WN.nz; const d = R.tx * R.nx + R.tz * R.nz; let tx = R.tx - d * R.nx, tz = R.tz - d * R.nz; const tl = Math.hypot(tx, tz) || 1; R.tx = tx / tl; R.tz = tz / tl; } /* follows a bending wall */
      if (P.ground || R.t > 1.6 || R.off > .15 || steerOff || !wallOn) wallRunEnd(.2);
      else { P.yaw = Math.atan2(R.tx, R.tz); P.speed = R.sp; mx = (R.tx * R.sp - R.nx * .6) * dt; mz = (R.tz * R.sp - R.nz * .6) * dt; P.vy += 22 * dt * (R.t < .6 ? .8 : .45); if (R.t < 1) P.vy = Math.max(P.vy, -2.5); } }
    if (MEL.s >= 0) { mx = mz = 0; P.speed = 0; if (MEL.dash && time >= MEL.freeze) [mx, mz] = meleeMove(dt); } /* Runde 573: the lunge; standing while striking */
    if (P.kick) { const k = Math.max(0, 1 - P.kick.t / .9); mx += P.kick.vx * k * dt; mz += P.kick.vz * k * dt; if ((P.kick.t += dt) > .9) P.kick = null; } // wall dodge push, fading out
    const gAt = (x, z) => { const w = waterFloor(x, z); if (w) return w.y; const th = terrainH(x, z, P.y); return Math.max(bankGround(x, z, th), th + platTop(x, z, P.y)); }; /* Runde 599: platforms */ /* Runde 471: the same ground as under the feet */
    const solid = (x, z) => { if (TUN.segs.length && underground(x, z, P.y)) return false; for (const [a, b] of [[0, 0], [.35, 0], [-.35, 0], [0, .35], [0, -.35]]) if (objTop(x + a, z + b) > P.y + .45) return true; return false; }; // house walls, car sides: blocked unless one is above the top
    const wallAt = (x, z) => gAt(x, z) > P.y + (P.swim || P.wade || P.ice ? 2.6 : P.ground ? 1.2 : .7) || railAt(x, z, P.y) || solid(x, z) || !!window.HXNH && HXNH.rand(x, z, objTop(x, z)); // a jump (~1.3 m) carries over railings and onto steps; out of the water one climbs the bank
    if (P.hop) { P.x += mx; P.z += mz; } else { const bx = Math.abs(mx) > 1e-5 && wallAt(P.x + mx, P.z), bz = Math.abs(mz) > 1e-5 && wallAt(P.x, P.z + mz); if (!bx) P.x += mx; if (!bz) P.z += mz;
      if ((bx || bz) && !P.ground) P.wall = { nx: bx ? -Math.sign(mx) : 0, nz: bz ? -Math.sign(mz) : 0, t: time }; } // in the air against a wall: remembered for the wall dodge
    const wf = waterFloor(P.x, P.z); let gy = wf ? wf.y + (wf.swim ? Math.sin(time * 2.6) * .06 : 0) : terrainH(P.x, P.z, P.y);
    if (!wf) { const g0 = gy; gy = bankGround(P.x, P.z, gy); const ph = platTop(P.x, P.z, P.y); if (ph && g0 + ph > gy) gy = g0 + ph; } /* Runde 469: on a bank the figure stands on the drawn ground; Runde 599: on a platform on its top */
    { const ot = objTop(P.x, P.z); if (ot > gy && ot <= P.y + .45) gy = ot; } // standing on a roof or a car roof
    if (!worldReady && P.ground) { P.y = gy; P.vy = 0; } // while loading: stand on the ground (no drop from above when the terrain arrives)
    /* Runde 277 (Dauertest: climbing out at a pool edge lifted the figure 1.8 m in one frame): a step up of more than 0.6 m while standing
       is climbed at 7 m/s instead of a jump in one frame */
    if (P.ground && gy - P.y > .6) { P.y = Math.min(gy, P.y + 7 * dt); P.vy = 0; }
    else { const yPrev = P.y, vyPrev = P.vy; P.vy -= 22 * dt; P.y += P.vy * dt;
      /* Runde 285 (Nutzer: like the koi pond): falling or jumping into the water makes a splash - drops, rings and a plunge, stronger from higher up */
      if (wf && !wf.ice && vyPrev < -3 && window.WX && WX.platsch) { const ws = waterSurf(P.x, P.z); if (ws !== null && yPrev > ws && P.y <= ws) WX.platsch(P.x, P.z, Math.min(1, (-vyPrev - 3) / 10)); }
      if (P.y <= gy) { P.y = gy; P.vy = 0; P.ground = true; P.dj = false; P.flip = undefined; P.wd = 0; P.kick = null; P.wall = null; P.wr = null; P.wrLast = null; }
      else if (P.ground && P.y > gy + 1) P.ground = false; } /* Runde 277 (Dauertest: walked off a roof, the figure fell 'standing'): more than 1 m of air below = falling (fall pose, landing) */
    }
  }
  player.position.set(P.x, P.y, P.z); player.rotation.y = P.yaw;
  updateWake(dt); updateLoot(dt);
  const amt = Math.min(1, Math.abs(P.speed) / 5), run = Math.max(0, Math.min(1, (Math.abs(P.speed) - 6) / 4)); // 0 walking … 1 running
  P.phase += Math.min(Math.abs(P.speed), 7.5) * dt * (1.5 + run * .3); // stride rate capped: faster running means longer strides, not frantic legs
  { const inAir = !P.ground && !P.swim && !DRV.on && !P.wr ? 1 : 0; FIGS.air += (inAir - FIGS.air) * Math.min(1, dt * 10); if (FIGS.wasAir && P.ground) FIGS.land = .22; FIGS.wasAir = !P.ground; FIGS.land = Math.max(0, FIGS.land - dt);
    FIGS.swim = (FIGS.swim || 0) + ((P.swim && !DRV.on ? 1 : 0) - (FIGS.swim || 0)) * Math.min(1, dt * 4); /* Runde 267: swimming pose */
    HXFIG.pose(player.userData, { swim: FIGS.swim, hold: HAND.id !== 'nichts', t: time, walk: amt * (1 - FIGS.air), run, phase: P.phase, air: FIGS.air, tuck: P.flip !== undefined ? 1 : FIGS.air * Math.max(0, Math.min(1, 1 - Math.abs(P.vy || 0) / 7)), crouch: FIGS.land / .22 * .8 }); HXFIG.glatt(player.userData, dt); /* Runde 277: soft joints */ }
  player.rotation.x = 0;
  if (P.flip !== undefined) { // Runde 130: front flip of the double jump, turning about the body's middle (0.9 m), not the feet
    P.flip = Math.min(1, P.flip + dt / .5); const th = (1 - (1 - P.flip) ** 2) * Math.PI * 2, hc = .9;
    player.rotation.x = th; player.position.y += hc - hc * Math.cos(th); player.position.x -= Math.sin(P.yaw) * hc * Math.sin(th); player.position.z -= Math.cos(P.yaw) * hc * Math.sin(th);
    if (P.flip >= 1) P.flip = undefined; }
  idleLife(dt, amt); meleeUpdate(dt); if (window.HXZAUBER) { const w = HXZAUBER.pose(player.userData); if (w) HAND.swing = w; }
  if (P.wr) { const R = P.wr, side = R.tx * R.nz - R.tz * R.nx, k = Math.min(1, R.t / .12); player.rotation.z = side * .42 * k; } /* Runde 573: wall run - the body tilts away from the wall, the feet towards it */

  // houses can appear after the start (more tiles loaded): never leave the player stuck inside one
  if (frame % 20 === 0 && !DRV.on && !RIDE.on && P.placed && !P.hop && !(window.HXNH && HXNH.an) && PRUEF === null && ISO === null && walkBlocked(P.x, P.z) && objTop(P.x, P.z) > P.y + .45 && !(TUN.segs.length && underground(P.x, P.z, P.y))) { const f = nearSpot(P.x, P.z, 300) || freeSpot(P.x, P.z); if (f) { P.x = f[0]; P.z = f[1]; P.speed = 0; } }
  for (let k = orbs.length - 1; k >= 0; k--) {
    const o = orbs[k]; if (frame % 60 === 0) o.y0 = terrainH(o.x, o.z); o.m.position.y = o.y0 + 1.3 + Math.sin(time * 2.2 + o.i) * .25; o.m.rotation.y += dt * 1.5; o.m.rotation.x += dt * .7;
    const d2 = (o.x - P.x) ** 2 + (o.z - P.z) ** 2;
    if (d2 < 5.5 && P.y < 3) { scene.remove(o.m); orbs.splice(k, 1); carry++; toast(carry === 1 ? 'Ein Licht! Bring es zum Ziel.' : carry + ' Lichter dabei', 1500); }
    else if (d2 > 450 * 450) { scene.remove(o.m); orbs.splice(k, 1); }
  }

  if (FIRE.on) { if (window.HXWAFFEN && HXWAFFEN.ist(HAND.id) && HXWAFFEN.WAFFEN[HAND.id].auto && !DRV.on) shoot(); else FIRE.on = false; } FIRE.bloom = Math.max(0, (FIRE.bloom || 0) - dt * .35); /* Runde 367: continuous fire while the button is held */
  // camera
  let vyaw;
  if (egoAn() && !(window.HXZ && HXZ.inside)) { COVER = null; COVERG = 0; if (keys.r || keys.pageup) tilt(dt * 1.2); if (keys.f || keys.pagedown) tilt(-dt * 1.2); if (isoSh) { isoSh = ''; view.style.transform = ''; }
    if (DRV.on) { const V = DRV.car.fz !== undefined ? HXFZ.build()[DRV.car.fz] : null, a = DRV.mesh.geometry.attributes.iCol; vyaw = HXEGO.auto(camera, DV, DRV.car, V, DRV.mesh.geometry, _dg, a.getX(0) < 0 ? [.66, .66, .66] : [a.getX(0), a.getY(0), a.getZ(0)], look, dt); DRV.mesh.setMatrixAt(0, HXEGO.M); DV.camYaw = vyaw; DRV.mesh.visible = !(V && (V.moto || HXEGO.S.r === 'sport')); }
    else if (RIDE.on && RIDE.pose) { if (RIDE.lk !== RIDE.key) { RIDE.lk = RIDE.key; const c = window.OEPNV && OEPNV.cars && OEPNV.cars(RIDE.key); RIDE.ll = c && c[0] && c[0].len || 11; } const it = window.OEPNV && OEPNV.items.find(o => o.key === RIDE.key && !o.k); vyaw = HXEGO.mit(camera, RIDE.pose, it && it.y !== undefined ? it.y : P.y, RIDE.ll, look, dt); }
    else { player.visible = false; let auge = P.y + 1.62; if (P.swim) { const ws = waterSurf(P.x, P.z); auge = Math.max(P.y + .5, (ws === null ? P.y : ws) + .3); } HXEGO.augeY = HXEGO.augeY === undefined || Math.abs(HXEGO.augeY - auge) > 1.2 ? auge : HXEGO.augeY + (auge - HXEGO.augeY) * Math.min(1, dt * 14); vyaw = HXEGO.fuss(camera, P, look, dt, HXEGO.augeY); }
    camYaw = vyaw; if (post.uniforms.uNear.value !== camera.near) post.uniforms.uNear.value = camera.near; }
  else if (camMode === 'chase' && DRV.on) { vyaw = driveCam(dt); camYaw = DV.camYaw; }
  else if (camMode === 'chase') {
    camYaw = lerpA(camYaw, P.yaw, Math.min(1, dt * 3.5)); vyaw = camYaw;
    const fx = Math.sin(camYaw), fz = Math.cos(camYaw), want = 16; coverUpdate();
    const py = P.y + 1.6;
    // try normal angle, then a steeper one if a building is in the way
    const tryArm = pitch => { const ch = Math.cos(pitch), dx = -fx * ch, dy = Math.sin(pitch), dz = -fz * ch; return freeDistance(P.x, py, P.z, dx, dy, dz, want); };
    if (keys.r || keys.pageup) tilt(dt * 1.2); if (keys.f || keys.pagedown) tilt(-dt * 1.2);
    // tilted by the player: looking up lowers the camera behind the figure, looking down lifts it over the figure
    const base = look > 0 ? .42 - look * .36 : .42 - look * .85;
    /* Runde 366 (phone, narrow lanes: "the camera flips back and forth, the figure is not visible"): before, every frame picked one of three
       angles (normal / 1.05 / 1.35) by which had more room - in a lane every small turn changed the winner, and the arm also shrank to 1.5 m
       against the wall. Now: the lowest angle (steps of 0.1 from the normal one up to straight over the figure) whose arm is free; going up
       happens at once, coming down only after the lower angle has stayed free for 1.2 s - in a lane the camera stays calmly above the figure */
    let need = 1.45; for (let p = base; p < 1.45; p += .1) if (tryArm(p) >= (window.HXNH ? 9 : want * .9)) { need = p; break; } /* Runde 701: in the alleys of the cyber city the camera comes closer instead of flipping over the figure */
    if (need >= armHold - .02) { armHold = Math.max(armHold, need); armLowT = 0; }
    else if ((armLowT += dt) > 1.2) armHold = Math.max(need, armHold - dt * .5);
    armHold = Math.max(armHold, base);
    armPitch += (armHold - armPitch) * Math.min(1, dt * 3);
    const freeNow = tryArm(armPitch);
    armD = freeNow < armD ? freeNow : armD + (Math.min(want, freeNow) - armD) * Math.min(1, dt * 2);
    const ch = Math.cos(armPitch);
    camera.position.set(P.x - fx * ch * armD, py + Math.sin(armPitch) * armD, P.z - fz * ch * armD);
    /* Runde 621: on foot in a tunnel the camera stays under its ceiling and between its walls (it hovered over the ground above) */
    if (TUN.segs.length && underground(P.x, P.z, P.y)) { const top = (tunnelFloor(P.x, P.z) || P.y) + TUN_H - .7; let a = 9, cx = P.x, cz = P.z;
      for (; a > 1.5; a -= .75) { cx = P.x - fx * a; cz = P.z - fz * a; if (tunnelFloor(cx - fz * .5, cz + fx * .5) !== null && tunnelFloor(cx + fz * .5, cz - fx * .5) !== null || terrainH(cx, cz) < top - 1) break; } camera.position.set(cx, Math.min(top, P.y + 3.4), cz); }
    else { const gh = terrainH(camera.position.x, camera.position.z) + .6; if (camera.position.y < gh) camera.position.y = gh; } // never below the slope
    { const hi = Math.max(0, Math.min(1, (armPitch - .6) / .7)), ahead = 8 * (1 - Math.max(0, -look) * 0.85) * (1 - .85 * hi); const nah = Math.max(0, Math.min(1, (6 - armD) / 4)); /* Runde 720 (Neuss: standing with the back to a wall the camera hangs right over the head and looked out over the figure): the shorter the arm, the more it looks down at the figure */
      camera.lookAt(P.x + fx * ahead * (1 - .9 * nah), P.y + 2.2 - 1.4 * nah + Math.max(0, look) * 9, P.z + fz * ahead * (1 - .9 * nah)); } // looking down: aim at the figure
    /* Runde 164 (phone test: inside a telephone booth only its roof showed above the menu): snap in front of the door, 14 m out,
       aimed a little below the booth - the whole booth stands in the upper half, clear of the booth menu */
    if (window.HXZ && HXZ.inside) { const bz = HXZ.inside, dx = Math.sin(bz.yaw), dz = Math.cos(bz.yaw);
      camera.position.set(bz.x + dx * 14, bz.y + 2.5, bz.z + dz * 14); camera.lookAt(bz.x, bz.y + .2, bz.z); camYaw = bz.yaw + Math.PI; armD = 14; } // 46° view: the booth fills ~24-52 % of the height
    if (isoSh) { isoSh = ''; view.style.transform = ''; } /* Runde 286: the picture shift belongs to the isometric camera only */
  } else if (camMode === 'drohne') { vyaw = DRONE.yaw; camYaw = DRONE.yaw; droneCam(); /* Runde 590 */
  } else {
    dioYaw = lerpA(dioYaw, dioTarget, Math.min(1, dt * 8));
    if (keys.r || keys.pageup) tilt(dt * 1.2); if (keys.f || keys.pagedown) tilt(-dt * 1.2);
    vyaw = dioYaw; camYaw = P.yaw; const fx = Math.sin(dioYaw), fz = Math.cos(dioYaw), D = 1200, p = isoPitch; // ~35° like classic isometric games
    iso.position.set(P.x - fx * D * Math.cos(p), P.y + D * Math.sin(p), P.z - fz * D * Math.cos(p));
    iso.lookAt(P.x, P.y + 1, P.z);
    // pixel snapping: move the camera only in whole render pixels, so pixel art does not shimmer while walking
    if (rt) { iso.updateMatrixWorld(); const e = iso.matrixWorld.elements, px = (iso.top - iso.bottom) / rt.height;
      const r = new THREE.Vector3(e[0], e[1], e[2]), u = new THREE.Vector3(e[4], e[5], e[6]), cr = iso.position.dot(r), cu = iso.position.dot(u);
      const dr = Math.round(cr / px) * px - cr, du = Math.round(cu / px) * px - cu;
      iso.position.addScaledVector(r, dr).addScaledVector(u, du);
      /* Runde 286: the rest of the move as a shift of the finished picture in device pixels (camera too far right -> picture right) */
      const sx = Math.round(dr / px * blkDev), sy = Math.round(-du / px * blkDev), s = sx || sy ? 'translate(' + sx / (devicePixelRatio || 1) + 'px,' + sy / (devicePixelRatio || 1) + 'px)' : '';
      if (s !== isoSh) { isoSh = s; view.style.transform = s; } }
  }
  // buildings in front of the player dissolve (radius in metres; larger in the isometric view)
  bldUniforms.uPlayer.value.set(P.x, P.y, P.z); hxCovD.value.copy(cam.isOrthographicCamera ? _covV.setFromMatrixColumn(cam.matrixWorld, 2) : _covV.set(cam.position.x - P.x, cam.position.y - P.y - 1, cam.position.z - P.z)).normalize(); hxCov.value.set(P.x, P.y, P.z, PRUEF === null && ISO === null && !window.HXNOCUT ? (DRV.on ? 6.5 : 4.5) : 0); /* Runde 527 */
  passFrame();
  { const tc = bldUniforms.uToCam.value.set(cam.position.x - P.x, cam.position.y - P.y - 1, cam.position.z - P.z); bldUniforms.uCamDist.value = tc.length(); tc.normalize(); }
  bldUniforms.uSeeR.value = 0; /* Runde 68: no hole any more ("no hole, whole buildings away") - LoD2 buildings go by their number, OSM ones by their footprint */ // a car needs a bigger hole than the figure (Runde 67) // isometric view too (phone test Koblenz: figure hidden behind LoD2 roofs, which have no footprint occluder)
  if ((camMode !== 'chase' || DRV.on) && !egoAn()) coverUpdate(); roofUpdate(); updateOccluders(dt); /* Runde 527: the roof over the figure in every view */
  bldUniforms.uOccFull.value = post.uniforms.uMx.value > .5 ? 1 : 0;
  bldUniforms.uIsoDots.value = camMode === 'dio' ? 1 : 0;
  /* Runde 501 (Nutzer: beim Laufen bleiben die Fenster scharf, beim Drehen flimmern sie - walking moves in whole pixels, a turn cannot): while the view
     turns, the windows go to the wall's mean (rotation flicker 6.2 % -> 3.3 % of the pixels, phone format) and come back within a quarter second */
  { const turning = camMode === 'dio' && Math.abs(Math.atan2(Math.sin(dioTarget - dioYaw), Math.cos(dioTarget - dioYaw))) > .002; TURNF = turning ? Math.min(1, TURNF + dt * 12) : Math.max(0, TURNF - dt * 4); }
  bldUniforms.uSimple.value = 0; /* Runde 570: no longer switched while turning or zoomed out - the atlas filters itself (hxAtl) */ /* Runde 501 (Nutzer: beim Drehen flimmern die Fenster, beim Laufen nicht - walking moves in whole pixels, turning cannot): while the view turns, the filtered plain window kit */ /* Runde 62: windows read from 1 render pixel per metre (phones with the automatic pixel size 4-6 stayed plain at 2) */ // simplified facade only when a metre is under 2 render pixels (phone test: the auto pixel size made every phone view simplified)
  bldUniforms.uFocus.value.copy(camMode === 'dio' ? player.position : camera.position);
  /* Runde 63 (phone, chase view: facades without windows, only stripes): the facade maths ran on world coordinates (kilometres from the start);
     with the reduced precision of phone GPUs the window raster fell apart. Now everything is relative to the player / a nearby origin */
  bldUniforms.uFocusRel.value.copy(bldUniforms.uFocus.value).sub(bldUniforms.uPlayer.value); bldUniforms.uCamRel.value.copy(cam.position).sub(bldUniforms.uPlayer.value);
  { const o = bldUniforms.uOrg.value, q = 1856; if (Math.abs(P.x - o.x) > q || Math.abs(P.z - o.z) > q) { o.set(Math.round(P.x / q) * q, 0, Math.round(P.z / q) * q); bldUniforms.uOrgCell.value.set(o.x / 29, o.z / 29); } } // 1856 = 64 x 29 = 1160 x 1.6: window colours and roof tiles do not jump when the origin moves
  if (PRUEF !== null) {
    const h = PRUEF * Math.PI / 180, pt = (qs.has('neigung') ? +qs.get('neigung') : 10) * Math.PI / 180;
    if (camera.fov !== 75) { camera.fov = 75; camera.updateProjectionMatrix(); }
    camera.position.set(0, 2, 0); camera.lookAt(Math.sin(h) * 10, 2 + Math.tan(pt) * 10, -Math.cos(h) * 10);
    player.visible = false; P.x = 0; P.z = 0;
  }
  ground.position.x = P.x; ground.position.z = P.z;
  const d = cur.dir; sun.position.set(P.x + d[0] * 80, d[1] * 80, P.z + d[2] * 80); sun.target.position.set(P.x, 0, P.z);
  pLight.position.set(P.x, P.y + 4, P.z); HXL.uHxLP.value[0].copy(pLight.position); HXL.uHxLC.value[0].copy(pLight.color).multiplyScalar(pLight.intensity * .5);
  disc.position.set(cam.position.x + d[0] * 500, cam.position.y + Math.max(.12, d[1]) * 500, cam.position.z + d[2] * 500); disc.lookAt(cam.position);
  disc.visible = cam === camera; stars.position.copy(cam.position);

  if (worldReady && mxIntro > 0) mxIntro = Math.max(0, mxIntro - dt / 2.5);
  const zeich = cur.sketch > .001; // Runde 519: pencil sketch (edge pass below)
  { const mxv = mxIntro > 0.001 || veil > 0.001; fineSet((mxv || zeich) && PRUEF === null && ISO === null, mxv ? 0 : 2); } // Runde 523: the pencil's thin strokes on a grid twice as fine
  { const U = farMat.uniforms; U.uPendN.value = worldReady ? 0 : PENDN; } /* Runde 466: Matrix over tiles in the making only while loading (start, teleport) */
  veil = Math.max(0, veil - dt / (worldReady ? 1.5 : 9)); post.uniforms.uVeil.value = (PRUEF === null && ISO === null) ? veil * veil * (3 - 2 * veil) : 0; // loading veil: full at the start, thins as the world fills, gone soon after it is ready
  { const iv = mxIntro * mxIntro * (3 - 2 * mxIntro); post.uniforms.uMx.value = Math.max(cur.mx || 0, (PRUEF === null && ISO === null) ? iv : 0); }
  neoLicht(performance.now()); if (tMix < 1) { tMix = Math.min(1, tMix + dt / tDau); const e = tMix * tMix * (3 - 2 * tMix);
    for (const k in to) { const a = from[k], b = to[k]; if (Array.isArray(b)) { for (let i = 0; i < b.length; i++) cur[k][i] = a[i] + (b[i] - a[i]) * e; } else cur[k] = a + (b - a) * e; }
    applyMood(cur); }

  aimHand(cam); /* Runde 195 */
  window.HX_RTH = rt ? rt.height : innerHeight;
  updateSprites(cam, time, cam === iso, player.position, PRUEF === null && ISO === null); updateCarInstances(P.x, P.z); if (window.updateTiere) try { window.updateTiere(dt, time); } catch (e) { if (!window.TIERERR) { window.TIERERR = 1; console.error('Tiere', e); } } // Runde 82
  if (window.updateTraffic) try { window.updateTraffic(dt); } catch (e) { if (!window.TRERR) { window.TRERR = 1; console.error('Verkehr', e); } } /* a traffic bug never stops the game loop (Runde 81). Runde 464: this was a // comment - the far terrain and the sights card after it never ran */ if (frame % 30 === 0) updateFar(); if (frame % 20 === 0 && P.placed && PRUEF === null && ISO === null) checkSights();
  if (window.WX) try { WX.update(dt, time); } catch (e) { if (!window.WXERR) { window.WXERR = 1; console.error('Wetter', e); } } // Runde 141
  if (!WARM && !worldReady && started && frame > 20) warmLights(); scene.matrixAutoUpdate = false; /* Runde 668: the scene itself never moves - with its own matrix renewed every picture, three.js multiplied those of all 9500 parts again */ runJobs(); chunkCull(cam); updateLighthouses(cam); /* Runde 244 */
  aoUpdate(performance.now()); /* Runde 604 */
  if (post.uniforms.uMx.value > 0.001) { const pu = post.uniforms; cam.updateMatrixWorld(); pu.uInvProj.value.copy(cam.projectionMatrixInverse); pu.uCamWorld.value.copy(cam.matrixWorld); pu.uCamPos.value.setFromMatrixPosition(cam.matrixWorld);
    const fw = new THREE.Vector3(); cam.getWorldDirection(fw); const ax = Math.abs(fw.x) > Math.abs(fw.z); pu.uFlow.value.set(ax ? Math.sign(fw.x) : 0, ax ? 0 : Math.sign(fw.z)); // floor streams: along the main axis nearest to the view (stable while turning)
    if (cam.isPerspectiveCamera) pu.uPxW.value = 2 * Math.tan(cam.fov * Math.PI / 360) / rt.height; else pu.uPxO.value = (cam.top - cam.bottom) / cam.zoom / rt.height; }
  if (PLIVE) (PLIVE.p = P, PLIVE).render(renderer, cam);
  renderer.setRenderTarget(rt); renderer.render(scene, cam);
  if (zeich) { /* Runde 519: pencil sketch - edge image; Runde 520: in the isometric view the fold and step thresholds grow with the size of a pixel */
    const eu = edgeMat.uniforms; eu.uNear.value = cam.near; eu.uFar.value = cam.far; eu.uOrtho.value = cam.isPerspectiveCamera ? 0 : 1;
    eu.uPx.value = cam.isPerspectiveCamera ? 0 : (cam.top - cam.bottom) / cam.zoom / Math.max(1, rt.height);
    renderer.setRenderTarget(rtE); renderer.render(edgeScene, postCam); renderer.setRenderTarget(rtE2); renderer.render(thinScene, postCam); }
  if (egoAn() && !(window.HXZ && HXZ.inside)) { const pu = post.uniforms; HXEGO.nach(cam, hemi, sun, cur.lamp || 0, HAND, P, HXFIG.byId(store.get('hx.figur')), time, [pu.uSat.value, pu.uTint.value.x, pu.uTint.value.y, pu.uTint.value.z]); } else if (window.HXEGO && HXEGO.on) HXEGO.weg();
  renderer.setRenderTarget(null); renderer.render(postScene, postCam); if (DRV.on && egoAn()) { const pu = post.uniforms; HXEGO.spiegel(renderer, scene, [DRV.mesh, CL.g].concat(DRV.mesh.userData.pm || []).filter(Boolean), [pu.uSat.value, pu.uTint.value.x, pu.uTint.value.y, pu.uTint.value.z]); } if (DRONE.snap) droneSnap(); /* Runde 590: right after drawing - the canvas is still filled */

  // HUD
  if (frame % 2 === 0) drawMini(vyaw);
  if (time - streetT > .6 && P.placed) { streetT = time; const s = streetAt(P.x, P.z, 22); if (s && s !== lastStreet) { lastStreet = s; $('streetName').textContent = s; $('street').hidden = false; } }

  // keep it smooth on old phones: coarser pixels if frames get slow
  if (started && !document.hidden) { ftAcc += dt; ftN++;
    if (ftN >= 60) { const avg = ftAcc / ftN; ftAcc = 0; ftN = 0;
      /* Runde 126/127 (phone: the pixels got coarser while driving and did not come back after stopping and walking slowly).
         Coarser: two slow windows in a row (~2.5-4 s under 24 fps), at most every 4 s. Finer: quickly - one window over 40 fps
         (the old 50 fps were often never reached on a phone at a coarse level), every 1.5 s, not while driving fast. If a finer
         level turns slow again within 12 s, it is not tried again for 45 s (no flip-flop) */
      const fast = DRV.on && Math.hypot(DV.vx, DV.vz) > 2;
      ftBad = avg > 1 / 24 ? ftBad + 1 : 0; ftGood = avg < (CAP30 ? 1 / 28 : 1 / 40) ? ftGood + 1 : 0; if (ftGood) pxNoGain = -1; /* smooth again: try coarser again when needed; capped at 30: holding the 30 counts as smooth */ if (avg < 1 / 55 && !CAP30) pxBan.clear(); /* fully smooth (the load is gone): no level is barred any more */
      /* Runde 131 (phone: "Px 3 auto" at 27 fps, it never came back - 27 is neither under 24 nor over 40): a coarser level is kept only
         if it really helps. Two windows after the step the frame rate is compared with the one before; under +20 % the slowness does
         not come from the pixel count (CPU, tile loading) - back to the finer level at once, and no coarser step for 90 s */
      if (pxTry && pxSize === pxTry.lvl && ++pxTry.n >= 2) { const gain = (1 / avg) / pxTry.before; pxTry = null;
        if (gain < 1.2 && pxSize > userPx) { pxSize--; makeRT(); markPx(); pxT = time; pxNoGain = time + 90; ftBad = 0; } }
      if (ftBad >= 2 && pxSize < 6 && time - pxT > 4 && time > pxNoGain) { if (time - pxUpT < 12) pxBan.set(pxSize, time + 45); pxSize++; makeRT(); markPx(); pxT = time; ftBad = 0; pxTry = { lvl: pxSize, before: 1 / avg, n: 0 }; }
      else if (ftGood >= 1 && pxSize > userPx && !fast && time - pxT > 1.5 && !((pxBan.get(pxSize - 1) || 0) > time)) { pxSize--; makeRT(); markPx(); pxT = pxUpT = time; ftGood = 0; } } }
}

window.HX = { meshes, tiles, P, keys,  buildingAt, rawBuildingAt, get ter() { return { near: TER.tiles.size, far: TER.far.size, h0: TER.h0, farMesh: farMesh ? farMesh.geometry.attributes.position.count : 0 }; }, get occ() { return occSlots.map(o => [o.a.toFixed(2), o.b.h, o.b.p.length / 2]); }, get toCam() { return bldUniforms.uToCam.value.toArray(); }, get worker() { return worker; }, get arm() { return [armPitch, armD]; } }; // for debugging in the browser console

/* ================================================================ boot */
setMood(moodId, true); cur = clone(to); tMix = 1; applyMood(cur);
if (store.get('hx.auto')) setAuto(true);
if (ISO !== null) { pxSize = userPx = 2; document.querySelectorAll('.hud > :not(.loader)').forEach(el => { el.style.visibility = 'hidden'; }); if (moodId !== 'original') setMood('original', true);
  const h = ISO * Math.PI / 180; setCam('dio'); dioYaw = dioTarget = Math.atan2(Math.sin(h), -Math.cos(h)); if (qs.has('zoom')) isoZoom = +qs.get('zoom'); fitIso(); player.visible = false; }
if (PRUEF !== null) { pxSize = userPx = 2; document.querySelectorAll('.hud > :not(.loader)').forEach(el => { el.style.visibility = 'hidden'; }); if (moodId !== 'original') setMood('original', true); }
makeRT();
requestAnimationFrame(step);
setInterval(updPassages, 2100); /* Runde 248 */
/* ================================================================ driving
   
   Get into any parked car (button next to the car or key C), drive yourself or pick an address and let the car drive you there.
   Arcade rally handling: quick acceleration, weight transfer you can see (body leans and dips), the rear steps out under the handbrake
   or in fast corners (drift), jumps over crests, bounces off walls. Camera lags behind the drift angle, widens with speed.
   Route: graph from the streets of the loaded map tiles (shared corners merged), A* search, rebuilt every few seconds while new
   tiles arrive – a far address is approached tile by tile. Taking the stick while the autopilot drives hands control back.
   Engine and tyre sounds with WebAudio (no files). */
const DRV = { on: false, car: null, mesh: null, hb: false, auto: null, route: null, near: null, parked: [] };
const DV = { x: 0, z: 0, y: 0, h: 0, vx: 0, vz: 0, vy: 0, air: false, yawRate: 0, lean: 0, dip: 0, camYaw: 0, shake: 0, gPrev: 0, slip: 0, steer: 0 };

/* ------------------------------------------------------------ enter / leave */
function nearestParked(maxD) {
  let best = null, bd = maxD * maxD;
  for (const [key, a] of carTiles) for (let i = 0; i < a.length; i += 6) {
    if (a[i + 3] < 0 || a[i + 3] >= 8) continue; const d = (a[i] - P.x) ** 2 + (a[i + 1] - P.z) ** 2; // boats (types 8-10) are not for driving
    if (d < bd) { bd = d; best = { a, i, key }; }
  }
  return best;
}
/* Runde 65: tap a car - the figure walks there and gets in; while driving, a tap on another car swaps into it */
const GOCAR = { n: null, t: 0, best: 1e9, still: 0, mark: null };
/* Runde 710: on foot to a place of the map: over streets (on the pavement, right-hand side) and paths, in the cyber world also through the alleys;
   the figure follows the points with the steps of goCarStep, any stick input hands control back */
function fussweg(x, z, ort, zu) { const ex = ort && ort.ex !== undefined ? ort.ex : x, ez = ort && ort.ex !== undefined ? ort.ez : z, d = Math.hypot(ex - P.x, ez - P.z);
  const frei = (ax, az, bx, bz) => { const L = Math.hypot(bx - ax, bz - az); for (let s = 1; s < L; s += 1) { const u = ax + (bx - ax) * s / L, v = az + (bz - az) * s / L; if (walkBlocked(u, v) || waterAt(u, v)) return false; } return true; };
  if (d < 30 && frei(P.x, P.z, ex, ez)) return [ex, ez];
  const G9 = []; if (window.HXNH && window.HXW && HXW.TILES) for (const l of HXW.TILES.values()) for (const m of l) if (m.v === 'c_gasse') { const a = m.m[0] / 2 + 18, c = Math.cos(m.ry) * a, s = Math.sin(m.ry) * a; G9.push({ k: 'p', w: 3, o: 0, p: [m.x - c, m.z + s, m.x, m.z, m.x + c, m.z - s] }); }
  const keep = new Set(ONEW), G = buildGraph([(ex + P.x) / 2, (ez + P.z) / 2, d / 2 + 260], G9);
  const weg = (px, pz) => { for (let a = 0; a < G.adj.length; a++) { const l = G.adj[a], o = []; for (let k = 0; k < l.length; k += 3) { const b = l[k], ux = G.xs[b] - G.xs[a], uz = G.zs[b] - G.zs[a], t = Math.max(0, Math.min(1, ((px - G.xs[a]) * ux + (pz - G.zs[a]) * uz) / (ux * ux + uz * uz || 1))); if (Math.hypot(G.xs[a] + ux * t - px, G.zs[a] + uz * t - pz) >= 4) o.push(b, l[k + 1], l[k + 2]); } if (o.length !== l.length) G.adj[a] = o; } };
  if (zu) for (const [a, b] of zu) weg(a, b); // places where the figure got stuck: round them
  const suche = () => { const t = attach(G, ex, ez, null); let s = 0; for (let k = 0; k < 6; k++) { s = attach(G, P.x, P.z, null, k); if (G.dist > 80 && k) break; const n = aStar(G, s, t); if (n) return n; }
    s = attach(G, P.x, P.z, null); const da = new Uint8Array(G.xs.length), st = [s]; da[s] = 1; let b = -1, bd = 90; while (st.length) { const n = st.pop(), q = Math.hypot(G.xs[n] - ex, G.zs[n] - ez), a = G.adj[n]; if (q < bd) { bd = q; b = n; } for (let k = 0; k < a.length; k += 3) if (!da[a[k]]) { da[a[k]] = 1; st.push(a[k]); } } return b < 0 ? null : aStar(G, s, b); }; // the goal's own piece of path joins nothing: as near as one gets
  let nodes = null; if (G.xs.length) for (let v = 0; v < 6; v++) { const n = suche(); if (!n) break; nodes = n; let h = null; /* a house on the middle of the way (the castles of the medieval world stand on today's streets): another way */
    for (let k = 0; k + 1 < n.length && !h; k++) { const ax = G.xs[n[k]], az = G.zs[n[k]], dx = G.xs[n[k + 1]] - ax, dz = G.zs[n[k + 1]] - az, L = Math.hypot(dx, dz); for (let u = 0, c = 0; u < L; u += 1) { c = buildingAt(ax + dx * u / L, az + dz * u / L) ? c + 1 : 0; if (c > 3) { h = [ax + dx * u / L, az + dz * u / L]; break; } } }
    if (!h || Math.hypot(h[0] - ex, h[1] - ez) < 25) break; weg(h[0], h[1]); }
  ONEW.clear(); keep.forEach(k => ONEW.add(k)); if (!nodes) return null; const N = nodes.length, pts = [];
  const seg = k => { const a = nodes[k], b = nodes[k + 1], dx = G.xs[b] - G.xs[a], dz = G.zs[b] - G.zs[a], l = Math.hypot(dx, dz); let w = 4; for (let q = 0; q < G.adj[a].length; q += 3) if (G.adj[a][q] === b) { w = G.adj[a][q + 2]; break; } if (l < .05) return null; let br = w >= 2000; w %= 1000; const nx = -dz / l, nz = dx / l; if (w < 5) return [nx, nz, 0];
    for (let u = 0; u <= l && !br; u += 3) br = waterAt(G.xs[a] + dx * u / l + nx * (w / 2 + 1), G.zs[a] + dz * u / l + nz * (w / 2 + 1)); return [nx, nz, br ? Math.max(0, w / 2 - 1.2) : w / 2 + 1]; }; /* on a bridge inside the railing */
  const S = []; for (let k = 0; k + 1 < N; k++) { const g = seg(k); if (g) S.push([k, g]); }
  for (let i = 0; i <= S.length; i++) { const p = S[i - 1], q = S[i], n = nodes[q ? q[0] : N - 1], x0 = G.xs[n], z0 = G.zs[n], u = (p || q || [0, [0, 0, 0]])[1], v = (q || p || [0, [0, 0, 0]])[1]; let nx = u[0] + v[0], nz = u[1] + v[1]; const l = Math.hypot(nx, nz); if (l < .3) { nx = u[0]; nz = u[1]; } else { nx /= l; nz /= l; }
    const o = Math.min(u[2], v[2]) / Math.max(.6, l < .3 ? 1 : l / 2); let r = o; while (r > .3 && !frei(x0, z0, x0 + nx * r, z0 + nz * r)) r -= 1; r = Math.max(0, r); pts.push(x0 + nx * r, z0 + nz * r); }
  const lx = pts[pts.length - 2], lz = pts[pts.length - 1]; if (ort && ort.ex !== undefined || frei(lx, lz, ex, ez)) pts.push(ex, ez); return pts; }
function laufZu(x, z, label, ort, zu) { const p = fussweg(x, z, ort, zu); if (!p) { stopGoCar('Kein Fußweg dorthin gefunden'); return false; } const n = p.length;
  Object.assign(GOCAR, { n: { weg: p, i: 0, label, ort, zx: x, zz: z, x: p[n - 2], z: p[n - 1], zu: zu || [] }, t: 0, best: 1e9, still: 0 }); showCarMark(GOCAR.n); if (!zu) toast('Laufe zu ' + label, 1800); return true; }
function drawFussweg(g, pos, col, lw) { const w = GOCAR.n; if (!w || !w.weg) return; g.strokeStyle = col; g.lineWidth = lw; g.lineCap = g.lineJoin = 'round'; g.setLineDash([lw * .1, lw * 1.7]); g.beginPath(); g.moveTo(...pos(P.x, P.z)); for (let i = w.i; i < w.weg.length; i += 2) g.lineTo(...pos(w.weg[i], w.weg[i + 1])); g.stroke(); g.setLineDash([]); }
function carUnder(cx, cy) { // the parked car under a tap: projected on the screen, picked within its own size
  const r = view.getBoundingClientRect(), v = new THREE.Vector3(), w = new THREE.Vector3(); let best = null, bs = 1;
  for (const [key, a] of carTiles) for (let i = 0; i < a.length; i += 6) {
    if (a[i + 3] < 0 || a[i + 3] >= 8) continue; const dd = Math.hypot(a[i] - P.x, a[i + 1] - P.z); if (dd > 260) continue;
    const y = terrainH(a[i], a[i + 1]); v.set(a[i], y + .8, a[i + 1]).project(cam); if (v.z > 1 || v.z < -1) continue;
    w.set(a[i], y + 3.2, a[i + 1]).project(cam); const px = (v.x + 1) / 2 * r.width + r.left, py = (1 - v.y) / 2 * r.height + r.top;
    const rad = Math.max(26, Math.abs(w.y - v.y) / 2 * r.height), sc = Math.hypot(px - cx, py - cy) / rad;
    if (sc < bs) { bs = sc; best = { a, i, key, x: a[i], z: a[i + 1] }; } }
  return best; }
function tapAt(cx, cy) {
  if (!started || !P.placed || !$('profile').hidden || !$('bigmap').hidden) return;
  if (RIDE.on) return; // Runde 534: riding - taps do nothing
  { const bx = boxUnder(cx, cy); if (bx) { tapBox(bx); return; } } // a crate on a wall (Runde 72)
  { const o = rideUnder(cx, cy); if (o) { rideTap(o); return; } } // Runde 534: a bus, tram or train
  const n = carUnder(cx, cy); if (!n) return;
  if (DRV.on) { if (Math.hypot(DV.vx, DV.vz) > 25) { toast('Zu schnell zum Umsteigen', 1200); return; } swapCar(n); return; }
  if (Math.hypot(n.x - P.x, n.z - P.z) < 3.5) { enterCar(n); return; }
  Object.assign(GOCAR, { n, t: 0, best: 1e9, still: 0 }); showCarMark(n); toast('Zum Auto …', 1000); }
function showCarMark(n) { if (!GOCAR.mark) { GOCAR.mark = new THREE.Mesh(new THREE.OctahedronGeometry(.45, 0), new THREE.MeshBasicMaterial({ color: '#f5c451' })); GOCAR.mark.scale.y = 1.5; scene.add(GOCAR.mark); }
  GOCAR.mark.visible = !!n; }
function stopGoCar(msg) { GOCAR.n = null; showCarMark(null); if (msg) toast(msg, 1400); }
// walking to the tapped car: straight on, around walls by trying side directions, a jump when stuck; any stick input hands control back
function goCarStep(dt, ix, iy) {
  const g = GOCAR.n; if (!g) return null;
  if (ix || iy) { stopGoCar(); return null; }
  if (!g.box && !g.weg && (g.a[g.i + 3] < 0 || carTiles.get(g.key) !== g.a)) { stopGoCar('Das Auto ist weg'); return null; }
  if (g.weg) { const n = g.weg.length, r = 1.2 + P.speed * .16; while (g.i < n - 2 && Math.hypot(g.weg[g.i] - P.x, g.weg[g.i + 1] - P.z) < r) { g.i += 2; GOCAR.best = 1e9; GOCAR.still = 0; }
    if (Math.hypot(g.x - P.x, g.z - P.z) < (g.ort && g.ort.ex !== undefined ? 1 : 2.2)) { stopGoCar('Angekommen: ' + g.label); if (Math.hypot(g.zx - P.x, g.zz - P.z) > .3) P.yaw = Math.atan2(g.zx - P.x, g.zz - P.z); P.speed = 0; return null; } }
  const dx = (g.weg ? g.weg[g.i] : g.x) - P.x, dz = (g.weg ? g.weg[g.i + 1] : g.z) - P.z, d = Math.hypot(dx, dz);
  if (g.box) GOCAR.mark.position.set(g.box.x, g.box.y + 1 + Math.sin(time * 4) * .15, g.box.z); else GOCAR.mark.position.set(g.x, terrainH(g.x, g.z) + 2.6 + Math.sin(time * 4) * .2, g.z); GOCAR.mark.rotation.y += dt * 3;
  if (g.box && Math.hypot(g.box.x - P.x, g.box.z - P.z) < 2.6) { const b = g.box; stopGoCar(); P.yaw = Math.atan2(b.x - P.x, b.z - P.z); lootBox(b); return null; }
  if (!g.box && !g.weg && d < 3.2) { const n = g; stopGoCar(); enterCar(n); return null; }
  GOCAR.t += dt; if (d < GOCAR.best - .5) { GOCAR.best = d; GOCAR.still = 0; } else GOCAR.still += dt;
  if (GOCAR.still > 1.2 && GOCAR.still - dt <= 1.2) jump();
  if (g.weg && GOCAR.still > 4) { if (Math.hypot(g.x - P.x, g.z - P.z) < 45 && !(g.ort && g.ort.ex !== undefined)) { stopGoCar('Angekommen: ' + g.label); P.yaw = Math.atan2(g.zx - P.x, g.zz - P.z); P.speed = 0; } /* right in front of a large building */
    else if (g.zu.length < 4) laufZu(g.zx, g.zz, g.label, g.ort, [...g.zu, [P.x + Math.sin(P.yaw) * 1.5, P.z + Math.cos(P.yaw) * 1.5]]); else stopGoCar('Hier geht es nicht weiter'); return null; } // stuck: plan anew from here
  if (!g.weg && (GOCAR.still > 6 || GOCAR.t > 90)) { stopGoCar(g.box ? 'Kein Weg zur Kiste gefunden' : 'Kein Weg zum Auto gefunden'); return null; }
  const h0 = Math.atan2(dx, dz); let h = h0;
  for (const o of [0, .5, -.5, 1, -1, 1.5, -1.5]) { const hx = h0 + o * (GOCAR.still > 3 ? -1 : 1); if (!walkBlocked(P.x + Math.sin(hx) * 1.5, P.z + Math.cos(hx) * 1.5) || d < 4) { h = hx; break; } }
  return h; }
function swapCar(n) { // leave the driven car where it is (parked) and sit in the tapped one
  stopAuto(); const old = { x: DV.x, y: DV.y, z: DV.z, h: DV.h, type: DRV.car.type, colour: DRV.car.colour, fz: standFz(DRV.car) };
  scene.remove(DRV.mesh); DRV.mesh.geometry.dispose(); DRV.mesh = null; DRV.on = false; dropCarLights();
  enterCar(n);
  parkMerk(old.x, old.z, old.y); DRV.parked.push(old.x, old.z, old.h, old.type, old.colour, old.fz); setCarTile('drv', Float32Array.from(DRV.parked));
  toast('Auto gewechselt', 1200); }
/* Runde 130 ("steal a car like in GTA"): a traffic car that has stopped (usually because the figure stands in front of it) and is
   within 3.2 m of its body can be taken - Einsteigen button or C. The car leaves the traffic, the figure sits in it (same vehicle
   and colour), the driver jumps out on the left and runs away. Rail vehicles are not taken. */
function stoppedTraffic(maxD) {
  const T = window.TR; if (!T || !T.cars || !window.HXFZ || !worldReady) return null; const V = HXFZ.build(); let best = null, bd = maxD;
  for (const c of T.cars) { if (c.v > .8 || c.dead || !V[c.type] || V[c.type].rail) continue;
    const fx = Math.sin(c.h), fz = Math.cos(c.h), rx = P.x - c.x, rz = P.z - c.z, al = Math.abs(rx * fx + rz * fz), lat = Math.abs(rx * fz - rz * fx);
    const d = Math.hypot(Math.max(0, al - c.len / 2), Math.max(0, lat - 1.1)); if (d < bd) { bd = d; best = c; } }
  return best; }
function jackCar(c) {
  const T = window.TR, V = HXFZ.build()[c.type]; c.dead = 1; T.cars = T.cars.filter(o => o !== c);
  const ci = c.col ? CAR_COLOURS.findIndex(k => k.equals(c.col)) : -1;
  const i = DRV.parked.length; parkMerk(c.x, c.z, c.y === undefined ? P.y : c.y); DRV.parked.push(c.x, c.z, c.h, 1, Math.max(0, ci), 0); setCarTile('drv', Float32Array.from(DRV.parked));
  enterCar({ a: carTiles.get('drv'), i, key: 'drv' });
  setDriveModel(c.type);
  if (c.col && DRV.mesh && V && (V.cls === 'car' || V.cls === 'sport')) { const a = DRV.mesh.geometry.attributes.iCol; a.setXYZ(0, c.col.r, c.col.g, c.col.b); a.needsUpdate = true; }
  fleeDriver(c.x + Math.cos(c.h) * 1.7, c.z - Math.sin(c.h) * 1.7);
  toast('Auto gekapert! Der Fahrer rennt davon.', 2200); }
function fleeDriver(x, z) { // the driver: a figure from the kit that runs away from the player for ~4 s, then is gone
  if (!window.HXFIG) return; const pool = ['taxifahrer', 'touristin', 'paketbote', 'journalistin', 'gaertner', 'diva', 'koechin', 'detektiv'];
  const g = new THREE.Group(), J = FMAKE(Object.assign({}, HXFIG.byId(pool[(Math.random() * pool.length) | 0]), { item: null }), g); scene.add(g);
  let dx = x - P.x, dz = z - P.z; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l; let ph = 0, t = 0, y = terrainH(x, z), last = performance.now(), h = Math.atan2(dx, dz);
  const step = now => { const dt = Math.min(.05, (now - last) / 1000); last = now; t += dt;
    if (t > 4.5 || !started) { scene.remove(g); g.traverse(o => { if (o.geometry) o.geometry.dispose(); }); return; }
    const v = t < .35 ? 2 : 6.5, nx = x + dx * v * dt, nz = z + dz * v * dt;
    if (buildingAt(nx, nz)) { const tx = -dz; dz = dx; dx = tx; } else { x = nx; z = nz; } // a wall: turn aside
    let dh = Math.atan2(dx, dz) - h; dh = Math.atan2(Math.sin(dh), Math.cos(dh)); h += dh * Math.min(1, dt * 10);
    y += (terrainH(x, z, y + 1) - y) * Math.min(1, dt * 12); ph += v * dt * 1.8;
    HXFIG.pose(J, { walk: 1, run: t < .35 ? 0 : 1, phase: ph, air: 0, tuck: 0, crouch: 0 });
    g.position.set(x, y, z); g.rotation.y = h; requestAnimationFrame(step); };
  requestAnimationFrame(step); }
function enterCar(pick) { window.HXSTAT && HXSTAT.add('autos');
  if (!(pick && pick.a) && !DRV.near && DRV.jack && !DRV.on) { const c = DRV.jack; DRV.jack = null; jackCar(c); return; }
  const n = (pick && pick.a ? pick : null) || DRV.near || nearestParked(5); if (!n) return; stopGoCar(); let steht = parkFz(n.a, n.i); if (steht >= 0 && HXFZ.build()[steht].stand !== undefined) steht = HXFZ.build()[steht].stand; // Runde 712: a motorcycle, or a vehicle of the kit left here
  const a = n.a, i = n.i, type = a[i + 3] | 0, colour = a[i + 4] | 0;
  a[i + 3] = -1; carDirty = true; carVer++; if (n.key === 'drv') DRV.parked[i + 3] = -1; // (a car parked by the player stays gone when the next one is parked) // the parked car disappears, the driven one takes its place
  const geo = carMeshes[type].geometry.clone(); geo.setAttribute('iCol', new THREE.InstancedBufferAttribute(new Float32Array(3), 3)); geo.setAttribute('iVar', new THREE.InstancedBufferAttribute(new Float32Array([0.5]), 1));
  const c = CAR_COLOURS[colour] || CAR_COLOURS[0]; geo.attributes.iCol.setXYZ(0, c.r, c.g, c.b);
  const m = new THREE.InstancedMesh(geo, carMat, 1); m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); scene.add(m);
  DRV.mesh = m; DRV.car = { type, colour, len: type === 7 ? 6 : type === 0 ? 3 : 4.5 };
  Object.assign(DV, { safe: null, stuck: 0, arm: 0, x: a[i], z: a[i + 1], h: a[i + 2], vx: 0, vz: 0, vy: 0, air: false, yawRate: 0, lean: 0, dip: 0, camYaw: a[i + 2], shake: 0, slip: 0, steer: 0 });
  { const h = parkH(DV.x, DV.z); DV.y = DV.gPrev = setzH(DV.x, DV.z, h === undefined ? P.y : h); }
  DRV.on = true; player.visible = false; P.speed = 0;
  $('bJump').textContent = 'Drift'; $('bUse').hidden = true; $('bWheel').hidden = true; $('bCar').setAttribute('aria-label', 'Aussteigen'); $('bCar').classList.add('on');
  $('bRun').hidden = true; $('bCall').hidden = true; $('speedo').hidden = false;
  snd.start(); toast('Losfahren: Joystick hoch = Gas, runter = Bremse · Drift-Knopf = Handbremse', 3200);
  $('bModel').hidden = false; const fm = store.get('hx.fzModel'); if (steht >= 0) setDriveModel(steht); else if (fm && window.HXFZ) setDriveModel(HXFZ.index(fm));
}
/* Runde 96: any vehicle of the kit (fahrzeuge.js) as the own car, for testing - Fahrzeug button while driving, choice kept (hx.fzModel) */
function setDriveModel(vi) {
  if (!DRV.on || !DRV.mesh) return;
  let geo, mat;
  if (vi < 0 || !window.HXFZ) { geo = carMeshes[DRV.car.type].geometry.clone(); mat = carMat; delete DRV.car.fz; DRV.car.moto = 0; DRV.car.len = DRV.car.type === 7 ? 6 : DRV.car.type === 0 ? 3 : 4.5; }
  else { const v = HXFZ.build()[vi]; if (!v) return; geo = v.moto ? v.eigen() : v.geo.clone(); mat = v.mat || HXFZ.material; DRV.car.fz = vi; DRV.car.len = v.len; DRV.car.moto = v.moto || 0; if (v.moto) HXFZ.fein(v.id, () => { if (DRV.on && DRV.car && DRV.car.fz === vi) setDriveModel(vi); }); }
  const c = CAR_COLOURS[DRV.car.colour] || CAR_COLOURS[0], kit = DRV.car.fz !== undefined, v = kit ? HXFZ.build()[vi] : null, own = kit && v.cls !== 'car' && v.cls !== 'sport';
  geo.setAttribute('iCol', new THREE.InstancedBufferAttribute(Float32Array.from(own ? [-1, 0, 0] : [c.r, c.g, c.b]), 3));
  geo.setAttribute('iVar', new THREE.InstancedBufferAttribute(new Float32Array([.5 + (kit && v.em ? 2 : 0)]), 1));
  scene.remove(DRV.mesh); DRV.mesh.geometry.dispose(); dropCarLights();
  const m = new THREE.InstancedMesh(geo, mat, 1); m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); scene.add(m); DRV.mesh = m;
  if (v && v.parts) { m.userData.v = v; m.userData.st = {}; m.userData.pm = v.parts.map(pt => { const g = pt.geo.clone(); // Runde 140: trailer parts of the own vehicle (children: removed with it)
    g.setAttribute('iCol', geo.attributes.iCol.clone()); g.setAttribute('iVar', geo.attributes.iVar.clone()); const q = new THREE.InstancedMesh(g, mat, 1); q.frustumCulled = false; m.add(q); return q; }); }
  if (v && v.moto) { const g = v.lenker(); g.setAttribute('iCol', geo.attributes.iCol.clone()); g.setAttribute('iVar', geo.attributes.iVar.clone()); const q = new THREE.InstancedMesh(g, mat, 1); q.frustumCulled = false; m.add(q); m.userData.pm = [q]; // Runde 712: the handlebar with the front wheel turns
    const A = new THREE.Matrix4().makeTranslation(...v.hub), B = new THREE.Matrix4().makeTranslation(-v.hub[0], -v.hub[1], -v.hub[2]), R = new THREE.Matrix4(); m.userData.lenk = M => { q.setMatrixAt(0, R.makeRotationY(DV.steer * .3 * Math.max(.12, 1 - Math.hypot(DV.vx, DV.vz) / 9)).premultiply(A).multiply(B).premultiply(M)); q.instanceMatrix.needsUpdate = true; }; }
  placeCarMesh();
}
/* Runde 97: carousel with pictures and type filter. Pictures: rendered once with a small own renderer (a few per frame), then dropped */
const FZ_CATS = [['alle', 'Alle'], ['pkw', 'Pkw'], ['sport', 'Sport'], ['gelaende', 'Gelände'], ['moto', 'Motorrad'], ['transporter', 'Transporter'], ['lkw', 'Lkw'], ['bus', 'Bus'], ['einsatz', 'Einsatz'], ['militaer', 'Militär'], ['bahn', 'Bahn']];
function fzCat(v) { return v.moto ? 'moto' : v.mil ? 'militaer' : v.rail ? 'bahn' : v.bus || v.id === 'reisebus' ? 'bus' : v.em ? 'einsatz' : /^gw/.test(v.id) ? 'gelaende' : v.cls === 'sport' ? 'sport'
  : (v.cls === 'car' && v.id !== 'transporter') || v.id === 'mafia' || v.id === 'taxi' ? 'pkw' : v.road ? 'lkw' : 'transporter'; }
const FZ = { cat: 'alle', pics: null };
function fzPictures(done) {
  if (FZ.pics) return done(); FZ.pics = [];
  const V = HXFZ.build(), W = 192, H = 128, r = new THREE.WebGLRenderer({ alpha: true, antialias: false, preserveDrawingBuffer: true }); r.setSize(W, H); r.setPixelRatio(1);
  const sc = new THREE.Scene(); sc.add(new THREE.HemisphereLight(0xffffff, 0x666655, .9)); const dl = new THREE.DirectionalLight(0xffffff, .7); dl.position.set(-3, 5, 4); sc.add(dl);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, .1, 200); let i = 0;
  const step = () => { for (let k = 0; k < 6 && i < V.length; k++, i++) { const v = V[i], g = (v.full || v.geo).clone();
      g.setAttribute('iCol', new THREE.InstancedBufferAttribute(Float32Array.from(v.cls === 'car' || v.cls === 'sport' ? [.62, .66, .7] : [-1, 0, 0]), 3)); g.setAttribute('iVar', new THREE.InstancedBufferAttribute(new Float32Array([.5]), 1));
      const m = new THREE.InstancedMesh(g, v.mat || HXFZ.material, 1); m.setMatrixAt(0, new THREE.Matrix4()); sc.add(m);
      const bb = (v.full || v.geo).boundingBox, s = Math.max(bb.max.z - bb.min.z, (bb.max.y - bb.min.y) * 1.6) * .48, cy = (bb.min.y + bb.max.y) / 2;
      cam.left = -s * W / H; cam.right = s * W / H; cam.top = s; cam.bottom = -s; cam.updateProjectionMatrix(); cam.position.set(s * 3.2, cy + s * 2.2, s * 3.2); cam.lookAt(0, cy, 0);
      r.render(sc, cam); FZ.pics[i] = r.domElement.toDataURL(); sc.remove(m); g.dispose(); }
    renderFz(); if (i < V.length) requestAnimationFrame(step); else { r.dispose(); r.forceContextLoss && r.forceContextLoss(); } };
  requestAnimationFrame(step); done(); }
function renderFz() {
  const V = HXFZ.build(), cur = DRV.car && DRV.car.fz !== undefined ? DRV.car.fz : -1, T = $('fzTrack'), list = [-1];
  V.forEach((v, i) => { if (v.heli || v.deko) return; if (FZ.cat === 'alle' || fzCat(v) === FZ.cat) list.push(i); });
  if (FZ.cat !== 'alle') list.shift(); // 'Standard' only under 'Alle'
  const key = FZ.cat + '|' + list.length; if (T.dataset.key !== key) { T.dataset.key = key; T.innerHTML = '';
    for (const vi of list) { const b = document.createElement('button'); b.type = 'button'; b.className = 'fzcard'; b.dataset.vi = vi;
      const v = vi >= 0 ? V[vi] : null; b.innerHTML = '<span class="fzpic"></span><b>' + (v ? (v.name || v.id) : 'Standard') + '</b><small>' + (v ? v.len.toFixed(1).replace('.', ',') + ' m' : 'Spielerauto') + '</small>';
      b.addEventListener('click', () => { store.set('hx.fzModel', v ? v.id : null); setDriveModel(vi); renderFz(); toast(v ? (v.name || v.id) : 'Standard', 900); });
      T.appendChild(b); } }
  for (const b of T.children) { const vi = +b.dataset.vi, pic = b.firstChild; b.setAttribute('aria-pressed', vi === cur ? 'true' : 'false');
    if (vi >= 0 && FZ.pics && FZ.pics[vi] && !pic.firstChild) { const im = new Image(); im.src = FZ.pics[vi]; im.alt = ''; pic.appendChild(im); } }
  for (const c of $('fzCats').children) c.setAttribute('aria-pressed', c.dataset.cat === FZ.cat ? 'true' : 'false'); }
function openModelSheet() {
  if (!window.HXFZ) return;
  if (!$('fzCats').childElementCount) for (const [id, name] of FZ_CATS) { const c = document.createElement('button'); c.type = 'button'; c.className = 'pl'; c.dataset.cat = id; c.textContent = name;
    c.addEventListener('click', () => { FZ.cat = id; renderFz(); $('fzTrack').scrollLeft = 0; }); $('fzCats').appendChild(c); }
  $('fzSheet').hidden = false; renderFz(); fzPictures(() => {});
  const cur = $('fzTrack').querySelector('[aria-pressed="true"]'); if (cur) cur.scrollIntoView({ inline: 'center', block: 'nearest' }); }
$('fzPrev').addEventListener('click', () => $('fzTrack').scrollBy({ left: -$('fzTrack').clientWidth * .8, behavior: 'smooth' }));
$('fzNext').addEventListener('click', () => $('fzTrack').scrollBy({ left: $('fzTrack').clientWidth * .8, behavior: 'smooth' }));
$('bModel').addEventListener('click', openModelSheet); $('fzClose').addEventListener('click', () => { $('fzSheet').hidden = true; });
function standFz(car) { if (car.fz === undefined) return 0; const V = HXFZ.build()[car.fz]; return 100 + (V.park !== undefined ? V.park : car.fz); } // Runde 712: what the player leaves stays what it is
function leaveCar() {
  if (!DRV.on) return;
  /* Runde 126: getting out while moving is allowed up to 30 km/h (before: only below 14 km/h, "Erst anhalten"); the figure jumps out,
     the empty car rolls on, brakes and stops by itself - in front of a house or water at once */
  const sp = Math.hypot(DV.vx, DV.vz); if (sp > 30 / 3.6) { toast('Zu schnell zum Aussteigen – unter 30 km/h geht es', 1400); return; }
  stopAuto();
  // park the car where it stands; the figure gets out on the left
  const pi = DRV.parked.length; parkMerk(DV.x, DV.z, DV.y); DRV.parked.push(DV.x, DV.z, DV.h, DRV.car.type, DRV.car.colour, standFz(DRV.car)); setCarTile('drv', Float32Array.from(DRV.parked));
  if (sp > 1) coastCar(pi, DV.vx / sp, DV.vz / sp, sp);
  scene.remove(DRV.mesh); DRV.mesh.geometry.dispose(); DRV.mesh = null; dropCarLights();
  const lx = Math.cos(DV.h), lz = -Math.sin(DV.h); let ox = DV.x + lx * 1.8, oz = DV.z + lz * 1.8;
  if (blocked(ox, oz)) { ox = DV.x - lx * 1.8; oz = DV.z - lz * 1.8; }
  if (Math.abs(setzH(ox, oz, DV.y) - DV.y) > 1.5) { ox = 2 * DV.x - ox; oz = 2 * DV.z - oz; if (Math.abs(setzH(ox, oz, DV.y) - DV.y) > 1.5) { ox = DV.x; oz = DV.z; } } P.x = ox; P.z = oz; P.y = setzH(ox, oz, DV.y); P.yaw = DV.h; P.speed = 0; P.vy = 0;
  DRV.on = false; player.visible = !egoAn(); look = 0;
  $('bJump').textContent = 'Sprung'; $('bUse').hidden = false; $('bWheel').hidden = false; $('bCar').setAttribute('aria-label', 'Einsteigen'); $('bCar').classList.remove('on');
  $('bRun').hidden = false; $('speedo').hidden = true; $('bModel').hidden = true; $('fzSheet').hidden = true;
  if (camera.fov !== 46) { camera.fov = 46; camera.updateProjectionMatrix(); }
  snd.stop();
}
function coastCar(i, dx, dz, v) { // Runde 126: the car left while moving rolls out (about 7 m/s² braking) and stays where it stops
  let t0 = performance.now(); const step = now => { const dt = Math.min(.05, (now - t0) / 1000); t0 = now;
    if (DRV.parked[i + 3] < 0) return; // taken again or replaced meanwhile
    v = Math.max(0, v - 7 * dt); const nx = DRV.parked[i] + dx * v * dt, nz = DRV.parked[i + 1] + dz * v * dt;
    if (blocked(nx + dx * 2.2, nz + dz * 2.2)) v = 0; else { parkMerk(nx, nz, parkH(DRV.parked[i], DRV.parked[i + 1])); DRV.parked[i] = nx; DRV.parked[i + 1] = nz; setCarTile('drv', Float32Array.from(DRV.parked)); }
    if (v > 0) requestAnimationFrame(step); };
  requestAnimationFrame(step); }
/* Runde 534 (Nutzer: "in die Fahrzeuge ein- und aussteigen ... wenn man unter der Erde ist, über der Erde und auf einer Straße platziert,
   niemals in einem Gebäude oder Innenhof"): tap a bus, tram or train (oepnv.js) that stands near the figure - the figure rides along,
   hidden, the camera looks from above (isometric). In a tunnel the vehicle shines through the ground. Getting out waits for the next stop;
   the figure is set on a public street (not a motorway, bridge or tunnel; no building, water, object or tunnel under it, not enclosed
   by houses), beside the bus door when that is such a place, else on the nearest one */
const RIDE = { on: false, key: null, pose: null, out: false, cam: null, glow: null, from: null };
const RIDE_N = { bus: 'Bus', bahn: 'Bahn', zug: 'Zug' };
function rideUnder(cx, cy) {
  const O = window.OEPNV; if (!O || !O.items || !O.items.length && !window.HXNB) return null; const r = view.getBoundingClientRect(), v = new THREE.Vector3(), w = new THREE.Vector3(); let best = null, bs = 1;
  for (const o of window.HXNB ? O.items.concat(HXNB.items) : O.items) { if (!o.key || Math.hypot(o.x - P.x, o.z - P.z) > 600) continue; const y = o.y || 0;
    v.set(o.x, y + 1.5, o.z).project(cam); if (v.z > 1 || v.z < -1) continue; w.set(o.x, y + 1.5 + (o.len || 10) / 2, o.z).project(cam);
    const px = (v.x + 1) / 2 * r.width + r.left, py = (1 - v.y) / 2 * r.height + r.top, rad = Math.max(30, Math.abs(w.y - v.y) / 2 * r.height), sc = Math.hypot(px - cx, py - cy) / rad;
    if (sc < bs) { bs = sc; best = o; } }
  return best; }
function rideTap(o) {
  const O = window.OEPNV, ps = O.pose(o.key); if (!ps) return;
  if (/LONG_DISTANCE|HIGHSPEED|NIGHT_RAIL/.test(ps.mode)) { toast('In Fernzüge kann man nicht einsteigen – Regionalzüge, S-Bahn, Bahn und Bus schon', 1800); return; } /* Runde 539 (Nutzer: Fernzüge nicht zum Einsteigen, Regionalzüge schon) */
  if (DRV.on) { toast('Erst aus dem Auto aussteigen', 1400); return; }
  const d = Math.hypot(ps.x - P.x, ps.z - P.z), what = RIDE_N[ps.cat] || 'Fahrzeug';
  /* Runde 537 (Nutzer: "jederzeit einsteigen, egal ob sie halten oder nicht - draufgetippt, direkt drin"): no distance or speed limit */
  stopGoCar(); abfClose();
  Object.assign(RIDE, { on: true, key: o.key, pose: ps, out: false, cam: egoAn() ? 'ego' : camMode, from: [P.x, P.z] }); O.riding = o.key;
  player.visible = false; P.speed = 0; P.vy = 0; if (camMode !== 'dio' && !egoAn()) setCam('dio');
  for (const id of ['bJump', 'bUse', 'bWheel', 'bRun', 'bCall', 'bCar']) $(id).hidden = true; $('stick').style.visibility = 'hidden';
  rnxLoad(o.key, ps); window.HXSTAT && HXSTAT.add('fahrten'); toast('Eingestiegen: ' + what + (ps.name ? ' ' + ps.name : '') + ' · Aussteigen mit dem Knopf unten', 2600); }
/* Runde 536 (Nutzer: "der gelbe Block gefällt mir, aber mehr wie das richtige Fahrzeug ... mit so vielen Wagen, wie dazugehören ... pinke,
   feine Kanten ... die Spline, auf der er fährt, auch grafisch darstellen"): under the ground every car of the ridden vehicle is drawn as
   its own model in see-through yellow with thin pink edges (drawn over everything), and its line - 150 m back, 600 m ahead - as a pink
   ribbon on the tunnel floor (on the ground where it runs on the surface) */
const GHOST = { cars: [], fill: null, edge: null, track: null, tt: 0 };
function ghostCar(k, type) {
  if (!GHOST.fill) { GHOST.fill = new THREE.MeshBasicMaterial({ color: '#ffb020', transparent: true, opacity: .5, depthTest: false, depthWrite: false });
    GHOST.edge = new THREE.LineBasicMaterial({ color: '#ff4fd8', transparent: true, opacity: .75, depthTest: false, depthWrite: false }); }
  let g = GHOST.cars[k]; if (g && g.type === type) return g; if (g) { scene.remove(g.grp); g.grp.traverse(o => o.geometry && o.geometry.dispose()); }
  const V = window.HXFZ && HXFZ.build()[type]; if (!V) return null; const geo = V.full || V.geo, grp = new THREE.Group();
  if (!geo.boundingBox) geo.computeBoundingBox(); const bb = geo.boundingBox, top = bodyTop(geo), bx = new THREE.BoxGeometry(bb.max.x - bb.min.x, top - bb.min.y, bb.max.z - bb.min.z); bx.translate((bb.max.x + bb.min.x) / 2, (top + bb.min.y) / 2, (bb.max.z + bb.min.z) / 2);
  const m = new THREE.Mesh(geo, GHOST.fill); m.renderOrder = 998; const e = new THREE.LineSegments(new THREE.EdgesGeometry(bx), GHOST.edge); e.renderOrder = 999; bx.dispose(); /* Runde 536b (Nutzer: zu viele pinke Kanten - nur die Außenkanten der Wagen): the 12 edges of each car's outer box */
  m.frustumCulled = e.frustumCulled = false; grp.add(m, e); scene.add(grp); return GHOST.cars[k] = { grp, type }; }
/* Runde 536c (Nutzer: der mittlere Wagen hat ein Anbauteil auf dem Dach, sein Kasten wurde zu hoch - alle gleich hoch, auch bei Bussen):
   the top of the car body, not of what stands on its roof - the highest level whose points still span 60 % of the car's length
   (a pantograph, air conditioner or sign covers only a short piece) */
function bodyTop(geo) { if (geo.userData.bodyTop !== undefined) return geo.userData.bodyTop; const a = geo.attributes.position, bb = geo.boundingBox, L = bb.max.z - bb.min.z, ys = [];
  for (let i = 0; i < a.count; i++) ys.push(a.getY(i)); ys.sort((p, q) => q - p); let top = bb.max.y;
  for (const y of [...new Set(ys.map(v => Math.round(v * 20) / 20))]) { let z0 = Infinity, z1 = -Infinity; for (let i = 0; i < a.count; i++) if (a.getY(i) >= y - .03) { const z = a.getZ(i); if (z < z0) z0 = z; if (z > z1) z1 = z; }
    if (z1 - z0 >= L * .6) { top = y; break; } }
  return geo.userData.bodyTop = top; }
const underY = (x, z) => { const f = tunnelFloor(x, z); return f !== null ? f : null; };
function rideGlow(ps) {
  const O = window.OEPNV, cars = ps && O && RIDE.key ? O.cars(RIDE.key) || [] : [];
  let under = false; /* Runde 537 (Nutzer: die Spline nur, wenn man gerade unter der Erde ist) */
  for (let k = 0; k < Math.max(cars.length, GHOST.cars.length); k++) { const c = cars[k], f = c ? underY(c.x, c.z) : null, show = !!c && (c.tun || f !== null); if (show) under = true;
    const g = show ? ghostCar(k, c.type) : GHOST.cars[k]; if (!g) continue; g.grp.visible = show; if (!show) continue;
    g.grp.position.set(c.x, f !== null ? f : terrainH(c.x, c.z) - 8, c.z); g.grp.rotation.y = c.h; }
  GHOST.fill && (GHOST.fill.opacity = .4 + .15 * Math.sin(time * 4));
  // the line: rebuilt twice a second
  if (!ps || !under) { if (GHOST.track) GHOST.track.visible = false; return; }
  if (time - GHOST.tt < .5 && GHOST.track && GHOST.track.visible) return; GHOST.tt = time;
  const pts = O.track(RIDE.key, 150, 600, 4); if (!pts || pts.length < 6) return;
  const pos = [], idx = [], n = pts.length / 3;
  for (let i = 0; i < n; i++) { const x = pts[3 * i], z = pts[3 * i + 1], j = Math.min(n - 1, i + 1), h = Math.max(0, i - 1);
    let dx = pts[3 * j] - pts[3 * h], dz = pts[3 * j + 1] - pts[3 * h + 1]; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
    const f = underY(x, z), y = f !== null ? f + .05 : pts[3 * i + 2] ? terrainH(x, z) - 8 + .05 : terrainH(x, z) + .15; /* the same depth as the cars */
    pos.push(x - dz * .28, y, z + dx * .28, x + dz * .28, y, z - dx * .28); if (i) { const b = 2 * i; idx.push(b - 2, b - 1, b, b - 1, b + 1, b); } }
  if (!GHOST.track) { GHOST.track = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ color: '#ff4fd8', transparent: true, opacity: .6, depthTest: false, depthWrite: false, side: THREE.DoubleSide }));
    GHOST.track.renderOrder = 997; GHOST.track.frustumCulled = false; scene.add(GHOST.track); }
  const geo = GHOST.track.geometry; geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setIndex(idx); geo.computeBoundingSphere(); GHOST.track.visible = true; }
function rideStep(dt) {
  const O = window.OEPNV, ps = O && RIDE.key ? O.pose(RIDE.key) : null;
  if (!ps) { rideExit('Endstation – ausgestiegen'); return; }
  rnxDraw(); RIDE.pose = ps; P.x = ps.x; P.z = ps.z; P.y = ps.y !== undefined ? ps.y : terrainH(ps.x, ps.z); P.yaw = Math.atan2(ps.dx, ps.dz); P.speed = 0; P.vy = 0; P.ground = true; rideGlow(ps);
  if (ps.v < .5 && (RIDE.out && ps.steht || ps.end)) rideExit(ps.end && !RIDE.out ? 'Endstation – ausgestiegen' : 'Ausgestiegen'); }
/* Runde 541 (Nutzer: "wenn man drinsitzt, das nach Fahrplan fährt, sollen die nächsten Haltestellen angezeigt werden"): on boarding a
   real-timetable trip the whole trip is fetched once (Transitous v5/trip: every stop with arrival/departure, real time where known);
   a small board at the top lists the next four stops with clock time and minutes; passed stops drop off by the clock */
const RNX = { el: null, key: null, stops: null, head: '', name: '', drawn: 0, bt: null, show: store.get('hx.rnx') !== false };
/* Runde 542 (Nutzer: "ein kleiner Infobutton, mit dem man das ein- und ausblenden kann; es soll nichts anderes überdecken"): an i button
   beside the exit button toggles the board (remembered); the board sits at the bottom above the joystick and exit button and gives way to
   every visible control - it shrinks to the side of any button, map or label it would cover */
function rnxBtn() { if (RNX.bt) return RNX.bt; const b = document.createElement('button'); b.className = 'ib glass'; b.id = 'bRnx'; b.type = 'button'; b.setAttribute('aria-label', 'Nächste Haltestellen ein- oder ausblenden');
  b.style.cssText = 'position:absolute;right:calc(174px + env(safe-area-inset-right,0px));bottom:calc(40px + env(safe-area-inset-bottom,0px));width:40px;height:40px;padding:8px'; b.innerHTML = ACT_ICON.halt; b.hidden = true;
  b.addEventListener('click', e => { e.stopPropagation(); RNX.show = !RNX.show; store.set('hx.rnx', RNX.show); RNX.drawn = 0; if (!RNX.show) rnxHide(); else rnxDraw(); b.classList.toggle('on', RNX.show); });
  ($('bTalk').parentElement || document.body).appendChild(b); return RNX.bt = b; }
/* Runde 543 (Nutzer: "der große Lenkknopf links unten muss beim Mitfahren nicht sein; Infos ganz unten, darüber Aussteigen und Info"):
   while riding the joystick is hidden, the board sits at the very bottom and the exit and i buttons stand right above it */
function rnxBtnsAt(bot) { for (const id of ['bTalk', 'bRnx']) { const b = $(id); if (!b) continue; if (bot == null) { if (id === 'bRnx') b.style.bottom = 'calc(40px + env(safe-area-inset-bottom,0px))'; else b.style.removeProperty('bottom'); } else b.style.bottom = (bot + (id === 'bRnx' ? 6 : 0)) + 'px'; } }
function rnxPlace() { const el = RNX.el; if (!el || el.hidden) { rnxBtnsAt(null); return; } const W = innerWidth, sab = (() => { let q = $('sabProbe'); if (!q) { q = document.createElement('div'); q.id = 'sabProbe'; q.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;height:0;padding-bottom:env(safe-area-inset-bottom,0px)'; document.body.appendChild(q); } return q.offsetHeight; })();
  let L = 10, R = W - 10; const H = el.offsetHeight, B = innerHeight - 10 - sab, T = B - H;
  for (const o of document.querySelectorAll('button, canvas, .chip, [id*="mini"], [id*="where"], [id*="loc"]')) { if (o === el || el.contains(o) || o.id === 'bTalk' || o.id === 'bRnx' || o.closest('#sheet,#profile,#bigmap,#abf')) continue;
    if (o.tagName === 'CANVAS' && o.getBoundingClientRect().width > W * .6) continue; const r = o.getBoundingClientRect(); if (!r.width || !r.height || r.bottom < T || r.top > B || r.right < L || r.left > R) continue;
    if (getComputedStyle(o).visibility === 'hidden') continue; if (r.left + r.width / 2 > (L + R) / 2) R = Math.min(R, r.left - 6); else L = Math.max(L, r.right + 6); }
  el.style.left = L + 'px'; el.style.width = Math.max(160, R - L) + 'px'; el.style.top = Math.max(4, T) + 'px'; rnxBtnsAt(innerHeight - T + 10); }
async function rnxLoad(key, ps) { Object.assign(RNX, { key, stops: null, head: '', name: ps.name || '', drawn: 0 }); rnxHide();
  if (key && key.startsWith('neo:')) { Object.assign(RNX, OEPNV.halte(key)); rnxDraw(); return; } /* Runde 699 */
  if (!key || (window.OEPNV && OEPNV.src === 'sim')) return;
  try { const r = await fetch(TRN + 'v5/trip?tripId=' + encodeURIComponent(key)); if (!r.ok) return; const d = await r.json();
    const legs = (d.legs || []).filter(l => l.tripId === key || !l.tripId); if (!legs.length || RNX.key !== key || !RIDE.on) return;
    const S = [], t = v => v ? Date.parse(v) : NaN;
    for (const l of legs) { const all = [l.from, ...(l.intermediateStops || []), l.to];
      for (const s of all) { if (!s || !s.name) continue; const a = t(s.arrival), b = t(s.departure); const p = S[S.length - 1]; if (p && p.n === s.name) { if (isFinite(b)) p.b = b; continue; }
        S.push({ n: s.name, a: isFinite(a) ? a : b, b: isFinite(b) ? b : a, tr: s.track || '' }); } }
    const city = ((S[0] && S[0].n) || '').split(/[, ]/)[0], cut = n => city.length > 2 && n.startsWith(city) && /^[, ]/.test(n.slice(city.length)) && n.length > city.length + 3 ? n.slice(city.length).replace(/^[,\s]+/, '') : n; // the town name in front of every stop
    for (const x of S) x.n = cut(x.n);
    RNX.stops = S; RNX.head = cut(legs[0].headsign || (legs[legs.length - 1].to || {}).name || ''); RNX.name = legs[0].displayName || legs[0].routeShortName || RNX.name; RNX.drawn = 0; rnxDraw(); } catch (e) {} }
function rnxHide() { if (RNX.el) RNX.el.hidden = true; rnxBtnsAt(null); if (RNX.bt && !RIDE.on) RNX.bt.hidden = true; }
function rnxDraw() { if (!RIDE.on || !RNX.stops || RNX.key !== RIDE.key) return; const bt = rnxBtn(); if (bt.hidden) { bt.hidden = false; bt.classList.toggle('on', RNX.show); } if (!RNX.show) return; const now = Date.now(); if (now - RNX.drawn < 1000) return; RNX.drawn = now;
  if (!RNX.el) { const st = document.createElement('style');
    st.textContent = '#rnx{position:fixed;left:10px;top:50%;max-width:380px;box-sizing:border-box;background:#14161acc;border:3px solid #2e3238;border-radius:6px;padding:7px 10px 5px;z-index:55;font-family:var(--f-body);color:#ffb020;pointer-events:none;image-rendering:pixelated}'
      + '#rnx .k{font-size:13px;margin-bottom:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}#rnx .r{display:flex;gap:8px;align-items:center;font-size:13px;padding:2px 0;border-top:1px solid #23262b}'
      + '#rnx .z{flex:1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}#rnx .u{color:#8a8f96;font-variant-numeric:tabular-nums}#rnx .m{font-variant-numeric:tabular-nums;white-space:nowrap;min-width:46px;text-align:right}'
      + '#rnx .r.n .z{color:#ffd060;font-weight:600}#rnx .m.s{animation:abfb 1s steps(2) infinite}@keyframes abfb{50%{opacity:.3}}';
    document.head.appendChild(st); const el = document.createElement('div'); el.id = 'rnx'; el.setAttribute('aria-live', 'polite'); document.body.appendChild(el); RNX.el = el; }
  const el = RNX.el, hm = v => { const d = new Date(v); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  const N = RNX.stops.filter(s => s.b > now - 5000).slice(0, 4); el.textContent = ''; el.hidden = false;
  const k = document.createElement('div'); k.className = 'k'; k.textContent = (RNX.name ? RNX.name + ' ' : '') + (RNX.head ? '→ ' + RNX.head : ''); el.append(k);
  if (!N.length) { const r = document.createElement('div'); r.className = 'r'; r.textContent = 'Endstation erreicht'; el.append(r); rnxPlace(); return; }
  N.forEach((s, i) => { const r = document.createElement('div'); r.className = 'r' + (i ? '' : ' n'); const z = document.createElement('span'); z.className = 'z'; z.textContent = s.n; /* Runde 542: no 'Nächster Halt:' - the top line in bold says it */
    const u = document.createElement('span'); u.className = 'u'; u.textContent = hm(s.a); const m = document.createElement('span'); const mi = Math.round((s.a - now) / 60000), at = s.a <= now;
    m.className = 'm' + (at || mi <= 0 ? ' s' : ''); m.textContent = at ? 'hält' : mi <= 0 ? 'gleich' : mi + ' min'; r.append(z, u, m); el.append(r); }); rnxPlace(); }
function rideExitReq() {
  if (!RIDE.on) return; const ps = RIDE.pose;
  if (ps && ps.v > 1.5 && !RIDE.out) { RIDE.out = true; toast('Steigt an der nächsten Haltestelle aus (nochmal tippen: sofort)', 2000); return; }
  rideExit('Ausgestiegen'); }
function enclosedAt(x, z) { // a courtyard: fewer than two of 16 directions reach 60 m without a house
  let open = 0; for (let k = 0; k < 16; k++) { const a = k * Math.PI / 8, dx = Math.sin(a), dz = Math.cos(a); let free = true;
    for (let d = 3; d <= 60; d += 3) if (buildingAt(x + dx * d, z + dz * d)) { free = false; break; }
    if (free && ++open >= 2) return false; }
  return true; }
function onRoadAt(x, z) { // on the carriageway of a street or on a track
  for (const t of tiles.values()) for (const r of t.roads || []) { if (r.k === 'p') continue; const p = r.p, hw = r.w / 2 + .3;
    for (let i = 0; i + 3 < p.length; i += 2) { const ax = p[i], az = p[i + 1], dx = p[i + 2] - ax, dz = p[i + 3] - az, L2 = dx * dx + dz * dz; if (L2 < .01) continue;
      if (Math.abs(x - ax - dx * .5) > Math.abs(dx) / 2 + hw + 1 || Math.abs(z - az - dz * .5) > Math.abs(dz) / 2 + hw + 1) continue;
      const u = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / L2)); if (Math.hypot(x - ax - dx * u, z - az - dz * u) < hw) return true; } }
  return false; }
function exitOk(x, z) { return !blocked(x, z) && !walkBlocked(x, z) && tunnelFloor(x, z) === null && !(objTop(x, z) > terrainH(x, z) + .3) && !enclosedAt(x, z); }
function exitPoint(ps) {
  if (!ps.tun && (ps.cat === 'bus' || ps.mode === 'TRAM')) for (const sd of ps.cat === 'bus' ? [1] : [1, -1]) { // beside the door
    for (const o of [2.8, 4, 5.5, 7]) { const x = ps.x - ps.dz * o * sd, z = ps.z + ps.dx * o * sd; if (!onRoadAt(x, z) && exitOk(x, z)) return [x, z]; } }
  for (const R of [60, 200, 500]) { const c = [];
    for (const t of tiles.values()) for (const r of t.roads || []) { if (r.k !== 'm' || r.a || r.t || r.r || r.b || r.w < 3) continue; const p = r.p;
      for (let i = 0; i + 3 < p.length; i += 2) { const ax = p[i], az = p[i + 1], dx = p[i + 2] - ax, dz = p[i + 3] - az, L2 = dx * dx + dz * dz; if (L2 < .01) continue;
        const u = Math.max(0, Math.min(1, ((ps.x - ax) * dx + (ps.z - az) * dz) / L2)), L = Math.sqrt(L2), nx = -dz / L, nz = dx / L;
        for (const off of [r.w / 2 + 1.2, -(r.w / 2 + 1.2), r.w / 2 + 2.5, -(r.w / 2 + 2.5)]) { const x = ax + dx * u + nx * off, z = az + dz * u + nz * off, d = Math.hypot(x - ps.x, z - ps.z); if (d < R) c.push([d, x, z]); } } }
    c.sort((a, b) => a[0] - b[0]); for (let k = 0; k < Math.min(c.length, 80); k++) if (!onRoadAt(c[k][1], c[k][2]) && exitOk(c[k][1], c[k][2])) return [c[k][1], c[k][2]]; } // the pavement beside the street
  const f = freeStreetPoint(ps.x, ps.z, 800); if (f) return f;
  return RIDE.from; } // nothing found: back where the ride began (a place the figure stood on)
function rideExit(msg) {
  if (!RIDE.on) return; const O = window.OEPNV, ps = RIDE.pose || { x: P.x, z: P.z, dx: 0, dz: 1, tun: false, cat: 'bus' };
  const q = ps.neo && ps.steht && window.HXNH && HXNH.steig(ps) || exitPoint(ps); RIDE.on = false; RIDE.key = null; rnxHide(); if (RNX.bt) RNX.bt.hidden = true; if (O) O.riding = null; rideGlow(null);
  P.x = q[0]; P.z = q[1]; P.y = q.length > 2 ? q[2] : setzH(q[0], q[1], ps.tun ? undefined : ps.y); P.vy = 0; P.speed = 0; P.ground = true; P.hop = null; player.visible = !egoAn();
  for (const id of ['bJump', 'bUse', 'bWheel', 'bRun']) $(id).hidden = false; $('stick').style.removeProperty('visibility');
  if (RIDE.cam && RIDE.cam !== camMode) setCam(RIDE.cam); toast(msg || 'Ausgestiegen', 1400); }
$('bCar').addEventListener('click', () => DRV.on ? leaveCar() : enterCar());
$('bJump').addEventListener('pointerdown', () => { DRV.hb = true; });
for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) $('bJump').addEventListener(ev, () => { DRV.hb = false; });
/* Runde 78: call a car - one appears on the nearest street right beside the figure (or next to it), ready to get in */
let CALLED = null;
function carNear(x, z, r) { for (const a of carTiles.values()) for (let i = 0; i < a.length; i += 6) if (a[i + 3] >= 0 && (a[i] - x) ** 2 + (a[i + 1] - z) ** 2 < r * r) return true; return false; }
function callCar() {
  if (DRV.on || !P.placed) return;
  /* Runde 292 (Munich Marienplatz: the car appeared in the pedestrian zone, once with a lamp post through its roof): the nearest street within
     14 m, else within 70 m (the figure walks there and gets in) - only then beside the figure, and never on a post or another object */
  let best = null, bd = 14;
  for (const R of [14, 70]) { if (best) break; bd = R;
  for (const t of tiles.values()) for (const r of t.roads || []) { if (r.k !== 'm' || r.a || r.w < 3) continue; const p = r.p;
    for (let i = 0; i + 3 < p.length; i += 2) { const ax = p[i], az = p[i + 1], dx = p[i + 2] - ax, dz = p[i + 3] - az, L2 = dx * dx + dz * dz; if (L2 < .01) continue;
      const u = Math.max(0, Math.min(1, ((P.x - ax) * dx + (P.z - az) * dz) / L2)), L = Math.sqrt(L2), nx = -dz / L, nz = dx / L;
      for (const sd of [1, -1]) { const off = Math.max(0, r.w / 2 - 1.3) * sd, x = ax + dx * u + nx * off, z = az + dz * u + nz * off, d = Math.hypot(x - P.x, z - P.z);
        if (d < bd && d > 1.8 && !buildingAt(x, z) && !(waterAt(x, z) && terrainH(x, z, P.y) < terrainH(x, z) + 1) && !carNear(x, z, 3) && !(objTop(x, z) > terrainH(x, z) + .3)) { bd = d; best = [x, z, Math.atan2(dx, dz) + (sd > 0 ? 0 : Math.PI)]; } } } } }
  if (!best) { const h = P.yaw + Math.PI / 2; for (const k of [1, -1, 2, -2]) { const x = P.x + Math.sin(h) * 2.6 * k, z = P.z + Math.cos(h) * 2.6 * k; let free = !buildingAt(x, z) && !carNear(x, z, 3);
      for (let a = -2.2; a <= 2.2 && free; a += 1.1) for (let b = -1; b <= 1 && free; b += 1) { const qx = x + Math.sin(P.yaw) * a + Math.cos(P.yaw) * b, qz = z + Math.cos(P.yaw) * a - Math.sin(P.yaw) * b; if (objTop(qx, qz) > terrainH(qx, qz) + .3) free = false; } /* no post, bench or kiosk under the body */
      if (free) { best = [x, z, P.yaw]; break; } } }
  if (!best) { toast('Hier ist kein Platz für ein Auto', 1400); return; }
  if (CALLED !== null && DRV.parked[CALLED + 3] >= 0) DRV.parked[CALLED + 3] = -1; // the car called before goes (only one at a time)
  parkMerk(best[0], best[1], P.y); CALLED = DRV.parked.length; DRV.parked.push(best[0], best[1], best[2], 1 + Math.floor(Math.random() * 4), Math.floor(Math.random() * 12), 0); setCarTile('drv', Float32Array.from(DRV.parked));
  // arrival: a quick white puff and a sound
  const puff = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 6), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: .8, depthWrite: false }));
  puff.position.set(best[0], terrainH(best[0], best[1]) + .8, best[1]); scene.add(puff); POPS2.push({ m: puff, t: 0 });
  snd.chest && snd.chest(); if (navigator.vibrate) try { navigator.vibrate(15); } catch (e) { }
  if (bd > 4) { Object.assign(GOCAR, { n: { a: carTiles.get('drv'), i: CALLED, key: 'drv', x: best[0], z: best[1] }, t: 0, best: 1e9, still: 0 }); showCarMark(GOCAR.n); } // a few steps away: walk there and get in
  else toast('Dein Auto ist da', 1000);
}
const POPS2 = [];
setInterval(() => { for (let i = POPS2.length - 1; i >= 0; i--) { const p = POPS2[i]; p.t += .03; const k = p.t / .35; p.m.scale.setScalar(1 + k * 2.2); p.m.material.opacity = Math.max(0, .8 * (1 - k)); if (k >= 1) { scene.remove(p.m); p.m.geometry.dispose(); p.m.material.dispose(); POPS2.splice(i, 1); } } }, 30);
$('bCall').addEventListener('click', callCar);
addEventListener('keydown', e => { if (e.target.tagName === 'INPUT') return; const k = e.key.toLowerCase();
  if (k === 'c' && !RIDE.on && !DRONE.on) { DRV.on ? leaveCar() : (DRV.near || DRV.jack) && enterCar(); }
  if (k === 'g' && DRV.on) openBig(true); });
// button visibility: next to a parked car, or always while driving
setInterval(() => {
  if (!started || DRV.on || RIDE.on) { $('bCar').hidden = !DRV.on; $('bCall').hidden = true; return; }
  DRV.near = nearestParked(4.5); DRV.jack = DRV.near ? null : stoppedTraffic(3.2); // Runde 130: a traffic car standing in front of the figure can be taken
  $('bCar').hidden = !(DRV.near || DRV.jack); $('bCall').hidden = !!(DRV.near || DRV.jack); $('bCar').setAttribute('aria-label', DRV.jack ? 'Auto kapern' : 'Einsteigen'); $('bCar').classList.toggle('jack', !!DRV.jack);
}, 250);

/* ------------------------------------------------------------ handling */
const CAR = { acc: 11, top: 42, brake: 22, rev: 7, revTop: 9, drag: .18, roll: .8, grip: 8, slideGrip: 1.6, steer: 2.5 };
// autopilot (Runde 54: "much faster and more aggressive"): twice the engine, half the drag, ~250 km/h, harder brakes, more grip
const AUTO = { acc: 2.2, top: 72, drag: .5, brake: 1.5, grip: 1.45 };
function carBlocked(x, z, h) { // four corners of the body against the house footprints
  if (DRV.on && TUN.segs.length && underground(x, z, DV.y)) return false; // in a tunnel: only its walls count (the trough-wall check)
  const L = DRV.car.len / 2 - .2, W = DRV.car.moto ? .4 : .85, fx = Math.sin(h), fz = Math.cos(h), rx = -fz, rz = fx;
  const solidCars = BOOMCFG.ramm === false; /* Runde 287: ramming switched off -> parked cars are walls */
  for (const [u, v] of [[L, W], [L, -W], [-L, W], [-L, -W], [L, 0]]) { const px = x + fx * u + rx * v, pz = z + fz * u + rz * v; if (buildingAt(px, pz, DV.y) /* Runde 723 (Koblenz: the road on the bridge was shut by the roofs below it) */ || waterAt(px, pz) || (solidCars && parkedAt(px, pz))) return true; }
  return false;
}
// on a motorway? (checked a few times a second): faster top speed there, by hand and on autopilot (Runde 76: "on the motorway even faster")
function motorwayAt(x, z) { for (const t of tiles.values()) for (const r of t.roads || []) { if (!r.a) continue; const p = r.p;
    for (let i = 0; i + 3 < p.length; i += 2) { const ax = p[i], az = p[i + 1], dx = p[i + 2] - ax, dz = p[i + 3] - az, L2 = dx * dx + dz * dz || 1, u = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / L2));
      if ((ax + dx * u - x) ** 2 + (az + dz * u - z) ** 2 < (r.w / 2 + 2.5) ** 2) return true; } } return false; }
setInterval(() => { DRV.mw = DRV.on && motorwayAt(DV.x, DV.z); }, 300);
const PKW = CAR, KRAD = Object.assign({}, CAR, { acc: 15, top: 48, rev: 2, revTop: 2, drag: .16, steer: 2.7, grip: 11, slideGrip: 3 }); // Runde 712: a motorcycle pulls harder, turns tighter, hardly reverses
function driveStep(dt, ix, iy) { const CAR = DRV.car.moto ? KRAD : PKW;
  let thr = -iy, st = -ix; // positive yaw turns left in this world (x east, z south), so right on the stick = negative
  if (sid === null) { thr = (keys.w || keys.arrowup ? 1 : 0) - (keys.s || keys.arrowdown ? 1 : 0); st = (keys.a || keys.arrowleft ? 1 : 0) - (keys.d || keys.arrowright ? 1 : 0); }
  let hb = DRV.hb || keys[' '];
  if (DRV.auto) { if (Math.abs(thr) > .25 || Math.abs(st) > .25) { stopAuto(); toast('Du fährst selbst', 1200); } else { const a = autoPilot(dt); thr = a[0]; st = a[1]; hb = a[2]; } }
  const fx = Math.sin(DV.h), fz = Math.cos(DV.h), rx = -fz, rz = fx; // forward, right
  let vF = DV.vx * fx + DV.vz * fz, vR = DV.vx * rx + DV.vz * rz;
  const sp = Math.abs(vF);
  if (!DRV.auto && window.HXLENK) st = HXLENK.schritt(dt, st, vF, DV, tiles); /* Runde 560: Lenkhilfe (lenkhilfe.js) */
  if (!DV.air) {
    // engine and brakes
    let aF = 0; const WG = window.WX ? WX.grip : 1; // Runde 141: wet road, snow, ice - less grip, longer braking, the wheels spin
    if (thr > 0) aF = vF < -0.5 ? CAR.brake * thr : CAR.acc * thr * (DRV.auto ? AUTO.acc : 1) * (DRV.mw ? 1.35 : 1) * (1 - Math.max(0, vF) / ((DRV.auto ? AUTO.top : CAR.top) * (DRV.mw ? 1.6 : 1))) * (vF < 8 ? 1.25 : 1);
    else if (thr < 0) aF = vF > 0.5 ? -CAR.brake * (DRV.auto ? AUTO.brake : 1) * -thr : -CAR.rev * -thr * (1 - Math.min(1, -vF / CAR.revTop));
    if (hb) aF -= Math.sign(vF) * Math.min(sp / dt, 6);
    if (WG < 1) aF *= (aF * vF < 0 ? .08 + .92 * WG * WG : .25 + .75 * WG); // braking / engine on a slippery road
    vF += aF * dt;
    vF -= vF * CAR.drag * (DRV.auto ? AUTO.drag : 1) * (DRV.mw ? .6 : 1) * dt + Math.sign(vF) * Math.min(Math.abs(vF), CAR.roll * dt * (thr === 0 ? 2.5 : 1));
    // steering: sharp at low speed, calmer at high speed, stronger with the handbrake (pivot)
    DV.steer += (st - DV.steer) * Math.min(1, dt * 10);
    const sAbs = Math.abs(vF), turn = DV.steer * CAR.steer * Math.min(1, sAbs / 5) * (1 - .45 * Math.min(1, sAbs / CAR.top)) * (hb ? 1.5 : 1) * Math.sign(vF || 1);
    DV.yawRate += (turn - DV.yawRate) * Math.min(1, dt * 8 * (.3 + .7 * WG)); // slippery: the car answers the wheel late
    // tyres: lateral grip; the rear lets go with the handbrake or when steering hard at speed -> drift
    const drift = hb || (!DRV.auto && Math.abs(DV.steer) > .75 && sAbs > 18 && thr > .3); // the autopilot drifts only on purpose (handbrake pulse)
    const grip = (drift ? CAR.slideGrip : CAR.grip * (DRV.auto ? AUTO.grip : 1)) * WG;
    vR *= Math.exp(-grip * dt);
    DV.slip = Math.min(1, Math.abs(vR) / 6);
    // a little forward push out of a drift (the counter-steer feeling)
    if (drift && thr > 0) vF += Math.abs(vR) * .15 * dt * 10;
  } else DV.slip = 0;
  // velocity stays in the world while the body turns: the next frame sees a sideways component -> the car slides (drift)
  DV.vx = fx * vF + rx * vR; DV.vz = fz * vF + rz * vR;
  { const nh = DV.h + DV.yawRate * dt; // turning must not swing the corners into a wall
    if (!carBlocked(DV.x, DV.z, DV.h) && carBlocked(DV.x, DV.z, nh)) DV.yawRate *= -.2; else DV.h = nh; }
  // move, bounce off houses
  const nx = DV.x + DV.vx * dt, nz = DV.z + DV.vz * dt;
  if ((terrainH(nx, nz, DV.y) > DV.y + 1.2 || railAt(nx + Math.sin(DV.h) * 2, nz + Math.cos(DV.h) * 2, DV.y) || railAt(nx, nz, DV.y)) && !DV.air) { const hit = Math.hypot(DV.vx, DV.vz); DV.vx *= -.3; DV.vz *= -.3; DV.shake = Math.min(1, DV.shake + hit / 20); if (hit > 6) snd.bump(hit); } // trough wall
  else if (!carBlocked(DV.x, DV.z, DV.h) && carBlocked(nx, nz, DV.h)) { // already touching a wall (turned into it): let it move out
    const hit = Math.hypot(DV.vx, DV.vz);
    if (!carBlocked(nx, DV.z, DV.h)) { DV.x = nx; DV.vz *= -.25; DV.vx *= .7; }
    else if (!carBlocked(DV.x, nz, DV.h)) { DV.z = nz; DV.vx *= -.25; DV.vz *= .7; }
    else { DV.vx *= -.3; DV.vz *= -.3; }
    DV.shake = Math.min(1, DV.shake + hit / 20); if (hit > 6) snd.bump(hit);
  } else { DV.x = nx; DV.z = nz; }
  // rally reset: pressing gas or reverse for 2.5 s without getting anywhere puts the car back on the nearest street
  if (Math.abs(thr) > .5 && Math.hypot(DV.vx, DV.vz) < 1.5 && !DRV.auto) DV.push = (DV.push || 0) + dt; else DV.push = 0;
  if (DV.push > 2.5) { const f = freeStreetPoint(DV.x, DV.z, 250); if (f) { DV.x = f[0]; DV.z = f[1]; DV.y = DV.gPrev = setzH(f[0], f[1]); DV.vx = DV.vz = DV.vy = 0; DV.yawRate = 0; DV.safe = null; toast('Zurück auf die Straße', 1400); } DV.push = 0; }
  // safety net (phone test: driven into a wall, then stuck): remember the last free pose, go back to it when stuck inside a house
  if (!carBlocked(DV.x, DV.z, DV.h)) { DV.safe = [DV.x, DV.z, DV.h]; DV.stuck = 0; }
  else if ((DV.stuck = (DV.stuck || 0) + dt) > .25 && DV.safe) { [DV.x, DV.z, DV.h] = DV.safe; DV.vx *= -.2; DV.vz *= -.2; DV.yawRate = 0; DV.stuck = 0; }
  // ground and air: driving fast over a crest lifts the car off
  /* Runde 86 (phone, OWD at 196 km/h: the car flew high over the road): the ground's height change per frame was taken as the car's
     vertical speed - a 1.6 m step in one frame meant 100 m/s upwards, and the next crest launched it. Now the car takes at most the
     vertical speed of a 12 % grade (a step is a jolt, not a catapult) and only leaves the ground when it falls away by more than 0.4 m */
  const g = terrainH(DV.x, DV.z, DV.y), gStep = g - DV.gPrev, gVel = Math.max(-.12 * sp - 1, Math.min(.12 * sp + 1, gStep / Math.max(dt, 1e-3))); DV.gPrev = g;
  if (!DV.air && Math.abs(gStep) > .45) { DV.shake = Math.min(1, DV.shake + Math.abs(gStep) / 4); DV.dip = Math.min(.12, Math.abs(gStep) * .05); }
  if (!DV.air) { DV.y = g; DV.vy = gVel; const ahead = terrainH(DV.x + DV.vx * dt * 2, DV.z + DV.vz * dt * 2, DV.y); if (ahead < DV.y + DV.vy * dt * 2 - .4 && sp > 14) DV.air = true; }
  if (DV.air) { DV.vy -= 22 * dt; DV.y += DV.vy * dt; if (DV.y <= g) { const land = -DV.vy; DV.y = g; DV.air = false; DV.dip = Math.min(.12, land * .015); DV.shake = Math.min(1, DV.shake + land / 25); if (land > 5) snd.bump(land); } }
  // body: lean in corners, dip under braking, squat under throttle (smoothed)
  const latAcc = vF * DV.yawRate, lonAcc = thr * (vF >= 0 ? 1 : -1);
  if (DRV.car.moto) DV.lean += (Math.max(-.68, Math.min(.68, -Math.atan(latAcc * .7 / 9.8))) - DV.lean) * Math.min(1, dt * 5); /* Runde 712: into the bend */ else DV.lean += (Math.max(-.12, Math.min(.12, -latAcc * .006)) - DV.lean) * Math.min(1, dt * 6);
  DV.dip += (Math.max(-.06, Math.min(.06, -lonAcc * .04)) - DV.dip) * Math.min(1, dt * 5);
  DV.shake *= Math.exp(-dt * 6);
  if (window.HXSTOSS) HXSTOSS.schritt(dt, thr); /* Runde 717: hits the moving traffic (zusammenstoss.js) */
  // the world follows the car (tiles, occlusion, map)
  P.x = DV.x; P.z = DV.z; P.y = DV.y; P.yaw = DV.h; P.speed = vF; P.ground = !DV.air;
  DV.brk = !!(hb || (thr < -.05 && vF > .5) || (thr > .05 && vF < -.5)); // braking (or the handbrake)
  ramCheck(vF); placeCarMesh(); updateCarLights(dt, vF);
  const kmh = Math.round(Math.abs(vF) * 3.6); $('kmh').textContent = kmh;
  snd.update(Math.abs(vF), thr, DV.slip, DV.air);
  if (DV.slip > .45 && !DV.air && sp > 4) skid();
}

/* ------------------------------------------------------------ ramming (Runde 57)
   The driven car is the stronger one: a parked car it hits is knocked away (impulse from the impact, spinning, bouncing),
   gets a super-low-poly damage model (body dented on the side that was hit, roof squashed, paint darker), flies for ~3 s and
   disappears (geometry freed). Impact: short hit-stop, camera shake, debris and sparks, a crunch; the driven car loses some speed. */
const RAMG = { ver: -1, g: new Map() }, WRECKS = [], WRECK_MAX = 9;
function ramGrid() { if (RAMG.ver === carVer) return; RAMG.ver = carVer; RAMG.g.clear();
  for (const a of carTiles.values()) for (let i = 0; i < a.length; i += 6) { if (a[i + 3] < 0 || a[i + 3] >= 8) continue; const k = Math.floor(a[i] / 8) * 100003 + Math.floor(a[i + 1] / 8); let l = RAMG.g.get(k); if (!l) RAMG.g.set(k, l = []); l.push(a, i); } }
const DEB_N = 90; let debMesh = null; const DEB = [];
function debris(x, y, z, vx, vz, col, n, spark) {
  if (!debMesh) { debMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial({ color: 0xffffff }), DEB_N); debMesh.frustumCulled = false; debMesh.count = 0;
    debMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(DEB_N * 3), 3); scene.add(debMesh); }
  for (let k = 0; k < n; k++) { if (DEB.length >= DEB_N) DEB.shift(); const a = Math.random() * Math.PI * 2, s = 2 + Math.random() * 6;
    DEB.push({ x, y: y + .6 + Math.random() * .6, z, vx: vx * .6 + Math.cos(a) * s, vy: 2 + Math.random() * 6, vz: vz * .6 + Math.sin(a) * s, r: Math.random() * 6, life: spark ? .35 + Math.random() * .3 : .9 + Math.random() * .6,
      size: spark ? .09 : .14 + Math.random() * .22, c: spark ? [1, .85 - Math.random() * .3, .3] : (Math.random() < .3 ? [.15, .17, .2] : Math.random() < .2 ? [.75, .85, .9] : col) }); } }
function crunch(v) { snd.bump(v * 1.6); snd.crash && snd.crash(v); }
/* Runde 287: a point inside a parked car (its body 4.3 x 1.9 m) */
function parkedAt(x, z) { ramGrid(); const ix = Math.floor(x / 8), iz = Math.floor(z / 8);
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const l = RAMG.g.get((ix + a) * 100003 + iz + b); if (!l) continue;
    for (let q = 0; q < l.length; q += 2) { const arr = l[q], i = l[q + 1]; if (arr[i + 3] < 0) continue; const px = x - arr[i], pz = z - arr[i + 1], sx = Math.sin(arr[i + 2]), sz = Math.cos(arr[i + 2]);
      if (Math.abs(px * sx + pz * sz) < 2.15 && Math.abs(px * sz - pz * sx) < .95) return true; } }
  return false; }
function ramCheck(vF) {
  if (!DRV.on || !DRV.car || Math.abs(vF) < 2 || BOOMCFG.ramm === false || BOOMCFG.ramm === 'durch') return; ramGrid(); /* Runde 288: 'durch' = no collision at all */
  const fx = Math.sin(DV.h), fz = Math.cos(DV.h), rx = Math.cos(DV.h), rz = -Math.sin(DV.h), L = DRV.car.len / 2, ix = Math.floor(DV.x / 8), iz = Math.floor(DV.z / 8);
  const probe = [[L, .85], [L, -.85], [L, 0], [0, .9], [0, -.9], [-L, .85], [-L, -.85]];
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const l = RAMG.g.get((ix + a) * 100003 + iz + b); if (!l) continue;
    for (let q = 0; q < l.length; q += 2) { const arr = l[q], i = l[q + 1]; if (arr[i + 3] < 0) continue; const cx = arr[i], cz = arr[i + 1], h = arr[i + 2], sx = Math.sin(h), sz = Math.cos(h);
      if (Math.hypot(cx - DV.x, cz - DV.z) > L + 3) continue;
      let hit = false; for (const [u, v] of probe) { const px = DV.x + fx * u + rx * v - cx, pz = DV.z + fz * u + rz * v - cz; if (Math.abs(px * sx + pz * sz) < 2.15 && Math.abs(px * sz - pz * sx) < .95) { hit = true; break; } }
      if (!hit) continue;
      /* Runde 287 (Nutzer: only touching a corner should not count, a real hit - head-on or rammed with the side - should): how fast we move
         TOWARDS the other car's middle. Passing by and catching a corner is mostly sideways to that line -> the car glances off and drives on;
         going at it (head-on, or sliding into it sideways) -> a hit. Settings -> Fahren 'Ecken nur streifen' */
      if (BOOMCFG.graze !== false) { const ex = cx - DV.x, ez = cz - DV.z, lt = ex * rx + ez * rz, side = Math.sign(lt) || 1, vLat = (DV.vx * rx + DV.vz * rz) * side, sp = Math.hypot(DV.vx, DV.vz);
        /* overlap across our direction: the other car's middle more than 1.3 m to the side = only an edge (< ~0.5 m) touches; sliding into it
           sideways faster than 3 m/s (or a third of the speed) = rammed with the side */
        if (Math.abs(lt) > 1.3 && vLat < Math.max(3, sp * .33)) { const a = Math.max(0, vLat) * 1.2; DV.vx -= rx * side * a; DV.vz -= rz * side * a; DV.x -= rx * side * .06; DV.z -= rz * side * .06; DV.shake = Math.min(1, (DV.shake || 0) + .04); BOOMCFG.nStreif = (BOOMCFG.nStreif || 0) + 1; continue; } }
      knock(arr, i, vF); } } }
function knock(arr, i, vF, src) { /* Runde 193: src = what hit it (a flying wreck, a blast); none = our car */
  const S = src || DV, type = arr[i + 3] | 0, colour = arr[i + 4] | 0, cx = arr[i], cz = arr[i + 1], h = arr[i + 2]; if (arr.fz === undefined) { arr[i + 3] = -1; carDirty = true; carVer++; }
  const sp = Math.abs(vF), dvx = S.vx, dvz = S.vz, dl = Math.hypot(dvx, dvz) || 1;
  let nx = cx - S.x, nz = cz - S.z; const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;
  // the knocked car: mostly along our motion, partly away from our centre; faster the harder the hit (we are heavier)
  const kx = (dvx / dl) * .75 + nx * .45, kz = (dvz / dl) * .75 + nz * .45, kl = Math.hypot(kx, kz) || 1, ks = (sp * 1.15 + 2) * BOOMCFG.fling;
  const pf = arr.fz !== undefined ? arr.fz : parkFz(arr, i), PV = pf >= 0 ? HXFZ.build()[pf] : null, geo = (PV ? PV.geo : carMeshes[type].geometry).clone(), pos = geo.attributes.position, sev = Math.min(1, sp / 25);
  // damage: the side facing the impact pushed in, roof squashed, a little crumple everywhere (super low poly: just move the corners)
  const ix = -(kx / kl), iz = -(kz / kl), lx = ix * Math.cos(h) - iz * Math.sin(h), lz = ix * Math.sin(h) + iz * Math.cos(h); // impact direction in the car's frame
  for (let v = 0; v < pos.count; v++) { const x = pos.getX(v), y = pos.getY(v), z = pos.getZ(v), side = (x * lx + z * lz) / (Math.hypot(x, z) || 1);
    const dent = side > .3 ? (side - .3) * .55 * sev : 0; pos.setXYZ(v, x - lx * dent + (Math.random() - .5) * .08 * sev, y * (y > 1 ? 1 - .25 * sev : 1) + (Math.random() - .5) * .05 * sev, z - lz * dent + (Math.random() - .5) * .08 * sev); }
  pos.needsUpdate = true; geo.computeVertexNormals();
  geo.setAttribute('iCol', new THREE.InstancedBufferAttribute(new Float32Array(3), 3)); geo.setAttribute('iVar', new THREE.InstancedBufferAttribute(new Float32Array([-1]), 1));
  const c = arr.col || CAR_COLOURS[colour] || CAR_COLOURS[0]; if (arr.fz !== undefined && !arr.col) geo.attributes.iCol.setXYZ(0, -1, 0, 0); else geo.attributes.iCol.setXYZ(0, c.r * .72, c.g * .72, c.b * .72);
  const m = new THREE.InstancedMesh(geo, PV && PV.mat || carMat, 1); m.frustumCulled = false; scene.add(m);
  if (WRECKS.length >= WRECK_MAX) killWreck(WRECKS.shift());
  WRECKS.push({ m, x: cx, y: terrainH(cx, cz), z: cz, h, vx: kx / kl * ks, vz: kz / kl * ks, vy: (2.5 + sp * .22) * Math.sqrt(BOOMCFG.fling), wy: (Math.random() - .5) * sp * .35, rx: 0, rz: 0, wx: (Math.random() - .5) * sp * .12, wz: (Math.random() - .5) * sp * .18, t: 0, boom: Math.random() < BOOMCFG.share, burn: 0 });
  // impact on us: stronger car, but it costs speed; hit-stop, shake, debris, sparks, sound
  /* Runde 193 (phone: ramming made the drive stutter): no hit-stop any more and hardly any speed lost - we just plough on; a jolt and the shake stay */
  if (!src) { BOOMCFG.nRamm = (BOOMCFG.nRamm || 0) + 1; BOOMCFG.lastRamm = { x: cx, z: cz, sp }; } /* Runde 287: count for the autopilot test */
  if (!src) { const r = BOOMCFG.recoil, f = 1 - .03 * r * r; DV.vx *= f; DV.vz *= f; DV.yawRate += (Math.random() - .5) * .25 * r * r; DV.shake = Math.min(1, DV.shake + (.25 + sp / 50) * r); } /* Runde 194: recoil 0-2 (1 = 3 % slower, 2 = 12 % and a twist) */
  const px = (cx + S.x) / 2, pz = (cz + S.z) / 2, py = terrainH(px, pz);
  debris(px, py, pz, kx / kl * ks, kz / kl * ks, [c.r, c.g, c.b], 10 + Math.min(14, sp | 0), false); debris(px, py, pz, dvx * .3, dvz * .3, null, 12, true);
  crunch(sp);
}
/* Runde 717: a vehicle of the moving traffic is hit hard: the same as for a parked one */
function knockFz(c, sp) { const a = [c.x, c.z, c.h, 0, 0, 0]; a.fz = c.type; a.col = c.col; knock(a, 0, sp, { x: DV.x, z: DV.z, vx: DV.vx, vz: DV.vz }); }
function killWreck(w) { w.dead = 1; scene.remove(w.m); w.m.geometry.dispose(); }
/* Runde 193: wrecks that explode. Each knocked car rolls once (share in the settings, default 10 %) whether it explodes when it hits
   something else - a house, another car, another wreck or the ground after a high flight. The explosion is made of sprites: camera-facing
   quads in two instanced draws (fire additive, smoke normal), from a pixel atlas of 6 puff shapes drawn at random at start-up, plus a
   glow and a ring. Every blast is different: power, palette (yellow-white, orange, red), number of puffs, 0-3 delayed after-blasts
   at random offsets, smoke tone, sparks, dark chunks, a flat shock ring on the ground. The wreck chars, jumps, burns on for a few seconds
   and pushes nearby cars away (they roll their own chance - a chain is possible, rarely). */
/* Runde 194: the ramming can be tuned in Settings -> Fahren (saved as hx.ramm): share of exploding cars (0 = never), blast power,
   how far rammed cars fly, how much a hit shakes and slows our own car, and whether a blast throws the cars around it (chain). */
const RAMM_D = { share: .1, power: 1, fling: 1, recoil: 1, chain: true, ramm: true, graze: true }; /* Runde 287: ramm on/off (off: parked cars are solid) */
const BOOMCFG = Object.assign({}, RAMM_D); try { const o = JSON.parse(localStorage.getItem('hx.ramm') || 'null'); if (o) Object.assign(BOOMCFG, o); else { const v = localStorage.getItem('hx.boom'); if (v !== null && !isNaN(+v)) BOOMCFG.share = +v; } } catch (e) { }
window.HXBOOM = BOOMCFG;
{ const box = document.querySelector('details.grp[data-g="fahren"] .grpb'); if (box) { const save = () => { try { localStorage.setItem('hx.ramm', JSON.stringify({ share: BOOMCFG.share, power: BOOMCFG.power, fling: BOOMCFG.fling, recoil: BOOMCFG.recoil, chain: BOOMCFG.chain, ramm: BOOMCFG.ramm, graze: BOOMCFG.graze })); } catch (e) { } }, inputs = [];
  box.innerHTML = '<p class="small">Rammen von geparkten Autos.</p>';
  /* Runde 287 (Nutzer: fewer parked cars overall, switchable and adjustable): how many parked cars stand (0 = none, cars.js PARKD), and
     ramming on/off - off, parked cars are solid like walls */
  { const row = document.createElement('div'); row.className = 'row'; row.innerHTML = '<span>Geparkte Autos</span><span class="rv"><input type="range" min="0" max="1" step=".05" aria-label="Wie viele geparkte Autos am Straßenrand stehen"> <span class="tv"></span></span>';
    const r = row.querySelector('input'), l = row.querySelector('.tv'), show = () => { l.textContent = +r.value === 0 ? 'keine' : Math.round(r.value * 100) + ' %'; };
    r.value = PARKD.v; show(); r.addEventListener('input', show); r.addEventListener('change', () => setParkDensity(+r.value)); box.appendChild(row); }
  /* Runde 288 (Nutzer: also the option that parked cars have no collision at all): what happens when the car touches a parked one */
  const tgR = document.createElement('div'); tgR.className = 'row'; tgR.innerHTML = '<span>Geparkte Autos beim Fahren</span><select aria-label="Was bei Berührung mit geparkten Autos passiert"><option value="ram">rammen</option><option value="fest">feste Hindernisse</option><option value="durch">keine Kollision (durchfahren)</option></select>';
  const selR = tgR.querySelector('select'), cbR = { get checked() { return selR.value === 'ram'; } }; selR.value = BOOMCFG.ramm === false ? 'fest' : BOOMCFG.ramm === 'durch' ? 'durch' : 'ram';
  box.appendChild(tgR);
  const tgG = document.createElement('label'); tgG.className = 'tog'; tgG.innerHTML = '<input type="checkbox"> Ecken nur streifen (nur frontal oder seitlich voll drauf ist ein Treffer)'; const cbG = tgG.querySelector('input'); cbG.checked = BOOMCFG.graze !== false;
  cbG.addEventListener('change', () => { BOOMCFG.graze = cbG.checked; save(); }); box.appendChild(tgG);
  const ROWS = [['share', 'Autos, die beim Aufprall explodieren', 0, 1, .05, v => v === 0 ? 'aus' : Math.round(v * 100) + ' %'],
    ['power', 'Stärke der Explosionen', .4, 2, .1, v => Math.round(v * 100) + ' %'],
    ['fling', 'Wie weit gerammte Autos fliegen', .4, 2.5, .1, v => Math.round(v * 100) + ' %'],
    ['recoil', 'Rückstoß aufs eigene Auto (Bremsen, Wackeln)', 0, 2, .1, v => v === 0 ? 'keiner' : Math.round(v * 100) + ' %']];
  for (const [k, name, a, b, st, fmt] of ROWS) { const row = document.createElement('div'); row.className = 'row';
    row.innerHTML = '<span></span><span class="rv"><input type="range"> <span class="tv"></span></span>'; row.firstChild.textContent = name;
    const r = row.querySelector('input'), l = row.querySelector('.tv'); r.min = a; r.max = b; r.step = st; r.value = BOOMCFG[k]; r.setAttribute('aria-label', name);
    const show = () => { l.textContent = fmt(+r.value); }; show(); r.addEventListener('input', () => { BOOMCFG[k] = +r.value; show(); save(); }); inputs.push([k, r, show]); box.appendChild(row); }
  const tg = document.createElement('label'); tg.className = 'tog'; tg.innerHTML = '<input type="checkbox"> Kettenreaktion (Explosion schleudert Autos daneben weg)'; const cb = tg.querySelector('input'); cb.checked = !!BOOMCFG.chain;
  cb.addEventListener('change', () => { BOOMCFG.chain = cb.checked; save(); }); box.appendChild(tg);
  const showR = () => { for (const [, r] of inputs) r.disabled = !cbR.checked; cb.disabled = !cbR.checked; cbG.disabled = !cbR.checked; }; showR();
  selR.addEventListener('change', () => { BOOMCFG.ramm = selR.value === 'ram' ? true : selR.value === 'fest' ? false : 'durch'; showR(); save(); });
  const rs = document.createElement('div'); rs.className = 'row'; rs.innerHTML = '<button class="pl" type="button">Standard</button>';
  rs.querySelector('button').addEventListener('click', () => { Object.assign(BOOMCFG, RAMM_D); for (const [k, r, show] of inputs) { r.value = BOOMCFG[k]; show(); } cb.checked = BOOMCFG.chain; selR.value = 'ram'; cbG.checked = BOOMCFG.graze; showR(); save(); }); box.appendChild(rs); } }
const FX = { fire: null, smoke: null, ring: null, P: [], Q: [], R: [], todo: [] }, FX_F = 220, FX_S = 140;
function fxAtlas() { if (fxAtlas.t) return fxAtlas.t; const c = document.createElement('canvas'); c.width = 256; c.height = 32; const g = c.getContext('2d'), im = g.createImageData(256, 32);
  for (let k = 0; k < 8; k++) { const blobs = []; const nb = 4 + Math.floor(Math.random() * 4);
    for (let b = 0; b < nb; b++) { const a = Math.random() * 6.283, r = Math.random() * 6; blobs.push([16 + Math.cos(a) * r, 16 + Math.sin(a) * r, 5 + Math.random() * 6]); }
    for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) { let a = 0, sh = 0; const dx = x + .5 - 16, dy = y + .5 - 16, rr = Math.hypot(dx, dy);
      if (k < 6) { for (const [bx, by, br] of blobs) { const d = Math.hypot(x + .5 - bx, y + .5 - by) / br; if (d < 1) { a = Math.max(a, 1 - d * d); sh = Math.max(sh, (by - y) / br); } }
        a = a > .55 ? 1 : a > .3 ? .7 : a > .12 ? .38 : 0; sh = sh > .35 ? 1 : sh > -.2 ? .78 : .58; } // stepped alpha and two-tone shading: pixel puffs, lit from above
      else if (k === 6) { a = Math.max(0, 1 - rr / 15.5); a = a * a; sh = 1; } // soft glow (flash, embers)
      else { const d = Math.abs(rr - 13) / 2.5; a = d < 1 ? (d < .5 ? 1 : .5) : 0; sh = 1; } // ring
      const o = (y * 256 + k * 32 + x) * 4; im.data[o] = Math.round(sh * 255); im.data[o + 1] = im.data[o + 2] = 255; im.data[o + 3] = Math.round(a * 255); } }
  g.putImageData(im, 0, 0); const t = new THREE.CanvasTexture(c); t.magFilter = t.minFilter = THREE.NearestFilter; t.generateMipmaps = false; return fxAtlas.t = t; }
function fxMesh(n, add) { const base = new THREE.PlaneGeometry(1, 1), geo = new THREE.InstancedBufferGeometry(); geo.index = base.index; geo.setAttribute('position', base.attributes.position); geo.setAttribute('uv', base.attributes.uv);
  geo.setAttribute('iP', new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4)); geo.setAttribute('iC', new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4)); geo.setAttribute('iR', new THREE.InstancedBufferAttribute(new Float32Array(n * 2), 2)); geo.instanceCount = 0;
  const mat = new THREE.ShaderMaterial({ uniforms: { map: { value: fxAtlas() } }, transparent: true, depthWrite: false, blending: add ? THREE.AdditiveBlending : THREE.NormalBlending,
    vertexShader: 'attribute vec4 iP; attribute vec4 iC; attribute vec2 iR; varying vec2 vUv; varying vec4 vC; void main() { vec4 mv = modelViewMatrix * vec4(iP.xyz, 1.0); float c = cos(iR.x), s = sin(iR.x); vec2 q = position.xy * iP.w; mv.xy += vec2(c * q.x - s * q.y, s * q.x + c * q.y); gl_Position = projectionMatrix * mv; vUv = vec2((uv.x + iR.y) / 8.0, uv.y); vC = iC; }',
    fragmentShader: add ? 'uniform sampler2D map; varying vec2 vUv; varying vec4 vC; void main() { vec4 t = texture2D(map, vUv); float a = t.a * vC.a; if (a < .01) discard; gl_FragColor = vec4(vC.rgb * (.75 + .25 * t.r), a); }'
                        : 'uniform sampler2D map; varying vec2 vUv; varying vec4 vC; void main() { vec4 t = texture2D(map, vUv); float a = t.a * vC.a; if (a < .03) discard; gl_FragColor = vec4(vC.rgb * (.6 + .5 * t.r), a); }' });
  const m = new THREE.Mesh(geo, mat); m.frustumCulled = false; m.renderOrder = add ? 6 : 5; scene.add(m); return m; }
const FIREPAL = [[[1, 1, .85], [1, .78, .25], [.9, .3, .05]], [[1, .92, .6], [1, .5, .1], [.75, .15, .04]], [[1, .85, .7], [.95, .38, .12], [.55, .08, .05]], [[1, 1, .95], [1, .68, .3], [.8, .25, .1]]];
function fxPart(fire, o) { const L = fire ? FX.P : FX.Q, N = fire ? FX_F : FX_S; if (L.length >= N) L.shift(); L.push(o); }
// one blast: power .5-1.5 scales size and count
function blast(x, y, z, pw, pal, smokeC) {
  const nF = Math.round((14 + Math.random() * 14) * pw), nS = Math.round((7 + Math.random() * 8) * pw), up = .6 + Math.random() * .9;
  fxPart(true, { x, y: y + 1, z, vx: 0, vy: 0, vz: 0, s0: 3 * pw, s1: 7 * pw, L: .14 + Math.random() * .06, t: 0, rot: 0, wr: 0, tex: 6, pal: [[1, 1, 1], [1, .9, .6], [1, .7, .3]], g: 0, a0: .7 }); // flash
  for (let i = 0; i < nF; i++) { const a = Math.random() * 6.283, e = Math.random() * 1.2 - .1, s = (3 + Math.random() * 9) * pw;
    fxPart(true, { x: x + Math.cos(a) * .5, y: y + .6 + Math.random() * .8, z: z + Math.sin(a) * .5, vx: Math.cos(a) * Math.cos(e) * s, vy: Math.sin(e) * s * up + 2, vz: Math.sin(a) * Math.cos(e) * s,
      s0: (.8 + Math.random() * 1.2) * pw, s1: (2 + Math.random() * 2.5) * pw, L: .45 + Math.random() * .7, t: -Math.random() * .08, rot: Math.random() * 6.283, wr: (Math.random() - .5) * 4, tex: Math.floor(Math.random() * 6), pal, g: -3, drag: 3.2, a0: .42 + Math.random() * .2 }); }
  for (let i = 0; i < nS; i++) { const a = Math.random() * 6.283, s = (1 + Math.random() * 3) * pw, k = .7 + Math.random() * .5;
    fxPart(false, { x: x + Math.cos(a) * .8, y: y + 1 + Math.random(), z: z + Math.sin(a) * .8, vx: Math.cos(a) * s, vy: 2.5 + Math.random() * 3.5 * up, vz: Math.sin(a) * s,
      s0: (1.2 + Math.random()) * pw, s1: (4 + Math.random() * 4) * pw, L: 1.6 + Math.random() * 2.2, t: -.12 - Math.random() * .35, rot: Math.random() * 6.283, wr: (Math.random() - .5) * 1.2, tex: Math.floor(Math.random() * 6),
      c: [smokeC[0] * k, smokeC[1] * k, smokeC[2] * k], g: 1.2, drag: 1.6, a0: .55 + Math.random() * .3 }); }
  for (let i = 0; i < 8 * pw; i++) { const a = Math.random() * 6.283, s = 5 + Math.random() * 10; // embers: small glowing bits on arcs
    fxPart(true, { x, y: y + 1, z, vx: Math.cos(a) * s, vy: 4 + Math.random() * 9, vz: Math.sin(a) * s, s0: .25, s1: .12, L: .6 + Math.random() * .9, t: 0, rot: 0, wr: 0, tex: 6, pal: [[1, .95, .6], [1, .6, .2], [.8, .2, .05]], g: -18, drag: .4, a0: 1 }); }
  debris(x, y, z, 0, 0, null, Math.round(10 * pw), true); debris(x, y, z, 0, 0, [.08, .07, .07], Math.round(8 * pw), false);
}
function explode(x, y, z, pw) { pw *= BOOMCFG.power; window.HXSTAT && HXSTAT.add('explosion');
  if (!FX.fire) { FX.fire = fxMesh(FX_F, true); FX.smoke = fxMesh(FX_S, false); }
  const pal = FIREPAL[Math.floor(Math.random() * FIREPAL.length)], sm = Math.random() < .5 ? [.16, .15, .15] : Math.random() < .5 ? [.22, .19, .16] : [.11, .11, .12];
  blast(x, y, z, pw, pal, sm);
  const n = Math.random() < .25 ? 0 : 1 + Math.floor(Math.random() * 3); // after-blasts: tank, tyres, a second cloud
  for (let i = 0; i < n; i++) { const a = Math.random() * 6.283, r = .8 + Math.random() * 2.2; FX.todo.push({ t: .08 + Math.random() * .5 + i * .12, x: x + Math.cos(a) * r, y: y + Math.random() * 1.2, z: z + Math.sin(a) * r, pw: pw * (.35 + Math.random() * .4), pal, sm }); }
  { const geo = new THREE.RingGeometry(.86, 1, 20, 1), m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0xffd9a0, transparent: true, opacity: .55, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
    m.rotation.x = -Math.PI / 2; m.position.set(x, terrainH(x, z) + .15, z); m.renderOrder = 6; scene.add(m); FX.R.push({ m, t: 0, L: .45 + Math.random() * .2, r: (7 + Math.random() * 5) * pw }); }
  const dP = Math.hypot(x - (DRV.on ? DV.x : P.x), z - (DRV.on ? DV.z : P.z));
  if (DRV.on && dP < 40) DV.shake = Math.min(1, DV.shake + (1 - dP / 40) * .8);
  if (!FX.mute) snd.boom(pw, dP); /* Runde 380: TNT brings its own, deeper bang */
  // the blast pushes parked cars close by away (they roll their own chance to blow up too)
  if (!BOOMCFG.chain) return; const BR = 5.5 * Math.sqrt(BOOMCFG.power); ramGrid(); const ix = Math.floor(x / 8), iz = Math.floor(z / 8);
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const l = RAMG.g.get((ix + a) * 100003 + iz + b); if (!l) continue;
    for (let q = 0; q < l.length; q += 2) { const arr = l[q], i = l[q + 1]; if (arr[i + 3] < 0) continue; const d = Math.hypot(arr[i] - x, arr[i + 1] - z); if (d > BR || d < .01) continue;
      knock(arr, i, 9 + (BR - d) * 2, { x, z, vx: (arr[i] - x) / d * 6, vz: (arr[i + 1] - z) / d * 6 }); } }
}
function wreckHit(w, s, why) { if (!w.boom || w.burn || s < 3.5) return; w.why = why; w.burn = 3.5 + Math.random() * 3; w.t = 0;
  const c = w.m.geometry.attributes.iCol; c.setXYZ(0, .1, .09, .085); c.needsUpdate = true; // charred
  w.vy = Math.max(w.vy, 0) + 5 + Math.random() * 5; w.wx += (Math.random() - .5) * 5; w.wz += (Math.random() - .5) * 6; w.wy += (Math.random() - .5) * 4;
  explode(w.x, w.y, w.z, .8 + Math.random() * .6); }
BOOMCFG.explode = (x, z, pw) => explode(x, terrainH(x, z), z, pw || 1); /* test hooks */
/* Runde 378: the blast for other modules (TNT in tnt.js): the car explosion's sprites and sound, and every parked car within r flung away
   (wrecks with the car's own chance to burn); carAt finds a parked car to put something on */
window.HXBOOM = {
  explode: (x, y, z, pw, mute) => { FX.mute = !!mute; try { explode(x, y, z, pw); } finally { FX.mute = false; } },
  knockNear(x, z, r, pw) { ramGrid(); const ix = Math.floor(x / 8), iz = Math.floor(z / 8), n = Math.ceil(r / 8); let k = 0;
    for (let a = -n; a <= n; a++) for (let b = -n; b <= n; b++) { const l = RAMG.g.get((ix + a) * 100003 + iz + b); if (!l) continue;
      for (let q = 0; q < l.length; q += 2) { const arr = l[q], i = l[q + 1]; if (arr[i + 3] < 0) continue; const d = Math.hypot(arr[i] - x, arr[i + 1] - z); if (d > r) continue; const dd = d || .1;
        knock(arr, i, (14 + (r - d) * 3) * (pw || 1), { x, z, vx: (arr[i] - x) / dd * 9, vz: (arr[i + 1] - z) / dd * 9 }); const w = WRECKS[WRECKS.length - 1]; if (w && d < r * .6) { w.boom = true; wreckHit(w, 9, 'tnt'); } k++; } } return k; },
  /* Runde 617: the ring of the fire nova - up to max parked cars within r1 catch fire where they stand (the nearest first) */
  zuendeRing(x, z, r1, max) { if (max <= 0) return 0; ramGrid(); const ix = Math.floor(x / 8), iz = Math.floor(z / 8), n = Math.ceil(r1 / 8), L = [];
    for (let a = -n; a <= n; a++) for (let b = -n; b <= n; b++) { const l = RAMG.g.get((ix + a) * 100003 + iz + b); if (l) for (let q = 0; q < l.length; q += 2) { const arr = l[q], i = l[q + 1]; if (arr[i + 3] < 0) continue; const d = Math.hypot(arr[i] - x, arr[i + 1] - z); if (d < r1) L.push([d, arr, i]); } }
    L.sort((a, b) => a[0] - b[0]); let k = 0; for (const [d, arr, i] of L) { if (k >= max) break; knock(arr, i, 3, { x, z, vx: (arr[i] - x) / (d || 1) * 2, vz: (arr[i + 1] - z) / (d || 1) * 2 }); const w = WRECKS[WRECKS.length - 1]; if (w) { w.boom = true; wreckHit(w, 9, 'zauber'); } k++; } return k; },
  carAt(x, z, r) { ramGrid(); const l = RAMG.g.get(Math.floor(x / 8) * 100003 + Math.floor(z / 8)); let best = null, bd = r; for (const L of [l]) if (L) for (let q = 0; q < L.length; q += 2) { const arr = L[q], i = L[q + 1]; if (arr[i + 3] < 0) continue; const d = Math.hypot(arr[i] - x, arr[i + 1] - z); if (d < bd) { bd = d; best = { arr, i, x: arr[i], z: arr[i + 1] }; } } return best; } };
if (window.HXWAFFEN) HXWAFFEN.toast = toast;
BOOMCFG.ram = (x, z, dx, dz, sp) => { ramGrid(); let best = null, bd = 1e9; for (const l of RAMG.g.values()) for (let q = 0; q < l.length; q += 2) { const arr = l[q], i = l[q + 1]; if (arr[i + 3] < 0) continue; const d = Math.hypot(arr[i] - x, arr[i + 1] - z); if (d < bd) { bd = d; best = [arr, i]; } }
  if (!best) return null; const [arr, i] = best, cx = arr[i], cz = arr[i + 1]; knock(arr, i, sp || 20, { x: cx - dx, z: cz - dz, vx: dx * (sp || 20), vz: dz * (sp || 20) }); const w = WRECKS[WRECKS.length - 1]; w.boom = true; BOOMCFG.last = w; return [cx, cz, WRECKS.length]; };
function updateFX(dt) {
  for (let i = FX.todo.length - 1; i >= 0; i--) { const b = FX.todo[i]; if ((b.t -= dt) > 0) continue; FX.todo.splice(i, 1); blast(b.x, b.y, b.z, b.pw, b.pal, b.sm); snd.boom(b.pw * .6, Math.hypot(b.x - (DRV.on ? DV.x : P.x), b.z - (DRV.on ? DV.z : P.z))); }
  for (let i = FX.R.length - 1; i >= 0; i--) { const r = FX.R[i]; r.t += dt; const u = r.t / r.L, k = 1 - Math.pow(1 - Math.min(1, u), 2); r.m.scale.set(.5 + k * r.r, .5 + k * r.r, 1); r.m.material.opacity = .55 * (1 - u);
    if (u >= 1) { scene.remove(r.m); r.m.geometry.dispose(); r.m.material.dispose(); FX.R.splice(i, 1); } }
  if (!FX.fire) return;
  for (const [L, mesh, fire] of [[FX.P, FX.fire, true], [FX.Q, FX.smoke, false]]) { const g = mesh.geometry, aP = g.attributes.iP.array, aC = g.attributes.iC.array, aR = g.attributes.iR.array; let n = 0;
    for (let i = L.length - 1; i >= 0; i--) { const p = L[i]; p.t += dt; if (p.t < 0) continue; const u = p.t / p.L; if (u >= 1) { L.splice(i, 1); continue; }
      const f = Math.exp(-(p.drag || 0) * dt); p.vx *= f; p.vz *= f; p.vy = p.vy * f + (p.g || 0) * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; p.rot += p.wr * dt;
      const gr = terrainH(p.x, p.z) + .1; if (p.y < gr) { p.y = gr; p.vy = Math.abs(p.vy) * .2; }
      let r, gg, bb, a; if (fire) { const P3 = p.pal, k = u < .35 ? u / .35 : (u - .35) / .65, A = u < .35 ? P3[0] : P3[1], B = u < .35 ? P3[1] : P3[2];
        r = A[0] + (B[0] - A[0]) * k; gg = A[1] + (B[1] - A[1]) * k; bb = A[2] + (B[2] - A[2]) * k; a = p.a0 * (u < .6 ? 1 : 1 - (u - .6) / .4); }
      else { r = p.c[0]; gg = p.c[1]; bb = p.c[2]; a = p.a0 * Math.min(1, u * 6) * (1 - u) * (1 - u); }
      const s = p.s0 + (p.s1 - p.s0) * (1 - Math.pow(1 - u, 2.2));
      aP[n * 4] = p.x; aP[n * 4 + 1] = p.y; aP[n * 4 + 2] = p.z; aP[n * 4 + 3] = s; aC[n * 4] = r; aC[n * 4 + 1] = gg; aC[n * 4 + 2] = bb; aC[n * 4 + 3] = a; aR[n * 2] = p.rot; aR[n * 2 + 1] = p.tex; n++; }
    g.instanceCount = n; g.attributes.iP.needsUpdate = g.attributes.iC.needsUpdate = g.attributes.iR.needsUpdate = true; mesh.visible = n > 0; }
}

function updateWrecks(dt) {
  updateFX(dt);
  if (!WRECKS.length && !DEB.length) { if (debMesh && debMesh.count) debMesh.count = 0; return; }
  const _w = new THREE.Euler(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _m = new THREE.Matrix4();
  for (const w of WRECKS.slice()) { if (w.dead) continue; w.t += dt; /* a copy: a blast may add (and drop) wrecks while we go */
    w.vy -= 22 * dt; w.x += w.vx * dt; w.y += w.vy * dt; w.z += w.vz * dt; w.h += w.wy * dt; w.rx += w.wx * dt; w.rz += w.wz * dt;
    const g = terrainH(w.x, w.z); if (w.y < g) { w.y = g; if (w.vy < -13) wreckHit(w, -w.vy, 'fall'); /* only a real fall counts, a normal landing does not */ if (w.vy < -2) { w.vy *= -.3; w.wx *= .6; w.wz *= .6; } else { w.vy = 0; w.rx *= .85; w.rz *= .85; } const f = Math.exp(-dt * 2.5); w.vx *= f; w.vz *= f; w.wy *= f; }
    if (buildingAt(w.x, w.z)) { wreckHit(w, Math.hypot(w.vx, w.vz), 'house'); w.vx *= -.3; w.vz *= -.3; w.x += w.vx * dt * 2; w.z += w.vz * dt * 2; }
    { const hs = Math.hypot(w.vx, w.vz); if (hs > 4 && w.t > .15) { ramGrid(); // Runde 193: a flying wreck hits a parked car (knocks it on) or another wreck
      const l = RAMG.g.get(Math.floor(w.x / 8) * 100003 + Math.floor(w.z / 8)); if (l) for (let q = 0; q < l.length; q += 2) { const arr = l[q], i = l[q + 1]; if (arr[i + 3] < 0) continue;
        if (Math.hypot(arr[i] - w.x, arr[i + 1] - w.z) < 2.3 && w.y < terrainH(arr[i], arr[i + 1]) + 1.6) { knock(arr, i, hs * .8, w); wreckHit(w, hs, 'car'); w.vx *= .45; w.vz *= .45; break; } }
      for (const o of WRECKS) if (o !== w && Math.hypot(o.x - w.x, o.z - w.z) < 2.2 && Math.abs(o.y - w.y) < 1.6 && Math.hypot(o.vx - w.vx, o.vz - w.vz) > 4) { wreckHit(w, hs, 'wreck'); wreckHit(o, hs, 'wreck'); } } }
    if (w.burn) { w.fl = (w.fl || 0) - dt; if (w.fl <= 0 && w.t < w.burn && FX.fire) { w.fl = .06 + Math.random() * .08; const k = 1 - w.t / w.burn; // it burns on: small flames and a smoke trail
      fxPart(true, { x: w.x + (Math.random() - .5) * 1.4, y: w.y + .5 + Math.random() * .6, z: w.z + (Math.random() - .5) * 1.4, vx: (Math.random() - .5), vy: 1.5 + Math.random() * 2, vz: (Math.random() - .5), s0: (.6 + Math.random() * .6) * (.4 + k * .6), s1: .2, L: .35 + Math.random() * .3, t: 0, rot: Math.random() * 6.283, wr: (Math.random() - .5) * 3, tex: Math.floor(Math.random() * 6), pal: FIREPAL[1], g: 1, drag: 1, a0: .9 });
      if (Math.random() < .6) fxPart(false, { x: w.x, y: w.y + 1.2, z: w.z, vx: (Math.random() - .5) * .8 + .6, vy: 2 + Math.random() * 1.5, vz: (Math.random() - .5) * .8 + .3, s0: .8, s1: 3 + Math.random() * 2, L: 1.8 + Math.random() * 1.2, t: 0, rot: Math.random() * 6.283, wr: (Math.random() - .5), tex: Math.floor(Math.random() * 6), c: [.13, .12, .12], g: .6, drag: .8, a0: .5 * (.4 + k * .6) }); } }
    const life = 3 + (w.burn || 0), sc = w.t > life ? Math.max(0, 1 - (w.t - life) / .4) : 1; // shrink away at the end (a burnt-out wreck later)
    _w.set(w.rx, w.h, w.rz, 'YXZ'); _q.setFromEuler(_w); _p.set(w.x, w.y, w.z); _s.set(sc, sc, sc); _m.compose(_p, _q, _s); w.m.setMatrixAt(0, _m); w.m.instanceMatrix.needsUpdate = true;
    if (sc <= 0) { killWreck(w); const k = WRECKS.indexOf(w); if (k >= 0) WRECKS.splice(k, 1); } }
  if (debMesh) { const _q2 = new THREE.Quaternion(); let n = 0;
    for (let k = DEB.length - 1; k >= 0; k--) { const d = DEB[k]; d.life -= dt; if (d.life <= 0) { DEB.splice(k, 1); continue; }
      d.vy -= 22 * dt; d.x += d.vx * dt; d.y += d.vy * dt; d.z += d.vz * dt; const g = terrainH(d.x, d.z); if (d.y < g + d.size / 2) { d.y = g + d.size / 2; d.vy *= -.35; d.vx *= .7; d.vz *= .7; }
      _w.set(d.r * d.life * 3, d.r, d.r * .5); _q2.setFromEuler(_w); _p.set(d.x, d.y, d.z); const s = d.size * Math.min(1, d.life * 3); _s.set(s, s, s); _m.compose(_p, _q2, _s); debMesh.setMatrixAt(n, _m); debMesh.instanceColor.setXYZ(n, d.c[0], d.c[1], d.c[2]); n++; }
    debMesh.count = n; debMesh.instanceMatrix.needsUpdate = true; debMesh.instanceColor.needsUpdate = true; }
}
const _de = new THREE.Euler(), _dq = new THREE.Quaternion(), _dm = new THREE.Matrix4(), _dg = new THREE.Matrix4(), _dp = new THREE.Vector3(), _ds = new THREE.Vector3(1, 1, 1);
/* Runde 70: lights of the driven car - headlights and tail lights while driving, brake light, indicators.
   By day only a hint (you see it when you look for it), at night bright, with light cones on the road and a red glow behind.
   Placed on the light boxes of the car model itself (found by their colour), so they fit every car type. */
const CL = { g: null, parts: null, blink: 0, side: 0, hold: 0 };
/* Runde 244: lighthouse lights. Rotating lights (Fl, unknown): two opposite sets of beams (as many as the flash group) turn once per
   two periods, so a flash passes every period; the lantern flares when a beam sweeps towards the viewer. Sector lights (F, Oc, Iso with
   sectors): fixed white/red/green fans into their sectors, dark phases by character. Long soft cones (length from the nominal range),
   additive and without fog: faint by day, bright at night. */
const LIGHTS = new Map(), LH_COL = { w: new THREE.Color('#fff4d6'), r: new THREE.Color('#ff4a3a'), g: new THREE.Color('#4cff7a') };
const LH_GEO = (() => { const g = new THREE.CylinderGeometry(1, .012, 1, 18, 1, true); g.translate(0, .5, 0); g.rotateZ(-Math.PI / 2); return g; })();
function lhBeamMat(col) { return new THREE.ShaderMaterial({ uniforms: { uC: { value: col.clone() }, uI: { value: 0 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  vertexShader: 'varying float vT; varying vec3 vN; varying vec3 vV; void main(){ vT = uv.y; vec4 mv = modelViewMatrix * vec4(position, 1.); vN = normalize(normalMatrix * normal); vV = projectionMatrix[3][3] > .5 ? vec3(0., 0., 1.) : normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }',
  fragmentShader: 'uniform vec3 uC; uniform float uI; varying float vT; varying vec3 vN; varying vec3 vV; void main(){ float e = pow(abs(dot(normalize(vN), normalize(vV))), 2.4); float a = uI * e * pow(1. - vT, 2.6) * (.4 + .6 * smoothstep(0., .03, vT)); gl_FragColor = vec4(uC * a, 1.); }' }); }
function addLighthouses(key, list) {
  if (LIGHTS.has(key)) dropLighthouses(key); const arr = [];
  for (const L of list) { const g = new THREE.Group(); g.position.set(L.x, L.y, L.z); const u = g.userData; u.beams = []; u.drop = (L.H || 20) + 1.5; /* the beam sinks and reaches the ground at about twelve lantern heights */ u.ld = Math.max(250, Math.min(2200, u.drop * 12)); u.per = Math.max(2, L.per || 10); u.ch = L.ch; u.ph = L.s * 20;
    const len = Math.min(Math.max(450, Math.min(2200, (L.rng || 10) * 85)), u.ld * 1.15), wide = len * .03;
    if (L.ch === 'Fl') { const rot = new THREE.Group(); g.add(rot); u.rot = rot; u.th0 = L.s * 6.28; const n = Math.max(1, L.grp || 1);
      for (const side of [0, Math.PI]) for (let i = 0; i < n; i++) { const m = new THREE.Mesh(LH_GEO, lhBeamMat(LH_COL.w)); m.rotation.order = 'YZX'; m.rotation.y = side + (i - (n - 1) / 2) * .3; m.rotation.z = -Math.atan2(u.drop, u.ld); m.scale.set(len, wide, wide); /* sinks to the ground at the end of its range */ m.frustumCulled = false; rot.add(m); u.beams.push(m); } }
    const colSec = (L.sec || []).some(x => x[2] !== 'w'); /* only coloured sector lights get fans; all-white sectors are an all-round light */
    if (colSec) for (const [a0, a1, c] of L.sec || []) { let span = ((a1 - a0) % 360 + 360) % 360; if (span < .3) continue; span = Math.min(span, 300); const n = Math.ceil(span / 40), st = span / n;
      for (let i = 0; i < n; i++) { const b = (a0 + st * (i + .5)) + 180, th = Math.PI / 2 - b * Math.PI / 180, w = Math.tan(Math.max(.4, st) / 2 * Math.PI / 180) * len * .7;
        const m = new THREE.Mesh(LH_GEO, lhBeamMat(LH_COL[c] || LH_COL.w)); m.rotation.order = 'YZX'; m.rotation.y = th; m.rotation.z = -Math.atan2(u.drop, u.ld); m.scale.set(len * .7, Math.min(w, len * .02), w); m.frustumCulled = false; m.userData.fix = true; g.add(m); u.beams.push(m); } }
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex(), color: 0xfff1c8, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, opacity: 0 }));
    u.len = len; u.nb = L.ch === 'Fl' ? Math.max(1, Math.min(4, L.grp || 1)) : 0;
    u.glow = sp; u.gs = 5 + L.H * .22; sp.scale.setScalar(u.gs); g.add(sp); scene.add(g); arr.push(g); }
  LIGHTS.set(key, arr); }
function dropLighthouses(key) { for (const g of LIGHTS.get(key) || []) { scene.remove(g); for (const m of g.userData.beams) m.material.dispose(); g.userData.glow.material.dispose(); } LIGHTS.delete(key); }
const _lhV = new THREE.Vector3();
/* height map of the buildings round a lighthouse (tops in metres above the ground at the tower, 4 m cells), rebuilt when the tower changes
   or new tiles arrive (at most every 2 s); the tower itself is left out */
function lhMap(i, g) { const M = LH_MAP[i]; if (M.g === g && (M.ver === TILEVER || time - M.at < 2)) return M;
  const C = 4, N = 512, u = g.userData; M.g = g; M.ver = TILEVER; M.at = time; M.ox = g.position.x - N * C / 2; M.oz = g.position.z - N * C / 2; M.by = g.position.y - u.drop - 5; M.d.fill(0);
  const seen = new Set(), x1 = M.ox + N * C, z1 = M.oz + N * C;
  for (const arr of bgrid.values()) for (const b of arr) { if (seen.has(b) || !b.p) continue; seen.add(b); if (b.maxx < M.ox || b.minx > x1 || b.maxz < M.oz || b.minz > z1) continue;
    const v = Math.max(0, Math.min(255, Math.round((b.base || 0) + b.h - M.by))); if (v < 6) continue;
    for (let cz = Math.max(0, Math.floor((b.minz - M.oz) / C)); cz <= Math.min(N - 1, Math.floor((b.maxz - M.oz) / C)); cz++) for (let cx = Math.max(0, Math.floor((b.minx - M.ox) / C)); cx <= Math.min(N - 1, Math.floor((b.maxx - M.ox) / C)); cx++) {
      const x = M.ox + (cx + .5) * C, z = M.oz + (cz + .5) * C; if (Math.hypot(x - g.position.x, z - g.position.z) < 8) continue;
      if (inPoly(x, z, b.p)) { const k = cz * N + cx; if (v > M.d[k]) M.d[k] = v; } } }
  M.t.needsUpdate = true; return M; }
function updateLighthouses(cam) { if (!LIGHTS.size) return; const n = moodId === 'sincity' ? 1 : moodId === 'morgen' ? .45 : Math.max(0, Math.min(1, (cur.lamp || 0) / 1.2)); /* half at dawn and dusk, some in fog, full at night and in Sin City - never by day */
  for (const arr of LIGHTS.values()) for (const g of arr) g.visible = n > .02;
  { const near = []; if (n > .02) for (const arr of LIGHTS.values()) for (const g of arr) if (g.userData.rot) near.push([Math.hypot(g.position.x - P.x, g.position.z - P.z), g]); near.sort((a, b) => a[0] - b[0]); /* the two nearest light the world */
    for (let i = 0; i < 2; i++) { const e = near[i], q = HXL.uHxBQ.value[i]; if (!e || e[0] > e[1].userData.len + 200) { q.w = 0; continue; } const u = e[1].userData; HXL.uHxBP.value[i].copy(e[1].position); q.set(u.rot.rotation.y, u.nb, .3, u.len); HXL.uHxBC.value[i].setRGB(1, .95, .82).multiplyScalar(.9 * n); HXL.uHxBD.value[i] = u.drop / u.ld; const M = lhMap(i, e[1]); HXL.uHxBM.value[i].set(M.ox, M.oz, 4, M.by); } }
  if (n <= .02) return;
  if (cam.isOrthographicCamera) _lhV.setFromMatrixColumn(cam.matrixWorld, 2);
  for (const arr of LIGHTS.values()) for (const g of arr) { const u = g.userData, ph = (time + u.ph) % u.per;
    const on = u.ch === 'Oc' ? (ph < u.per - Math.min(1.5, u.per * .3) ? 1 : 0) : u.ch === 'Iso' ? (ph < u.per / 2 ? 1 : 0) : 1;
    let boost = 0;
    if (u.rot) { u.rot.rotation.y = u.th0 - time * Math.PI / u.per; const dx = cam.isOrthographicCamera ? _lhV.x : cam.position.x - g.position.x, dz = cam.isOrthographicCamera ? _lhV.z : cam.position.z - g.position.z, ang = Math.atan2(-dz, dx);
      for (const b of u.beams) if (!b.userData.fix) { const d = Math.cos(u.rot.rotation.y + b.rotation.y - ang); if (d > 0) boost = Math.max(boost, Math.pow(d, 90)); } }
    for (const b of u.beams) b.material.uniforms.uI.value = (b.userData.fix ? .24 * on : .45) * n; /* sector fans a soft tint (Runde 526: .14 -> .24), beams carry the show */
    /* Runde 526 (Nutzer, Kiel-Holtenau nachts: "warum leuchtet der Leuchtturm nicht?"): a fixed light (Oc, Iso, F) had only its glow, ~17 m
       wide - from 300 m one or two pixels, lost in the night blue. The glow keeps a least size on the screen (2.5 % of the view height,
       lit lantern readable from any distance); rotating lights keep their flare on top */
    const vh = cam.isPerspectiveCamera ? Math.hypot(g.position.x - cam.position.x, g.position.y - cam.position.y, g.position.z - cam.position.z) * 2 * Math.tan(cam.fov * Math.PI / 360) : (cam.top - cam.bottom) / cam.zoom;
    const k = u.rot ? .55 + boost * 1.6 : on; u.glow.material.opacity = Math.min(1, n * k + boost * .4 * n); u.glow.scale.setScalar(Math.max(u.gs * (1 + n * .8), vh * .025 * n) * (1 + boost * 2.5)); } }
function glowTex() { if (glowTex.t) return glowTex.t; const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(.4, 'rgba(255,255,255,.45)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64); return glowTex.t = new THREE.CanvasTexture(c); }
function beamTex() { if (beamTex.t) return beamTex.t; const c = document.createElement('canvas'); c.width = 32; c.height = 64; const g = c.getContext('2d'), im = g.createImageData(32, 64);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 32; x++) { const v = y / 63, u = Math.abs(x - 15.5) / 15.5, a = Math.max(0, 1 - u / (0.25 + 0.75 * v)) * Math.pow(1 - v, 1.3) * Math.min(1, v * 6);
    const o = (y * 32 + x) * 4; im.data[o] = 255; im.data[o + 1] = 245; im.data[o + 2] = 210; im.data[o + 3] = Math.round(a * 255); }
  g.putImageData(im, 0, 0); return beamTex.t = new THREE.CanvasTexture(c); }
/* Runde 668: the lamps of the own car were the only things of their kind - their shaders were compiled on getting in (a third of a second on a PC). Drawn once under the ground while the world loads; the materials stay */
let WARM = null;
function warmLights() { if (WARM) return; WARM = []; const G = new THREE.Group(), add = o => { o.frustumCulled = false; o.scale.setScalar(.01); WARM.push(o.material); G.add(o); };
  add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0xfff3c8 })));
  add(new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: beamTex(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 })));
  add(new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex(), color: 0xfff0c8, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 })));
  G.position.set(P.x, P.y - 300, P.z); scene.add(G); setTimeout(() => scene.remove(G), 1500); }
function dropCarLights() { if (!CL.g) return; scene.remove(CL.g); CL.g.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); }); CL.g = null; CL.parts = null; }
function makeCarLights() {
  dropCarLights(); if (!DRV.mesh) return;
  const ga = DRV.mesh.geometry.attributes, P = ga.position, AK = ga.aK, box = {};
  for (let i = 0; i < P.count; i++) { const k = AK.getX(i) === 6 ? 'h' : AK.getX(i) === 7 ? 't' : null; if (!k) continue;
    const key = k + (P.getX(i) < 0 ? 'L' : 'R'); const bb = box[key] || (box[key] = new THREE.Box3()); bb.expandByPoint(new THREE.Vector3(P.getX(i), P.getY(i), P.getZ(i))); }
  const G = new THREE.Group(); G.matrixAutoUpdate = false; const parts = { head: [], tail: [], beams: [], halo: [] };
  /* Runde 678: lamps, brake light and indicators are drawn by the vehicle texture (iVar, fahrzeuge.js); here only the glow points and the cones */
  for (const side of ['L', 'R']) {
    const h = box['h' + side], t = box['t' + side];
    if (h) parts.head.push(h.getCenter(new THREE.Vector3())); if (t) parts.tail.push(t.getCenter(new THREE.Vector3()));
  }
  // night: light cones on the road in front, a red glow behind
  const front = Math.max(...['hL', 'hR'].filter(k => box[k]).map(k => box[k].max.z), 2), back = Math.min(...['tL', 'tR'].filter(k => box[k]).map(k => box[k].min.z), -2);
  for (const sx of DRV.car.moto ? [0] : [-.55, .55]) { const bg = new THREE.PlaneGeometry(3.4, 13, 2, 6); bg.rotateX(-Math.PI / 2); const b = new THREE.Mesh(bg, new THREE.MeshBasicMaterial({ map: beamTex(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 }));
    b.position.set(sx, 0, front + 6.3); b.frustumCulled = false; G.add(b); parts.beams.push(b); }
  // a glow point on every head and tail lamp (sprites: seen from behind and from above alike)
  for (const [list, col, sz, dz] of [[parts.head, 0xfff0c8, 1.3, .12], [parts.tail, 0xff2414, 1.0, -.12]]) for (const m of list) {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex(), color: col, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 }));
    sp.position.copy(m); sp.position.z += dz; sp.scale.set(sz, sz, 1); sp.userData.tail = dz < 0; sp.userData.sz = sz; G.add(sp); parts.halo.push(sp); }
  CL.g = G; CL.parts = parts; scene.add(G);
}
// which way the car is about to turn: from the stick, or from the autopilot's route ahead
function indicatorSide(dt, vF) {
  let want = 0;
  if (DRV.auto && DRV.route) { const Rt = DRV.route, n = Rt.length / 2; let d = 0, j = DRV.auto.idx || 0;
    for (; j < n - 1 && d < 35; j++) d += Math.hypot(Rt[j * 2 + 2] - Rt[j * 2], Rt[j * 2 + 3] - Rt[j * 2 + 1]);
    if (j < n - 1) { const a = Math.atan2(Rt[j * 2 + 2] - Rt[j * 2], Rt[j * 2 + 3] - Rt[j * 2 + 1]); let df = a - DV.h; df = ((df + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI; if (Math.abs(df) > .6 && Math.abs(df) < 2.6) want = Math.sign(df); } }
  else if (Math.abs(DV.steer) > .35 && Math.abs(vF) < 15 && Math.abs(vF) > .5) want = Math.sign(DV.steer);
  if (want) { CL.side = want; CL.hold = .8; } else if ((CL.hold -= dt) <= 0) CL.side = 0;
  return CL.side; }
function updateCarLights(dt, vF) {
  if (!DRV.mesh) return; if (!CL.g) makeCarLights(); if (!CL.parts) return;
  CL.g.matrix.copy(_dm); CL.g.matrixWorldNeedsUpdate = true;
  const night = Math.max(0, Math.min(1, (cur.lamp || 0) / 1.5)), moving = Math.abs(vF) > .3 || DRV.auto, side = indicatorSide(dt, vF);
  { const kit = DRV.car && DRV.car.fz !== undefined ? HXFZ.build()[DRV.car.fz] : null, iv = .5 + (kit && kit.em ? 2 : 0) + (side > 0 ? 4 : side < 0 ? 8 : 0) + (DV.brk ? 16 : 0);
    if (iv !== CL.iv || CL.ivM !== DRV.mesh) { CL.iv = iv; CL.ivM = DRV.mesh; for (const q of [DRV.mesh].concat(DRV.mesh.userData.pm || [])) { q.geometry.attributes.iVar.setX(0, iv); q.geometry.attributes.iVar.needsUpdate = true; } } }
  /* Runde 715: a flat sheet at bumper height sank into every slope and crown - often one of the two cones was gone. The sheet lies on the road now (21 points each, every second frame, only when lamps are lit) */
  if (night > .02 && (CL.nr = (CL.nr || 0) + 1) % 2) { const E = _dm.elements; for (const b of CL.parts.beams) { const p = b.geometry.attributes.position; b.visible = !DV.air;
      for (let i = 0; i < p.count; i++) { const x = p.getX(i) + b.position.x, z = p.getZ(i) + b.position.z, h = terrainH(E[0] * x + E[8] * z + E[12], E[2] * x + E[10] * z + E[14], DV.y), y0 = E[1] * x + E[9] * z + E[13]; p.setY(i, Math.max(-2.5, Math.min(2.5, h - y0)) + .10); } p.needsUpdate = true; } }
  for (const b of CL.parts.beams) b.material.opacity = night * (egoAn() ? .5 : .9) * (moving ? 1 : .7);
  for (const h of CL.parts.halo) { if (h.userData.tail) { h.material.opacity = night * (DV.brk ? 1 : moving ? .55 : .3) + (DV.brk ? .25 : 0); const k = h.userData.sz * (DV.brk ? 1.35 : 1); h.scale.set(k, k, 1); }
    else h.material.opacity = egoAn() ? 0 : night * .85; }
}
function placeCarMesh() {
  if (!DRV.mesh) return;
  const fx = Math.sin(DV.h), fz = Math.cos(DV.h), rx = Math.cos(DV.h), rz = -Math.sin(DV.h), L = DRV.car.len * .42;
  let pitch = 0, roll = 0;
  if (!DV.air) { const hF = terrainH(DV.x + fx * L, DV.z + fz * L, DV.y), hB = terrainH(DV.x - fx * L, DV.z - fz * L, DV.y), hR = terrainH(DV.x + rx * .85, DV.z + rz * .85, DV.y), hL = terrainH(DV.x - rx * .85, DV.z - rz * .85, DV.y);
    pitch = -Math.atan2(hF - hB, 2 * L); roll = DRV.car.moto ? 0 : Math.atan2(hR - hL, 1.7); }
  else pitch = Math.max(-.35, Math.min(.35, -DV.vy * .03));
  _de.set(pitch + DV.dip, DV.h, roll + DV.lean, 'YXZ'); _dq.setFromEuler(_de); _dp.set(DV.x, DV.y, DV.z); _dm.compose(_dp, _dq, _ds); _dg.copy(_dm); /* Runde 714: the eye reads its own copy - a tyre mark drawn afterwards uses _dm too, the view jumped to the mark in every slide */
  DRV.mesh.setMatrixAt(0, _dm); DRV.mesh.instanceMatrix.needsUpdate = true;
  const ud = DRV.mesh.userData; if (ud.lenk) ud.lenk(_dm); else if (ud.pm) HXFZ.artic(ud.v, ud.st, _dm, terrainH, (k, M) => { ud.pm[k].setMatrixAt(0, M); ud.pm[k].instanceMatrix.needsUpdate = true; });
}
// chase camera: behind the direction of travel (shows the drift angle), lower and wider with speed, shakes on impacts
function driveCam(dt) {
  const sp = Math.hypot(DV.vx, DV.vz), velYaw = sp > 3 ? Math.atan2(DV.vx, DV.vz) : DV.h;
  const back = Math.cos(velYaw - DV.h) < -.2 ? DV.h : velYaw; // reversing: keep looking forward
  const want = lerpA(DV.h, back, .55);
  DV.camYaw = lerpA(DV.camYaw, want, Math.min(1, dt * (3 + sp * .08)));
  const big = Math.max(0, ((DRV.car && DRV.car.len) || 4.5) - 4.5); // Runde 96: longer vehicles (lorries, buses, trains) - camera farther back and higher
  const fx = Math.sin(DV.camYaw), fz = Math.cos(DV.camYaw), hgt = 2.4 + sp * .015 + big * .22;
  // never behind a wall: shorten the arm like the walking camera
  const armW = 7.2 + sp * .06 + big * .75, free = freeDistance(DV.x, DV.y + 1.4, DV.z, -fx * .95, .3, -fz * .95, armW);
  DV.arm = free < (DV.arm || armW) ? free : (DV.arm || armW) + (free - (DV.arm || armW)) * Math.min(1, dt * 2); const dist = Math.max(3 + big * .5, DV.arm);
  const sh = DV.shake * .35, jx = (Math.random() - .5) * sh, jy = (Math.random() - .5) * sh;
  let cy = DV.y + hgt + jy; const gh = terrainH(DV.x - fx * dist, DV.z - fz * dist, DV.y + 1) + .8; if (cy < gh) cy = gh; if (TUN.segs.length && underground(DV.x, DV.z, DV.y)) cy = Math.min(cy, (tunnelFloor(DV.x, DV.z) || DV.y) + TUN_H - .6); // in the tube: under its ceiling
  camera.position.set(DV.x - fx * dist + jx, cy, DV.z - fz * dist);
  camera.lookAt(DV.x + fx * 6, DV.y + 1.1, DV.z + fz * 6);
  const fov = 55 + Math.min(22, sp * .55);
  if (Math.abs(camera.fov - fov) > .2) { camera.fov += (fov - camera.fov) * Math.min(1, dt * 3); camera.updateProjectionMatrix(); }
  return DV.camYaw;
}

/* ------------------------------------------------------------ skid marks */
const SKID_N = 400; let skidI = 0, skidMesh = null, skidT = 0;
function skid() {
  if (!skidMesh) {
    const g = new THREE.PlaneGeometry(.28, .5); g.rotateX(-Math.PI / 2);
    skidMesh = new THREE.InstancedMesh(g, new THREE.MeshBasicMaterial({ color: 0x222226, transparent: true, opacity: .55, depthWrite: false }), SKID_N);
    skidMesh.frustumCulled = false; skidMesh.count = 0; scene.add(skidMesh);
  }
  const now = performance.now(); if (now - skidT < 30) return; skidT = now;
  const fx = Math.sin(DV.h), fz = Math.cos(DV.h), rx = Math.cos(DV.h), rz = -Math.sin(DV.h), L = DRV.car.len * .32;
  for (const s of [-1, 1]) {
    const x = DV.x - fx * L + rx * .75 * s, z = DV.z - fz * L + rz * .75 * s;
    _de.set(0, DV.h, 0); _dq.setFromEuler(_de); _dp.set(x, terrainH(x, z) + .05, z); _dm.compose(_dp, _dq, _ds);
    skidMesh.setMatrixAt(skidI, _dm); skidI = (skidI + 1) % SKID_N; skidMesh.count = Math.max(skidMesh.count, skidI);
  }
  skidMesh.instanceMatrix.needsUpdate = true;
}

/* ------------------------------------------------------------ sound (WebAudio, generated) */
/* Runde 402: modal sounds of the pump gun's metal (see snd.mech) - each a list of [frequency, decay s, level] resonances plus a noise
   transient and an optional scrape before the hit; filtered noise by one-pole filters, all in plain JS */
function mkMech(sr) { const mk = (dur, hitAt, modes, tr, scrape) => { const n = Math.floor(sr * dur), d = new Float32Array(n), h0 = Math.floor(sr * hitAt); let lp = 0, lp2 = 0, hp = 0, prev = 0;
    for (let i = 0; i < n; i++) { const w = Math.random() * 2 - 1; lp += (w - lp) * .35; lp2 += (w - lp2) * .08; hp = .9 * (hp + w - prev); prev = w; let v = 0;
      if (scrape && i < h0) { const u = i / Math.max(1, h0); v += (scrape[1] ? lp - lp2 : hp) * scrape[0] * Math.sin(Math.PI * Math.min(1, u * 1.2)) * (.6 + .4 * Math.random()); }
      if (i >= h0) { const tt = (i - h0) / sr; for (const [f, dc, a] of modes) v += Math.sin(6.2832 * f * tt + f) * a * Math.exp(-tt / dc); v += hp * tr * Math.exp(-tt / .0025); }
      d[i] = v; }
    let m = 0; for (const v of d) m = Math.max(m, Math.abs(v)); const b = new AudioBuffer({ length: n, sampleRate: sr }); b.copyToChannel(d.map(v => v / (m || 1) * .9), 0); return b; };
  return { sr,
    zurueck: mk(.16, .06, [[1850, .03, .5], [3350, .022, .45], [5150, .015, .35], [7400, .009, .2], [210, .025, .35]], .7, [.35, 0]),
    vor: mk(.22, .035, [[1220, .05, .55], [2480, .038, .5], [3900, .026, .4], [5700, .016, .22], [96, .08, .9], [165, .05, .45]], .9, [.3, 1]),
    patrone: mk(.16, .07, [[2950, .01, .45], [4750, .007, .35], [6900, .005, .25], [185, .035, .5]], .5, [.28, 1]),
    huelse: mk(.1, .002, [[1650, .018, .5], [2850, .012, .35], [4300, .008, .2]], .4, null) }; }
window.HXSNDFX = () => snd; /* for listening tests (offline rendering) */
const snd = (() => {
  let ac = null, eng = null, eng2 = null, eg = null, lp = null, nz = null, ng = null, bp = null;
  return {
    start() {
      try {
        ac = ac || new (window.AudioContext || window.webkitAudioContext)(); ac.resume();
        eng = ac.createOscillator(); eng.type = 'sawtooth'; eng2 = ac.createOscillator(); eng2.type = 'sine'; /* deep sub tone instead of a buzzing square */
        lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 300; lp.Q.value = .5; eg = ac.createGain(); eg.gain.value = 0;
        eng.connect(lp); eng2.connect(lp); lp.connect(eg); eg.connect((window.HXSND ? HXSND.node(ac, 'fahrzeug') : ac.destination)); eng.start(); eng2.start();
        const len = ac.sampleRate, buf = ac.createBuffer(1, len, ac.sampleRate), d = buf.getChannelData(0); for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
        nz = ac.createBufferSource(); nz.buffer = buf; nz.loop = true; bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1400; bp.Q.value = 2;
        ng = ac.createGain(); ng.gain.value = 0; nz.connect(bp); bp.connect(ng); ng.connect((window.HXSND ? HXSND.node(ac, 'fahrzeug') : ac.destination)); nz.start();
      } catch (e) { ac = null; }
    },
    stop() { try { for (const n of [eng, eng2, nz]) if (n) n.stop(); } catch (e) { } eng = eng2 = nz = null; },
    update(sp, thr, slip, air) {
      if (!ac || !eng) return;
      // five gears: revs climb inside a gear and drop at each shift; a calm road car (800-3200 rpm), dark and quiet, not a rally screamer
      const gears = [0, 9, 17, 25, 33, 60]; let gI = 1; while (gI < 5 && sp > gears[gI]) gI++;
      const r = Math.min(1, (sp - gears[gI - 1]) / (gears[gI] - gears[gI - 1])), rpm = (800 + r * 2200 + (air ? 500 : 0) + Math.max(0, thr) * 200) * (DRV.car && DRV.car.moto ? 1.7 : 1);
      const t = ac.currentTime;
      eng.frequency.setTargetAtTime(rpm / 30, t, .08); eng2.frequency.setTargetAtTime(rpm / 60, t, .08);
      lp.frequency.setTargetAtTime(180 + Math.max(0, thr) * 380 + r * 160, t, .1);
      eg.gain.setTargetAtTime(.03 + Math.max(0, thr) * .025, t, .15);
      ng.gain.setTargetAtTime(slip > .4 && !air ? Math.min(.05, (slip - .4) * .12) : 0, t, .08);
    },
    crash(v) { // crunch: a burst of filtered noise with a falling low thump
      if (!ac) return; const t = ac.currentTime, len = Math.floor(ac.sampleRate * .45), buf = ac.createBuffer(1, len, ac.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.2);
      const s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain(); s.buffer = buf; f.type = 'lowpass'; f.frequency.setValueAtTime(2600, t); f.frequency.exponentialRampToValueAtTime(400, t + .4);
      g.gain.setValueAtTime(Math.min(.5, .15 + v * .012), t); s.connect(f); f.connect(g); g.connect((window.HXSND ? HXSND.node(ac, 'aufprall') : ac.destination)); s.start(t); },
    chest() { try { ac = ac || new (window.AudioContext || window.webkitAudioContext)(); ac.resume(); } catch (e) { return; }
      const t = ac.currentTime, o = ac.createOscillator(), g = ac.createGain(); o.type = 'square'; o.frequency.setValueAtTime(180, t); o.frequency.exponentialRampToValueAtTime(520, t + .09);
      g.gain.setValueAtTime(.08, t); g.gain.exponentialRampToValueAtTime(.001, t + .14); o.connect(g); g.connect((window.HXSND ? HXSND.node(ac, 'effekte') : ac.destination)); o.start(t); o.stop(t + .15); },
    coin(i) { if (!ac) return; const t = ac.currentTime, f = 1320 * Math.pow(1.06, (i || 0) % 6);
      for (const [d, ff] of [[0, f], [.055, f * 1.335]]) { const o = ac.createOscillator(), g = ac.createGain(); o.type = 'square'; o.frequency.setValueAtTime(ff, t + d);
        g.gain.setValueAtTime(.0001, t + d); g.gain.linearRampToValueAtTime(.05, t + d + .005); g.gain.exponentialRampToValueAtTime(.001, t + d + .09); o.connect(g); g.connect((window.HXSND ? HXSND.node(ac, 'effekte') : ac.destination)); o.start(t + d); o.stop(t + d + .1); } },
    boom(pw, d) { /* Runde 193: explosion - a deep thump, a dark roar that closes down, then crackle as bits come down; quieter and duller with distance */
      if (!ac || d > 160) return; const t = ac.currentTime, near = Math.max(0, 1 - d / 160), vol = Math.min(.9, (.25 + pw * .35) * near * near), sr = ac.sampleRate, len = Math.floor(sr * (1.4 + pw)), buf = ac.createBuffer(1, len, sr), dd = buf.getChannelData(0);
      let b = 0; for (let i = 0; i < len; i++) { const u = i / len; b = b * .7 + (Math.random() * 2 - 1) * .3; dd[i] = (b * 1.6 + (Math.random() < .002 * (1 - u) && u > .15 ? (Math.random() - .5) * 3 : 0)) * Math.pow(1 - u, 1.6) * Math.min(1, i / (sr * .004)); }
      const out = (window.HXSND ? HXSND.node(ac, 'explosion') : ac.destination), s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain(); s.buffer = buf; f.type = 'lowpass';
      f.frequency.setValueAtTime(900 + 1400 * near, t); f.frequency.exponentialRampToValueAtTime(140, t + 1.2); g.gain.setValueAtTime(vol, t); s.connect(f); f.connect(g); g.connect(out); s.start(t);
      const o = ac.createOscillator(), og = ac.createGain(); o.type = 'sine'; o.frequency.setValueAtTime(75 + Math.random() * 20, t); o.frequency.exponentialRampToValueAtTime(26, t + .7);
      og.gain.setValueAtTime(vol * 1.1, t); og.gain.exponentialRampToValueAtTime(.001, t + .8); o.connect(og); og.connect(out); o.start(t); o.stop(t + .82); },
    shot(echo, ctx, K) { K = K || { pitch: 1, mech: [4500, .006, .35], crack: [900, .012, 1.6], body: [2200, 180, .09, 1.3], punch: [120, 38, .14, 1.1], tail: [2900, 700, .7, .5], echo: .32 }; if (!ctx) try { ac = ac || new (window.AudioContext || window.webkitAudioContext)(); ac.resume(); } catch (e) { return; }
      /* Runde 372 (Nutzer: "der Gewehrsound muss überarbeitet werden", Recherche: Waffengeräusche in Spielen sind Schichten - Mechanik,
         Knall/Transient, Körper/Boom, Tiefe, Ausklang/Umgebung; kurz und eng gehüllt, Umgebung getrennt vom trockenen Schuss):
         1 mechanical click (high-passed noise, 6 ms), 2 crack (broadband burst, 12 ms, driven), 3 body (noise low-passed 2.2 kHz -> 180 Hz over 90 ms),
         4 low punch (sine 120 -> 38 Hz, 140 ms), all through a soft clipper; 5 tail: band-passed noise 700-2900 Hz, 0.7 s, through a generated
         room response; 6 street echo: one or two delayed, darker copies at 2·d/343 s from the house fronts left and right (measured in shoot()).
         Every shot varies a little in pitch and level, so continuous fire does not sound like one sample repeated. A compressor keeps bursts clean */
      const A = ctx || ac, t = A.currentTime + .005, sr = A.sampleRate, S = this, v = (.92 + Math.random() * .16) * K.pitch, out0 = ctx ? A.destination : (window.HXSND ? HXSND.node(A, 'effekte') : A.destination);
      if (!S._noise || S._noise.sampleRate !== sr) { const n = A.createBuffer(1, sr, sr), d = n.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; S._noise = n;
        const L = Math.floor(sr * .9), ir = A.createBuffer(2, L, sr); for (let c = 0; c < 2; c++) { const q = ir.getChannelData(c); for (let i = 0; i < L; i++) q[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / L, 3.5) * (i < sr * .004 ? 0 : 1); } S._ir = ir;
        const cv = new Float32Array(1024); for (let i = 0; i < 1024; i++) { const x = i / 511.5 - 1; cv[i] = Math.tanh(x * 2.6) / Math.tanh(2.6); } S._clip = cv; }
      /* Runde 409 (Nutzer: bei Dauerfeuer stockt der Ton, alles ruckelt): every shot built its own convolver (0.9 s stereo room) and its own
         2x-oversampled clipper - at 8-17 shots a second dozens of them ran at once and never left the graph, the audio thread overran and
         dragged the frame rate down. Now one clipper, one room and one compressor per context, shared by every shot */
      if (!S._bus || S._bus.context !== A) { const cp = A.createDynamicsCompressor(); cp.threshold.value = -14; cp.ratio.value = 6; cp.attack.value = .002; cp.release.value = .12; cp.connect(out0); S._bus = cp;
        const ws = A.createWaveShaper(); ws.curve = S._clip; ws.oversample = 'none'; const dg = A.createGain(); dg.gain.value = .55; ws.connect(dg); dg.connect(cp); S._dry = ws;
        const rv = A.createConvolver(); rv.buffer = S._ir; const rg = A.createGain(); rg.gain.value = 1; rv.connect(rg); rg.connect(cp); S._rv = rv; }
      const bus = S._bus, dry = S._dry;
      const nz = (t0, dur, type, f0, f1, q, g0, to) => { const src = A.createBufferSource(); src.buffer = S._noise; src.playbackRate.value = v; const f = A.createBiquadFilter(); f.type = type; f.Q.value = q;
        f.frequency.setValueAtTime(f0, t0); if (f1 !== f0) f.frequency.exponentialRampToValueAtTime(f1, t0 + dur); const g = A.createGain(); g.gain.setValueAtTime(g0 * v, t0); g.gain.exponentialRampToValueAtTime(.0005, t0 + dur);
        src.connect(f); f.connect(g); g.connect(to); src.start(t0, Math.random() * .5); src.stop(t0 + dur + .02); return g; };
      /* Runde 406 (Nutzer: Schrotflinten-Sounds komplett überarbeiten, Recherche; fertige Sounds als Grundlage): recorded shots (Snake's Authentic
         Gun Sounds 1+2, itch.io f8studios - free, commercial use, no credit needed; cut by werkzeuge/waffenklang_schneiden.py) replace the
         synthetic crack and body. Game feel as in shooters: the recording is the core, our low punch adds weight under it, the room tail and the
         street echo stay; each shot a little higher or lower; the next shot of an automatic cuts the ring-out of the one before (25 ms fade),
         so continuous fire stays clean and the last shot rings out in full */
      const PN = K.proben && K.proben[Math.floor(Math.random() * K.proben.length)], PB = PN && S.probeBuf(PN), PG = { schrot2: .6, gewehr_aus: .6, uzi_aus: .55 }[PN] || 1; /* levels measured offline: every gun about as loud as the shotgun */
      if (PB) { const src = A.createBufferSource(), g = A.createGain(); src.buffer = PB; src.playbackRate.value = (.95 + Math.random() * .1) * (K.pitch < 1 ? 1 : .98 + K.pitch * .02); g.gain.value = (.42 + Math.random() * .06) * PG;
        src.connect(g); g.connect(bus); if (S._last && S._last.k === K && S._last.A === A && S._last.t < t) { const o = S._last; o.g.gain.setValueAtTime(o.g.gain.value, t); o.g.gain.linearRampToValueAtTime(0, t + .025); try { o.s.stop(t + .03); } catch (e) { } }
        src.start(t); S._last = { s: src, g, k: K, A, t }; }
      else { /* Runde 378: the layers come from the gun (waffen.js klang) - until the recordings have loaded */
      nz(t - .004, K.mech[1], 'highpass', K.mech[0], K.mech[0], .7, K.mech[2], dry);            /* 1 mechanics */
      nz(t, K.crack[1], 'highpass', K.crack[0], K.crack[0], .5, K.crack[2], dry);                 /* 2 crack */
      nz(t, K.body[2], 'lowpass', K.body[0], K.body[1], .8, K.body[3], dry); }                     /* 3 body */
      { const o = A.createOscillator(), g = A.createGain(); o.frequency.setValueAtTime(K.punch[0] * v, t); o.frequency.exponentialRampToValueAtTime(K.punch[1], t + K.punch[2]);
        g.gain.setValueAtTime(K.punch[3] * (PB ? .55 : 1), t); g.gain.exponentialRampToValueAtTime(.0005, t + K.punch[2] + .02); o.connect(g); g.connect(dry); o.start(t); o.stop(t + K.punch[2] + .04); } /* 4 punch */
      if (K.pumpe) { const tp = t + K.pumpe; if (S.probeBuf('pumpe')) S.probe('pumpe', .4, tp, A, bus); else { S.mech(A, 'zurueck', tp, .3, bus); S.mech(A, 'vor', tp + .16, .36, bus); } S.mech(A, 'huelse', tp + .62, .09, bus); S.mech(A, 'huelse', tp + .76, .04, bus); } /* Runde 402: pump after each shot - back (spent shell out), forward, the hull bounces on the ground */
      nz(t + .008, K.tail[2], 'bandpass', K.tail[0], K.tail[1], .9, K.tail[3] * (PB ? .12 : .22), S._rv);                 /* 5 tail into the shared room */                 /* 5 tail */
      for (const d of echo || []) { if (!(d > .02 && d < .5)) continue; if (!ctx && window.HXSND && HXSND.voice && !HXSND.voice('effekte', .2 + d)) continue; /* Runde 409: echoes are the first to go when it gets crowded */ nz(t + d, .16, 'lowpass', 1600, 300, .7, K.echo * Math.min(1, .06 / d + .3), bus); } /* 6 street echo */ },
    /* Runde 402 (Nutzer: Nachladegeräusch der Pumpgun schlecht, eher ein letztes Klacken; Durchrepetieren nach jedem Schuss klingt anders).
       Metal parts as modal sounds instead of filtered noise: a few inharmonic resonances that ring out within 5-70 ms, over a short noise
       transient, made once per sample rate. zurueck: the slide rubs back and hits its stop ("tschk"); vor: it slams home, heavier and lower
       ("klack"); patrone: a shell pushed into the tube - plastic scrape, the shell latch snaps; huelse: the empty plastic hull on the ground. */
    mech(A, name, t, g0, to) { const sr = A.sampleRate; if (!this._mb || this._mb.sr !== sr) this._mb = mkMech(sr);
      const s = A.createBufferSource(), g = A.createGain(); s.buffer = this._mb[name]; s.playbackRate.value = .95 + Math.random() * .1; g.gain.value = g0; s.connect(g); g.connect(to); s.start(t); },
    reload(n, gap, pre, ctx) { /* Runde 402: shell after shell into the tube (quiet clicks), then one loud rack that chambers a shell - the last "klack" (ctx: render offline) */
      const A = ctx || ac; if (!A) return; const out = ctx ? ctx.destination : window.HXSND ? HXSND.node(A, 'effekte') : A.destination, t0 = A.currentTime + pre;
      const rec = this.probeBuf('patrone1') && this.probeBuf('pumpe_voll'); /* Runde 406: recorded shells and the recorded final rack */
      for (let k = 0; k < n; k++) { const tk = t0 + k * gap + (Math.random() - .5) * .05; if (rec) this.probe(k % 2 ? 'patrone2' : 'patrone1', .3 + Math.random() * .06, tk, A, out); else this.mech(A, 'patrone', tk, .28 + Math.random() * .06, out); }
      const tp = t0 + n * gap + .12; if (rec) this.probe('pumpe_voll', .5, tp, A, out); else { this.mech(A, 'zurueck', tp, .5, out); this.mech(A, 'vor', tp + .14, .62, out); } },
    /* Runde 406: recorded sounds (demo/klang/*.wav), loaded on the first use of any gun sound; until then the synthetic layers stand in */
    probeBuf(n) { const P = this._pr || (this._pr = {}); if (P[n] === undefined) { P[n] = null; const A = ac || (window.AudioContext || window.webkitAudioContext) && (ac = new (window.AudioContext || window.webkitAudioContext)());
        if (A) fetch('klang/' + n + '.wav?v=1').then(r => r.arrayBuffer()).then(b => new Promise((ok, no) => A.decodeAudioData(b, ok, no))).then(buf => { P[n] = buf; }).catch(() => { }); }
      return P[n]; },
    probeLoad() { for (const n of ['schrot1', 'schrot2', 'gewehr_aus', 'uzi_aus', 'pumpe', 'pumpe_voll', 'patrone1', 'patrone2', 'leer']) this.probeBuf(n); },
    probe(n, g0, t, A, to) { A = A || ac; const b = this.probeBuf(n); if (!A || !b) return; const s = A.createBufferSource(), g = A.createGain(); s.buffer = b; s.playbackRate.value = .97 + Math.random() * .06; g.gain.value = g0;
      s.connect(g); g.connect(to || (window.HXSND ? HXSND.node(A, 'effekte') : A.destination)); s.start(t || A.currentTime); },
    /* Runde 573: sword sounds - a swoosh (band-passed noise, the band sweeping up and down, loudest at the strike) and on a hit a short
       bright cut plus a dull thud (the gore burst adds its wet splat) */
    swoosh(c, pre) { try { ac = ac || new (window.AudioContext || window.webkitAudioContext)(); ac.resume(); } catch (e) { return; }
      const t = ac.currentTime + (pre || 0) + .02, L = .24, b = ac.createBuffer(1, ac.sampleRate * L | 0, ac.sampleRate), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      const s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain(), p = 1 + ((c || 1) - 2) * .08; s.buffer = b; f.type = 'bandpass'; f.Q.value = 1.4;
      f.frequency.setValueAtTime(380 * p, t); f.frequency.exponentialRampToValueAtTime(1700 * p, t + .1); f.frequency.exponentialRampToValueAtTime(520 * p, t + L);
      g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(.38, t + .09); g.gain.exponentialRampToValueAtTime(.0001, t + L);
      s.connect(f); f.connect(g); g.connect(window.HXSND ? HXSND.node(ac, 'effekte') : ac.destination); s.start(t); s.stop(t + L); },
    slice(kill) { if (!ac) return; const t = ac.currentTime, L = .07, b = ac.createBuffer(1, ac.sampleRate * L | 0, ac.sampleRate), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / d.length * 5);
      const out = window.HXSND ? HXSND.node(ac, 'effekte') : ac.destination, s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain(); s.buffer = b; f.type = 'bandpass'; f.frequency.value = 2600; f.Q.value = .9; g.gain.value = kill ? .5 : .35;
      s.connect(f); f.connect(g); g.connect(out); s.start(t);
      const o = ac.createOscillator(), og = ac.createGain(); o.type = 'sine'; o.frequency.setValueAtTime(kill ? 140 : 170, t); o.frequency.exponentialRampToValueAtTime(48, t + .16);
      og.gain.setValueAtTime(kill ? .5 : .32, t); og.gain.exponentialRampToValueAtTime(.0001, t + .18); o.connect(og); og.connect(out); o.start(t); o.stop(t + .2); },
    bump(v) {
      if (!ac) return; const t = ac.currentTime, o = ac.createOscillator(), g = ac.createGain();
      o.type = 'triangle'; o.frequency.setValueAtTime(90, t); o.frequency.exponentialRampToValueAtTime(35, t + .25);
      g.gain.setValueAtTime(Math.min(.35, v * .02), t); g.gain.exponentialRampToValueAtTime(.001, t + .3); o.connect(g); g.connect((window.HXSND ? HXSND.node(ac, 'aufprall') : ac.destination)); o.start(t); o.stop(t + .32);
    }
  };
})();

/* ------------------------------------------------------------ route over the loaded streets */
const ONEW = new Set(); // edges of one-way roads (either direction key)
/* Runde 486: near = [x, z, r] - only roads that come within r of that point (the traffic around the player: 35 ms for all 16 000 roads of
   Berlin on every new tile, a few ms for the 650 m around). Without it the whole loaded map as before (autopilot routes) */
function roadNear(r, near) { let b = r._bb; if (!b) { const p = r.p; b = r._bb = [1e9, 1e9, -1e9, -1e9]; for (let i = 0; i < p.length; i += 2) { if (p[i] < b[0]) b[0] = p[i]; if (p[i] > b[2]) b[2] = p[i]; if (p[i + 1] < b[1]) b[1] = p[i + 1]; if (p[i + 1] > b[3]) b[3] = p[i + 1]; } }
  return b[2] > near[0] - near[2] && b[0] < near[0] + near[2] && b[3] > near[1] - near[2] && b[1] < near[1] + near[2]; }
/* Runde 710: foot = the net for walking: streets and paths, no motorways and road tunnels, no one-way rule; w 4 = path, from 5 on a street of that width */
function buildGraph(near, foot) {
  ONEW.clear(); const tunNodes = new Set(), tunEnds = [], xs = [], zs = [], adj = [], ny = [], ye = [], hp = new Map(), hpAdd = (a, b, r, sa, sb) => { const k = a * 1e7 + b; let l = hp.get(k); if (!l) hp.set(k, l = []); l.push(r, sa, sb); }, cell = new Map(), key = (x, z) => Math.floor(x / 4) * 100003 + Math.floor(z / 4);
  const nodeAt = (x, z, y, e = null) => { // corners of neighbouring tiles and crossing roads closer than 2.5 m become one node
    const cx = Math.floor(x / 4), cz = Math.floor(z / 4);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const l = cell.get((cx + a) * 100003 + cz + b); if (l) for (const n of l) if ((xs[n] - x) ** 2 + (zs[n] - z) ** 2 < 6.25) { if (y !== null && ny[n] === ny[n]) { if (Math.abs(ny[n] - y) > 2) continue; } else { const g = y !== null ? y : e, h = ny[n] === ny[n] ? ny[n] : ye[n]; if (g !== null && h !== null && Math.abs(h - g) > 3) continue; } /* Runde 655: only estimated */ /* Runde 653: one above the other - no junction */ if (y !== null && ny[n] !== ny[n]) ny[n] = y; if (ye[n] === null) ye[n] = e; return n; } }
    const n = xs.length; xs.push(x); zs.push(z); adj.push([]); ny.push(y === null ? NaN : y); ye.push(e); const k = key(x, z); let l = cell.get(k); if (!l) cell.set(k, l = []); l.push(n); return n;
  };
  for (const t of foot ? [...tiles.values(), { roads: foot }] : tiles.values()) for (const r of t.roads || []) {
    if (foot ? r.k !== 'm' && r.k !== 'p' || r.a : r.k !== 'm' && !(r.k === 't' && !r.rail)) continue; const one = foot ? 0 : r.o; if (near && !roadNear(r, near)) continue; const p = r.p; let prev = -1; const tunF = r.k === 't' ? 2000 : 0; if (tunF) tunEnds.push([p[0], p[1]], [p[p.length - 2], p[p.length - 1]]); let sv = 0, sp = 0; // tunnels: driven through, no junctions with streets above (Runde 80)
    for (let i = 0; i < p.length; i += 2) {
      if (i) sv += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]); const j9 = i ? i - 2 : 0, l9 = Math.hypot(p[j9 + 2] - p[j9], p[j9 + 3] - p[j9 + 1]) || 1, n = nodeAt(p[i], p[i + 1], tunF ? tubeY(p[i], p[i + 1], (p[j9 + 2] - p[j9]) / l9, (p[j9 + 3] - p[j9 + 1]) / l9) : roadY(r, sv), tunF ? null : roadE(r, sv)); /* Runde 654 (Essen, A 40 under the Kruppstraße: the street above was tied to the tunnel 5 m below it, cars piled up there): a tunnel has the height of its tube */ if (tunF) tunNodes.add(n);
      if (prev >= 0 && prev !== n) { const d = Math.hypot(xs[n] - xs[prev], zs[n] - zs[prev]), w = (foot ? r.k === 'p' ? 4 : Math.max(5, r.w) : r.w) + (r.a ? 1000 : 0) + (r.b || tunF ? 2000 : 0); // w carries the flags (motorway, bridge/tunnel)
        hpAdd(prev, n, r, sp, sv); hpAdd(n, prev, r, sv, sp); if (!(one < 0)) adj[prev].push(n, d, w); if (!(one > 0)) adj[n].push(prev, d, w); // Runde 76: one-way (motorway carriageways) only along their direction
        if (one) { ONEW.add(prev * 1e7 + n); ONEW.add(n * 1e7 + prev); } }
      if (prev !== n) sp = sv; prev = n;
    }
  }
  // Runde 80: a tunnel end and the street before its portal often do not share a corner (4-8 m apart in the data): join them
  for (const [ex, ez] of tunEnds) { let a = -1, b = -1, ad = 1, bd = 100; const cx = Math.floor(ex / 4), cz = Math.floor(ez / 4);
    for (let u = -3; u <= 3; u++) for (let v = -3; v <= 3; v++) { const l = cell.get((cx + u) * 100003 + cz + v); if (l) for (const n of l) { const d = (xs[n] - ex) ** 2 + (zs[n] - ez) ** 2; if (d < ad) { ad = d; a = n; } } }
    if (a < 0) continue; const ty = tubeY(ex, ez); for (let u = -3; u <= 3; u++) for (let v = -3; v <= 3; v++) { const l = cell.get((cx + u) * 100003 + cz + v); if (l) for (const n of l) { if (n === a || tunNodes.has(n) || ty !== null && Math.abs((ny[n] === ny[n] ? ny[n] : ye[n] ?? ty) - ty) > 3 /* Runde 654: a tunnel without an approach (garages) joins nothing */) continue; const d = (xs[n] - ex) ** 2 + (zs[n] - ez) ** 2 + (ty !== null && ny[n] === ny[n] ? 25 * Math.max(0, Math.abs(ny[n] - ty) - 1) : 0); /* Runde 653: the street on the level of the tube's end */ if (d < bd && !adj[a].some((m, k) => k % 3 === 0 && m === n)) { bd = d; b = n; } } }
    if (b >= 0) { const d = Math.hypot(xs[a] - xs[b], zs[a] - zs[b]); adj[a].push(b, d, 2010); adj[b].push(a, d, 2010); } }
  // the map tiles often have no shared corner where streets meet (T-junctions end on the other line, crossings without a corner):
  // join every dead end to the nearest other street within 5 m, and every pair of segments that cross each other
  const segs = [], sg = new Map(), SC = 20;
  for (let a = 0; a < adj.length; a++) for (let k = 0; k < adj[a].length; k += 3) { const b = adj[a][k]; if (a < b || ONEW.has(a * 1e7 + b)) segs.push(a, b, adj[a][k + 2]); } // one-way: stored as a -> b
  for (let i = 0; i < segs.length; i += 3) { const a = segs[i], b = segs[i + 1];
    for (let cx = Math.floor((Math.min(xs[a], xs[b]) - 5) / SC); cx <= Math.floor((Math.max(xs[a], xs[b]) + 5) / SC); cx++)
      for (let cz = Math.floor((Math.min(zs[a], zs[b]) - 5) / SC); cz <= Math.floor((Math.max(zs[a], zs[b]) + 5) / SC); cz++) { const k = cx * 100003 + cz; let l = sg.get(k); if (!l) sg.set(k, l = []); l.push(i); } }
  const link = (a, b, w) => { if (a === b) return; const d = Math.hypot(xs[a] - xs[b], zs[a] - zs[b]); adj[a].push(b, d, w); adj[b].push(a, d, w); };
  const link1 = (a, b, w) => { if (a === b) return; const d = Math.hypot(xs[a] - xs[b], zs[a] - zs[b]); adj[a].push(b, d, w); };
  const hpCut = (m, a, b) => { const la = Math.hypot(xs[m] - xs[a], zs[m] - zs[a]), f = la / (la + Math.hypot(xs[m] - xs[b], zs[m] - zs[b]) || 1); for (const [p, q, g] of [[a, b, f], [b, a, 1 - f]]) { const l = hp.get(p * 1e7 + q); if (l) for (let k = 0; k < l.length; k += 3) { const c = l[k + 1] + (l[k + 2] - l[k + 1]) * g; hpAdd(p, m, l[k], l[k + 1], c); hpAdd(m, q, l[k], c, l[k + 2]); } } if (ny[m] !== ny[m]) { const y = segY(a, b, f); if (y !== null) ny[m] = y; else ye[m] = hY(a, b, f); } };
  const segY = (a, b, f) => { const l = hp.get(a * 1e7 + b); if (l) for (let k = 0; k < l.length; k += 3) if (l[k].k !== 't') { const h = roadY(l[k], l[k + 1] + (l[k + 2] - l[k + 1]) * f); if (h !== null) return h; } else { const L = Math.hypot(xs[b] - xs[a], zs[b] - zs[a]) || 1, h = tubeY(xs[a] + (xs[b] - xs[a]) * f, zs[a] + (zs[b] - zs[a]) * f, (xs[b] - xs[a]) / L, (zs[b] - zs[a]) / L); if (h !== null) return h; } return null; };
  const hY = (a, b, f) => { const h = segY(a, b, f); if (h !== null) return h; const g = n => ny[n] === ny[n] ? ny[n] : ye[n] ?? null, p = g(a), q = g(b); return p === null ? q : q === null ? p : p + (q - p) * f; }; /* Runde 655: estimated past the tile's edge */
  const split = (m, a, b, w) => { hpCut(m, a, b); if (ONEW.has(a * 1e7 + b)) { link1(a, m, w); link1(m, b, w); ONEW.add(a * 1e7 + m); ONEW.add(m * 1e7 + a); ONEW.add(m * 1e7 + b); ONEW.add(b * 1e7 + m); } else { link(m, a, w); link(m, b, w); } }; // a one-way stays one-way where it is split
  const grade = w => w >= 1000; // motorway or bridge/tunnel: crosses others without a junction
  const addNode = (x, z) => { const n = xs.length; xs.push(x); zs.push(z); adj.push([]); ny.push(NaN); return n; };
  const n0 = adj.length;
  /* Runde 287 (Munich old town: the car stood on a one-way piece whose end joined nothing - 2 nodes reachable): a dead end is a node with
     ONE neighbour, counting edges in and out - the end of a one-way street has no edge out at all and was never joined before */
  const nb = adj.map(a => { const s = new Set(); for (let k = 0; k < a.length; k += 3) s.add(a[k]); return s; });
  for (let n = 0; n < n0; n++) for (let k = 0; k < adj[n].length; k += 3) nb[adj[n][k]].add(n);
  for (let n = 0; n < n0; n++) {
    if (nb[n].size !== 1) continue; // dead end
    const other = nb[n].values().next().value, ow = adj[n].length ? adj[n][2] : (() => { const a = adj[other]; for (let k = 0; k < a.length; k += 3) if (a[k] === n) return a[k + 2]; return 0; })();
    const l = sg.get(Math.floor(xs[n] / SC) * 100003 + Math.floor(zs[n] / SC)); if (!l) continue;
    let best = -1, bd = 25, bt = 0;
    for (const i of l) { const a = segs[i], b = segs[i + 1]; if (a === n || b === n || a === other || b === other) continue; if (segs[i + 2] >= 1000 && ow < 1000) continue; if (ow >= 1000 && ow < 2000 && segs[i + 2] < 1000) continue; // a dead end never joins a motorway sideways (nor a motorway end a street below it)
      const dx = xs[b] - xs[a], dz = zs[b] - zs[a], L2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((xs[n] - xs[a]) * dx + (zs[n] - zs[a]) * dz) / L2));
      const d = (xs[a] + dx * t - xs[n]) ** 2 + (zs[a] + dz * t - zs[n]) ** 2; if (d < bd) { if (ny[n] !== ny[n] && ye[n] !== null && ye[n] !== undefined) { const h = hY(a, b, t); if (h !== null && Math.abs(h - ye[n]) > 3) continue; } if (ny[n] === ny[n]) { const h = hY(a, b, t); if (h !== null && Math.abs(h - ny[n]) > 2) continue; } bd = d; best = i; bt = t; } }
    if (best >= 0) { const a = segs[best], b = segs[best + 1], m = addNode(xs[a] + (xs[b] - xs[a]) * bt, zs[a] + (zs[b] - zs[a]) * bt); split(m, a, b, segs[best + 2]); link(m, n, segs[best + 2]); if (ny[n] !== ny[n]) ny[n] = ny[m]; /* Runde 653: an end 20 m inside the neighbour tile has no height of its own */ }
  }
  const seenX = new Set();
  for (const l of sg.values()) for (let p = 0; p < l.length; p++) for (let q = p + 1; q < l.length; q++) {
    const i = l[p], j = l[q]; if (seenX.has(i * 1e7 + j)) continue; seenX.add(i * 1e7 + j); const a = segs[i], b = segs[i + 1], c = segs[j], d = segs[j + 1]; if (a === c || a === d || b === c || b === d) continue; if (grade(segs[i + 2]) || grade(segs[j + 2])) continue;
    const r1x = xs[b] - xs[a], r1z = zs[b] - zs[a], r2x = xs[d] - xs[c], r2z = zs[d] - zs[c], den = r1x * r2z - r1z * r2x; if (Math.abs(den) < 1e-6) continue;
    const t = ((xs[c] - xs[a]) * r2z - (zs[c] - zs[a]) * r2x) / den, u = ((xs[c] - xs[a]) * r1z - (zs[c] - zs[a]) * r1x) / den;
    if (t <= 0.02 || t >= 0.98 || u <= 0.02 || u >= 0.98) continue; { const h = hY(a, b, t), g = hY(c, d, u); if (h !== null && g !== null && Math.abs(h - g) > 2) continue; }
    const m = addNode(xs[a] + r1x * t, zs[a] + r1z * t); split(m, a, b, segs[i + 2]); split(m, c, d, segs[j + 2]);
  }
  for (let n = 0; n < ny.length; n++) if (ny[n] !== ny[n] && ye[n] !== null && ye[n] !== undefined) ny[n] = ye[n]; /* Runde 655: nobody knew better */
  return { xs, zs, adj, ny, hp, foot: !!foot };
}
// a point on the nearest street line becomes its own node (start: the endpoint behind the car costs a U-turn)
function attach(G, x, z, h, nth) { // hang a point onto the nearest street edge (nth: the nth-nearest edge instead)
  const cand = [];
  for (let a = 0; a < G.adj.length; a++) { const l = G.adj[a]; for (let k = 0; k < l.length; k += 3) { const b = l[k]; const one = ONEW.has(a * 1e7 + b); if (b < a && !one) continue; // two-way edges once, one-way edges in their direction (Runde 76)
    const dx = G.xs[b] - G.xs[a], dz = G.zs[b] - G.zs[a], L2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((x - G.xs[a]) * dx + (z - G.zs[a]) * dz) / L2));
    const d = (G.xs[a] + dx * t - x) ** 2 + (G.zs[a] + dz * t - z) ** 2; cand.push([d, a, b, t, l[k + 2], one]); } }
  cand.sort((p, q) => p[0] - q[0]); const c = cand[Math.min(nth || 0, cand.length - 1)];
  G.dist = c ? Math.sqrt(c[0]) : Infinity; if (!c) return 0;
  const [, a, b, t, w, one] = c, px = G.xs[a] + (G.xs[b] - G.xs[a]) * t, pz = G.zs[a] + (G.zs[b] - G.zs[a]) * t, n = G.xs.length;
  G.xs.push(px); G.zs.push(pz); G.adj.push([]);
  if (one) { // one-way (motorway carriageway): only on along it - no turning round on the spot
    G.adj[a].push(n, Math.hypot(G.xs[a] - px, G.zs[a] - pz), w); G.adj[n].push(b, Math.hypot(G.xs[b] - px, G.zs[b] - pz), w); ONEW.add(a * 1e7 + n); ONEW.add(n * 1e7 + b); return n; }
  for (const e of [a, b]) {
    let d = Math.hypot(G.xs[e] - px, G.zs[e] - pz);
    if (h !== null && d > .1 && ((G.xs[e] - px) * Math.sin(h) + (G.zs[e] - pz) * Math.cos(h)) < 0) d += 80; // turning round costs extra
    G.adj[n].push(e, d, w); G.adj[e].push(n, d, w);
  }
  return n;
}
function nearestNode(G, x, z) { let b = -1, bd = Infinity; for (let i = 0; i < G.xs.length; i++) { const d = (G.xs[i] - x) ** 2 + (G.zs[i] - z) ** 2; if (d < bd) { bd = d; b = i; } } return [b, Math.sqrt(bd)]; }
/* Runde 721: what a metre costs by kind of street, after the speed usually driven there (also in worker.js): motorway (its bridges and tunnels too), trunk road, main roads, residential street, service way */
const KOST = w => { const c = w % 1000; return Math.floor(w / 1000) % 2 ? .5 : c > 9.4 ? .65 : c > 8.4 ? 1.15 : c > 7.4 ? 1.35 : c > 6.4 ? 1.5 : c >= 4 ? 1.8 : 2.8; };
function aStar(G, s, t) { const kost = G.foot ? () => 1 : KOST, hf = G.foot ? 1 : .5; /* never more than the way can cost - else a detour over the motorway is not found */
  const N = G.xs.length, g = new Float64Array(N).fill(Infinity), from = new Int32Array(N).fill(-1), done = new Uint8Array(N), heap = [];
  const push = (n, f) => { heap.push([f, n]); let i = heap.length - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = i * 2 + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  const hx = n => Math.hypot(G.xs[n] - G.xs[t], G.zs[n] - G.zs[t]) * hf;
  g[s] = 0; push(s, hx(s));
  while (heap.length) {
    const [, n] = pop(); if (done[n]) continue; done[n] = 1; if (n === t) break;
    const a = G.adj[n]; for (let k = 0; k < a.length; k += 3) { const m = a[k], ng = g[n] + a[k + 1] * kost(a[k + 2]); if (ng < g[m]) { g[m] = ng; from[m] = n; push(m, ng + hx(m)); } }
  }
  if (!done[t]) return null;
  const path = []; for (let n = t; n >= 0; n = from[n]) path.push(n); path.reverse(); return path;
}
/* Runde 140: saved routes carry the street line the worker planned (A.line, local x/z). Where the game's own street net cannot reach
   the next point (a gap at a bridge, the other carriageway) the car follows that line instead: from its nearest point to the goal,
   every 3 m, 1.8 m right of the centre */
/* Runde 708 (Nutzer: "in der Cyberwelt fährt das eigene Auto immer gegen die Pfeiler"): the pillars of the lines above the street stand on its
   centre line. They are 1.2 m wide: both sides of the car (1.4 m) were free while the car aimed at the pillar itself, and the points of the line, 3 m
   apart, mostly missed it. Every point of the centre line that has a pillar within 1.5 m along the line, and the 45 m before and after it (the line
   does not swing from pillar to pillar): 2 = pillar here, 1 = pillars near */
const POST_LANE = 2.4;
function postsOn(cx, cz) { const N = cx.length, r = new Uint8Array(N);
  for (let k = 0; k < N; k++) { const a = Math.max(0, k - 1), b = Math.min(N - 1, k + 1); let dx = cx[b] - cx[a], dz = cz[b] - cz[a]; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l; let hit = false;
    for (let u = -1; u <= 1 && !hit; u++) for (let v = -.5; v <= .5 && !hit; v += .5) { const it = buildingAt(cx[k] + dx * u - dz * v, cz[k] + dz * u + dx * v); hit = !!it && it.maxx - it.minx < 4 && it.maxz - it.minz < 4; }
    if (hit) for (let q = Math.max(0, k - 15); q <= Math.min(N - 1, k + 15); q++) r[q] = Math.max(r[q], Math.abs(q - k) < 3 ? 2 : 1); }
  return r; }
function lineRoute(A) {
  const L = A.line; if (!L || L.length < 4) return false; let k0 = 0, bd = Infinity;
  for (let k = 0; k < L.length; k += 2) { const d = (L[k] - DV.x) ** 2 + (L[k + 1] - DV.z) ** 2; if (d < bd) { bd = d; k0 = k; } }
  if (bd > 80 * 80 || k0 >= L.length - 2) return false;
  const cx = [], cz = [];
  for (let k = k0; k + 2 < L.length; k += 2) { const ax = L[k], az = L[k + 1], bx = L[k + 2], bz = L[k + 3], m = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 3)); for (let q = 0; q < m; q++) { cx.push(ax + (bx - ax) * q / m); cz.push(az + (bz - az) * q / m); } }
  cx.push(L[L.length - 2]); cz.push(L[L.length - 1]);
  const po = postsOn(cx, cz), pts = []; for (let k = 0; k < cx.length; k++) { const a = Math.max(0, k - 1), b = Math.min(cx.length - 1, k + 1); let dx = cx[b] - cx[a], dz = cz[b] - cz[a]; const l = Math.hypot(dx, dz) || 1; const o = po[k] ? POST_LANE : 1.8; if (po[k]) A.po = true; pts.push(cx[k] - dz / l * o, cz[k] + dx / l * o); }
  DRV.route = Float32Array.from(pts); A.eng = engAn(DRV.route); DRV.routeFor = A; A.fb = false; A.idx = 0; A.partial = false; A.onLine = true; if (A.strecke) A.endDist = A.rest; return true;
}
/* Runde 715: houses close to the driving line (seen 9 m back and ahead): there the autopilot takes bends slowly, cuts no corner and does not drift.
   The line itself is moved off the walls: 1.6 m room on each side where the street has it, else the middle between the walls */
function engAn(R) { const n = R.length / 2, w = new Uint8Array(n), o = new Uint8Array(n), s = new Float32Array(n), X = new Float32Array(n), Z = new Float32Array(n); let any = false;
  for (let k = 0; k < n; k++) { const a = Math.max(0, k - 1), b = Math.min(n - 1, k + 1); let dx = R[b * 2] - R[a * 2], dz = R[b * 2 + 1] - R[a * 2 + 1]; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l; const x = R[k * 2], z = R[k * 2 + 1]; X[k] = -dz; Z[k] = dx;
    const re = buildingAt(x - dz * 1.8, z + dx * 1.8), li = buildingAt(x + dz * 1.8, z - dx * 1.8);
    if (re || li || buildingAt(x - dz * 3.6, z + dx * 3.6) || buildingAt(x + dz * 3.6, z - dx * 3.6) || buildingAt(x + dx * 3.6, z + dz * 3.6)) w[k] = 1;
    if ((re || li) && !buildingAt(x, z)) { const frei = q => { let d = .4; while (d < 3.4 && !buildingAt(x - dz * d * q, z + dx * d * q)) d += .4; return d; }, fr = frei(1), fl = frei(-1); s[k] = fr + fl < 4 ? (fr - fl) / 2 : fr < 2 ? fr - 2 : fl < 2 ? 2 - fl : 0; if (s[k]) any = true; } }
  if (any) for (let k = 0; k < n - 1; k++) { let m = 0; for (let q = Math.max(0, k - 2); q <= Math.min(n - 1, k + 2); q++) { const v = s[q] * (1 - Math.abs(q - k) * .3); if (Math.abs(v) > Math.abs(m)) m = v; } if (s[k] && s[k] * m < 0) m = s[k]; if (m) { R[k * 2] += X[k] * m; R[k * 2 + 1] += Z[k] * m; } }
  for (let k = 0; k < n; k++) if (w[k]) for (let q = Math.max(0, k - 3); q <= Math.min(n - 1, k + 3); q++) o[q] = 1;
  return o; }
/* Runde 719 (Leipzig, Heidelberg: the car stood in a pedestrian zone, the nearest street lay 110 m away behind houses, and it drove at them): the way over
   open ground - squares, paths, yards - from (x0, z0) to (x1, z1), 1.6 m off every wall. A* on a 2 m grid, at most 14000 cells; null: walled in.
   Only asked for when a house stands in the straight line, and kept while the car follows it (A.um) */
function freiWeg(x0, z0, x1, z1, K = 1.6) { const RAND = 70, ox = Math.min(x0, x1) - RAND, oz = Math.min(z0, z1) - RAND, B = Math.ceil(Math.abs(x1 - x0) + 2 * RAND), T = Math.ceil(Math.abs(z1 - z0) + 2 * RAND), R = new Uint8Array(B * T);
  /* the outlines drawn once into a 1 m grid (edges and inside): asking every outline for every cell took half a second on a phone */
  const seen = new Set(); for (let i = Math.floor(ox / CELL); i <= Math.floor((ox + B) / CELL); i++) for (let j = Math.floor(oz / CELL); j <= Math.floor((oz + T) / CELL); j++) for (const it of bgrid.get(gk(i, j)) || []) { if (seen.has(it)) continue; seen.add(it); if (itemGhost(it) || it.l2cov) continue; const p = it.p, n = p.length;
    for (let a = 0, b = n - 2; a < n; b = a, a += 2) { const ax = p[b] - ox, az = p[b + 1] - oz, dx = p[a] - p[b], dz = p[a + 1] - p[b + 1], m = Math.ceil(Math.max(Math.abs(dx), Math.abs(dz)) * 1.5) || 1; for (let q = 0; q <= m; q++) { const u = Math.floor(ax + dx * q / m), v = Math.floor(az + dz * q / m); if (u >= 0 && v >= 0 && u < B && v < T) R[v * B + u] = 1; } }
    for (let v = Math.max(0, Math.floor(it.minz - oz)), e = Math.min(T - 1, Math.floor(it.maxz - oz)); v <= e; v++) { const z = oz + v + .5, X = []; for (let a = 0, b = n - 2; a < n; b = a, a += 2) if ((p[a + 1] > z) !== (p[b + 1] > z)) X.push((p[b] - p[a]) * (z - p[a + 1]) / (p[b + 1] - p[a + 1]) + p[a] - ox); X.sort((q, w) => q - w); for (let q = 0; q + 1 < X.length; q += 2) for (let u = Math.max(0, Math.round(X[q])); u < X[q + 1] && u < B; u++) R[v * B + u] = 1; } }
  const pass = PASS_APP.size > 0, da = (x, z) => { const u = Math.floor(x - ox), v = Math.floor(z - oz); return u < 0 || v < 0 || u >= B || v >= T || R[v * B + u] === 1 && !(pass && inPassage(x, z)); }, wand = (x, z) => da(x, z) || da(x + K, z) || da(x - K, z) || da(x, z + K) || da(x, z - K);
  /* A*: arrays over 2 m cells; 0 not looked at, 1 free, 2 blocked, 3 done */
  const C = 2, W = B >> 1, D = T >> 1, st = new Uint8Array(W * D), G = new Float32Array(W * D).fill(1e9), Y = new Float32Array(W * D), von = new Int32Array(W * D).fill(-1), X = i => ox + i * C + 1, Z = j => oz + j * C + 1;
  const si = Math.floor((x0 - ox) / C), sj = Math.floor((z0 - oz) / C), ti = Math.floor((x1 - ox) / C), tj = Math.floor((z1 - oz) / C), h = (i, j) => Math.hypot(i - ti, j - tj), H = [];
  const frei = (i, j, y) => { /* Runde 736 (Siegen Bahnhofstraße: planned over the river bank under the deck of a foot bridge, the car ran against its edge 1.8 m high): y = height of the cell before */ if (i < 0 || j < 0 || i >= W || j >= D) return false; const k = j * W + i; if (!st[k]) { const x = X(i), z = Z(j); if (Math.abs(i - si) + Math.abs(j - sj) > 1 && (wand(x, z) || waterAt(x, z) || steg(x, z))) st[k] = 2; else { st[k] = 1; Y[k] = terrainH(x, z, y); } } return st[k] !== 2; };
  const push = e => { let n = H.push(e) - 1; while (n) { const p = (n - 1) >> 1; if (H[p][0] <= e[0]) break; H[n] = H[p]; n = p; } H[n] = e; }, pop = () => { const t = H[0], e = H.pop(), m = H.length; if (m) { let n = 0; for (;;) { let c = n * 2 + 1; if (c >= m) break; if (c + 1 < m && H[c + 1][0] < H[c][0]) c++; if (H[c][0] >= e[0]) break; H[n] = H[c]; n = c; } H[n] = e; } return t; };
  frei(si, sj, Math.hypot(x0 - DV.x, z0 - DV.z) < 3 ? DV.y : undefined); G[sj * W + si] = 0; push([h(si, sj), si, sj]); let ziel = -1, zahl = 0; while (H.length && zahl < 14000) { const [, i, j] = pop(), k = j * W + i; if (st[k] === 3) continue; st[k] = 3; zahl++; if (Math.abs(i - ti) < 2 && Math.abs(j - tj) < 2) { ziel = k; break; }
    for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) { if (!u && !v) continue; const a = i + u, b = j + v, q = b * W + a; if (!frei(a, b, Y[k]) || st[q] === 3 || (u && v && (!frei(a, j, Y[k]) || !frei(i, b, Y[k])))) continue; const l = G[k] + (u && v ? 1.414 : 1); const dy = Math.abs(Y[q] - Y[k]); if (l >= G[q] || dy > (K > 1.5 ? .8 : 1.2)) continue; /* Runde 736 (Siegen: down the river bank beside a bridge, stuck at its edge): first a way no steeper than 40 % */ G[q] = l; von[q] = k; push([l + h(a, b), a, b]); } }
  if (ziel < 0) return null; const P = []; for (let k = ziel; k >= 0; k = von[k]) P.push([X(k % W), Z(Math.floor(k / W))]); P.push([x0, z0]); P.reverse(); P.push([x1, z1]);
  /* straight pieces instead of the steps of the grid, a point every 3 m */
  const sicht = (p, q) => { const L = Math.hypot(q[0] - p[0], q[1] - p[1]); for (let d = 2; d < L; d += 1.5) if (wand(p[0] + (q[0] - p[0]) * d / L, p[1] + (q[1] - p[1]) * d / L)) return false; return geradeFrei(p[0], p[1], q[0], q[1], K > 1.5 ? .8 : 1.2); };
  const o = []; let n = 0; while (n < P.length - 1) { let m = n + 1; for (let s = 32; s > 0; s >>= 1) while (m + s < P.length && s <= 32 && sicht(P[n], P[m + s])) m += s; const p = P[n], q = P[m], L = Math.hypot(q[0] - p[0], q[1] - p[1]), c = Math.max(1, Math.round(L / 3)); for (let e = 0; e < c; e++) o.push(p[0] + (q[0] - p[0]) * e / c, p[1] + (q[1] - p[1]) * e / c); n = m; }
  return o; }
/* Runde 732 (Pforzheim: the nearest street lay across the river, the car stood at the bank; Potsdam: 270 m from the bridge over the railway yard): can a car go straight from a to b -
   no house, no water, no step over 1.2 m (edge of a bridge, retaining wall) */
function geradeFrei(x0, z0, x1, z1, S = 1.2) { const L = Math.hypot(x1 - x0, z1 - z0); let h = Math.hypot(x0 - DV.x, z0 - DV.z) < 3 ? DV.y : null; for (let d = 2; d < L - 1; d += 2) { const x = x0 + (x1 - x0) * d / L, z = z0 + (z1 - z0) * d / L; if (buildingAt(x, z) || waterAt(x, z) || steg(x, z)) return false; const y = h === null ? terrainH(x, z) : terrainH(x, z, h); if (h !== null && Math.abs(y - h) > S) return false; h = y; } return true; }
function vorweg(A, x1, z1) { const L = Math.hypot(x1 - DV.x, z1 - DV.z); if (L < 8 || L > 420) return null; if (geradeFrei(DV.x, DV.z, x1, z1, .8)) return null;
  const U = A.um; if (U && Math.hypot(U.x - x1, U.z - z1) < 3) { if (!U.p) return null; let b = 64, bk = -1; for (let k = 0; k < U.p.length; k += 2) { const d = (U.p[k] - DV.x) ** 2 + (U.p[k + 1] - DV.z) ** 2; if (d < b) { b = d; bk = k; } } if (bk >= 0) return U.p.slice(bk); }
  A.um = { x: x1, z: z1, p: freiWeg(DV.x, DV.z, x1, z1) || freiWeg(DV.x, DV.z, x1, z1, 1) /* a narrow lane */ }; return A.um.p; }
/* Runde 720 (Munich Marienplatz, Leipzig: the car stands on a square, the nearest street is a one-way leading once round the old town): where to join the street net.
   Among the streets up to 120 m farther than the nearest usable one the node with the shortest way in all - across the squares (counted double) and on from
   there to t; the way from every node comes from one search back from t. -1: none within 400 m */
/* Runde 725 (Bamberg, Aachen: the car stood 17 m beside its street, the goal on a cut-off lane - it wanted straight through the houses and stood still): does the net from here lead on (more than 200 points)? */
function netzGross(G, s) { const S = new Uint8Array(G.xs.length), st = [s]; S[s] = 1; let c = 1; while (st.length && c < 200) { const a = G.adj[st.pop()]; for (let k = 0; k < a.length; k += 3) if (!S[a[k]]) { S[a[k]] = 1; c++; st.push(a[k]); } } return c >= 200; }
function einstieg(G, t, A) { const N = G.xs.length, radj = Array.from({ length: N }, () => []); for (let n = 0; n < N; n++) { const a = G.adj[n]; for (let k = 0; k < a.length; k += 3) radj[a[k]].push(n, a[k + 1]); }
  const wg = new Float64Array(N).fill(Infinity), fertig = new Uint8Array(N), H = [[0, t]]; wg[t] = 0;
  while (H.length) { const top = H[0], last = H.pop(); if (H.length) { let i = 0; for (;;) { let c = i * 2 + 1; if (c >= H.length) break; if (c + 1 < H.length && H[c + 1][0] < H[c][0]) c++; if (H[c][0] >= last[0]) break; H[i] = H[c]; i = c; } H[i] = last; }
    const n = top[1]; if (fertig[n]) continue; fertig[n] = 1; const l = radj[n]; for (let k = 0; k < l.length; k += 2) { const m = l[k], v = wg[n] + l[k + 1]; if (fertig[m] || v >= wg[m]) continue; wg[m] = v; let i = H.push(null) - 1; while (i) { const p = (i - 1) >> 1; if (H[p][0] <= v) break; H[i] = H[p]; i = p; } H[i] = [v, m]; } }
  const da = [], an = n => { const a = G.adj[n]; for (let k = 2; k < a.length; k += 3) if (a[k] >= 1000) return false; return true; }; let bd = 400; /* not onto a motorway, a bridge, into a tunnel */
  for (let n = 0; n < N; n++) { if (n === t || wg[n] === Infinity) continue; const d = Math.hypot(G.xs[n] - DV.x, G.zs[n] - DV.z); if (d < 400 && an(n)) { da.push(n, d); if (d < bd) bd = d; } }
  if (A) { /* Runde 725 (Mainz, the square at the cathedral: the best place to join lay behind houses, no way led there - the car stood until the trip was given up): the best one it can get to, at most 6 tries */
    const C = []; for (let k = 0; k < da.length; k += 2) if (da[k + 1] < bd + 160) C.push([da[k + 1] * 2 + wg[da[k]], da[k]]); C.sort((p, q) => p[0] - q[0]); let v = 0;
    for (const [, n] of C) { const x = G.xs[n], z = G.zs[n]; if ((A.sperr || []).some(q => Math.hypot(q[0] - x, q[1] - z) < 20)) continue; vorweg(A, x, z); if (!(A.um && !A.um.p && Math.hypot(A.um.x - x, A.um.z - z) < 3)) return n; (A.sperr = A.sperr || []).push([x, z]); if (++v > 5) break; } return -1; }
  let bn = -1, bs = Infinity; for (let k = 0; k < da.length; k += 2) if (da[k + 1] < bd + 120 && da[k + 1] * 2 + wg[da[k]] < bs) { bs = da[k + 1] * 2 + wg[da[k]]; bn = da[k]; } return bn; }
/* Runde 721 (Nutzer: "Fährt der Autopilot auch über eine Autobahn, wenn das sinnvoll ist? So wie bei Google Maps"): only the map around the car is loaded, a goal
   beyond it was driven at as the crow flies. The worker plans the whole way over the street tiles (as for saved routes); the car then plans in its own
   street net to a point 800 m (motorway 1.5 km) ahead on that way, again and again. A.strecke: the way (local x/z), A.sk: the piece it is on, A.rest: metres left behind that point */
let FERNID = 0; const FERNW = new Map();
function fernPlan(A) { const id = 'f' + (++FERNID); A.wart = true; A.fernT = A.clock || 0; if (!fernPlan.on) { fernPlan.on = true; worker.addEventListener('message', e => { const f = e.data.type === 'route' && FERNW.get(e.data.id); if (f) { FERNW.delete(e.data.id); f(e.data.r); } }); }
  FERNW.set(id, q => { if (DRV.auto !== A) return; const erst = A.wart && !A.strecke; A.wart = false; A.fehl = q.err || q.pts.length < 2 ? (A.fehl || 0) + 1 : 0;
    if (!q.err && q.pts.length > 1) { const S = new Float64Array(q.pts.length * 2); q.pts.forEach((p, k) => { const l = toLocal(p[0], p[1]); S[k * 2] = l.x; S[k * 2 + 1] = l.z; }); A.strecke = S; A.sk = 0; A.bestRem = undefined; A.fb = false; A.endDist = undefined; }
    A.t = 0; makeRoute(); if (erst && DRV.route) toast('Fahre nach ' + A.label + (A.strecke ? ' – ' + Math.round(q.km) + ' km' + (q.ab >= 1 ? ', davon ' + Math.round(q.ab) + ' km Autobahn' : '') : ' – Karte lädt unterwegs nach'), 3200); });
  worker.postMessage({ type: 'route', id, via: [[DV.x, DV.z], [A.x, A.z]], eps: 1.5 });
  setTimeout(() => { if (DRV.auto === A && A.wart) { A.wart = false; makeRoute(); } }, 9000); }
function abschnitt(A) { const S = A.strecke, N = S.length / 2; let b = Infinity, bk = A.sk, bt = 0;
  for (let k = A.sk, l = 0; k + 1 < N && l < 2000; k++) { const ax = S[k * 2], az = S[k * 2 + 1], dx = S[k * 2 + 2] - ax, dz = S[k * 2 + 3] - az, L = Math.hypot(dx, dz) || 1, t = Math.max(0, Math.min(1, ((DV.x - ax) * dx + (DV.z - az) * dz) / L / L)), d = Math.hypot(ax + dx * t - DV.x, az + dz * t - DV.z); if (d + (l + t * L) * .01 < b) { b = d + (l + t * L) * .01; bk = k; bt = t; } l += L; }
  A.sk = bk; A.ab = b; let x = S[bk * 2] + (S[bk * 2 + 2] - S[bk * 2]) * bt, z = S[bk * 2 + 1] + (S[bk * 2 + 3] - S[bk * 2 + 1]) * bt, l = 0, k = bk; const line = [x, z];
  const W = DRV.mw ? 1500 : 800; while (k + 1 < N && l < W) { const ex = S[k * 2 + 2], ez = S[k * 2 + 3], L = Math.hypot(ex - x, ez - z), s = Math.min(1, 50 / (L || 1)), u = x + (ex - x) * s, v = z + (ez - z) * s; if (l > 40 && !goalLoaded(u, v)) break; x = u; z = v; l += L * s; if (s === 1) { k++; line.push(x, z); } }
  if (k + 1 >= N) { A.rest = 0; A.line = line; return { x: A.x, z: A.z, l }; }
  line.push(x, z); let rest = Math.hypot(S[k * 2 + 2] - x, S[k * 2 + 3] - z); for (let q = k + 1; q + 1 < N; q++) rest += Math.hypot(S[q * 2 + 2] - S[q * 2], S[q * 2 + 3] - S[q * 2 + 1]); A.rest = rest; A.line = line; return { x, z, l }; }
function makeRoute() {
  const A = DRV.auto; if (!A || A.wart) return; const S = A.strecke ? abschnitt(A) : null, Z = S || A, REST = S ? A.rest : 0;
  /* Runde 720: the net of the whole loaded map (16000 nodes) took a quarter of a second on a phone for a goal 300 m away: first only the streets 700 m around car and goal, the whole map if they hold no way */
  const nr = S ? S.l / 2 + 150 /* Runde 721: no farther than the planned way can reach */ : Math.hypot(Z.x - DV.x, Z.z - DV.z) / 2 + 700; let G = null, s = 0, t = 0, dt = 0, weit = false, nodes = null;
  for (const near of nr < 1800 ? [[(Z.x + DV.x) / 2, (Z.z + DV.z) / 2, nr], undefined] : [undefined]) { G = buildGraph(near); if (!G.xs.length) continue; s = attach(G, DV.x, DV.z, DV.h); weit = G.dist > 15; t = attach(G, Z.x, Z.z, null); dt = G.dist; nodes = aStar(G, s, t); if (nodes || near && weit && einstieg(G, t) >= 0) break; }
  if (!G.xs.length) { lineRoute(A); return; }
  
  let fb = false, quer = null, fest = false; const s0 = s;
  if (weit) { const z = nodes ? nodes[nodes.length - 1] : t, e = einstieg(G, z, A); if (e >= 0 && !(A.sperr || []).some(q => Math.hypot(q[0] - G.xs[e], q[1] - G.zs[e]) < 3)) { vorweg(A, G.xs[e], G.zs[e]); /* walled in on the way there: the nearest street as before */
      if (A.um && !A.um.p && Math.hypot(A.um.x - G.xs[e], A.um.z - G.zs[e]) < 3) (A.sperr = A.sperr || []).push([G.xs[e], G.zs[e]]); else nodes = aStar(G, e, z) || nodes; } }
  // the nearest street to the goal may be the carriageway of the other direction (not reachable within the loaded map): try the next ones
  for (let k = 1; !nodes && k < 6; k++) { t = attach(G, Z.x, Z.z, null, k); if (G.dist > dt + 60) break; nodes = aStar(G, s, t); }
  /* Runde 287 (Munich, Marienplatz: the car stood in a pedestrian zone whose nearest street piece leads nowhere): start from the next
     streets around the car instead - it drives across to the first one from which the goal can be reached */
  if (!nodes) { const t0 = attach(G, Z.x, Z.z, null); if (G.dist <= dt + 60) for (let k = 1; !nodes && k < 10; k++) { const s2 = attach(G, DV.x, DV.z, DV.h, k); if (G.dist > 150) break; nodes = aStar(G, s2, t0); } }
  /* Runde 305 (Munich old town: the car stood on a short piece of delivery lane in the pedestrian zone - the ten nearest street pieces all
     belonged to it and none led out; it stood still for minutes): the nearest point of the net from which the goal can be reached
     (within 400 m) - the car drives across to it and on from there */
  if (!nodes) { const t0 = attach(G, Z.x, Z.z, null); if (G.dist <= dt + 60) { const bn = einstieg(G, t0, A);
      if (bn >= 0) nodes = aStar(G, bn, t0);
      /* Runde 718 (Hamburg Rathausmarkt, 3 of 100 goals): the goal lies on a piece of street that is cut off, and the car drove straight at it through
         the houses between. Standing on a street itself it goes to the point nearest the goal it can reach (below); this way only if there is none */
      if (nodes) { const x = G.xs[bn] - DV.x, z = G.zs[bn] - DV.z, L = Math.hypot(x, z); attach(G, DV.x, DV.z, DV.h); const nah = G.dist < 12; fest = nah && netzGross(G, s0) /* Runde 732: on a street that leads on, never across country for long */; if (fest && L > 60) nodes = null; else if ((nah || netzGross(G, s0)) && !geradeFrei(DV.x, DV.z, G.xs[bn], G.zs[bn])) { quer = nodes; nodes = null; } } } }
  if (!nodes) { // still nothing (goal beyond the loaded map, its nearest street only reachable against a one-way): drive to the reachable
    // point closest to the goal - the route is rebuilt as new tiles arrive
    let seen = new Uint8Array(G.xs.length), st = [s]; seen[s] = 1; let bn = -1, bdd = Infinity;
    while (st.length) { const n = st.pop(), d = Math.hypot(G.xs[n] - Z.x, G.zs[n] - Z.z); if (d < bdd) { bdd = d; bn = n; } const a = G.adj[n]; for (let k = 0; k < a.length; k += 3) if (!seen[a[k]]) { seen[a[k]] = 1; st.push(a[k]); } }
    /* Runde 307 (Heidelberg old town: car and goal each on a small cut-off piece of street - the nearest reachable point to the goal was next
       to the car, it never moved): other start points within 300 m (on other parts of the net) are tried as well; the one that gets
       closest to the goal wins (300 m to drive across count a little) */
    { const cand = []; for (let n = 0; n < G.xs.length; n++) { if (seen[n]) continue; const d = Math.hypot(G.xs[n] - DV.x, G.zs[n] - DV.z); if (d < (fest ? 60 : 300)) cand.push([d, n]); } cand.sort((p, q) => p[0] - q[0]);
      let score = bdd + 0, tried = 0; const done = new Uint8Array(G.xs.length);
      for (const [dc, c] of cand) { if (done[c] || tried >= 8) continue; tried++; const se = new Uint8Array(G.xs.length), s2 = [c]; se[c] = 1; let b2 = -1, d2 = Infinity;
        while (s2.length) { const n = s2.pop(), d = Math.hypot(G.xs[n] - Z.x, G.zs[n] - Z.z); done[n] = 1; if (d < d2) { d2 = d; b2 = n; } const a = G.adj[n]; for (let k = 0; k < a.length; k += 3) if (!se[a[k]]) { se[a[k]] = 1; s2.push(a[k]); } }
        if (d2 + dc * .3 < score - 30) { score = d2 + dc * .3; s = c; seen = se; bn = b2; bdd = d2; } } }
    if (bn === s || bdd > Math.hypot(G.xs[s] - Z.x, G.zs[s] - Z.z) - 20) { // nothing reachable is closer (goal behind on a motorway): drive on to the next exit
      /* Runde 287: only ahead of the car - after reaching the farthest point the next plan chose the one it had come from (back and forth) */
      const hx = Math.sin(DV.h), hz = Math.cos(DV.h); let far = -1, fd = 0; for (let n = 0; n < seen.length; n++) if (seen[n]) { const ux = G.xs[n] - G.xs[s], uz = G.zs[n] - G.zs[s], d = Math.hypot(ux, uz); if (d > fd && d < 700 && ux * hx + uz * hz > 0) { fd = d; far = n; } } bn = far; }
    if (bn >= 0 && bn !== s) { nodes = aStar(G, s, bn); fb = true; } if (quer && (!nodes || s !== s0)) { nodes = quer; fb = false; } /* the car's own street leads nowhere either */ }
  /* Runde 308 (Nutzer: "egal wo in Deutschland" endless back and forth; Dortmund: every 24 s the plan switched between an 8.8 km detour
     to the goal and a fallback the other way): the map holds only the tiles near the car - driving the detour took the car 2.6 km from
     the tile at its far end, that tile was dropped, the way was gone and the fallback led back; there the tile came again ... A plan the
     car is driving stays while a new one is worse (no way, or ending farther from the goal): its line is still a street even where the
     map behind it is not loaded right now; the tiles come again as the car gets there */
  { const R0 = DRV.route; if (R0 && DRV.routeFor === A && !A.onLine && A.endDist !== undefined) { const n0 = R0.length / 2, i0 = Math.min(n0 - 1, A.idx || 0);
      const nd = nodes ? REST + Math.hypot(G.xs[nodes[nodes.length - 1]] - Z.x, G.zs[nodes[nodes.length - 1]] - Z.z) : Infinity;
      let rest = 0; for (let i = i0 + 1; i < n0; i++) rest += Math.hypot(R0[i * 2] - R0[i * 2 - 2], R0[i * 2 + 1] - R0[i * 2 - 1]);
      if ((rest > 60 || A.endDist < 150 && !A.partial && !S /* Runde 725 (Bonn, Aachen): 30 m before its end the plan was made anew, the end lay behind in the one-way street - up to 3 km round the town and back */) && Math.hypot(R0[i0 * 2] - DV.x, R0[i0 * 2 + 1] - DV.z) < 25 && (!nodes || (fb && !A.fb) || nd > A.endDist + 100)) return; } }
  /* a point of the planned way can lie under a bridge or beside the other carriageway: a way much longer than the planned one leads somewhere else */
  /* Runde 722 (Köln, two tubes side by side): planned anew, the car was taken for being in the other tube and sent round the block, again and again. A complete way it is driving on
     stays while the new one is over 60 m longer */
  { const R0 = DRV.route; if (R0 && nodes && !fb && DRV.routeFor === A && !A.onLine && !A.fb && !A.partial && !S && (A.slow || 0) < 1 && A.endDist !== undefined && A.endDist < 60) { const n0 = R0.length / 2, i0 = Math.min(n0 - 1, A.idx || 0); let a = 0, b = 0;
      if (Math.hypot(R0[i0 * 2] + (A.ox || 0) - DV.x, R0[i0 * 2 + 1] + (A.oz || 0) - DV.z) < 5) { for (let i = i0 + 1; i < n0; i++) a += Math.hypot(R0[i * 2] - R0[i * 2 - 2], R0[i * 2 + 1] - R0[i * 2 - 1]); for (let k = 1; k < nodes.length; k++) b += Math.hypot(G.xs[nodes[k]] - G.xs[nodes[k - 1]], G.zs[nodes[k]] - G.zs[nodes[k - 1]]); if (a > 5 && b > a + 60) return; } } }
  if (S && nodes && !fb) { let l = 0; for (let k = 1; k < nodes.length; k++) l += Math.hypot(G.xs[nodes[k]] - G.xs[nodes[k - 1]], G.zs[nodes[k]] - G.zs[nodes[k - 1]]); if (l > S.l * 1.3 + 150 && lineRoute(A)) return; }
  if ((!nodes || fb) && lineRoute(A)) return; // saved route: follow its planned street line
  if (!nodes) { if (!DRV.route) toast('Keine Straße dorthin gefunden', 2000); return; }
  // dense centre line (every 3 m), then the lane: right of the middle (1.8 m) where it is free; where cars are parked along
  // the right kerb the car moves towards the middle, never into the parking strip; offsets smoothed so it glides, no zigzag
  const cx = [], cz = [], bw = []; /* bw: width of the street (Runde 717) */
  for (let k = 0; k + 1 < nodes.length; k++) { let br = 0; { const l = G.adj[nodes[k]]; for (let q = 0; q < l.length; q += 3) if (l[q] === nodes[k + 1]) { br = l[q + 2] % 1000; break; } } const ax = G.xs[nodes[k]], az = G.zs[nodes[k]], bx = G.xs[nodes[k + 1]], bz = G.zs[nodes[k + 1]], L = Math.hypot(bx - ax, bz - az), m = Math.max(1, Math.ceil(L / 3)); if (L < .05 && nodes.length > 2) continue; /* Runde 725: the same point twice has no direction (NaN, the car stood) */
    for (let q = 0; q < m; q++) { bw.push(br); cx.push(ax + (bx - ax) * q / m); cz.push(az + (bz - az) * q / m); } }
  if (nodes.length) { cx.push(G.xs[nodes[nodes.length - 1]]); cz.push(G.zs[nodes[nodes.length - 1]]); const l = cx.length; if (l < 3 && Math.hypot(cx[l - 1] - cx[0], cz[l - 1] - cz[0]) < .5) { const dx = cx[0] - DV.x, dz = cz[0] - DV.z, d = Math.hypot(dx, dz) || 1; if (l < 2) { cx.push(cx[0]); cz.push(cz[0]); bw.push(0); } cx[1] = cx[0] + dx / d; cz[1] = cz[0] + dz / d; } }
  const park = new Map(); // parked cars in 6 m cells
  for (const a of carTiles.values()) for (let i = 0; i < a.length; i += 6) { if (a[i + 3] < 0 || a[i + 3] >= 8) continue; const k = Math.floor(a[i] / 6) * 100003 + Math.floor(a[i + 1] / 6); let l = park.get(k); if (!l) park.set(k, l = []); l.push(a[i], a[i + 1]); }
  const parkedClear = (x, z) => { const ci = Math.floor(x / 6), cj = Math.floor(z / 6); let m = 9; for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) { const l = park.get((ci + u) * 100003 + cj + v); if (l) for (let i = 0; i < l.length; i += 2) m = Math.min(m, Math.hypot(l[i] - x, l[i + 1] - z)); } return m; };
  const parkedNear = (x, z) => { const ci = Math.floor(x / 6), cj = Math.floor(z / 6); for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) { const l = park.get((ci + u) * 100003 + cj + v); if (l) for (let i = 0; i < l.length; i += 2) if ((l[i] - x) ** 2 + (l[i + 1] - z) ** 2 < 8.4) return true; } return false; }; /* Runde 287: 2.9 m (was 2.5: only 0.45 m to spare, Munich rams) */
  const N = cx.length, off = new Float32Array(N), nx = new Float32Array(N), nz = new Float32Array(N), po = postsOn(cx, cz), LANES = [[1.8, 1.4, 1.0, 0.6, 0.3, 0, -0.3, -0.6, -1.0], [POST_LANE, 1.8, 1.4, 1.0, 0.6, 0.3, 0, -0.3, -0.6, -1.0], [POST_LANE, 2.8, 2.1]];
  for (let k = 0; k < N; k++) { const B = bw[Math.min(k, bw.length - 1)], OS = !po[k] && B > 0 && B < 5 ? LANES[0].filter(o => o <= Math.max(0, B / 2 - 1.2)) /* Runde 735 (Potsdam, a bridge 3.5 m wide): 1.8 m right of the middle the car ran along its railing, stuck every few metres */ : LANES[po[k]];
    const a = Math.max(0, k - 1), b = Math.min(N - 1, k + 1); let dx = cx[b] - cx[a], dz = cz[b] - cz[a]; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
    nx[k] = -dz; nz[k] = dx; // right of the direction of travel
    /* Runde 287 (Munich: narrow streets parked on both sides - the first free lane position was often none, the line ended 2.1 m from a
       car on the other side): the first position with 2.9 m to every parked car, else the one with the most room (mostly the middle) */
    /* Runde 309 (Nutzer, Heidelberg Leimer Strasse: "bleibt ständig an Hauswänden hängen, weil zu weit rechts gefahren wird"): in narrow
       streets 1.8 m right of the centre line put the car's side into the house front. A lane position counts only where both sides of the
       car (1.4 m left and right of it) are free of houses; if none is, the one with the fewest walls, nearest the middle */
    const wallN = o => (buildingAt(cx[k] + nx[k] * (o + 1.4), cz[k] + nz[k] * (o + 1.4)) ? 1 : 0) + (buildingAt(cx[k] + nx[k] * (o - 1.4), cz[k] + nz[k] * (o - 1.4)) ? 1 : 0);
    off[k] = 0; let bestC = -1, minW = 9;
    for (const o of OS) minW = Math.min(minW, wallN(o));
    for (const o of OS) { if (wallN(o) > minW) continue; const c = parkedClear(cx[k] + nx[k] * o, cz[k] + nz[k] * o); if (c >= 2.9) { off[k] = o; bestC = 99; break; } if (c > bestC + .05) { bestC = c; off[k] = o; } }
  }
  const pts = []; A.po = po.some(v => v); A.li = new Float32Array(N); A.re = new Float32Array(N);
  for (let k = 0; k < N; k++) { let sum = 0, w = 0; for (let q = Math.max(0, k - 4); q <= Math.min(N - 1, k + 4); q++) { sum += Math.min(off[q], po[q] ? POST_LANE : 1.8); w++; } // a parked car pulls the line in a few metres before and after
    let m = Infinity; for (let q = Math.max(0, k - 3); q <= Math.min(N - 1, k + 3); q++) m = Math.min(m, off[q]); const o = po[k] > 1 ? Math.max(2.1, sum / w) : Math.min(sum / w, m + .4); { const b = Math.max(0, (bw[Math.min(k, bw.length - 1)] || 0) / 2 - 1); A.li[k] = -b - o; A.re[k] = b - o; } /* how far left and right of the line there is street */
    pts.push(cx[k] + nx[k] * o, cz[k] + nz[k] * o); }
  /* the address itself when its street is loaded (not after a detour-only route: no straight line to it). Runde 287 (Borkum): only when
     the straight line from the street to it is free - through a house the car hit the wall, was set back a little, hit it again ... */
  if (dt < 60 && !fb && !REST && pts.length >= 2) { const ex = pts[pts.length - 2], ez = pts[pts.length - 1], L = Math.hypot(Z.x - ex, Z.z - ez); let free = true;
    for (let s = 2; s < L && free; s += 2) { const x = ex + (Z.x - ex) * s / L, z = ez + (Z.z - ez) * s / L; if (buildingAt(x, z) || waterAt(x, z)) free = false; }
    if (free) pts.push(Z.x, Z.z); }
  const vor = pts.length ? vorweg(A, pts[0], pts[1]) : null; if (vor) { const n = vor.length / 2; for (const k of ['li', 're']) { const l = new Float32Array(n + N); l.set(A[k], n); A[k] = l; } pts.unshift(...vor); }
  DRV.route = Float32Array.from(pts); A.eng = engAn(DRV.route); if (vor) A.eng.fill(1, 0, vor.length / 2); DRV.routeFor = A; A.fb = fb; A.idx = 0; A.partial = dt > 150; A.onLine = false; A.endDist = REST + Math.hypot(G.xs[nodes[nodes.length - 1]] - Z.x, G.zs[nodes[nodes.length - 1]] - Z.z); // fb: only to the reachable point nearest the goal
}
function driveTo(x, z, label, next, line) { // next (Runde 139, saved routes): called at an intermediate goal instead of stopping there; line: the planned street line to it
  DRV.auto = { x, z, label: label || 'Ziel', idx: 0, t: 0, partial: false, next, line };
  if (!next && !line && WELT !== 'west' && WELT !== 'mittel' && (Math.hypot(x - DV.x, z - DV.z) > 2000 || !goalLoaded(x, z))) { DRV.route = null; toast('Strecke wird geplant …', 1800); fernPlan(DRV.auto); return; }
  makeRoute(); if (DRV.routeFor !== DRV.auto) DRV.route = null; // no way found yet: do not follow the old goal's route
  if (DRV.route && !next) toast('Fahre nach ' + DRV.auto.label + (DRV.auto.partial ? ' – Karte lädt unterwegs nach' : ''), 2600);
}
/* Runde 287: is the map tile around a point loaded? (tile keys 'm:x/y' in web-mercator tiles; the zoom read from the tiles held) */
function goalLoaded(x, z) { const ll = toLatLon(x, z), lat = ll[0] * Math.PI / 180;
  for (const zoom of [14, 13, 15, 12, 16]) { const n = 1 << zoom, tx = Math.floor((ll[1] + 180) / 360 * n), ty = Math.floor((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2 * n);
    if (tiles.has('m:' + tx + '/' + ty)) return true; }
  return false; }
function stopAuto() { DRV.auto = null; DRV.route = null; if (window.HXORT && HXORT.stopped) HXORT.stopped(); }
function steer0(Rt, A, n) { const k = Math.min(n - 1, A.idx + 3), want = Math.atan2(Rt[k * 2] - DV.x, Rt[k * 2 + 1] - DV.z); const diff = ((want - DV.h + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI; return Math.max(-1, Math.min(1, diff * 3)); }
/* Runde 139: get into a car right here (saved routes start driving by themselves): call the own car and board it at once */
function boardHere() { if (DRV.on) return true; callCar(); if (CALLED === null) return false; stopGoCar(); enterCar({ a: carTiles.get('drv'), i: CALLED, key: 'drv' }); return DRV.on; }
function autoPilot(dt) {
  const A = DRV.auto, R = DRV.route; A.t += dt; if (A.wart && !R) return [Math.hypot(DV.vx, DV.vz) > .5 ? -1 : 0, 0];
  if (A.strecke && A.ab > 150 && (A.clock || 0) - A.fernT > 20) fernPlan(A); /* off the planned way */
  if (A.fehl && A.fehl < 5 && !A.strecke && (A.clock || 0) - A.fernT > 20) fernPlan(A); /* Runde 725 (Mainz: started on a square cut off from the streets, no long way was found - and never looked for again) */
  if (A.t > 4 || (!R && A.t > 1)) { A.t = 0;
    /* Runde 715: planning anew means building the whole street net again (a third of a second on a phone, every 4 s). Not needed while the car is on its line, moving, with way ahead, and either the way is complete or no tile has come since; every third time it is done anyway */
    const n = R ? R.length / 2 : 0, i = Math.min(n - 1, A.idx || 0), gut = n && DRV.routeFor === A && !A.onLine && i < n - (A.strecke && A.rest ? DRV.mw ? 300 : 130 : 20) && (A.slow || 0) < 1 && Math.hypot(R[i * 2] + (A.ox || 0) - DV.x, R[i * 2 + 1] + (A.oz || 0) - DV.z) < 4 && (!A.partial && !A.fb || A.tv === TILEVER);
    if (gut && (A.spar = (A.spar || 0) + 1) < 3) ; else { A.spar = 0; A.tv = TILEVER; makeRoute(); } }
  /* Runde 307 (Nutzer: "I only don't want to be caught in a loop"): when the way still to go along the plan has not become shorter for 60 s
     (90 s while the map is still loading towards the goal) - circling or stuck - the trip ends with a note */
  { const Rr = DRV.route; if (Rr && DRV.routeFor === A && !A.next) { let rem = 0; for (let i = Math.max(1, A.idx || 0); i < Rr.length / 2; i++) rem += Math.hypot(Rr[i * 2] - Rr[i * 2 - 2], Rr[i * 2 + 1] - Rr[i * 2 - 1]);
      rem = A.strecke ? A.endDist === undefined ? A.rest + rem : A.endDist + rem : rem + Math.hypot(A.x - Rr[Rr.length - 2], A.z - Rr[Rr.length - 1]); A.clock = (A.clock || 0) + dt; A.moved = (A.moved || 0) + Math.hypot(DV.vx, DV.vz) * dt;
      if (A.bestRem === undefined || rem < A.bestRem - 5) { A.bestRem = rem; A.bestT = A.clock; A.moved = 0; }
      else if (A.fb && A.endP && !A.partial && Math.hypot(DV.vx, DV.vz) < 1 && A.clock - A.bestT > 8) { stopAuto(); toast('Näher geht es mit dem Auto nicht – der Rest zu Fuß', 3200); return [0, 0]; } /* at the end of the way to the reachable point nearest the goal */
      else if (A.clock - A.bestT > (A.partial || A.fb ? 90 : 60)) { stopAuto(); toast('Kein Weiterkommen zum Ziel – Fahrt beendet', 3000); return [0, 0]; } } }
  if (DRV.routeFor !== A && A.next && (A.nr = (A.nr || 0) + dt) > 3) { const nx = A.next; A.next = null; nx(); return [0, 0]; } // Runde 140: a route point the game's street net cannot reach at all: on to the next one
  if (!DRV.route) return [0, 0];
  const Rt = DRV.route, n = Rt.length / 2;
  // stuck (wall, other car): after 1.5 s without moving, put the car back on the route a little further on, facing along it
  const rotF = A.cruise && window.HXLEBEN && !(window.HXSTOSS && HXSTOSS.brech) ? HXLEBEN.frei(DV.x, DV.z, Math.sin(DV.h), Math.cos(DV.h), 2.2, Math.hypot(DV.vx, DV.vz)) : 99; if (rotF < 7) { A.slow = -1; A.bestT = A.clock; } /* Runde 685: waits at a red light */ else if (window.HXSTOSS && HXSTOSS.wartet(A)) A.slow = -1; /* Runde 717: or behind the traffic */
  A.slow = Math.hypot(DV.vx, DV.vz) < 1.5 ? (A.slow || 0) + dt : 0;
  A.squeeze = Math.max(0, (A.squeeze || 0) - dt); if (A.slow > 1.2 && !A.squeeze) A.squeeze = 3; // standing in front of a parked car: squeeze past for 3 s instead of waiting forever
  // parked cars near the car (refreshed twice a second): obstacles on the line
  A.ct = (A.ct || 0) - dt; if (A.ct <= 0) { A.ct = .5; A.cars = []; for (const [, a] of carTiles) for (let i = 0; i < a.length; i += 6) if (a[i + 3] >= 0 && a[i + 3] < 8 && Math.abs(a[i] - DV.x) < 90 && Math.abs(a[i + 1] - DV.z) < 90) A.cars.push(a[i], a[i + 1]); }
  const carAt = (x, z, r) => { const C = A.cars || []; for (let i = 0; i < C.length; i += 2) if ((C[i] - x) ** 2 + (C[i + 1] - z) ** 2 < r * r) return true; return false; };
  if (A.slow > 1.5 && n > 3 && !A.endP) { let k = Math.min(n - 2, A.idx + 2); while (k < n - 2 && carAt(Rt[k * 2], Rt[k * 2 + 1], 3.5)) k++;
    /* Runde 287: no point ahead left (stuck on the last metres): the line ends here - the end-of-line rule stops the car, no setting back */
    if (k <= A.idx) { DRV.route = Rt.slice(0, (A.idx + 1) * 2); A.slow = 0; return [0, 0]; }
    DV.x = Rt[k * 2]; DV.z = Rt[k * 2 + 1]; DV.h = DV.camYaw = Math.atan2(Rt[k * 2 + 2] - DV.x, Rt[k * 2 + 3] - DV.z); DV.vx = DV.vz = DV.vy = 0; DV.yawRate = 0; DV.safe = null; DV.y = DV.gPrev = setzH(DV.x, DV.z, DV.y); A.slow = 0; A.idx = k; }
  // progress along the line
  let best = A.idx, bd = Infinity; for (let k = A.idx; k < Math.min(n, A.idx + 40); k++) { const d = (Rt[k * 2] - DV.x) ** 2 + (Rt[k * 2 + 1] - DV.z) ** 2; if (d < bd) { bd = d; best = k; } } A.idx = best;
  const endD = Math.hypot(A.x - DV.x, A.z - DV.z), sp = Math.hypot(DV.vx, DV.vz);
  if (A.next && (endD < 35 || (!A.partial && DRV.routeFor === A && A.idx >= n - 3 && (!A.fb || endD < 150 || (A.fbT = (A.fbT || 0) + dt) > 2.5)))) { /* Runde 140: only the end of the route to THIS goal (not an old one kept while the new one could not be found yet) */ const nx = A.next; A.next = null; nx(); return [.6, steer0(Rt, A, n)]; } // a waypoint of a route: on to the next one without stopping
  if (endD < 12 || (endD < 30 && sp < 4) /* Runde 287 (Borkum): 23 m before the goal a new plan led once round the block */ || (!A.partial && A.idx >= n - 1 && endD < 40)) { if (sp < 1) { toast('Angekommen: ' + A.label, 2600); stopAuto(); } return [sp > .5 ? -1 : 0, 0]; }
  /* Runde 287 (Nutzer, Borkum: in a small street the car got stuck and drove back and forth): a goal away from every street the car may
     use (pedestrian zone, garden, dunes) ends the route at the nearest street. There it used to circle the end point for ever (it never
     went below 3 m/s and "arrived" only within 40 m of the goal). Now: at the end of the line it stops; if a new plan (every 4 s) ends at
     the same spot and the map around the goal is loaded, it is as close as a car gets - done. Goal not loaded yet: wait standing. */
  { const ex = Rt[n * 2 - 2], ez = Rt[n * 2 - 1], lastE = Math.hypot(ex - DV.x, ez - DV.z);
    /* Runde 734 (Stuttgart, a goal 106 m from every street): the new plan every 4 s began at its first point again and ended the wait of 4.5 s at the end of the line - the car set off
       once more, overshot and circled. Waiting at the end goes on as long as the new line ends at the same spot */
    if (DRV.routeFor === A && lastE < 7 && (A.idx >= n - 3 || A.endP && Math.hypot(A.endP[0] - ex, A.endP[1] - ez) <= 5)) {
      if (!A.endP || Math.hypot(A.endP[0] - ex, A.endP[1] - ez) > 5) { A.endP = [ex, ez]; A.endT = 0; A.t = 9; /* Runde 739: looks for a better way at once instead of after up to 4 s */ } else A.endT += dt;
      if (A.endT > 1.5 && sp < 1) { if (!A.fb && goalLoaded(A.x, A.z)) { /* fb: only the nearest reachable point - keep waiting for a way on */ toast(endD < 80 ? 'Angekommen: ' + A.label : 'Näher kommt das Auto nicht an ' + A.label + ' heran', 2800); stopAuto(); } else if (!A.waitT) { A.waitT = 1; toast('Karte lädt – warte auf den Weg weiter', 2200); } }
      return [sp > .5 ? -1 : 0, 0]; }
    else A.endP = null; }
  // look ahead further at speed (pure pursuit), sharp steering
  const eng = i => !!(A.eng && DRV.routeFor === A && A.eng[i]), hier = eng(A.idx), look = hier ? 3 + sp * .3 : 4 + sp * (A.po ? .45 : .32); let k = A.idx, acc = 0;
  while (k < n - 1 && acc < look) { acc += Math.hypot(Rt[k * 2 + 2] - Rt[k * 2], Rt[k * 2 + 3] - Rt[k * 2 + 1]); k++; }
  if (window.HXSTOSS) HXSTOSS.seite(A, Rt, k, n); /* Runde 717: beside its line while passing */ const vox = A.ox || 0, voz = A.oz || 0, tx = Rt[k * 2] + vox, tz = Rt[k * 2 + 1] + voz, HT = window.HXGORE ? HXGORE.huntTarget(Rt, A.idx, n) : null, want = HT ? Math.atan2(HT.x - DV.x, HT.z - DV.z) : Math.atan2(tx - DV.x, tz - DV.z); // Runde 152: Gore option - a pedestrian close to the route ahead becomes the target
  let diff = ((want - DV.h + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
  /* Runde 287 (Munich: the car swung +-1 m round its line at 55 km/h, 3-5 m in bends, and hit cars parked beside it): pure pursuit as
     it is meant - the yaw rate that brings the car onto the point ahead (2 v sin a / distance), turned into a wheel position through
     the car's own steering (yaw = wheel * 2.5 rad/s, less at speed). It used to be wheel = 3 * angle at every speed: far too sharp
     when fast. Slow (turning, manoeuvring) the old sharp steering stays. */
  const kYaw = CAR.steer * Math.min(1, sp / 5) * (1 - .45 * Math.min(1, sp / CAR.top)), ld = Math.max(4, acc);
  let steer = Math.max(-1, Math.min(1, sp > 6 && kYaw > .1 && Math.abs(diff) < 1.2 ? 2 * sp * Math.sin(diff) / (ld * kYaw) : diff * 3));
  // speed: every bend ahead allows v = sqrt(grip * radius); brake just in time for it (rally driver, not driving school)
  const WG = window.WX ? WX.grip : 1, ALAT = (A.cruise ? 8 : A.po ? 9 : 21) * WG /* Runde 708: at 120 km/h the car cut the bends by 2 m, into the pillars beside its lane */, BRAKE = (A.cruise ? 12 : 30) * (.25 + .75 * WG), TOP = (A.cruise ? (DRV.mw ? 33 : 22) : DRV.mw ? 97 : 72) * (.45 + .55 * WG); // Runde 141: weather // A.cruise (Runde 139, saved routes): sightseeing pace, at most ~80 km/h (120 on motorways), gentle in bends // late on the brakes, fast through bends (Runde 54); motorway ~350 km/h (Runde 76)
  let vt = TOP, dist = 0;
  for (let j = A.idx + 1; j < n - 2 && dist < 30 + sp * sp / (2 * BRAKE); j++) {
    const j0 = Math.max(0, j - 2), j1 = Math.min(n - 1, j + 2);
    const a1 = Math.atan2(Rt[j * 2] - Rt[j0 * 2], Rt[j * 2 + 1] - Rt[j0 * 2 + 1]), a2 = Math.atan2(Rt[j1 * 2] - Rt[j * 2], Rt[j1 * 2 + 1] - Rt[j * 2 + 1]);
    let d = Math.abs(a2 - a1); if (d > Math.PI) d = Math.PI * 2 - d;
    const span = Math.hypot(Rt[j1 * 2] - Rt[j0 * 2], Rt[j1 * 2 + 1] - Rt[j0 * 2 + 1]) || 1, radius = d > .02 ? span / d : 1e4;
    const ej = eng(j), vc = Math.max(ej ? 5 : 12, Math.sqrt((ej ? Math.min(ALAT, 8) : ALAT) * radius));
    vt = Math.min(vt, Math.sqrt(vc * vc + 2 * BRAKE * dist));
    dist += Math.hypot(Rt[j * 2 + 2] - Rt[j * 2], Rt[j * 2 + 3] - Rt[j * 2 + 1]);
  }
  { const q = Math.min(n - 1, A.idx), ab = Math.hypot(Rt[q * 2] + vox - DV.x, Rt[q * 2 + 1] + voz - DV.z); if (Math.abs(diff) > .8) vt = Math.min(vt, hier || ab > 3 ? 4.5 : 12); if (ab > 2.2 && !DRV.mw) vt = Math.min(vt, 5 + 20 / ab); } /* Runde 715: the line lies beside or behind the car (setting off): turn and get to it first, then the gas */
  if (A.po || hier) { const q = Math.min(n - 2, A.idx), ex = Rt[q * 2 + 2] - Rt[q * 2], ez = Rt[q * 2 + 3] - Rt[q * 2 + 1], lat = Math.abs((DV.x - vox - Rt[q * 2]) * ez - (DV.z - voz - Rt[q * 2 + 1]) * ex) / (Math.hypot(ex, ez) || 1), c = Math.cos(DV.h - Math.atan2(ex, ez)), quer = c < 0 ? 1 : Math.sqrt(1 - Math.min(1, c * c)); vt = Math.min(vt, 5 + 10 / Math.max(.2, lat + 5 * quer)); } /* Runde 708: full throttle out of a bend swung the car 1.5-3 m round its line - between pillars it speeds up once it is in its lane */
  // look along the line: a parked car on it -> stop in front of it; parked cars close beside it (narrow street) -> at most ~50 km/h
  { let d = 0; for (let j = A.idx; j < n - 1 && d < 25 + sp * sp / (2 * BRAKE); j++) { const x = Rt[j * 2], z = Rt[j * 2 + 1];
      /* Runde 57: the autopilot may ram parked cars - no stopping, no slowing for them */
      d += Math.hypot(Rt[j * 2 + 2] - x, Rt[j * 2 + 3] - z); } }
  if (rotF < 99) vt = Math.min(vt, Math.sqrt(2 * BRAKE * .5 * Math.max(0, rotF - 1)));
  vt = Math.min(vt, Math.sqrt(2 * BRAKE * .6 * Math.max(0, endD - 8)) + 2); // stop at the address
  const lastD = Math.hypot(Rt[n * 2 - 2] - DV.x, Rt[n * 2 - 1] - DV.z); vt = Math.min(vt, Math.sqrt(2 * BRAKE * .6 * Math.max(0, lastD - 4)) + 3); // also before the end of the line (route may stop short of the goal, e.g. at a dead end)
  if (window.HXSTOSS) vt = HXSTOSS.auto(A, Rt, n, sp, vt, BRAKE, dt); /* Runde 717: the traffic on the way */
  if (HT) vt = Math.max(12, Math.min(vt, 20)); // aimed at a pedestrian: fast enough to hit, not so fast it misses the turn
  let thr = vt > sp ? Math.min(1, (vt - sp) * .8 + .3) : Math.max(-1, (vt - sp) * .5);
  // now and then a drift: entering a real bend at speed, a short pull on the handbrake while staying on the gas; pure pursuit catches the slide
  // (only when the bend does not need hard braking anyway, and not above ~65 km/h: a phone test slid into a house at 85)
  if (A.dr > 0) { A.dr -= dt; return [Math.min(thr, .5), steer, true]; }
  A.cool = Math.max(0, (A.cool || 0) - dt);
  if (!A.cruise && !A.po && !hier && !A.cool && Math.abs(diff) > .3 && Math.abs(diff) < 1.1 && sp > 12 && sp < 26 && vt > sp - 3 && endD > 60) { A.cool = 1.6; if (Math.random() < .75) { A.dr = .25 + Math.random() * .15; return [Math.min(thr, .5), steer, true]; } }
  return [thr, steer, false];
}

/* ================================================================ loot boxes + inventory (Runde 72)
   Small crates hang on house walls (about every fifth building, on an outside wall facing open ground). Tap one: the figure walks
   there (or loots at once when close), the crate pops open and pixel gold coins burst out and fly into the inventory, quick and snappy.
   Opened crates stay empty for 24 h (saved on the device). */
/* Runde 74: neon outlines for things worth finding (crates now, more objects later). A slightly larger copy drawn from the inside
   (back faces) in one neon colour; its thickness grows with distance so it stays ~2 render pixels wide; it pulses gently.
   On/off in the profile (stored on the device). Every outlined object registers its hull in OUTLINE.list. */
const OUTLINE = { on: store.get('hx.outline') !== false, list: [], mat: new THREE.MeshBasicMaterial({ color: 0xff2bd6, transparent: true, depthWrite: false, fog: false }) };
// drawn as a slightly larger copy just before the object itself (both after the scene, the object over it): only the rim stays -
// also for things on a wall, where back faces would sink into the masonry
function setOutline(on) { OUTLINE.on = on; store.set('hx.outline', on); for (const h of OUTLINE.list) h.visible = on; }
function pxWorld(x, y, z) { // metres per render pixel at this point
  if (cam.isOrthographicCamera) return (cam.top - cam.bottom) / cam.zoom / (rt ? rt.height : innerHeight);
  return Math.hypot(x - cam.position.x, y - cam.position.y, z - cam.position.z) * 2 * Math.tan(cam.fov * Math.PI / 360) / (rt ? rt.height : innerHeight); }
const INV = Object.assign({ gold: 0 }, store.get('hx.inv') || {});
const LOOTED = store.get('hx.loot') || {}; { const now = Date.now(); for (const k in LOOTED) if (now - LOOTED[k] > 864e5) delete LOOTED[k]; }
const CRATES = { list: [], byId: new Map(), mesh: null, hull: null, t: 0, max: 90, W: 1.05, H: .82, Dp: .62 }; // 1.5 x the first size (Runde 74)
function pixCanvas(w, h, draw) { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); draw(g); return c; }
const COIN_CV = pixCanvas(10, 10, g => { // pixel gold coin
  const px = (x, y, c) => { g.fillStyle = c; g.fillRect(x, y, 1, 1); };
  const rows = ['...oooo...', '..oGGGGo..', '.oGLLGGGo.', 'oGLGGGGDGo', 'oGLGGGGDGo', 'oGGGGGGDGo', 'oGGGGGDDGo', '.oGGDDDGo.', '..oGGGGo..', '...oooo...'];
  const C = { o: '#6b3d0c', G: '#f2b53a', L: '#fff2a8', D: '#c9861c' };
  rows.forEach((r, y) => [...r].forEach((ch, x) => { if (C[ch]) px(x, y, C[ch]); })); });
const COIN_URL = COIN_CV.toDataURL();
function crateTex() { const c = pixCanvas(16, 16, g => {
    g.fillStyle = '#9a5a26'; g.fillRect(0, 0, 16, 16);
    g.fillStyle = '#b9733a'; for (const y of [2, 7, 12]) g.fillRect(1, y, 14, 3);                 // planks
    g.fillStyle = '#7a4318'; for (const y of [5, 10]) g.fillRect(1, y, 14, 1);
    g.fillStyle = '#3e220c'; g.fillRect(0, 0, 16, 1); g.fillRect(0, 15, 16, 1); g.fillRect(0, 0, 1, 16); g.fillRect(15, 0, 1, 16); // frame
    g.fillStyle = '#5a3212'; for (let i = 1; i < 15; i++) { g.fillRect(i, i, 1, 1); }                 // diagonal brace
    g.fillStyle = '#d9d2c0'; for (const [x, y] of [[1, 1], [14, 1], [1, 14], [14, 14]]) g.fillRect(x, y, 1, 1); // nails
    g.fillStyle = '#6b3d0c'; g.fillRect(6, 5, 4, 5); g.fillStyle = '#f2c046'; g.fillRect(7, 6, 2, 3); g.fillStyle = '#fff2a8'; g.fillRect(7, 6, 1, 1); // gold lock
  }); const t = new THREE.CanvasTexture(c); t.magFilter = THREE.NearestFilter; t.minFilter = THREE.NearestFilter; return t; }
const LOOT_DAY = Math.floor(Date.now() / 864e5); // Runde 73: a new random set of crates every day (stable while playing)
function boxHash(x, z, salt) { let h = Math.imul(Math.round(x * 2) | 0, 73856093) ^ Math.imul(Math.round(z * 2) | 0, 19349663) ^ Math.imul((salt || 0) + LOOT_DAY, 83492791); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
function scanBoxes() { // crates on the buildings around the player (deterministic: the same building always has its crate in the same place)
  const R = 150, seen = new Set(), out = [];
  for (let ix = Math.floor((P.x - R) / CELL); ix <= Math.floor((P.x + R) / CELL); ix++) for (let iz = Math.floor((P.z - R) / CELL); iz <= Math.floor((P.z + R) / CELL); iz++)
    for (const b of bgrid.get(gk(ix, iz)) || []) {
      if (seen.has(b)) continue; seen.add(b); const p = b.p, n = p.length / 2; if (n < 3 || b.h - b.base < 3) continue;
      const hb = boxHash(p[0], p[1], 1); if (hb > .2) continue;                                // about every fifth building - which ones changes daily
      const r1 = boxHash(p[2], p[3], 2), r2 = boxHash(p[0] + p[2], p[1] - p[3], 3), r3 = boxHash(p[1], p[0], 4);
      for (let tries = 0; tries < n; tries++) { const i = (Math.floor(r1 * n * 7) + tries) % n, j = (i + 1) % n;   // a random outside wall
        const ax = p[i * 2], az = p[i * 2 + 1], bx = p[j * 2], bz = p[j * 2 + 1], L = Math.hypot(bx - ax, bz - az); if (L < 4) continue;
        const f = .15 + .7 * r2; let nx = (bz - az) / L, nz = -(bx - ax) / L; const mx = ax + (bx - ax) * f, mz = az + (bz - az) * f; // anywhere along the wall, not in the middle
        if (inPoly(mx + nx * .5, mz + nz * .5, p)) { nx = -nx; nz = -nz; }
        if (buildingAt(mx + nx * 1.2, mz + nz * 1.2) || buildingAt(mx + nx * 3, mz + nz * 3)) continue; // party wall / courtyard gap: no
        const id = LOOT_DAY + ':' + Math.round(mx * 2) + ',' + Math.round(mz * 2);
        const gy = terrainH(mx + nx * .8, mz + nz * .8);
        out.push({ id, hb, x: mx + nx * (CRATES.Dp / 2 + .03), z: mz + nz * (CRATES.Dp / 2 + .03), y: gy + .85 + r3 * 1.6, yaw: Math.atan2(nx, nz), nx, nz, gold: 3 + Math.floor(boxHash(mz, mx, 5) * 7) }); break; } // 0.85-2.45 m high
    }
  /* Runde 621 (Bremen Schnoor: seven crates in one picture): at least 18 m apart - the smaller draw wins, an emptied crate counts too (none pops up beside it) */
  { const G = new Map(), gc = v => Math.floor(v / 18), keepB = []; out.sort((a, b) => a.hb - b.hb || (a.id < b.id ? -1 : 1));
    for (const b of out) { let near = false; const u = gc(b.x), w = gc(b.z); for (let i = -1; i <= 1 && !near; i++) for (let j = -1; j <= 1 && !near; j++) for (const o of G.get((u + i) * 100003 + w + j) || []) if ((o.x - b.x) ** 2 + (o.z - b.z) ** 2 < 324) { near = true; break; }
      if (near) continue; const k = u * 100003 + w; let l = G.get(k); if (!l) G.set(k, l = []); l.push(b); if (!LOOTED[b.id]) keepB.push(b); }
    out.length = 0; out.push(...keepB); }
  out.sort((a, b) => Math.hypot(a.x - P.x, a.z - P.z) - Math.hypot(b.x - P.x, b.z - P.z)); CRATES.list = out.slice(0, CRATES.max);
  if (!CRATES.mesh) { const geo = new THREE.BoxGeometry(CRATES.W, CRATES.H, CRATES.Dp); CRATES.mesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ map: crateTex(), transparent: true }), CRATES.max); CRATES.mesh.renderOrder = 11; CRATES.mesh.frustumCulled = false; scene.add(CRATES.mesh);
    CRATES.hull = new THREE.InstancedMesh(geo, OUTLINE.mat, CRATES.max); CRATES.hull.renderOrder = 10; CRATES.hull.frustumCulled = false; CRATES.hull.visible = OUTLINE.on; scene.add(CRATES.hull); OUTLINE.list.push(CRATES.hull); }
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), s1 = new THREE.Vector3(1, 1, 1);
  CRATES.list.forEach((bx, k) => { e.set(0, bx.yaw, 0); q.setFromEuler(e); v.set(bx.x, bx.y, bx.z); m.compose(v, q, s1); CRATES.mesh.setMatrixAt(k, m); });
  CRATES.mesh.count = CRATES.list.length; CRATES.mesh.instanceMatrix.needsUpdate = true; }
function updateHulls() { // outline: thicker far away (constant on screen), pulsing
  const H = CRATES.hull; if (!H || !H.visible) return; const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), sc = new THREE.Vector3();
  const pulse = 1 + .35 * Math.sin(time * 5);
  CRATES.list.forEach((b, k) => { const t = Math.max(.05, pxWorld(b.x, b.y, b.z) * 2.2) * pulse; e.set(0, b.yaw, 0); q.setFromEuler(e); v.set(b.x, b.y, b.z);
    sc.set(1 + 2 * t / CRATES.W, 1 + 2 * t / CRATES.H, 1 + 2 * t / CRATES.Dp); m.compose(v, q, sc); H.setMatrixAt(k, m); });
  H.count = CRATES.list.length; H.instanceMatrix.needsUpdate = true;
  OUTLINE.mat.color.setHSL(.86 + .04 * Math.sin(time * 2.5), 1, .55 + .1 * Math.sin(time * 5)); }
function updateLoot(dt) { if (!started || !P.placed) return; if ((CRATES.t -= dt) <= 0) { CRATES.t = .8; scanBoxes(); } updateHulls(); updatePops(dt); }
function boxUnder(cx, cy) {
  const r = view.getBoundingClientRect(), v = new THREE.Vector3(), w = new THREE.Vector3(); let best = null, bs = 1;
  for (const bx of CRATES.list) { if (Math.hypot(bx.x - P.x, bx.z - P.z) > 90) continue; v.set(bx.x, bx.y, bx.z).project(cam); if (v.z > 1 || v.z < -1) continue;
    w.set(bx.x, bx.y + 1.2, bx.z).project(cam); const px = (v.x + 1) / 2 * r.width + r.left, py = (1 - v.y) / 2 * r.height + r.top;
    const rad = Math.max(30, Math.abs(w.y - v.y) / 2 * r.height * 1.4), sc = Math.hypot(px - cx, py - cy) / rad; if (sc < bs) { bs = sc; best = bx; } }
  return best; }
function tapBox(bx) {
  const d = Math.hypot(bx.x - P.x, bx.z - P.z);
  if (d < 3.6) { lootBox(bx); return; }
  if (DRV.on) { if (d < 9) lootBox(bx); else toast('Zu weit weg – näher ranfahren oder aussteigen', 1400); return; }
  Object.assign(GOCAR, { n: { box: bx, x: bx.x + bx.nx * 1.4, z: bx.z + bx.nz * 1.4 }, t: 0, best: 1e9, still: 0 }); showCarMark(GOCAR.n); }
// the crate pops: a short swell and a flash, then it is gone; coins burst out
const POPS = [];
function lootBox(bx) {
  if (LOOTED[bx.id]) return; LOOTED[bx.id] = Date.now(); store.set('hx.loot', LOOTED);
  const k = CRATES.list.indexOf(bx); if (k >= 0) { CRATES.list.splice(k, 1); const m = new THREE.Matrix4(); CRATES.list.forEach((b, i) => { m.compose(new THREE.Vector3(b.x, b.y, b.z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, b.yaw, 0)), new THREE.Vector3(1, 1, 1)); CRATES.mesh.setMatrixAt(i, m); }); CRATES.mesh.count = CRATES.list.length; CRATES.mesh.instanceMatrix.needsUpdate = true; }
  const pm = new THREE.Mesh(CRATES.mesh.geometry, CRATES.mesh.material.clone()); pm.material.emissive = new THREE.Color(1, .85, .4); pm.position.set(bx.x, bx.y, bx.z); pm.rotation.y = bx.yaw; scene.add(pm);
  POPS.push({ m: pm, t: 0 });
  const v = new THREE.Vector3(bx.x, bx.y + .2, bx.z).project(cam), r = view.getBoundingClientRect();
  coinBurst((v.x + 1) / 2 * r.width + r.left, (1 - v.y) / 2 * r.height + r.top, bx.gold);
  if (navigator.vibrate) try { navigator.vibrate(18); } catch (e) { }
}
function updatePops(dt) { for (let i = POPS.length - 1; i >= 0; i--) { const p = POPS[i]; p.t += dt; const t = p.t / .22;
  const s = t < .45 ? 1 + t / .45 * .35 : Math.max(0, 1.35 * (1 - (t - .45) / .55)); p.m.scale.setScalar(s); p.m.material.emissiveIntensity = Math.max(0, 1 - t) * 1.2;
  if (t >= 1) { scene.remove(p.m); p.m.material.dispose(); POPS.splice(i, 1); } } }
// coins: DOM sprites over the game (sharp pixels at any size), burst out, then snap into the bag button
function coinBurst(x0, y0, n) {
  const bag = $('bInv').getBoundingClientRect(), tx = bag.left + bag.width * .3, ty = bag.top + bag.height / 2;
  snd.chest && snd.chest();
  for (let i = 0; i < n; i++) {
    const el = document.createElement('div'); el.className = 'coinfly'; el.innerHTML = '<i style="background-image:url(' + COIN_URL + ')"></i>'; document.body.appendChild(el);
    const a = -Math.PI / 2 + (Math.random() - .5) * 2.4, sp = 50 + Math.random() * 60, bx = x0 + Math.cos(a) * sp, by = y0 + Math.sin(a) * sp * .9;
    const delay = 40 + i * 45, sz = 22 + Math.random() * 6;
    el.style.width = el.style.height = sz + 'px';
    const anim = el.animate([
      { transform: `translate(${x0 - sz / 2}px,${y0 - sz / 2}px) scale(.3)`, offset: 0 },
      { transform: `translate(${bx - sz / 2}px,${by - sz / 2}px) scale(1.15)`, offset: .38, easing: 'cubic-bezier(.5,0,.9,.4)' },
      { transform: `translate(${tx - sz / 2}px,${ty - sz / 2}px) scale(.55)`, offset: 1 }
    ], { duration: 560 + Math.random() * 90, delay, easing: 'cubic-bezier(.2,.8,.3,1)', fill: 'both' });
    anim.onfinish = () => { el.remove(); INV.gold++; store.set('hx.inv', INV); showGold(true); snd.coin && snd.coin(i); };
  }
}
function showGold(bump) { $('gold').textContent = INV.gold; $('invGold').textContent = INV.gold; if (bump) { const b = $('bInv'); b.classList.remove('bump'); void b.offsetWidth; b.classList.add('bump'); } }
showGold(false);
$('bInv').addEventListener('click', () => { $('inv').hidden = !$('inv').hidden; showGold(false); });
$('invClose').addEventListener('click', () => { $('inv').hidden = true; });
document.querySelectorAll('.coinimg').forEach(i => { i.src = COIN_URL; });
[groundMat, bldMat, carMat].forEach(withLamp);
/* Runde 144: what the telephone booths (zellen.js) need */
window.HXZ_API = { scene, cam: camera, P, DRV, tiles, LAYERS, clearCars(x, z, r) { let n = 0; for (const [k, a] of carTiles) { if (k === 'drv') continue; for (let i = 0; i < a.length; i += 6) if (a[i + 3] >= 0 && a[i + 3] < 8 && (a[i] - x) ** 2 + (a[i + 1] - z) ** 2 < r * r) { a[i + 3] = -1; n++; } } if (n) { carDirty = true; carVer++; } return n; }, // Runde 188: no parked cars in front of a telephone booth
  /* Runde 516 (Nutzer, Handy: Ruckler alle paar Sekunden im Stand, alles geladen): the booths asked clearCars twice each every 3 s - 561 cells
     in Berlin, each call walking all parked cars (30 ms per round on the PC, ~200 ms on the phone). All circles at once: the cars are walked
     once and each looks only at the circles in its 8 m cell - the same cars go */
  clearCarsMany(L) { const C = 8, G = new Map(); for (const c of L) { const [x, z, r] = c; for (let i = Math.floor((x - r) / C); i <= Math.floor((x + r) / C); i++) for (let j = Math.floor((z - r) / C); j <= Math.floor((z + r) / C); j++) { const q = i * 100003 + j; let l = G.get(q); if (!l) G.set(q, l = []); l.push(c); } }
    let n = 0; if (!G.size) return 0; for (const [k, a] of carTiles) { if (k === 'drv') continue; for (let i = 0; i < a.length; i += 6) { if (!(a[i + 3] >= 0 && a[i + 3] < 8)) continue; const l = G.get(Math.floor(a[i] / C) * 100003 + Math.floor(a[i + 1] / C)); if (!l) continue;
      for (const [x, z, r] of l) if ((a[i] - x) ** 2 + (a[i + 1] - z) ** 2 < r * r) { a[i + 3] = -1; n++; break; } } } if (n) { carDirty = true; carVer++; } return n; },
  get started() { return started; }, buildingAt: (x, z) => !!buildingAt(x, z), terrainH: (x, z) => terrainH(x, z), water: (x, z) => !!waterFloor(x, z),
  underground: (x, z) => !!(TUN.segs.length && underground(x, z, terrainH(x, z) + 1)), toLocal: (a, b) => toLocal(a, b), toLatLon: (x, z) => toLatLon(x, z), streetAt: (x, z) => streetAt(x, z, 40),
  night: () => Math.max(0, Math.min(1, (cur.lamp || 0) / 1.5)) };
/* Runde 141: what the weather module (wetter.js) needs */
window.HXWX_API = { scene, groundMat, bldMat, P, DV, DRV, store, get cam() { return cam; }, get iso() { return cam === iso; }, get isoZoom() { return isoZoom; }, get started() { return started; },
  terrainH: (x, z, y, hd) => terrainH(x, z, y, hd), underground: (x, z, y) => !!(TUN.segs.length && underground(x, z, y)), water: (x, z) => !!waterFloor(x, z), waterProbe, waterSurf: (x, z) => waterSurf(x, z), /* = the drawn water surface (measured: ray onto the water mesh) */ waterFloor: (x, z) => waterFloor(x, z), get camera() { return camera; }, remood: () => applyMood(cur), waterIce, get fogColor() { return scene.fog.color; } };
window.HXTR = { ladenAt, PARKFZ, knockFz, debris, crunch, carBlocked, parkedAt, edgeY: (G, a, b, t) => edgeY(G, a, b, t), laneY: (x, z, hd, y) => laneY(x, z, hd, y), railY: (x, z, hd, y) => railY(x, z, hd, y), railTube: (x, z) => railTube(x, z), inPool: (x, z) => inPool(x, z), waterDepth: (x, z) => waterDepth(x, z), get PASS() { return PASS_APP; }, get SIGHTS() { return SIGHTS; }, player, isoCam: iso, setFigur, addEigenCard, get CARS() { let n = 0, g = 0; for (const a of carTiles.values()) for (let i = 0; i < a.length; i += 6) { n++; if (a[i + 3] < 0) g++; } return { n, weg: g }; }, get OCCDBG() { return { slots: occSlots.map(o => ({ a: +o.a.toFixed(2), cx: Math.round((o.b.minx + o.b.maxx) / 2 - P.x), cz: Math.round((o.b.minz + o.b.maxz) / 2 - P.z), h: Math.round(o.b.h - o.b.base), l2: o.b.l2 })), g: occG.map(o => o.g + ":" + o.a.toFixed(2)) }; }, HXL, withLamp, itemGhost, get BG() { return bgrid; }, get L2B() { return L2B; }, bldU: bldUniforms, beamTex: () => beamTex(), glowTex: () => glowTex(), get worker() { return worker; }, SPAN_APP, ELEV_APP, scene, terrainH, buildGraph, ONEW, P, DV, DRV, tiles, BINS, waterAt, waterSurf, buildingAt, inPoly, camera, get STOPS() { return STOPS; }, get PARK() { return carTiles; }, get PARKV() { return carVer; }, streetAt, DIPS_APP, get ELEV() { return typeof ELEV_APP !== 'undefined' ? ELEV_APP : null; }, get camMode() { return camMode; }, get night() { return Math.max(0, Math.min(1, (cur.lamp || 0) / 1.5)); }, get TILEVER() { return TILEVER; }, get PRUEF() { return PRUEF; }, get ISO() { return ISO; } }; // Runde 81: traffic.js
window.HXD = { tunnelFloor: (x, z) => tunnelFloor(x, z), get TUN() { return TUN; }, AOD, hxAOS, hxAOW, post, platTop: (x, z) => platTop(x, z), terrainHP: (x, z, y) => terrainH(x, z, y), get h0() { return TER.h0; }, hallAt: (x, z) => hallAt(x, z), get ARENA_R() { return ARENA_R; }, get COVER() { return COVER; }, rampOff: (x, z) => rampOff(x, z), get RAMP_APP() { return RAMP_APP; }, toLocal: (lat, lon) => toLocal(lat, lon), terrainH2: (x, z, y) => terrainH(x, z, y), get tiles() { return tiles; }, get mw() { return DRV.mw; }, buildGraph2: () => buildGraph(), attach: (G, x, z, h, n) => attach(G, x, z, h, n), get ONEW() { return ONEW; }, get CRATES() { return CRATES; }, get INV() { return INV; }, lootBox: b => lootBox(b), get worker() { return worker; }, get worldReady() { return worldReady; }, bldUniforms, groundAround: r => groundAround(r), JOBQ, onData: e => onData(e), toLatLon: (x, z) => toLatLon(x, z), lod2Top, bridgeElev, ELEV_APP, jump, objTop, surfAhead, DZ_APP, dzH, terrainRaw, wakePts, waterAt, waterSurf, buildingAt, WFIELDS, enterCar, leaveCar, driveTo, nearestParked, buildGraph, nearestNode, aStar, DRV, DV, P, keys, meshes, scene, dipInfo, DIPS_APP, RAILS, railAt, get camera() { return camera; }, get renderer() { return renderer; }, get iso() { return iso; } }; // debugging in the browser console
// route on the mini and big map
function drawRouteMini(ctx, ms) { drawFussweg(ctx, (x, z) => [x * ms, z * ms], UIT[UI].r, 8);
  const R = DRV.route; if (!R || R.length < 4) return;
  ctx.strokeStyle = UIT[UI].r; ctx.lineWidth = 9; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.beginPath();
  for (let i = (DRV.auto ? DRV.auto.idx : 0) * 2; i < R.length; i += 2) i === (DRV.auto ? DRV.auto.idx : 0) * 2 ? ctx.moveTo(R[i] * ms, R[i + 1] * ms) : ctx.lineTo(R[i] * ms, R[i + 1] * ms);
  ctx.stroke();
}
function drawRouteBig(ctx, toS) { drawFussweg(ctx, toS, '#4fc3ff', 9);
  { const S = DRV.auto && DRV.auto.strecke; if (S) { ctx.strokeStyle = '#4fc3ff'; ctx.lineWidth = 5; ctx.lineCap = ctx.lineJoin = 'round'; ctx.beginPath(); for (let i = DRV.auto.sk * 2; i < S.length; i += 2) { const [x, y] = toS(S[i], S[i + 1]); i > DRV.auto.sk * 2 ? ctx.lineTo(x, y) : ctx.moveTo(x, y); } ctx.stroke(); } } /* Runde 721: the whole way */
  const R = DRV.route; if (!R || R.length < 4) return;
  ctx.strokeStyle = '#4fc3ff'; ctx.lineWidth = 5; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.beginPath();
  for (let i = 0; i < R.length; i += 2) { const [x, y] = toS(R[i], R[i + 1]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
  ctx.stroke();
}

// Runde 122: read-only view of the build state for the loading info panel (ladeinfo.js)
window.HXGO = { toLocal: (a, b) => toLocal(a, b), toLatLon: (x, z) => toLatLon(x, z), jump: (x, z, label) => { $('bmInfo').textContent = label || 'Ziel'; jumpTo(x, z); }, driveTo: (x, z, l, n, line) => driveTo(x, z, l, n, line), stopAuto: () => stopAuto(), board: () => boardHere(), openBig: () => openBig(false), redraw: () => drawBig(), select: (x, z, l) => selectAt(x, z, l), center: (x, z, s) => { bm.cx = x; bm.cz = z; if (s) bm.s = s; drawBig(); }, get sel() { return bm.sel; }, get pos() { return DRV.on ? { x: DV.x, z: DV.z } : { x: P.x, z: P.z }; }, get driving() { return DRV.on; }, get auto() { return DRV.auto; }, get ready() { return worldReady; }, toast: (t, ms) => toast(t, ms), streetAt: (x, z) => streetAt(x, z, 60) };
window.HXLD = { get started() { return started; }, get worldReady() { return worldReady; }, loaded, JOBQ, TER, MX_COL, store, TERRAIN, groundAround: R => groundAround(R) };
if (LASTPOS && !(profile && profile.lat)) profile = Object.assign({}, profile || {}, { lat: LASTPOS.lat, lon: LASTPOS.lon, label: '' }); /* Runde 707: a journey begun from a shared link */
if (profile && profile.lat) { $('profile').hidden = true; makeWorker(profile.lat, profile.lon); start(); }
else openProfile();
})();
