/* Runde 374 (Nutzer: "Wie kann man es machen, dass Gebäude brennen können? ... mit Sprites ... nach oben qualmt ... ausbreiten ...
   Feuerwehr kommen und löschen ... ähnlich wie Krankenwagen und Polizei" und "ob Häuser explodieren können, nur mit Sprites").
   - Every house that catches fire becomes a grid of cells from its own outline: window bays along each wall (about every 2.6 m) times
     storeys (about every 3 m), plus a few roof cells. Each cell has heat and fuel. A burning cell heats its neighbours (upwards fastest,
     downwards slowest); at heat 1 a cell catches; when its fuel is gone it is burnt out. Hot cells close to another house heat that
     house too - fire jumps along a row of houses, rarely across a street.
   - Look: pixel flame sprites in front of the burning cells (a flipbook, 4 frames, two shapes), smoke puffs that rise, grow, lighten
     and drift with the wind, sparks. All camera-facing quads in ONE instanced draw call; fading by ordered dither (no blending, no sorting).
   - The house itself: the building shader gets a box per burning house (like the cutaway boxes) - soot spreads over it as more of
     it burns, a burnt-out house loses its roof, an exploded one is cut down to jagged ruin walls.
   - Gas (about every third house): when almost half of it burns (45 s after it caught at the earliest), it explodes - a fireball of flame sprites, debris pieces in the house
     colours, a dust ring, a shaking camera, a deep bang; the house becomes a ruin and the houses around catch.
   - Fire brigade: a burning house calls HLF plus a turntable ladder or tanker over the traffic system (like police and ambulance
     after an accident). Two firefighters get out, walk in front of the fire and spray water arcs at the hottest burning cell; water
     cools it, a doused cell steams. When everything is out they pack up and drive off.
   - How it starts: the Molotov cocktail (item) - thrown along the look direction, bursts on a wall or the ground, a pool of fire
     burns for a while and sets the house next to it alight.
   Cost: nothing while nothing burns; with fire one draw call plus a cell update ten times a second. */
(function () {
'use strict';
const X = window.HXTR; if (!X || !window.THREE) return;
const R = Math.random, rr = (a, b) => a + (b - a) * R(), PHONE = matchMedia('(pointer:coarse)').matches;
/* Runde 379 (Nutzer: "Häuser sollen noch früher explodieren und die Feuer sich schneller ausbreiten"): the pace in one place -
   spread = heat a burning cell gives its neighbours per s (max), jump = chance per s a burning cell sets the house next door alight, jumpR its reach,
   boomShare/boomT = a gas house blows when this share of it burns and this many s after it caught fire */
const F = { houses: [], pools: [], crews: [], trees: [], gasShare: .45, spread: .3, burnT: 22, jump: .06, jumpR: 6, boomShare: .22, boomT: 16, jumpHeat: 1.2 }; /* jumpHeat: heat one spark brings (it cools by .04/s - before .35 was too little, the house next door hardly ever caught) */
const CELLM = 20, gk = (ix, iz) => ix * 100003 + iz; // the game's building grid (app.js CELL / gk)

// ------------------------------------------------------------------ sprite atlas 128 x 64: flames (row 0, 16 x 32), smoke, disc, chunk (row 1)
const AW = 128, AH = 64;
const ATL = (() => { const cv = document.createElement('canvas'); cv.width = AW; cv.height = AH; const g = cv.getContext('2d');
  let sd = 7; const q = () => (sd = (sd * 16807) % 2147483647) / 2147483647;
  for (let v = 0; v < 2; v++) for (let f = 0; f < 4; f++) { const ox = (v * 4 + f) * 16;
    for (let y = 0; y < 32; y++) for (let x = 0; x < 16; x++) { const t = y / 31; // 0 tip .. 1 base
      /* Runde 375 (Nutzer: "dieser flache Rand unten ... wenn die Feuer in der Luft schweben, sieht das komisch aus"): the flame no longer
         ends in a straight cut at its widest - the lower quarter rounds off to a ragged root, a tongue licking out of the window */
      const tb = t > .72 ? Math.sqrt(Math.max(0, 1 - ((t - .72) / .28) ** 2)) : 1;
      const w = ((v ? 6.8 : 5.6) * Math.pow(Math.min(t, .72) / .72 * .72, .6) * 1.15 + Math.sin(y * .55 + f * 1.6 + v) * .9 * (1 - t)) * tb, cx = 7.5 + Math.sin(y * .33 + f * 1.57 + v * 2) * 1.7 * (1 - t);
      const dx = Math.abs(x - cx); if (dx > w || t < .05) continue; if (t < .4 && q() < .28 * (1 - t / .4)) continue; if (t > .85 && dx > w - 1.2 && q() < .5) continue; // ragged tips and root
      const k = dx / Math.max(.6, w) * .62 + (1 - t) * .6;
      g.fillStyle = k > .92 ? '#a8281e' : k > .72 ? '#e0521f' : k > .52 ? '#f4902a' : k > .32 ? '#ffd040' : '#fff4b0'; g.fillRect(ox + x, y, 1, 1); } }
  for (let c = 0; c < 4; c++) { const ox = c * 16, oy = 32; // smoke puffs: lumpy discs, a light top left
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { const d = Math.hypot(x - 7.5, y - 7.5) + Math.sin(x * 1.3 + c * 2) * 1.1 + Math.cos(y * 1.1 + c) * 1.1; if (d > 7.3) continue;
      g.fillStyle = (x - 7.5) + (y - 7.5) < -4 ? '#ffffff' : d > 5.6 ? '#b4b4b4' : '#dadada'; g.fillRect(ox + x, oy + y, 1, 1); } }
  g.fillStyle = '#ffffff'; for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) if (Math.hypot(x - 3.5, y - 3.5) < 3.9) g.fillRect(64 + x, 32 + y, 1, 1); // disc: drops, sparks, glass
  g.fillStyle = '#8c8c8c'; g.fillRect(72, 32, 8, 8); g.fillStyle = '#ffffff'; g.fillRect(72, 32, 7, 6); // chunk: debris with a dark edge
  if (self.HXPAL) HXPAL.canvas(cv);
  const t = new THREE.CanvasTexture(cv); t.flipY = false; t.magFilter = t.minFilter = THREE.NearestFilter; t.generateMipmaps = false; return t; })();
const UV_FL = (v, f) => [(v * 4 + f) * 16 / AW, 0, 16 / AW, 32 / AH], UV_SM = c => [c * 16 / AW, 32 / AH, 16 / AW, 16 / AH], UV_DISC = [64 / AW, 32 / AH, 8 / AW, 8 / AH], UV_CHUNK = [72 / AW, 32 / AH, 8 / AW, 8 / AH];

// ------------------------------------------------------------------ one instanced draw for all sprites
const MAX = 3000;
const geo = new THREE.InstancedBufferGeometry(), pl = new THREE.PlaneGeometry(1, 1); geo.index = pl.index; geo.setAttribute('position', pl.attributes.position);
const aPos = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3), aSz = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3),
  aUV = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4), aCol = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
for (const a of [aPos, aSz, aUV, aCol]) a.setUsage(THREE.DynamicDrawUsage);
geo.setAttribute('iPos', aPos); geo.setAttribute('iSz', aSz); geo.setAttribute('iUV', aUV); geo.setAttribute('iCol', aCol); geo.instanceCount = 0;
const mat = new THREE.ShaderMaterial({ uniforms: { uMap: { value: ATL } },
  vertexShader: `attribute vec3 iPos, iSz; attribute vec4 iUV, iCol; varying vec2 vUv; varying vec4 vC;
    void main(){ vC = iCol; vUv = iUV.xy + vec2(position.x + .5, .5 - position.y) * iUV.zw; vec4 mv = modelViewMatrix * vec4(iPos, 1.0);
      float scr = max(iSz.x, iSz.y) / max(.5, -mv.z); vC.a *= 1.0 - (iCol.a < .6 ? max(smoothstep(.12, .3, scr), 1.0 - smoothstep(4.0, 9.0, -mv.z)) : smoothstep(.3, .65, scr)); /* Runde 413: smoke (alpha < .6) fades much earlier near the camera - in the street view a burning tree put a dithered column over the whole screen */ /* Runde 399: a puff close to the camera covered the whole screen (overdraw on the phone) - it fades and */
      float c = cos(iSz.z), s = sin(iSz.z); vec2 p = position.xy * iSz.xy; mv.xy += vec2(c * p.x - s * p.y, s * p.x + c * p.y); gl_Position = projectionMatrix * mv; if (vC.a < .04) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }`, /* ... an invisible sprite is not drawn at all */
  fragmentShader: `uniform sampler2D uMap; varying vec2 vUv; varying vec4 vC;
    void main(){ vec4 t = texture2D(uMap, vUv); if (t.a < .5) discard;
      vec2 q = floor(mod(gl_FragCoord.xy, 4.0)); float b = mod(q.x * 8.0 + q.y * 4.0 + mod(q.x + q.y, 2.0) * 2.0, 16.0) / 16.0; if (b + .03 > vC.a) discard;
      gl_FragColor = vec4(t.rgb * vC.rgb, 1.0); }` });
const mesh = new THREE.Mesh(geo, mat); mesh.frustumCulled = false; mesh.renderOrder = 2; X.scene.add(mesh);
let nI = 0;
function put(x, y, z, w, h, rot, uv, r, g, b, a) { if (nI >= MAX) return; aPos.setXYZ(nI, x, y, z); aSz.setXYZ(nI, w, h, rot); aUV.setXYZW(nI, uv[0], uv[1], uv[2], uv[3]); aCol.setXYZW(nI, r, g, b, a); nI++; }

// particles: {k: kind, x,y,z, vx,vy,vz, s, grow, life, max, r,g,b, rot, spin, ...}
const PT = [];
const WIND = { x: .7, z: .35 };
/* Runde 403 (Nutzer: "der Rauch ist nur noch eine merkwürdige Pixelwolke, die alles überdeckt"): smoke is thin wisps now - small puffs (at most 1.4 m,
   growing slowly), short lives (at most 5 s), at most 90 at a time, half transparent, and they fade out within ~10 m of rising: in the diorama
   view the camera looks down, so anything that climbs higher only lies between the camera and the scene */
let nSm = 0;
function smoke(x, y, z, s, dark, life, vy) { if (PT.length > 2400 || nSm >= 90) return; const c = dark; nSm++; PT.push({ k: 'sm', x, y, z, y0: y, vx: rr(-.2, .2), vy: Math.min(2, vy || rr(1.2, 2)), vz: rr(-.2, .2), s: Math.min(1.4, s * .5), grow: rr(.2, .4), life: 0, max: Math.min(5, life || rr(4, 5)), r: c, g: c * .97, b: c * .94, rot: R() * 6.28, spin: rr(-.3, .3), u: (R() * 4) | 0 }); }

// ------------------------------------------------------------------ houses: cells from the outline
function polyArea(p) { let a = 0; for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) a += p[j] * p[i + 1] - p[i] * p[j + 1]; return a / 2; }
function obbOf(p) { let best = null; const n = p.length / 2;
  for (let i = 0; i < n && i < 40; i++) { const j = (i + 1) % n, dx = p[j * 2] - p[i * 2], dz = p[j * 2 + 1] - p[i * 2 + 1], L = Math.hypot(dx, dz); if (L < .5) continue;
    const c = dx / L, s = dz / L; let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
    for (let k = 0; k < p.length; k += 2) { const u = p[k] * c + p[k + 1] * s, v = -p[k] * s + p[k + 1] * c; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    const a = (u1 - u0) * (v1 - v0); if (!best || a < best.a) best = { a, c, s, u0, u1, v0, v1 }; }
  if (!best) return null; const cu = (best.u0 + best.u1) / 2, cv = (best.v0 + best.v1) / 2;
  return { cx: cu * best.c - cv * best.s, cz: cu * best.s + cv * best.c, c: best.c, s: best.s, hu: (best.u1 - best.u0) / 2, hv: (best.v1 - best.v0) / 2 }; }
function itemsNear(x, z, r) { const out = new Set(), G = X.BG; if (!G) return out;
  for (let ix = Math.floor((x - r) / CELLM); ix <= Math.floor((x + r) / CELLM); ix++) for (let iz = Math.floor((z - r) / CELLM); iz <= Math.floor((z + r) / CELLM); iz++)
    for (const it of G.get(gk(ix, iz)) || []) if (it.h - it.base > 2.5 && it.p && it.p.length >= 6 && x > it.minx - r && x < it.maxx + r && z > it.minz - r && z < it.maxz + r) out.add(it);
  return out; }
function distPoly(x, z, p) { if (X.inPoly(x, z, p)) return 0; let d = 1e9;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) { const ax = p[j], az = p[j + 1], ex = p[i] - ax, ez = p[i + 1] - az, l2 = ex * ex + ez * ez || 1, t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / l2));
    d = Math.min(d, Math.hypot(ax + ex * t - x, az + ez * t - z)); } return d; }
const SLOTS = 16, slotUsed = new Array(SLOTS).fill(null);
/* Runde 501 (Nutzer: angezuendete Haeuser brannten nicht immer vollstaendig ab, Teile blieben stehen): a LoD2 building with a stepped roof
   collides by its single roof faces (Runde 479), each one an item - the fire took one face and its box, the rest of the building stayed.
   The fire takes the whole building: all items of the same LoD2 building (tile and group) as one outline (convex hull), highest top, lowest base */
const WHOLE = new Map();
function whole(it) { if (!it || !it.l2 || it.g === undefined) return it; const key = it.tile + ':' + it.g, w = WHOLE.get(key); if (w && w.src.has(it)) return w;
  const cx = (it.minx + it.maxx) / 2, cz = (it.minz + it.maxz) / 2, r = Math.max(60, Math.hypot(it.maxx - it.minx, it.maxz - it.minz) * 2), src = new Set(), P = [];
  let h = -1e9, base = 1e9; const G = X.BG; if (!G) return it;
  for (let ix = Math.floor((cx - r) / CELLM); ix <= Math.floor((cx + r) / CELLM); ix++) for (let iz = Math.floor((cz - r) / CELLM); iz <= Math.floor((cz + r) / CELLM); iz++)
    for (const q of G.get(gk(ix, iz)) || []) if (q.l2 && q.tile === it.tile && q.g === it.g && !src.has(q)) { src.add(q); if (q.h > h) h = q.h; if (q.base < base) base = q.base; for (let i = 0; i < q.p.length; i += 2) P.push([q.p[i], q.p[i + 1]]); }
  if (src.size < 2) return it;
  P.sort((a, b) => a[0] - b[0] || a[1] - b[1]); const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]), lo = [], up = [];
  for (const p of P) { while (lo.length > 1 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (let i = P.length - 1; i >= 0; i--) { const p = P[i]; while (up.length > 1 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
  const H = lo.slice(0, -1).concat(up.slice(0, -1)); if (H.length < 3) return it;
  const p = Float32Array.from(H.flat()); let a = 1e9, b = -1e9, c = 1e9, d = -1e9; for (let i = 0; i < p.length; i += 2) { a = Math.min(a, p[i]); b = Math.max(b, p[i]); c = Math.min(c, p[i + 1]); d = Math.max(d, p[i + 1]); }
  const m = { p, h, base, minx: a, maxx: b, minz: c, maxz: d, tile: it.tile, l2: true, g: it.g, src, whole: true }; WHOLE.set(key, m); return m; }
function houseOf(it) { for (const h of F.houses) if (h.it === it) return h; return null; }
function makeHouse(it) {
  let slot = slotUsed.indexOf(null);
  if (slot < 0) { let far = -1, fd = 150; for (let i = 0; i < SLOTS; i++) { const h = slotUsed[i]; if (h.burn || h.crew) continue; const d = Math.hypot(h.obb.cx - X.P.x, h.obb.cz - X.P.z); if (d > fd) { fd = d; far = i; } } // the farthest finished one makes room
    if (far < 0) return null; const old = slotUsed[far]; F.houses.splice(F.houses.indexOf(old), 1); slot = far; }
  const p = it.p, n = p.length / 2, base = it.base, hh = Math.max(3, it.h - base), nf = Math.max(1, Math.min(4, Math.round(hh / 3.1))), fh = hh / nf; /* Runde 398: at most 4 cell rows - a tall house gets taller cells (bigger flames), not more of them */
  const obb = obbOf(p); if (!obb) return null;
  let per = 0; for (let i = 0, j = n - 1; i < n; j = i++) per += Math.hypot(p[i * 2] - p[j * 2], p[i * 2 + 1] - p[j * 2 + 1]);
  const bay = Math.max(2.6, per * nf / 48), cells = []; let carry = .5; /* Runde 397 (Nutzer: große Gebäude - Kirche - brannten wie lauter Kerzen in jedem Fenster, und das kostete): at most about 48 wall cells; a wide cell gets a wider, taller flame */
  for (let i = 0, j = n - 1; i < n; j = i++) { const ax = p[j * 2], az = p[j * 2 + 1], ex = p[i * 2] - ax, ez = p[i * 2 + 1] - az, L = Math.hypot(ex, ez); if (L < 1.4) continue;
    let nx = ez / L, nz = -ex / L; if (X.inPoly(ax + ex * .5 + nx * .4, az + ez * .5 + nz * .4, p)) { nx = -nx; nz = -nz; } // outwards
    carry += L / bay; const nb = Math.floor(carry); carry -= nb; if (!nb) continue; /* Runde 398: cells along the whole outline, not at least one per edge - a ragged outline of 27 short edges gave 220 cells instead of 48 */
    for (let k = 0; k < nb; k++) { const t = (k + .5) / nb; for (let f = 0; f < nf; f++) cells.push({ bw: L / nb, fh, x: ax + ex * t + nx * .3, z: az + ez * t + nz * .3, y: base + (f + .5) * fh, nx, nz, heat: 0, fuel: rr(.8, 1.2), st: 0, s: R(), nb: [], top: f === nf - 1 }); } }
  { const st = Math.max(4, Math.sqrt(Math.abs(polyArea(p)) / 12)); let nr = 0; // roof cells
    for (let x = it.minx + st / 2; x < it.maxx && nr < 16; x += st) for (let z = it.minz + st / 2; z < it.maxz && nr < 16; z += st) if (X.inPoly(x, z, p)) { cells.push({ x, z, y: it.h + .2, nx: 0, nz: 0, heat: 0, fuel: rr(.7, 1.1), st: 0, s: R(), nb: [], roof: 1 }); nr++; } }
  for (let a = 0; a < cells.length; a++) for (let b = 0; b < cells.length; b++) { if (a === b) continue; const A = cells[a], B = cells[b], dy = B.y - A.y, dh = Math.hypot(B.x - A.x, B.z - A.z);
    if (A.roof || B.roof) { if ((A.roof && B.roof && dh < 7) || (B.roof && A.top && dh < 7) || (A.roof && B.top && dh < 7)) A.nb.push([B, B.roof && !A.roof ? 2 : .7]); continue; }
    if (dh < bay * 1.45 && Math.abs(dy) < fh * 1.3) A.nb.push([B, dy > fh * .5 ? 2.2 : dy < -fh * .5 ? .45 : 1]); }
  const h = { it, cells, obb, slot, burn: 0, burnt: 0, char: 0, t0: performance.now() / 1000, tIgn: 0, hot: 0, gas: R() < F.gasShare, boom: 0, ...fallKind(hh), near: null, crew: null, wet: 0 };
  slotUsed[slot] = h; F.houses.push(h); return h; }
function nearHouses(h) { if (h.near) return h.near; const it = h.it, o = []; for (const n of itemsNear((it.minx + it.maxx) / 2, (it.minz + it.maxz) / 2, Math.max(it.maxx - it.minx, it.maxz - it.minz) / 2 + 7)) if (n !== it && !(it.src && it.src.has(n))) o.push(n); return (h.near = o); }
/* heat the cells around a point: the one house nearest to it (up to r m) - or the given one */
function ignite(x, y, z, r, amt, only) { let any = false, its = [];
  if (only) its = [only]; else { let bd = r; for (const it of itemsNear(x, z, r)) { const d = distPoly(x, z, it.p); if (d <= bd) { bd = d; its = [it]; } } }
  for (const it0 of its) { const it = whole(it0); let h = houseOf(it); if (!h) h = makeHouse(it); if (!h) continue;
    let hit = false, nc = null, nd = 1e9;
    for (const c of h.cells) { if (c.gone) continue; const d = Math.hypot(c.x - x, c.z - z, (c.y - y) * .6); if (d < r) { c.heat += amt * (1 - d / r * .6); any = hit = true; } else if (d < nd && !c.roof) { nd = d; nc = c; } }
    /* Runde 410 (Nutzer, Bielefeld Brüggemannstraße: ein 90 x 90 m großes Haus fing nicht an zu brennen): a big house has its ~48 wall cells
       up to 30 m apart (Runde 397) - a bottle between two cells heated none. Then the nearest wall cell takes the heat, if it lies within one cell spacing */
    if (!hit && nc && nd < Math.max(r, (nc.bw || 4) * .75 + nc.fh)) { nc.heat += amt * .8; any = true; } }
  return any; }
F.ignite = ignite;
/* Runde 617: the ring of the fire nova (zauber.js) has come to r1 - every house, tree and wall cell within catches. Called every
   frame while the ring runs; only one new house a call (their cells take a few ms on the phone) */
F.zuendeRing = (x, z, r1) => { let neu = 0; for (const it0 of itemsNear(x, z, r1)) { const d = distPoly(x, z, it0.p); if (d >= r1) continue; const it = whole(it0), h = houseOf(it) || (neu++ ? null : makeHouse(it)); if (!h) continue; let nc = null, nd = 1e9;
    for (const c of h.cells) { if (c.gone || c.st === 1 || c.st === 2) continue; const e = Math.hypot(c.x - x, c.z - z); if (e < nd && !c.roof) { nd = e; nc = c; } if (e < r1) c.heat = Math.max(c.heat, 1.5); }
    if (nc && nd >= r1 && !h.burn) nc.heat = Math.max(nc.heat, 1.3); } /* a big house whose cells are all farther away: the nearest one */
  treeHeat(x, z, r1, 3); };
F.teil = o => { if (PT.length < (PHONE ? 600 : 1400)) PT.push(o); }; /* sparks and pieces from outside */

// ------------------------------------------------------------------ sound: crackle and roar near fire, glass + whoosh, the bang
let AC = null, NB = null, roar = null;
function ac() { try { AC = AC || new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { } return AC; }
function out(cat) { return window.HXSND ? HXSND.node(AC, cat) : AC.destination; }
function noise() { if (!NB) { NB = AC.createBuffer(1, AC.sampleRate * 2, AC.sampleRate); const d = NB.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = R() * 2 - 1; } const n = AC.createBufferSource(); n.buffer = NB; return n; }
function nBurst(t, type, f0, f1, dur, vol, cat, q) { if (window.HXSND && HXSND.voice && !HXSND.voice(cat, dur + (t - AC.currentTime))) return; const n = noise(), f = AC.createBiquadFilter(), g = AC.createGain(); f.type = type; f.Q.value = q || .7; f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.0001, t + dur); n.connect(f).connect(g).connect(out(cat)); n.start(t, R() * 1.5, dur + .05); }
function sndGlass(d) { if (!ac() || AC.state !== 'running') return; const t = AC.currentTime + .01, v = Math.max(.05, 1 - d / 60);
  nBurst(t, 'highpass', 3200, 2400, .18, .5 * v, 'effekte');
  for (let i = 0; i < 6; i++) { const o = AC.createOscillator(), g = AC.createGain(), tt = t + rr(0, .12); o.frequency.value = rr(2800, 6500); g.gain.setValueAtTime(.12 * v, tt); g.gain.exponentialRampToValueAtTime(.0001, tt + rr(.05, .14)); o.connect(g).connect(out('effekte')); o.start(tt); o.stop(tt + .16); }
  nBurst(t + .03, 'bandpass', 250, 1400, .55, .6 * v, 'explosion', 1.2); } // whoosh: the fire takes
function sndBoom(d) { if (!ac() || AC.state !== 'running') return; const t = AC.currentTime + Math.min(.4, d / 343), v = Math.max(.08, 1 - d / 400), comp = F._bc || (F._bc = AC.createDynamicsCompressor()); if (!F._bcOn) { comp.connect(out('explosion')); F._bcOn = 1; } /* Runde 409: one compressor for every blast, not a new one each */
  const n = noise(), f = AC.createBiquadFilter(), g = AC.createGain(); f.type = 'lowpass'; f.frequency.setValueAtTime(d < 60 ? 4200 : 1500, t); f.frequency.exponentialRampToValueAtTime(90, t + 1.6);
  g.gain.setValueAtTime(1.4 * v, t); g.gain.exponentialRampToValueAtTime(.0001, t + 2.4); n.connect(f).connect(g).connect(comp); n.start(t, 0, 2.5);
  const o = AC.createOscillator(), og = AC.createGain(); o.frequency.setValueAtTime(70, t); o.frequency.exponentialRampToValueAtTime(24, t + 1.1); og.gain.setValueAtTime(1.2 * v, t); og.gain.exponentialRampToValueAtTime(.0001, t + 1.3); o.connect(og).connect(comp); o.start(t); o.stop(t + 1.35);
  for (let i = 0; i < 14; i++) nBurst(t + rr(.6, 2.4), 'bandpass', rr(500, 2500), rr(300, 1500), rr(.04, .12), rr(.05, .18) * v, 'explosion', 2); } // debris coming down
function sndFire(level, dt) { // level 0..1: how much fire is near the player
  if (!ac() || AC.state !== 'running') return;
  if (!roar && level > .01) { const n = noise(), f = AC.createBiquadFilter(), g = AC.createGain(); n.loop = true; f.type = 'lowpass'; f.frequency.value = 520; g.gain.value = 0; n.connect(f).connect(g).connect(out('effekte')); n.start(); roar = { n, g }; }
  if (roar) { roar.g.gain.setTargetAtTime(level * .35, AC.currentTime, .3); if (level < .005 && roar.g.gain.value < .003) { try { roar.n.stop(); } catch (e) { } roar = null; } }
  if (level > .01 && R() < dt * 30 * level) nBurst(AC.currentTime + rr(0, .05), 'highpass', rr(1500, 4000), rr(900, 2500), rr(.01, .04), rr(.1, .35) * level, 'effekte'); }

// ------------------------------------------------------------------ the camera shakes after a bang (only the rendered matrix, never the camera itself)
let shake = 0; { const prev = X.scene.onBeforeRender; X.scene.onBeforeRender = function (r, s, cam, rt) { if (prev) prev.call(this, r, s, cam, rt);
  if (shake > .01 && cam) { const e = cam.matrixWorld.elements, k = shake * .35; e[12] += rr(-k, k); e[13] += rr(-k, k) * .7; e[14] += rr(-k, k); cam.matrixWorldInverse.copy(cam.matrixWorld).invert(); } }; }

// ------------------------------------------------------------------ explosion
function explode(h) { if (h.boom) return; h.boom = 1; const o = h.obb, it = h.it, cy = it.base + Math.min(8, (it.h - it.base) * .5), d = Math.hypot(o.cx - X.P.x, o.cz - X.P.z);
  const r0 = Math.max(o.hu, o.hv);
  for (let i = 0; i < 46; i++) { const a = R() * 6.283, el = rr(-.2, 1.1), sp = rr(5, 15); PT.push({ k: 'fb', x: o.cx + Math.cos(a) * rr(0, r0 * .7), y: cy + rr(-2, 3), z: o.cz + Math.sin(a) * rr(0, r0 * .7), vx: Math.cos(a) * sp, vy: sp * el + 3, vz: Math.sin(a) * sp, s: rr(2.5, 5), grow: rr(5, 9), life: 0, max: rr(.6, 1.3), rot: R() * 6.28, spin: rr(-2, 2), v: (R() * 2) | 0 }); }
  const COL = [[.72, .64, .54], [.66, .27, .18], [.35, .31, .28], [.55, .55, .55], [.8, .74, .62]];
  for (let i = 0; i < 80; i++) { const a = R() * 6.283, sp = rr(6, 20), c = COL[(R() * COL.length) | 0], dk = rr(.7, 1);
    PT.push({ k: 'db', x: o.cx + rr(-o.hu, o.hu) * .6, y: cy + rr(-1, 3), z: o.cz + rr(-o.hv, o.hv) * .6, vx: Math.cos(a) * sp, vy: rr(5, 17), vz: Math.sin(a) * sp, s: rr(.25, .9), life: 0, max: rr(25, 40), r: c[0] * dk, g: c[1] * dk, b: c[2] * dk, rot: R() * 6.28, spin: rr(-9, 9), rest: false }); }
  for (let i = 0; i < 14; i++) { const a = i / 14 * 6.283, gy = X.terrainH(o.cx, o.cz); nSm++; PT.push({ k: 'sm', x: o.cx + Math.cos(a) * r0, y: gy + .8, z: o.cz + Math.sin(a) * r0, vx: Math.cos(a) * rr(5, 8), vy: rr(.1, .4), vz: Math.sin(a) * rr(5, 8), s: rr(1.2, 2), grow: rr(.4, .7), life: 0, max: rr(1.8, 3), r: .62, g: .57, b: .5, y0: gy, rot: R() * 6.28, spin: rr(-.3, .3), u: (R() * 4) | 0, drag: 1 }); }
  for (let i = 0; i < 6; i++) smoke(o.cx + rr(-r0, r0) * .5, cy + rr(0, 6), o.cz + rr(-r0, r0) * .5, rr(4, 7), rr(.12, .2), rr(12, 18), rr(2, 4));
  shake = Math.max(shake, Math.max(0, 1.2 - d / 120)); sndBoom(d); treeHeat(o.cx, o.cz, r0 + 8, 1.3);
  for (const c of h.cells) { if (c.roof) { c.y = it.base + rr(.9, 1.6); c.st = 1; c.heat = 1.7; c.fuel = rr(.5, .9); continue; } /* Runde 376: the rubble inside burns on */ if (c.y > it.base + 2.6) { c.gone = 1; c.st = 2; c.heat = 0; continue; } c.st = 1; c.heat = 1.6; c.fuel = rr(.4, .8); } h.roofDown = 1;
  for (const n of nearHouses(h)) { const dd = distPoly(o.cx, o.cz, n.p); if (dd < r0 + 10) ignite(o.cx + (((n.minx + n.maxx) / 2) - o.cx) * .5, cy, o.cz + (((n.minz + n.maxz) / 2) - o.cz) * .5, 9, 1.3, n); }
  const PS = window.HXPASS, GR = window.HXGORE; if (PS && PS.list) for (let i = PS.list.length - 1; i >= 0; i--) { const p = PS.list[i]; if (p.unit) continue; const dx = p.x - o.cx, dz = p.z - o.cz, dd = Math.hypot(dx, dz);
    if (dd < r0 + 7 && GR && GR.on && GR.burst) { GR.burst(p, dx / (dd || 1) * 14, dz / (dd || 1) * 14, 16); PS.list.splice(i, 1); }
    else if (dd < 45) { p.h = Math.atan2(dx, dz); p.v = 3.6; p.wait = 0; p.sx = p.x; p.sz = p.z; p.stop = 35; } }
  const Z = window.HXZOMBIES; if (Z && Z.list) for (const zb of Z.list.slice()) { const dx = zb.x - o.cx, dz = zb.z - o.cz, dd = Math.hypot(dx, dz); if (dd < r0 + 9) Z.shot(zb, dx / (dd || 1) * 12, dz / (dd || 1) * 12); }
}
F.explode = h => explode(h || F.houses[0]);
/* Runde 378: a blast from outside (TNT): every house whose wall is within r is blown open (same ruin as a gas explosion), houses up to 2.5 r
   catch fire at the side facing the blast */
F.blast = (x, y, z, r) => { let n = 0; for (const it of itemsNear(x, z, r * 2.5)) { const d = distPoly(x, z, it.p); if (d > r * 2.5) continue; let h = houseOf(it) || makeHouse(it); if (!h) continue;
  if (d <= r) { if (!h.tIgn) h.tIgn = performance.now() / 1000; h.ign = h.ign || { x, y, z }; explode(h); n++; } else ignite(x, y, z, r * 2.5, 1.4, it); } return n; };

// ------------------------------------------------------------------ Molotov: thrown, bursts, a pool of fire
let lastThrow = 0;
/* Runde 377 (Nutzer: "den Molotow-Cocktail werfen auf das Haus, dass er dort zerplatzt und es anzündet"): walls of the 3D (LoD2) houses count
   too - their map outline is often only a ghost, the bottle flew through them; and a throwing aid: the house wall in front (up to 24 m,
   up to 22 degrees off the look direction) is aimed at, the arc lands at 2 m on the wall */
function wallAt(x, y, z) { const b = X.buildingAt(x, z); if (b && y < b.h + .2 && y > b.base - 1) return true;
  const L = window.HXD && HXD.lod2Top; if (L) { const t = L(x, z); if (t > y && t - X.terrainH(x, z) > 2) return true; } return false; }
F.wallAt = wallAt;
F.throw = (x, y, z, yaw) => { const now = performance.now(); if (now - lastThrow < 900) return false; lastThrow = now; window.HXSTAT && HXSTAT.add('wurf'); ac(); if (AC && AC.state === 'suspended') AC.resume();
  const x0 = x + Math.sin(yaw) * .5, y0 = y + 1.5, z0 = z + Math.cos(yaw) * .5; let best = null, bs = 1e9;
  for (let k = -11; k <= 11; k++) { const a = yaw + k * .035, fx = Math.sin(a), fz = Math.cos(a);
    for (let d = 1.5; d <= 24; d += .5) { const px = x0 + fx * d, pz = z0 + fz * d, gy = X.terrainH(px, pz); if (wallAt(px, gy + 2, pz)) { const sc = d + Math.abs(k) * 1.6; if (sc < bs) { bs = sc; best = { d: d - .2, fx, fz, gy }; } break; } } }
  for (const p of ZB()) { const dx = p.x - x0, dz = p.z - z0, d = Math.hypot(dx, dz); if (d < 2 || d > 22) continue; let da = Math.atan2(dx, dz) - yaw; da = Math.abs(Math.atan2(Math.sin(da), Math.cos(da))); if (da > .42) continue;
    const sc = d * .8 + da * 30; if (sc < bs) { bs = sc; best = { d, fx: dx / d, fz: dz / d, gy: p.y - 1.2, zb: 1 }; } } /* Runde 404: a zombie in front (22 m, 24 deg) is aimed at before a wall - the bottle lands on it */
  let vx = Math.sin(yaw) * 12, vy = 4.2, vz = Math.cos(yaw) * 12;
  if (best) { const T = Math.max(.35, Math.min(1.3, best.d / 12)), ty = best.gy + 2; vx = best.fx * best.d / T; vz = best.fz * best.d / T; vy = (ty - y0 + 4.9 * T * T) / T; }
  PT.push({ k: 'mo', x: x0, y: y0, z: z0, vx, vy, vz, s: .22, life: 0, max: 6, rot: 0, spin: 12 });
  if (AC && AC.state === 'running') nBurst(AC.currentTime + .01, 'bandpass', 500, 1600, .25, .18, 'effekte', 1.5); /* the throw: a short swish */
  return true; };
function burstMolotov(m) { const gy = X.terrainH(m.x, m.z), d = Math.hypot(m.x - X.P.x, m.z - X.P.z); sndGlass(d);
  for (let i = 0; i < 10; i++) PT.push({ k: 'gl', x: m.x, y: m.y, z: m.z, vx: rr(-3, 3), vy: rr(1, 4), vz: rr(-3, 3), s: rr(.05, .1), life: 0, max: rr(.5, 1.2) });
  for (let i = 0; i < 16; i++) { const a = R() * 6.283, sp = rr(1, 4); PT.push({ k: 'fb', x: m.x, y: Math.max(gy + .3, m.y), z: m.z, vx: Math.cos(a) * sp, vy: rr(1, 4), vz: Math.sin(a) * sp, s: rr(.6, 1.2), grow: rr(1.5, 3), life: 0, max: rr(.4, .8), rot: R() * 6.28, spin: rr(-2, 2), v: (R() * 2) | 0 }); }
  F.pools.push({ x: m.x, z: m.z, y: gy, r: rr(1.8, 2.6), t: 0, max: rr(12, 16), seed: R() * 100 });
  ignite(m.x, m.y, m.z, 3.4, 1.6); treeHeat(m.x, m.z, 3, 1.2); for (const p of ZB()) if (Math.hypot(p.x - m.x, p.z - m.z) < 2.2) zIgnite(p); }

// ------------------------------------------------------------------ fire brigade
let FIGID = -1;
function walkTo(f, tx, tz) { const d = Math.hypot(tx - f.x, tz - f.z); f.sx = f.x; f.sz = f.z; f.h = Math.atan2(tx - f.x, tz - f.z); f.v = 1.6; f.stop = Math.max(.2, d); f.wait = 0; }
function crewStart(h) { const T = window.TR, PS = window.HXPASS; if (!T || !T.on || !T.dispatch || !PS || !PS.fig || PS.fig.feuerwehr === undefined || F.crews.length >= 2) return;
  h.crew = { h, t: 0, next: 0, cars: [], figs: [], want: ['hlf', R() < .5 ? 'dlk' : 'tlf'], clean: 0, arr: 0 }; F.crews.push(h.crew); }
function standSpot(c) { for (const k of [7, 5.5, 9, 4]) { const x = c.x + c.nx * k, z = c.z + c.nz * k; if (!X.buildingAt(x, z)) return [x, z]; } return [c.x + c.nx * 6, c.z + c.nz * 6]; }
function hottest(x, z, r) { let best = null, bs = -1; for (const h of F.houses) { if (!h.burn) continue; for (const c of h.cells) { if (c.st !== 1 || c.gone) continue; const d = Math.hypot(c.x - x, c.z - z); if (d > r) continue; const s = c.heat - d * .02 + (c.roof ? -.3 : 0); if (s > bs) { bs = s; best = c; } } } return best; }
function crewStep(S, dt) { const T = window.TR, PS = window.HXPASS, h = S.h, o = h.obb, t = performance.now() / 1000; S.t += dt;
  if (S.want.length && S.t > S.next) { const id = S.want[0], c = T.dispatch(o.cx, o.cz, id, null); if (c) { c.kind = id; S.cars.push(c); S.want.shift(); S.next = S.t + 3; } else S.next = S.t + 2; if (S.t > 30) S.want = []; }
  for (const c of S.cars) if (c.park && !c.arrived) { c.arrived = 1; S.arr = t; if (c.kind === 'hlf' || S.figs.length < 2) { const rx = Math.cos(c.h), rz = -Math.sin(c.h);
      for (let i = 0; i < (c.kind === 'hlf' ? 2 : 1); i++) { const f = PS.add({ x: c.x + rx * 1.4 * (i ? -1 : 1), z: c.z + rz * 1.4 * (i ? -1 : 1), h: c.h, v: 0, var: PS.fig.feuerwehr, unit: true, gore: false, car: c });
        if (f) { f.fire = { tgt: null, spray: 0, move: 0 }; S.figs.push(f); const tc = hottest(f.x, f.z, 80) || h.cells[0], sp = standSpot(tc); walkTo(f, sp[0] + rr(-1.5, 1.5), sp[1] + rr(-1.5, 1.5)); } } } }
  const left = h.cells.some(c => c.st === 1 && !c.gone) || F.pools.some(p => Math.hypot(p.x - o.cx, p.z - o.cz) < 30);
  if (!S.clean) {
    for (const f of S.figs) { const st = f.fire; if (f.wait < 1e8) continue; // still walking
      if (!st.tgt || st.tgt.st !== 1 || R() < dt * .15) st.tgt = hottest(f.x, f.z, 24);
      if (!st.tgt) { st.move += dt; if (st.move > 2) { st.move = 0; const c = hottest(f.x, f.z, 90); if (c) { const sp = standSpot(c); walkTo(f, sp[0], sp[1]); } } continue; }
      const c = st.tgt; f.h = Math.atan2(c.x - f.x, c.z - f.z); st.spray += dt;
      while (st.spray > .035) { st.spray -= .035; const sx = f.x + Math.sin(f.h) * .55, sz = f.z + Math.cos(f.h) * .55, sy = f.y + 1.15, tx = c.x + rr(-.6, .6), ty = c.y + rr(-.5, .5), tz = c.z + rr(-.6, .6), dd = Math.hypot(tx - sx, tz - sz), T2 = Math.max(.35, dd / 15);
        PT.push({ k: 'wa', x: sx, y: sy, z: sz, vx: (tx - sx) / T2, vy: (ty - sy + 4.9 * T2 * T2) / T2, vz: (tz - sz) / T2, s: rr(.08, .16), life: 0, max: T2, tgt: c }); } }
    if ((!left && S.arr && S.cars.every(c => c.arrived) && !S.want.length) || S.t > 300 || (!S.cars.length && !S.want.length)) { if (!S.done) S.done = t; if (t - S.done > (left ? 0 : 8)) { S.clean = t; for (const f of S.figs) walkTo(f, f.car.x, f.car.z); } } else S.done = 0;
    return; }
  for (let i = S.figs.length - 1; i >= 0; i--) { const f = S.figs[i]; if (f.wait > 1e8 || t - S.clean > 15) { const j = PS.list.indexOf(f); if (j >= 0) PS.list.splice(j, 1); S.figs.splice(i, 1); } }
  if (!S.figs.length && t - S.clean > 3) { for (const c of S.cars) T.release(c); F.crews.splice(F.crews.indexOf(S), 1); h.crew = null; h.crewDone = 1; } }
function cool(c, k) { if (!c) return; c.heat -= k; if (c.st === 1 && c.heat < .55) { c.st = 3; c.wet = 1; } if (c.heat < 0) c.heat = 0; if (R() < .25) smoke(c.x + c.nx * .4, c.y + .3, c.z + c.nz * .4, rr(.8, 1.4), rr(.8, .9), rr(2, 4), rr(1.5, 2.5)); }

// ------------------------------------------------------------------ simulation (10 per second)
/* Runde 399 (Nutzer: "Abbrennen schneller und spektakulärer: obere Stockwerke verschwinden, unteres verschwindet bzw. es stürzt einfach ganz
   ein - dynamisch variiert, sauber, schnell, ohne viel Rechenleistung"). The house mesh is never rebuilt: the building shader gets per house
   a cut height (everything above a jagged, slightly tilted line is gone, the edge glows) and a drop (the whole house sinks into the ground,
   leaning a little - the terrain hides what is below). Three ways, picked per house:
   - "stufen": once a third is charred, storey after storey falls (every 1.5-4 s, sometimes two), at the end the rest comes down at once
   - "einsturz": it stands until a random point (35-65 % charred), then the whole house sinks in one go in a cloud of dust
   - "teil": storeys fall down to a burnt-out shell of 35-60 % of the height, which stays
   Every fall: debris pieces from the broken edge, a dust puff, fire of the lost storeys goes out, the roof fire lands on the new top.
   Cost: four numbers per burning house and a few particles per fall. */
function fallKind(hh) { const r = R(); return { fk: hh < 4.5 ? 'einsturz' : r < .38 ? 'stufen' : r < .72 ? 'einsturz' : 'teil', trig: rr(.35, .65), keep: rr(.35, .6), tilt: rr(-.12, .12), cut: 1e4, cutS: 1e4, drop: 0, fallV: 0, fall: 0, lean: 0, nextStep: 0 }; }
function dustAt(h, y, n, out) { const o = h.obb, r0 = Math.max(o.hu, o.hv);
  for (let i = 0; i < n; i++) { const a = R() * 6.283, rr0 = r0 * rr(.5, 1.05); nSm++; PT.push({ k: 'sm', x: o.cx + Math.cos(a) * rr0, y: y + rr(-.5, 1), z: o.cz + Math.sin(a) * rr0, vx: Math.cos(a) * rr(1, out), vy: rr(.1, .5), vz: Math.sin(a) * rr(1, out), s: rr(1, 1.8), grow: rr(.3, .6), life: 0, max: rr(1.5, 2.8), r: .6, g: .56, b: .5, y0: y, rot: R() * 6.28, spin: rr(-.3, .3), u: (R() * 4) | 0, drag: 1 }); } }
function debrisAt(h, y, n) { const o = h.obb, COL = [[.62, .56, .5], [.6, .3, .2], [.3, .28, .26], [.5, .5, .5]];
  for (let i = 0; i < n; i++) { const a = R() * 6.283, sp = rr(1.5, 6), c = COL[(R() * COL.length) | 0], e = R() < .5 ? 1 : -1, t = rr(-1, 1);
    const x = o.cx + o.c * o.hu * t * (R() < .5 ? 1 : .6) - o.s * o.hv * e, z = o.cz + o.s * o.hu * t + o.c * o.hv * e; /* along the long walls */
    PT.push({ k: 'db', x, y: y + rr(-.5, .5), z, vx: Math.cos(a) * sp, vy: rr(0, 4), vz: Math.sin(a) * sp, s: rr(.3, .8), life: 0, max: rr(14, 24), r: c[0], g: c[1], b: c[2], rot: R() * 6.28, spin: rr(-8, 8), rest: false }); } }
function loseAbove(h, y) { const it = h.it; for (const c of h.cells) { if (c.gone) continue; if (c.roof) { c.y = it.base + Math.max(1, y - .6); continue; } if (c.y > it.base + y) { c.gone = 1; c.st = 2; c.heat = 0; } } h.roofDown = 1; }
function collapse(h, now) { const it = h.it, hh = Math.max(3, it.h - it.base), nf = Math.max(1, Math.round(hh / 3.1)), fh = hh / nf, d = Math.hypot(h.obb.cx - X.P.x, h.obb.cz - X.P.z);
  if (h.fall) return;
  if (h.fk === 'einsturz') { if (h.char > h.trig) startFall(h, d); return; }
  if (h.char < .3 || now < h.nextStep) return;
  const cur = h.cut > 1e3 ? hh + .4 : h.cut, floor = h.fk === 'teil' ? hh * h.keep : 0;
  if (cur - fh < Math.max(floor, fh * .9)) { if (h.fk === 'stufen') startFall(h, d); else h.nextStep = 1e12; return; }
  h.cut = Math.max(floor, cur - fh * (R() < .3 && cur - 2 * fh > floor ? 2 : 1)); if (h.cutS > 1e3) h.cutS = cur; h.nextStep = now + rr(1.5, 4);
  loseAbove(h, h.cut); debrisAt(h, it.base + h.cut, 10); dustAt(h, it.base + h.cut, 6, 3); shake = Math.max(shake, Math.max(0, .35 - d / 250)); sndRumble(d, .5); }
function rubble(h) { const o = h.obb, COL = [[.55, .5, .45], [.5, .26, .18], [.27, .25, .23], [.42, .42, .42], [.12, .11, .1]], n = Math.min(70, Math.round(o.hu * o.hv * .5) + 12); /* a heap of lying pieces over the footprint (they cost one sprite each, nothing to move) */
  for (let i = 0; i < n; i++) { const u = rr(-1, 1) * o.hu * .95, v = rr(-1, 1) * o.hv * .95, x = o.cx + o.c * u - o.s * v, z = o.cz + o.s * u + o.c * v, c = COL[(R() * COL.length) | 0], dk = rr(.75, 1);
    PT.push({ k: 'db', x, y: X.terrainH(x, z) + rr(.2, .9), z, vx: 0, vy: 0, vz: 0, s: rr(.6, 1.5), life: 0, max: rr(80, 140), r: c[0] * dk, g: c[1] * dk, b: c[2] * dk, rot: R() * 6.28, spin: 0, rest: true }); } }
function startFall(h, d) { window.HXSTAT && HXSTAT.add('einsturz'); const it = h.it, hh = Math.max(3, it.h - it.base); h.fall = 1; h.fallV = 0; h.lean = rr(-.1, .1) * (R() < .6 ? 1 : 0); if (h.cut > 1e3) { h.cut = hh + .4; h.cutS = h.cut; }
  dustAt(h, it.base + 1, 18, 9); debrisAt(h, it.base + h.cut * .6, 16); shake = Math.max(shake, Math.max(0, .9 - d / 160)); sndRumble(d, 1);
  for (const c of h.cells) { if (c.gone) continue; if (R() < .4) { c.gone = 1; c.st = 2; c.heat = 0; continue; } c.y = it.base + rr(.6, 1.6); c.st = 1; c.heat = 1.6; c.fuel = Math.min(c.fuel, rr(.3, .6)); } h.roofDown = 1; }
function sndRumble(d, k) { if (!ac() || AC.state !== 'running' || d > 400) return; const t = AC.currentTime + Math.min(.4, d / 343), v = Math.max(.05, 1 - d / 400) * k;
  /* Runde 409: the rumble noise is made once (2.8 s) and shared - before, every collapse filled a new 1-3 s buffer on the main thread */
  const n = AC.createBufferSource(), f = AC.createBiquadFilter(), g = AC.createGain(), len = 1.2 + k * 1.6;
  if (!F._rb || F._rb.sampleRate !== AC.sampleRate) { const b = AC.createBuffer(1, (AC.sampleRate * 2.8) | 0, AC.sampleRate), dd = b.getChannelData(0); let lp = 0; for (let i = 0; i < dd.length; i++) { lp += (R() * 2 - 1 - lp) * .05; dd[i] = lp * 4; } F._rb = b; } n.buffer = F._rb; f.type = 'lowpass'; f.frequency.value = 260;
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.7 * v, t + .08); g.gain.exponentialRampToValueAtTime(.001, t + len); n.connect(f); f.connect(g); g.connect(out('effekte')); n.start(t); }
function simStep(dt) { const now = performance.now() / 1000;
  for (const h of F.houses) { let nb = 0, nbt = 0, n = 0;
    for (const c of h.cells) { if (c.gone) continue; n++;
      if (c.st === 1) { nb++; c.fuel -= dt / (F.burnT * (1 + c.s * .8)); /* Runde 399 (Nutzer: Abbrennen soll wirklich schneller gehen): a cell burns ~22-40 s instead of 70-130 s */ c.heat = Math.min(2, c.heat + dt * .25);
        for (const [o, w] of c.nb) if (o.st === 0 || o.st === 3) o.heat += w * dt * rr(0, F.spread);
        if (c.fuel <= 0) { c.st = 2; c.heat = .6; } else if (R() < dt * F.jump) { const L = nearHouses(h); if (L.length) { const it = L[(R() * L.length) | 0], d = distPoly(c.x, c.z, it.p); if (d < F.jumpR && c.y < it.h + 1) ignite(c.x, c.y, c.z, F.jumpR, F.jumpHeat * (1 - d / F.jumpR) + .15, it); } } }
      else if (c.st === 0 || c.st === 3) { if (c.heat >= (c.st === 3 ? 1.4 : 1)) { c.st = 1; if (!h.tIgn) h.tIgn = now; if (!h.ign) h.ign = { x: c.x, y: c.y, z: c.z }; } else c.heat = Math.max(0, c.heat - dt * (c.st === 3 ? .02 : .04)); }
      else { nbt++; c.heat = Math.max(0, c.heat - dt * .05); } }
    if (h.ign) { let R = 0; for (const c of h.cells) if (c.st && !c.gone && !c.roof) R = Math.max(R, Math.hypot(c.x - h.ign.x, (c.y - h.ign.y) * .55, c.z - h.ign.z)); h.R = R + 1.2; } /* Runde 376: how far the front has come (shader) */
    if (!h.roofDown && h.char > .8) { h.roofDown = 1; const it = h.it; for (const c of h.cells) if (c.roof) c.y = Math.max(it.base + 1.2, it.h - 2.6); } /* the roof burnt away: its fire now burns inside the open house */
    if (nb && !h.counted) { h.counted = 1; window.HXSTAT && HXSTAT.add('brand'); } h.burn = nb; h.burnt = nbt; h.char = Math.min(1, (nbt + nb * .45) / Math.max(1, n) * 1.25 + (h.boom ? 1 : 0));
    if (nb >= 3) h.hot += dt; if (h.hot > 5 && !h.crew && !h.crewDone && nb) crewStart(h);
    if (h.gas && !h.boom && n && nb / n > F.boomShare && h.tIgn && now - h.tIgn > F.boomT) explode(h);
    if (!h.boom) collapse(h, now); }
  for (const p of F.pools) { ignite(p.x, X.terrainH(p.x, p.z) + 1.4, p.z, p.r + 1.2, dt * .3); treeHeat(p.x, p.z, p.r + .6, dt * .8); }
  for (const h of F.houses) if (h.burn) for (const c of h.cells) if (c.st === 1 && !c.gone && c.y - h.it.base < 5 && R() < .3) treeHeat(c.x + c.nx * 2, c.z + c.nz * 2, 3, dt); /* a burning house singes the trees in front */
  try { treeStep(dt); zombieFire(dt); } catch (e) { console.warn('feuer/zombies', e); } }

/* Runde 404 (Nutzer: Zombies mit dem Molotow anzünden - direkt getroffen (mit Zielhilfe) oder wenn sie durch die Lache laufen; brennende Zombies
   stecken einander an, und Häuser, gegen die sie laufen; wer gegen ein brennendes Haus läuft, fängt Feuer. Bäume anzünden - bis zum Waldbrand).
   A zombie burns 5-8 s (flames drawn over the sprite) and then falls - the kill counts, half of them leave a small fire on the ground.
   Trees: a short list of the trees that got heat (at most 48): heat from fire pools, burning house fronts, burning zombies, explosions and
   other burning trees (up to 10 m, weaker with distance - that makes a forest fire); a tree burns 14-24 s and stays charred (the sprite shader darkens it and
   thins its crown, uChar) until its place in the list is needed. At most 40 burn at once. */
const ZB = () => { const a = [], Z = window.HXZOMBIES, O = window.HXAUSBRUCH; if (Z && Z.on && Z.list) for (const p of Z.list) a.push(p); if (O && O.on && O.list) for (const p of O.list) a.push(p); return a; };
function zIgnite(p) { if (!(p.brand > 0)) p.brand = rr(5, 8); }
function zombieFire(dt) { const L = ZB(); if (!L.length) return; const burning = L.filter(p => p.brand > 0);
  for (const pl of F.pools) for (const p of L) if (!(p.brand > 0) && Math.abs(p.x - pl.x) < pl.r + .3 && Math.hypot(p.x - pl.x, p.z - pl.z) < pl.r + .3) zIgnite(p);
  for (const h of F.houses) { if (!h.burn) continue; const o = h.obb, R0 = Math.max(o.hu, o.hv) + 3;
    for (const p of L) { if (p.brand > 0 || Math.hypot(p.x - o.cx, p.z - o.cz) > R0) continue; for (const c of h.cells) if (c.st === 1 && !c.gone && c.y - h.it.base < 4 && Math.hypot(c.x - p.x, c.z - p.z) < 1.8) { zIgnite(p); break; } } }
  for (const t of F.trees) if (t.st === 1) for (const p of L) if (!(p.brand > 0) && Math.hypot(p.x - t.x, p.z - t.z) < 2.2) zIgnite(p);
  for (const p of burning) { p.brand -= dt;
    for (const q of L) if (!(q.brand > 0) && Math.abs(q.x - p.x) < 1.1 && Math.abs(q.z - p.z) < 1.1 && R() < dt * 2.5) zIgnite(q);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const x = p.x + dx, z = p.z + dz; if (X.buildingAt(x, z)) { ignite(x, p.y + 1.2, z, 2.6, dt * .9); break; } }
    treeHeat(p.x, p.z, 1.8, dt * .7);
    if (p.brand <= 0) { const o = p.own || window.HXZOMBIES; if (o && o.shot) o.shot(p, rr(-1, 1), rr(-1, 1)); if (R() < .5) F.pools.push({ x: p.x, z: p.z, y: X.terrainH(p.x, p.z), r: .7, t: 0, max: rr(3, 5), seed: R() * 100 }); } } }
F.zIgnite = zIgnite;
F.active = () => F.pools.length > 0 || F.houses.some(h => h.burn) || F.trees.some(t => t.st === 1) || ZB().some(p => p.brand > 0);
let TH = null, THn = -1; const TMAX = 48;
function treeHash() { const M = window.HX_TREES; if (!M) return null; let n = 0; for (const a of M.values()) n += a.length; if (TH && n === THn) return TH;
  THn = n; TH = new Map(); for (const a of M.values()) for (let i = 0; i < a.length; i += 2) { const k = Math.floor(a[i] / 8) * 100003 + Math.floor(a[i + 1] / 8); let b = TH.get(k); if (!b) TH.set(k, b = []); b.push(a[i], a[i + 1]); } return TH; }
function treeHeat(x, z, r, amt) { const H = treeHash(); if (!H) return; let nB = F.trees.filter(t => t.st === 1).length;
  for (let ix = Math.floor((x - r) / 8); ix <= Math.floor((x + r) / 8); ix++) for (let iz = Math.floor((z - r) / 8); iz <= Math.floor((z + r) / 8); iz++) { const b = H.get(ix * 100003 + iz); if (!b) continue;
    for (let i = 0; i < b.length; i += 2) { const tx = b[i], tz = b[i + 1]; if (Math.hypot(tx - x, tz - z) > r) continue; let t = F.trees.find(q => q.x === tx && q.z === tz);
      if (!t) { if (F.trees.length >= TMAX) { let k = -1, fd = 0; for (let j = 0; j < F.trees.length; j++) { const q = F.trees[j]; if (q.st === 1) continue; const d = Math.hypot(q.x - X.P.x, q.z - X.P.z) + (q.st === 0 ? 1e4 : 0); if (d > fd) { fd = d; k = j; } } if (k < 0) return; F.trees.splice(k, 1); }
        t = { x: tx, z: tz, y: X.terrainH(tx, tz), heat: 0, st: 0, fuel: rr(14, 24), f0: 1, ch: 0, s: R() }; t.f0 = t.fuel; F.trees.push(t); }
      if (t.st === 0) { t.heat += amt * (1 - .6 * Math.hypot(tx - x, tz - z) / r); if (t.heat >= 1 && nB < (PHONE ? 24 : 40)) { t.st = 1; nB++; } } } } }
function treeStep(dt) { for (let i = F.trees.length - 1; i >= 0; i--) { const t = F.trees[i];
    if (t.st === 0) { t.heat -= dt * .04; if (t.heat <= 0) F.trees.splice(i, 1); continue; }
    if (t.st === 1) { t.fuel -= dt; t.ch = Math.min(1, 1 - t.fuel / t.f0); treeHeat(t.x, t.z, 10, dt * .15); /* park trees stand 7-10 m apart: the next one catches after ~7-12 s, in a dense wood much faster */
      if (X.buildingAt(t.x + 2.5, t.z) || X.buildingAt(t.x - 2.5, t.z) || X.buildingAt(t.x, t.z + 2.5) || X.buildingAt(t.x, t.z - 2.5)) ignite(t.x, t.y + 3, t.z, 4.5, dt * .5);
      if (t.fuel <= 0) { t.st = 2; t.ch = 1; } } } }
F.extinguish = () => { /* Runde 404 (Nutzer: "alle Feuer stoppen und ausmachen" in den Optionen) - doused, not undone: ruins and charred trees stay */
  for (const h of F.houses) { for (const c of h.cells) { if (c.st === 1) { c.st = 3; c.wet = 1; } c.heat = 0; } h.burn = 0; }
  F.pools.length = 0; for (const t of F.trees) if (t.st === 1 || t.st === 0) { t.st = t.ch > .05 ? 2 : 0; t.heat = 0; }
  for (const p of ZB()) p.brand = 0; for (let i = PT.length - 1; i >= 0; i--) if (PT[i].k === 'fb' || PT[i].k === 'mo' || PT[i].k === 'sp') PT.splice(i, 1); };

// ------------------------------------------------------------------ per frame
let last = performance.now(), acc = 0;
const U = X.bldU;
function loop(now) {
  requestAnimationFrame(loop); const dt = Math.min(.05, (now - last) / 1000); last = now; const t = now / 1000;
  if (!F.houses.length && !PT.length && !F.pools.length && !F.trees.length && !ZB().some(p => p.brand > 0)) { { const SU = typeof spriteUniforms !== 'undefined' ? spriteUniforms : null; if (SU && SU.uCharN) SU.uCharN.value = 0; } if (geo.instanceCount) geo.instanceCount = 0; if (roar) sndFire(0, dt); if (U && U.uBurnB) for (const b of U.uBurnB.value) b.w = 0; if (U && U.uBurnD) for (const b of U.uBurnD.value) b.set(1e4, 0, 0, 0); return; }
  acc += dt; if (acc > .1) { try { simStep(acc); } catch (e) { console.warn('feuer', e); } acc = 0; }
  for (let i = F.crews.length - 1; i >= 0; i--) try { crewStep(F.crews[i], dt); } catch (e) { console.warn('feuerwehr', e); F.crews.splice(i, 1); }
  shake = Math.max(0, shake - dt * 1.4);
  const P = X.P, cam = X.camera, cx = cam.position.x, cz = cam.position.z, day = 1 - .6 * (X.night || 0);
  nI = 0; let level = 0;
  // the houses: shader boxes, flames, smoke, sparks
  if (U && U.uBurnA) { const A = U.uBurnA.value, B = U.uBurnB.value; for (let i = 0; i < SLOTS; i++) { const h = slotUsed[i]; if (!h) { B[i].w = 0; if (U.uBurnD) U.uBurnD.value[i].set(1e4, 0, 0, 0); continue; } const o = h.obb; if (U.uBurnG) U.uBurnG.value[i] = h.it.l2 && h.it.g !== undefined ? h.it.g : 0;
      A[i].set(o.cx - P.x, o.cz - P.z, o.c, o.s); B[i].set(o.hu + .7, o.hv + .7, h.char, h.boom ? 2 : h.burn ? 1.3 : h.char > .02 ? 1 : 0);
      const ig = h.ign; if (ig && U.uBurnC) U.uBurnC.value[i].set(ig.x - P.x, ig.y, ig.z - P.z, h.R || 0);
      if (h.cut < 1e3) { h.cutS += (h.cut - h.cutS) * Math.min(1, dt * 5);
        if (h.fall && h.fall < 2) { const mx = h.cut - (h.keepH || (h.keepH = rr(1.6, 3.4))); h.fallV += 9.8 * .5 * dt; h.drop = Math.min(mx, h.drop + h.fallV * dt); if (R() < dt * 25) dustAt(h, h.it.base + .5, 1, 5);
          if (h.drop >= mx) { h.fall = 2; dustAt(h, h.it.base + .5, 14, 10); rubble(h); shake = Math.max(shake, Math.max(0, .6 - Math.hypot(o.cx - P.x, o.cz - P.z) / 200)); } } }
      if (U.uBurnD) U.uBurnD.value[i].set(h.cut < 1e3 ? h.cutS : 1e4, h.drop, h.tilt, h.lean * Math.min(1, h.drop / 3)); }
    if (U.uFireT) U.uFireT.value = t; }
  const ptCap = PHONE ? 600 : 1400; /* Runde 398 (Nutzer: Feuer drückt das Handy auf 18 fps): a budget - each house emits about as much smoke as 14 burning cells, spread over all of them; more burning cells = rarer, bigger puffs */
  for (const h of F.houses) { if (!h.burn && !h.burnt) continue; const far = Math.hypot(h.obb.cx - cx, h.obb.cz - cz) > 320, share = Math.min(1, 14 / Math.max(1, h.burn)), puff = Math.sqrt(1 / share);
    /* Runde 399 (Nutzer: Rauch lag als Schleier über allem und kostete; "nur oben über den oberen Feuern oder ganz anders"): ONE column per house,
       born above the roof (never in front of the facade), a few big puffs a second - as many as the house burns, at most ~5/s */
    { const tc = h.top; h.top = null; const rate = Math.min(5, 1 + h.burn * .12);
      if (tc && !far && PT.length < ptCap && R() < dt * rate) { const ry = Math.max(tc.y + 2.2, h.it.base + (h.cut < 1e3 ? h.cutS : h.it.h - h.it.base) + 1.2) + (h.drop ? -h.drop : 0);
        smoke(tc.x + rr(-1.5, 1.5), Math.max(ry, h.it.base + 2), tc.z + rr(-1.5, 1.5), rr(2, 3.2), rr(.14, .24), rr(8, 12), rr(1.8, 2.8)); } }
    for (const c of h.cells) { if (c.gone) continue;
      if (c.st === 1) { const dp = Math.hypot(c.x - P.x, c.z - P.z); if (dp < 40) level += (1 - dp / 40) * .08;
        if (far) continue; const wS = c.bw ? Math.min(3, Math.max(1, c.bw / 2.6)) : 1, hS = c.fh ? Math.min(2.2, Math.max(1, c.fh / 3.1)) : 1;
        const k = Math.min(1.35, .55 + c.heat * .4) * (c.roof ? 1.7 : 1), w = 1.25 * k * (1 + (wS - 1) * .75), hh = 2.1 * k * Math.max(1, (wS + hS) / 2), fr = Math.floor(t * 9 + c.s * 13) % 4, v = c.s > .5 ? 1 : 0;
        put(c.x + c.nx * .25, c.y - .95 + hh / 2, c.z + c.nz * .25, w, hh, 0, UV_FL(v, fr), 1, 1, 1, 1);
        if (wS > 1.6) { const ox = -c.nz * c.bw * .28, oz = c.nx * c.bw * .28, f2 = (fr + 1) % 4; put(c.x + c.nx * .3 + ox, c.y - .95 + hh * .42, c.z + c.nz * .3 + oz, w * .7, hh * .84, 0, UV_FL(1 - v, f2), 1, 1, 1, 1); } /* a wide cell: a second tongue beside */
        if (c.heat > 1.3) { const fr2 = (fr + 2) % 4; put(c.x + c.nx * .5 + Math.sin(t * 3 + c.s * 9) * .3, c.y - .4 + hh * .4, c.z + c.nz * .5, w * .7, hh * .8, 0, UV_FL(1 - v, fr2), 1, 1, 1, 1); }
        if (!h.top || c.y > h.top.y) h.top = c; /* the highest burning cell feeds the house's smoke column */ /* Runde 397 (Nutzer: Rauch lag vor dem Feuer): it starts above the flame tip, close to the wall */
        if (PT.length < ptCap && R() < dt * .8 * share) PT.push({ k: 'sp', x: c.x + c.nx * .4, y: c.y + .5, z: c.z + c.nz * .4, vx: rr(-.6, .6), vy: rr(2, 4.5), vz: rr(-.6, .6), s: rr(.06, .11), life: 0, max: rr(.8, 1.8) }); }
      else if (c.st === 2 && c.heat > .15 && R() < dt * .12 && !far) smoke(c.x, c.y + .6, c.z, rr(.8, 1.3), rr(.35, .45), rr(5, 8), rr(.8, 1.5)); } }
  /* Runde 404: burning zombies and trees */
  for (const p of ZB()) if (p.brand > 0) { const fr = Math.floor(t * 11 + p.x) % 4, dp = Math.hypot(p.x - P.x, p.z - P.z); if (dp < 30) level += (1 - dp / 30) * .03;
    put(p.x, p.y + 1.05, p.z, .95, 1.8, 0, UV_FL(fr & 1, fr), 1, 1, 1, 1); if (R() < dt * 2) PT.push({ k: 'sp', x: p.x, y: p.y + 1.5, z: p.z, vx: rr(-.5, .5), vy: rr(1.5, 3), vz: rr(-.5, .5), s: rr(.06, .1), life: 0, max: rr(.5, 1.2) }); }
  { const SU = typeof spriteUniforms !== 'undefined' ? spriteUniforms : null; let n = 0;
    for (const tr of F.trees) { if (tr.st === 0) continue;
      if (tr.st === 1) { const dp = Math.hypot(tr.x - cx, tr.z - cz); if (dp < 40) level += (1 - dp / 40) * .05; if (dp < 320) for (let k = 0; k < 3; k++) { const fr = Math.floor(t * 9 + k * 5 + tr.s * 13) % 4, a = k * 2.1 + tr.s * 6, rd = k ? 1 : 0;
          put(tr.x + Math.cos(a) * rd * 1.4, tr.y + 3.6 + k * 1.6, tr.z + Math.sin(a) * rd * 1.4, 2.2 - k * .3, 3.4 - k * .4, 0, UV_FL((k + 1) & 1, fr), 1, 1, 1, 1); }
        if (PT.length < ptCap && R() < dt * .8) smoke(tr.x, tr.y + 6, tr.z, rr(1.4, 2), rr(.14, .22)); }
      if (SU && SU.uChar && n < TMAX) SU.uChar.value[n++].set(tr.x, tr.z, tr.ch, tr.st === 1 ? 1 : 0); }
    if (SU && SU.uCharN) SU.uCharN.value = n; }
  // pools of fire
  for (let i = F.pools.length - 1; i >= 0; i--) { const p = F.pools[i]; p.t += dt; if (p.t > p.max) { F.pools.splice(i, 1); continue; } const fade = Math.min(1, (p.max - p.t) / 3), dp = Math.hypot(p.x - P.x, p.z - P.z); if (dp < 30) level += (1 - dp / 30) * .1 * fade;
    for (let k = 0; k < 7; k++) { const a = k * 2.4 + p.seed, rd = p.r * (.25 + .7 * ((k * .37 + p.seed) % 1)), x = p.x + Math.cos(a) * rd, z = p.z + Math.sin(a) * rd, s = (.6 + .5 * ((k * .61) % 1)) * fade, fr = Math.floor(t * 10 + k * 3) % 4;
      put(x, X.terrainH(x, z) + s * .9, z, s * 1.1, s * 1.9, 0, UV_FL(k & 1, fr), 1, 1, 1, 1); }
    if (R() < dt * 2 * fade) smoke(p.x + rr(-1, 1), p.y + 1.2, p.z + rr(-1, 1), rr(.8, 1.2), rr(.12, .2), rr(5, 8)); }
  // particles
  for (let i = PT.length - 1; i >= 0; i--) { const s = PT[i]; s.life += dt; if (s.life > s.max) { if (s.k === 'sm' && nSm > 0) nSm--; if (s.k === 'fb' && R() < .2) smoke(s.x, s.y, s.z, s.s * .7, rr(.1, .18), rr(8, 13), rr(1.5, 3)); if (s.k === 'wa') cool(s.tgt, .07); PT.splice(i, 1); continue; }
    if (s.k === 'sm') { const hf = Math.min(1, s.life / 3); s.x += (s.vx + WIND.x * hf) * dt; s.z += (s.vz + WIND.z * hf) * dt; s.y += s.vy * dt; if (s.drag) { s.vx *= 1 - dt * 1.5; s.vz *= 1 - dt * 1.5; } s.vy *= 1 - dt * .08; s.s += s.grow * dt; s.rot += s.spin * dt; }
    else if (s.k === 'fb') { s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt; s.vx *= 1 - dt * 3; s.vy = s.vy * (1 - dt * 3) + dt * 4; s.vz *= 1 - dt * 3; s.s += s.grow * dt; s.rot += s.spin * dt; }
    else if (s.k === 'db') { if (!s.rest) { s.vy -= 20 * dt; s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt; s.rot += s.spin * dt; const gy = X.terrainH(s.x, s.z) + s.s * .4;
        if (s.y < gy) { s.y = gy; s.vy = -s.vy * .25; s.vx *= .45; s.vz *= .45; s.spin *= .4; if (Math.abs(s.vy) < .8 && s.vx * s.vx + s.vz * s.vz < .4) s.rest = true; } } }
    else if (s.k === 'mo') { s.vy -= 9.8 * dt; const nx = s.x + s.vx * dt, ny = s.y + s.vy * dt, nz = s.z + s.vz * dt; s.rot += s.spin * dt;
      let zh = null; for (const p of ZB()) if (Math.abs(p.x - nx) < .6 && Math.abs(p.z - nz) < .6 && ny > p.y - .2 && ny < p.y + 2.1) { zh = p; break; } /* Runde 404: a zombie hit directly */
      if (zh || wallAt(nx, ny, nz) || ny < X.terrainH(nx, nz) + .05) { if (zh) { zIgnite(zh); s.x = nx; s.y = ny; s.z = nz; } burstMolotov(s); PT.splice(i, 1); continue; } s.x = nx; s.y = ny; s.z = nz; if (R() < dt * 20) PT.push({ k: 'sp', x: s.x, y: s.y + .2, z: s.z, vx: rr(-.3, .3), vy: rr(.5, 1.5), vz: rr(-.3, .3), s: rr(.05, .09), life: 0, max: rr(.2, .5) }); }
    else { s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt; if (s.k === 'wa' || s.k === 'gl') s.vy -= 9.8 * dt; else { s.vx += rr(-3, 3) * dt; s.vz += rr(-3, 3) * dt; } } }
  for (const s of PT) { const fd = Math.min(1, (s.max - s.life) / Math.max(.2, s.max * .4));
    if (s.k === 'sm') { const a = Math.min(.55, Math.max(0, s.life - .35) * 2.2) * (1 - s.life / s.max) * (1 - Math.min(1, Math.max(0, (s.y - (s.y0 || s.y) - 4) / 7))), /* Runde 397: a puff shows only once it has risen a little */ l = Math.min(1, s.life / s.max * 1.6), c = (s.r + (.62 - s.r) * l * .6) * day; put(s.x, s.y, s.z, s.s, s.s, s.rot, UV_SM(s.u), c, c * .98, c * .95, a); }
    else if (s.k === 'fb') { const fr = Math.min(3, Math.floor(s.life / s.max * 4)); put(s.x, s.y, s.z, s.s, s.s * 1.3, s.rot, UV_FL(s.v, fr), 1, 1, 1, Math.min(1, (s.max - s.life) / (s.max * .5))); }
    else if (s.k === 'db') put(s.x, s.y, s.z, s.s, s.s * .8, s.rot, UV_CHUNK, s.r * day, s.g * day, s.b * day, Math.min(1, (s.max - s.life) / 3));
    else if (s.k === 'mo') { put(s.x, s.y, s.z, .16, .3, s.rot, UV_DISC, .25 * day, .45 * day, .25 * day, 1); put(s.x, s.y + .22, s.z, .2, .32, 0, UV_FL(0, Math.floor(t * 12) % 4), 1, 1, 1, 1); }
    else if (s.k === 'wa') put(s.x, s.y, s.z, s.s, s.s, 0, UV_DISC, .75 * day, .88 * day, 1 * day, .9);
    else if (s.k === 'fr') put(s.x, s.y, s.z, s.s, s.s, 0, UV_DISC, .72, .92, 1, fd); /* Runde 617: frost */
    else if (s.k === 'gi') put(s.x, s.y, s.z, s.s * 1.3, s.s * 1.3, 0, UV_DISC, .6, .95, .22, fd);
    else if (s.k === 'gl') put(s.x, s.y, s.z, s.s, s.s, 0, UV_DISC, .7, .9, .75, 1);
    else put(s.x, s.y, s.z, s.s, s.s, 0, UV_DISC, 1, rr(.55, .85), .25, fd); } // sparks
  geo.instanceCount = nI; aPos.needsUpdate = aSz.needsUpdate = aUV.needsUpdate = aCol.needsUpdate = true;
  sndFire(Math.min(1, level), dt);
  // houses that are finished and far away go (their soot stays while a slot is free)
  for (let i = F.houses.length - 1; i >= 0; i--) { const h = F.houses[i]; if (h.burn || h.crew || h.cells.some(c => c.heat > .2)) continue; if (Math.hypot(h.obb.cx - P.x, h.obb.cz - P.z) > 600) { slotUsed[h.slot] = null; F.houses.splice(i, 1); } }
}
requestAnimationFrame(loop);
F.stats = () => ({ houses: F.houses.map(h => ({ cells: h.cells.length, burn: h.burn, burnt: h.burnt, char: +h.char.toFixed(2), gas: h.gas, boom: h.boom, crew: h.crew ? { cars: h.crew.cars.length, figs: h.crew.figs.length, clean: !!h.crew.clean } : null })), pt: PT.length, pools: F.pools.length, sprites: nI });
{ const b = document.getElementById('bFeuerAus'); if (b) b.addEventListener('click', () => { F.extinguish(); b.textContent = 'Alle Feuer sind aus'; setTimeout(() => { b.textContent = 'Alle Feuer löschen'; }, 1600); }); }
window.HXFIRE = F;
})();
