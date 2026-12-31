/* HoodExplorer - Leben auf der Strasse (Runde 685): Ampeln mit Phasen, Fussgaenger an Uebergaengen, Ein- und Aussteigen an Haltestellen,
   Muellabfuhr, Paketdienst und kleine Baustellen. Alles laeuft nur in der Naehe des Spielers; keine Daten werden nachgeladen.
   Kachel-Daten vom Helfer (Float32Array, je 12): [1, x, z, y, dx, dz, w, sicher, mx, mz, my, 0] Ampel fuer Fahrtrichtung (dx, dz), Haltelinie
   (x, z), Mast (mx, mz); [3, x, z, y, dx, dz, w, m, 0, 0, 0, v] Uebergang quer zur Strasse (dx, dz), m 1/2 Platz fuer einen Mast rechts/links, v 1 Zebrastreifen, 2 mit Ampel.
   Schnittstelle: window.HXLEBEN, gerufen aus app.js (add, drop, tick), traffic.js, oepnv.js und passanten.js */
(() => {
const X = () => window.HXTR, PHONE = matchMedia('(pointer:coarse)').matches, T = new Map(); let S = [], Q = [], CL = [], dirty = 0, scene = null, NS = [], nsT = 0, zeit = 0;
const rnd = Math.random, hash = (a, b) => { let h = Math.imul(Math.round(a) | 0, 374761393) + Math.imul(Math.round(b) | 0, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
const heute = () => !/^(west|mittel)$/.test(window.HX_WELT || '');
function drop(prefix) { for (const k of [...T.keys()]) if (k.startsWith(prefix)) { T.delete(k); dirty = zeit + .3; } }
function add(sc, key, d) { scene = sc; if (!d || !d.length) { if (T.delete(key)) dirty = zeit + .3; return; } T.set(key, d); dirty = zeit + .3; }

/* ---------- Ampeln: Gruppen und Phasen. Eine Kreuzung = Ampeln in Ketten unter 38 m; die breiteste Strasse gibt die Hauptrichtung ---------- */
const TAKT = 44;
function bau() { dirty = 0; S = []; Q = []; const g = new Map(), G = (x, z) => Math.floor(x / 40) * 100003 + Math.floor(z / 40);
  for (const d of T.values()) for (let i = 0; i + 11 < d.length; i += 12) { const o = { x: d[i + 1], z: d[i + 2], y: d[i + 3], dx: d[i + 4], dz: d[i + 5], w: d[i + 6], mx: d[i + 8], mz: d[i + 9], my: d[i + 10], v: d[i + 11], s: d[i + 7] };
    if (d[i] === 1) { if (S.some(s => Math.abs(s.mx - o.mx) < 2 && Math.abs(s.mz - o.mz) < 2 && s.dx * o.dx + s.dz * o.dz > .7)) continue; S.push(o); } else if (!Q.some(q => Math.abs(q.x - o.x) < 2 && Math.abs(q.z - o.z) < 2)) Q.push(o); }
  for (const s of S) { const k = G(s.x, s.z); let l = g.get(k); if (!l) g.set(k, l = []); l.push(s); }
  const um = (x, z, r, f) => { for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const s of g.get(G(x + a * 40, z + b * 40)) || []) if (Math.hypot(s.x - x, s.z - z) < r) f(s); };
  CL = []; for (const s of S) { if (s.c) continue; const c = { l: [], b: false }, st = [s]; s.c = c; while (st.length) { const q = st.pop(); c.l.push(q); um(q.x, q.z, 38, o => { if (!o.c) { o.c = c; st.push(o); } }); } CL.push(c); }
  for (const c of CL) { let h = c.l[0]; for (const s of c.l) if (s.w > h.w) h = s; for (const s of c.l) { s.g = Math.abs(s.dx * h.dx + s.dz * h.dz) > .7 ? 0 : 1; if (s.g) c.b = true; }
    let mx = 0, mz = 0; for (const s of c.l) { mx += s.x / c.l.length; mz += s.z / c.l.length; } c.x = mx; c.z = mz; c.o = hash(mx / 9, mz / 9) * TAKT; }
  for (const q of Q) if (q.v === 2) { let b = null, bd = 34; um(q.x, q.z, 34, s => { if (Math.abs(s.dx * q.dx + s.dz * q.dz) < .8) return; const d = Math.hypot(s.x - q.x, s.z - q.z); if (d < bd) { bd = d; b = s; } }); if (b) { q.c = b.c; q.g = b.g; } }
  QG.clear(); for (const q of Q) { if (q.v === 2 && !q.c) continue; const k = Math.floor(q.x / 8) * 100003 + Math.floor(q.z / 8); let l = QG.get(k); if (!l) QG.set(k, l = []); l.push(q); }
  nsT = 0; masten(); }
const QG = new Map();
/* Zustand einer Fahrtrichtung: 0 rot, 1 rot-gelb, 2 gruen, 3 gelb */
function phase(c, g) { const t = (zeit + c.o) % TAKT; if (!c.b) return t < 27 ? 2 : t < 30 ? 3 : t < 43 ? 0 : 1; return g ? (t >= 21 && t < 22 ? 1 : t >= 22 && t < 37 ? 2 : t >= 37 && t < 40 ? 3 : 0) : t < 16 ? 2 : t < 19 ? 3 : t >= 43 ? 1 : 0; }
/* Fussgaenger ueber eine Strasse der Gruppe g: gruen, solange deren Verkehr sicher rot hat */
function fuss(c, g) { const t = (zeit + c.o) % TAKT; return !c.b ? t >= 31.5 && t < 38 : g ? t >= 1 && t < 11 : t >= 22.5 && t < 33; }

/* ---------- Masten: drei Formen, je ein Instanz-Netz; Gehaeuse und Lampen liegen als kleine Textur darauf ---------- */
const atlas = nur => { const c = document.createElement('canvas'); c.width = 128; c.height = 48; const g = c.getContext('2d'); g.fillStyle = nur ? '#000' : '#23262b'; g.fillRect(0, 0, 128, 48);
  const L = [['#ff2f1c', '#4a1712'], ['#ffc21f', '#4a3a12'], ['#31e06a', '#12402a']], an = [[1, 0, 0], [1, 1, 0], [0, 0, 1], [0, 1, 0]];
  for (let s = 0; s < 4; s++) for (let k = 0; k < 3; k++) { if (nur && !an[s][k]) continue; g.fillStyle = nur && k !== 1 ? (k ? '#0fbf1c' : '#ff140a') : L[k][an[s][k] ? 0 : 1]; g.beginPath(); g.arc(s * 16 + 8, 8 + k * 16, 6, 0, 7); g.fill(); }
  const mann = (x, y, f, geht) => { g.fillStyle = f; g.fillRect(x + 6, y + 2, 4, 4); g.fillRect(x + 6, y + 7, 4, 7); if (geht) { g.fillRect(x + 3, y + 8, 3, 2); g.fillRect(x + 10, y + 10, 3, 2); g.fillRect(x + 3, y + 14, 4, 6); g.fillRect(x + 9, y + 14, 4, 6); } else { g.fillRect(x + 3, y + 7, 10, 2); g.fillRect(x + 6, y + 14, 4, 6); } };
  for (const s of [4, 5]) { if (s === 4 || !nur) mann(s * 16, 1, s === 4 ? nur ? '#ff140a' : '#ff2f1c' : '#4a1712', 0); if (s === 5 || !nur) mann(s * 16, 25, s === 5 ? nur ? '#0fbf1c' : '#31e06a' : '#12402a', 1); }
  if (!nur) { g.fillStyle = '#7d828a'; g.fillRect(96, 0, 16, 48); g.fillStyle = '#23262b'; g.fillRect(112, 0, 16, 48); }
  const t = new THREE.CanvasTexture(c); t.magFilter = THREE.NearestFilter; t.minFilter = THREE.LinearFilter; t.generateMipmaps = false; return t; };
let mat = null; const NETZ = {};
/* Kasten; v = Spalte der Textur fuer die Vorderseite (+z), sonst Grau (6) oder Dunkel (7) */
const kasten = (P, U, N, x, y, z, w, h, d, sp, vorn) => { const F = [[[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1], [0, 0, 1]], [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1], [0, 0, -1]], [[1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1], [1, 0, 0]], [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1], [-1, 0, 0]], [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1], [0, 1, 0]]];
  F.forEach((f, k) => { const s = k === 0 && vorn !== undefined ? vorn : sp, uv = [[0, 0], [1, 0], [1, 1], [0, 1]]; for (const i of [0, 1, 2, 0, 2, 3]) { const p = f[i]; P.push(x + p[0] * w / 2, y + h / 2 + p[1] * h / 2, z + p[2] * d / 2); N.push(...f[4]); const e = k === 0 && vorn !== undefined ? 0 : .3; U.push((s + e + uv[i][0] * (1 - 2 * e)) / 8, e + uv[i][1] * (1 - 2 * e)); } }); };
function form(a) { const P = [], U = [], N = [];
  if (a === 'F') { kasten(P, U, N, 0, 0, 0, .1, 2.75, .1, 6); kasten(P, U, N, 0, 2.05, .13, .3, .66, .18, 7, 0); }
  else { const H = a === 'A' ? 5.6 : 3.5; kasten(P, U, N, 0, 0, 0, a === 'A' ? .2 : .13, H, a === 'A' ? .2 : .13, 6); kasten(P, U, N, 0, 2.35, .16, .36, 1.02, .22, 7, 0);
    if (a === 'A') { kasten(P, U, N, -2.1, 5.42, 0, 4.2, .13, .13, 6); kasten(P, U, N, -4, 4.7, .16, .4, 1.14, .22, 7, 0); } }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2)); return g; }
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _1 = new THREE.Vector3(1, 1, 1);
const setz = (im, i, x, y, z, h) => im.setMatrixAt(i, _m.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(0, h, 0)), _1));
function masten() { if (!scene) return;
  if (!mat) { mat = new THREE.MeshLambertMaterial({ map: atlas(0), emissiveMap: atlas(1), emissive: new THREE.Color('#ffffff') });
    mat.onBeforeCompile = sh => { sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float iZ;').replace('#include <uv_vertex>', '#include <uv_vertex>\nif (vUv.x < .1251) vUv.x += iZ * .125;'); }; }
  const L = { M: [], A: [], F: [] };
  for (const s of S) { s.arm = s.w >= 9.5; L[s.arm ? 'A' : 'M'].push([s.mx, s.my, s.mz, Math.atan2(-s.dx, -s.dz), s]); }
  for (const q of Q) if (q.v === 2 && q.c) for (const g of [1, -1]) { if (!(q.s & (g > 0 ? 1 : 2))) continue; const nx = -q.dz * g, nz = q.dx * g, x = q.x + nx * (q.w / 2 + .8), z = q.z + nz * (q.w / 2 + .8); L.F.push([x, q.y, z, Math.atan2(-nx, -nz), q]); }
  for (const a in L) { const l = L[a]; let n = NETZ[a]; if (!n || n.cap < l.length) { if (n) { scene.remove(n.im); n.im.geometry.dispose(); } const cap = Math.max(32, Math.ceil(l.length * 1.5)), im = new THREE.InstancedMesh(form(a), mat, cap); im.geometry.setAttribute('iZ', new THREE.InstancedBufferAttribute(new Float32Array(cap), 1)); im.frustumCulled = false; scene.add(im); n = NETZ[a] = { im, cap }; }
    n.l = l; l.forEach((o, i) => setz(n.im, i, o[0], o[1], o[2], o[3])); n.im.count = l.length; n.im.visible = l.length > 0; n.im.instanceMatrix.needsUpdate = true; }
  lampen(); }
function lampen() { for (const a in NETZ) { const n = NETZ[a], A = n.im.geometry.attributes.iZ; let neu = false; n.l.forEach((o, i) => { const s = o[4], z = a === 'F' ? (fuss(s.c, s.g) ? 5 : 4) : phase(s.c, s.g); if (A.array[i] !== z) { A.array[i] = z; neu = true; } }); if (neu) A.needsUpdate = true; } }

/* ---------- freie Strecke bis zur naechsten roten Ampel oder zu einem Uebergang, auf dem jemand geht (m, vor der Stossstange) ---------- */
let zebra = []; const geher = [];
function frei(x, z, fx, fz, halb, v) { let f = 99;
  for (const s of NS) { const rx = s.x - x, rz = s.z - z, al = rx * fx + rz * fz; if (al < 0 || al > 62 || s.dx * fx + s.dz * fz < .8 || Math.abs(rx * fz - rz * fx) > s.w / 2 + .8) continue; const p = phase(s.c, s.g); if (p === 2) continue; const e = al - halb + 1.4; if (e < -.4 || p === 3 && e < v * v / 8) continue; if (e < f) f = e; }
  for (const q of zebra) { const rx = q.x - x, rz = q.z - z, al = rx * fx + rz * fz; if (al < 0 || al > 45 || Math.abs(q.dx * fx + q.dz * fz) < .8 || Math.abs(rx * fz - rz * fx) > q.w / 2 + .8) continue; const e = al - halb - 1.6; if (e > -.4 && e > v * v / 14 - 2 && e < f) f = e; }
  for (const p of geher) { const rx = p.x - x, rz = p.z - z, al = rx * fx + rz * fz; if (al < 0 || al > 20 || Math.abs(rx * fz - rz * fx) > 2) continue; const e = al - halb; if (e > -.4 && e < f) f = e; }
  return f; }

/* ---------- Figuren: kleine Ablaeufe als Generator; p.lb wird aus passanten.js statt der normalen Bewegung gerufen ---------- */
const PS = () => window.HXPASS;
const hoehe = (p, zu) => { if (p.hy2 === undefined || Math.abs(p.x - p.hx) + Math.abs(p.z - p.hz) > .8) { p.hx = p.x; p.hz = p.z; p.hy2 = 1; p.y = X().terrainH(p.x, p.z, p.y + 1); } };
function* geh(p, zx, zz, v) { p.wait = 0; p.v = v; for (let n = 0; n < 1500; n++) { const dt = yield, dx = zx - p.x, dz = zz - p.z, d = Math.hypot(dx, dz), s = v * dt; if (d <= s + .05) { p.x = zx; p.z = zz; hoehe(p); break; } p.x += dx / d * s; p.z += dz / d * s; p.step += s / .45; p.h = Math.atan2(dx, dz); hoehe(p); } }
function* warte(p, s, h) { p.wait = 1; if (h !== undefined) p.h = h; for (let t = 0; t < s;) t += yield; }
const lauf = (p, g) => { g.next(); p.lb = (q, dt) => { if (g.next(dt).done && p.lb) { p.lb = null; if (p.nach) p.nach(p); } }; };
const neu = o => { const s = PS(); if (!s || !s.add || !s.sprite || !s.sprite.ready) return null; const p = s.add(Object.assign({ v: 0 }, o)); if (p) { p.gore = false; p.stat = true; p.free = true; } return p; };
const weg = p => { const l = PS() && PS().list, i = l ? l.indexOf(p) : -1; if (i >= 0) l.splice(i, 1); p.tot2 = 1; };
const lebt = p => p && !p.tot2 && !p.tod && PS().list.includes(p);
/* als gewoehnlicher Fussgaenger weiter: auf dem naechsten Gehweg (rechts oder links einer Strasse) */
function weiter(p) { let b = null, bd = 9; for (const t of X().tiles.values()) for (const r of t.roads || []) { if (r.k === 'r' || r.k === 't' || r.a || r.k === 'p' || r.p.length < 4) continue; const P = r.p; for (let i = 2; i < P.length; i += 2) { const ax = P[i - 2], az = P[i - 1], ex = P[i] - ax, ez = P[i + 1] - az; if (Math.min(ax, P[i]) > p.x + 15 || Math.max(ax, P[i]) < p.x - 15 || Math.min(az, P[i + 1]) > p.z + 15 || Math.max(az, P[i + 1]) < p.z - 15) continue; const L = Math.hypot(ex, ez); if (L < 2) continue;
      const u = Math.max(0, Math.min(L, ((p.x - ax) * ex + (p.z - az) * ez) / L)), si = (-(p.x - ax) * ez + (p.z - az) * ex) / L, d = Math.abs(Math.abs(si) - r.w / 2 - 1.6) + Math.abs(((p.x - ax) * ex + (p.z - az) * ez) / L - u); if (d < bd) { bd = d; b = [r, i / 2, u, L, Math.sign(si) * (r.w / 2 + 1.6)]; } } }
  if (!b) { p.free = true; p.stat = false; p.v = 1.2; p.wait = 0; p.stop = 60; p.sx = p.x; p.sz = p.z; p.life = 0; return; }
  Object.assign(p, { r: b[0], i: b[1], u: b[2], L: b[3], side: b[4], free: false, stat: false, wait: 0, v: 1.2 + rnd() * .4, dir: rnd() < .5 ? 1 : -1, hy: 0 }); }

/* ---------- ueber die Strasse: am Uebergang warten, bei Gruen (Zebrastreifen: sofort) auf die andere Seite ---------- */
function quer(p, cx, cz, dx, dz) { const ix = Math.floor(cx / 8), iz = Math.floor(cz / 8);
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const q of QG.get((ix + a) * 100003 + iz + b) || []) { if (p.lq === q || Math.abs(q.dx * dx + q.dz * dz) < .8) continue; const ex = q.x - cx, ez = q.z - cz; if (Math.abs(ex * dx + ez * dz) > .9 || Math.abs(ex * dz - ez * dx) > 3) continue;
    p.lq = q; if (rnd() > (p.willq ? 1 : .55)) return; p.willq = 0; lauf(p, ueber(p, q, cx, cz, dx, dz)); return; } }
function* ueber(p, q, cx, cz, dx, dz) { const s0 = p.side, zu = -Math.sign(s0), v = 1.3 + rnd() * .35, l = (rnd() - .5) * 2, h = Math.atan2(-dz * zu, dx * zu), ex = dx * l, ez = dz * l, rand = Math.sign(s0) * (q.w / 2 + .7 + rnd() * .5);
  yield* geh(p, cx - dz * rand + ex, cz + dx * rand + ez, 1.2); p.wait = 1; p.h = h; p.qz = q; if (q.v !== 1) while (!fuss(q.c, q.g)) yield; else yield* warte(p, .8, h);
  p.qr = 1; yield* geh(p, cx + dz * rand + ex, cz - dx * rand + ez, v); p.qr = 0; p.qz = null; yield* geh(p, cx + dz * s0, cz - dx * s0, 1.2); p.side = -s0; p.v = v; p.wait = 0; p.dir = rnd() < .5 ? 1 : -1; p.hy = 0; }
/* ein neuer Fussgaenger, der auf einen Uebergang in der Naehe zulaeuft (passanten.js spawn) */
function start(px, pz) { if (!Q.length) return null; for (let k = 0; k < 8; k++) { const q = Q[(rnd() * Q.length) | 0], d = Math.hypot(q.x - px, q.z - pz); if (d < 25 || d > 110 || q.v === 2 && !q.c) continue; if (q.st === undefined) q.st = strasse(q); if (!q.st) continue; const s = q.st, w = (6 + rnd() * 14) * (rnd() < .5 ? 1 : -1), u = s.u + w; if (u < .5 || u > s.L - .5) continue;
    return { r: s.r, i: s.i, L: s.L, u, dir: w > 0 ? -1 : 1, side: (rnd() < .5 ? 1 : -1) * (s.r.w / 2 + 1.6), ax: s.ax, az: s.az, dx: s.dx, dz: s.dz }; } return null; }
function strasse(q) { for (const t of X().tiles.values()) for (const r of t.roads || []) { if (r.k === 'r' || r.k === 't' || r.k === 'p' || r.a) continue; const P = r.p; for (let i = 2; i < P.length; i += 2) { const ax = P[i - 2], az = P[i - 1], ex = P[i] - ax, ez = P[i + 1] - az, L = Math.hypot(ex, ez); if (L < 6) continue; const u = ((q.x - ax) * ex + (q.z - az) * ez) / L; if (u < 0 || u > L || Math.abs((q.x - ax) * ez - (q.z - az) * ex) / L > 2 || Math.abs(ex * q.dx + ez * q.dz) / L < .8) continue; return { r, i: i / 2, u, L, ax, az, dx: ex / L, dz: ez / L }; } } return null; }

/* ---------- Haltestellen: Wartende, Ein- und Aussteigen ---------- */
const HS = new Map(); let hsT = 0;
function haltestellen(px, pz, start) { const ST = X().STOPS; if (!ST || !PS() || !PS().on) return; const nah = [], max = PHONE ? 8 : 16, tag = 1 - X().night * .7;
  for (const a of ST.values()) for (let i = 0; i < a.length; i += 6) { const d = Math.hypot(a[i] - px, a[i + 1] - pz); if (d < 95) nah.push([d, a[i], a[i + 1], a[i + 2], a[i + 3], a[i + 5]]); }
  nah.sort((a, b) => a[0] - b[0]); const gilt = new Set(); let n = 0;
  for (const [d, x, z, ax, az, dach] of nah) { const k = Math.round(x) + ',' + Math.round(z); if (gilt.has(k)) continue; gilt.add(k); let h = HS.get(k); if (!h) HS.set(k, h = { x, z, ax, az, l: [], naechst: 0, seit: zeit }); h.l = h.l.filter(lebt); n += h.l.length;
    const soll = Math.round((dach ? 2 : 1) + hash(x, z + Math.floor(zeit / 150) * 7) * 3 * tag); if (h.l.length >= soll || n >= max || zeit < h.naechst) continue; const da = zeit - h.seit < 2.5; /* at once only when the stop has just come into range, later people walk up */
    for (let v = 0; v < 6; v++) { const u = (rnd() - .5) * 6, w = .1 + rnd() * .9, qx = x + -az * u + ax * w, qz = z + ax * u + az * w; if (h.l.some(p => Math.hypot(p.x - qx, p.z - qz) < .75) || X().buildingAt(qx, qz)) continue; const hb = Math.atan2(-ax, -az) + (rnd() - .5) * .9; let sx = qx, sz = qz; if (!da) { const m = (rnd() < .5 ? 1 : -1) * (16 + rnd() * 22); sx = x - az * m + ax * .6; sz = z + ax * m + az * .6; if (X().buildingAt(sx, sz) || X().buildingAt((sx + qx) / 2, (sz + qz) / 2) || sicht(sx, sz)) continue; }
      const p = neu({ x: sx, z: sz, h: hb }); if (p) { h.l.push(p); n++; if (da) p.wait = 1e9; else lauf(p, (function* () { yield* geh(p, qx, qz, 1.25 + rnd() * .3); p.h = hb; p.wait = 1e9; })()); } break; } h.naechst = zeit + (h.l.length < soll ? .3 : 8 + rnd() * 15); }
  for (const [k, h] of HS) if (!gilt.has(k)) { h.l.forEach(weg); HS.delete(k); } }
/* Schild der Haltestelle nahe dem Haltepunkt des Fahrplans: Versatz entlang der Fahrt (m), dazu die Stelle; null, wenn keines am Rand steht */
function schild(x, z, fx, fz, bahn) { let b = null, bd = 45; for (const a of X().STOPS.values()) for (let i = 0; i < a.length; i += 6) { const rx = a[i] - x, rz = a[i + 1] - z, al = rx * fx + rz * fz, la = -rx * fz + rz * fx, d = Math.abs(al) + Math.abs(la); if (Math.abs(al) > 38 || (bahn ? Math.abs(la) > 8 : la < .8 || la > 11 || -a[i + 2] * fz + a[i + 3] * fx < .5) || d >= bd) continue; bd = d; b = [al, a[i], a[i + 1]]; } return b; }
/* ein Fahrzeug steht: Mitte (x, z), Fahrtrichtung, Laenge -> Wartende steigen ein, ein bis drei steigen aus */
function ankunft(x, z, fx, fz, len) { let h = null, bd = len / 2 + 9; for (const q of HS.values()) { const rx = q.x - x, rz = q.z - z, al = Math.abs(rx * fx + rz * fz), la = Math.abs(rx * fz - rz * fx); if (la > 7.5) continue; if (al + la * .3 < bd) { bd = al + la * .3; h = q; } } if (!h) return false;
  const sx = -fz, sz = fx, si = (h.x - x) * sx + (h.z - z) * sz > 0 ? 1 : -1, tuer = a => [x + fx * a + sx * si * 1.55, z + fz * a + sz * si * 1.55], vorn = tuer(len / 2 - 1.6), mitte = tuer(len > 9 ? -.4 : -len / 4);
  h.l.filter(lebt).forEach((p, i) => { if (rnd() < .12) return; p.wait = 0; p.nach = weg; const t = i % 2 && len > 9 ? mitte : vorn; lauf(p, (function* () { yield* warte(p, 1.8 + i * .9); yield* geh(p, t[0], t[1], 1.5); })()); }); h.l = []; h.naechst = zeit + 14 + rnd() * 20;
  const n = 1 + (rnd() * 3 | 0); for (let i = 0; i < n; i++) spaeter.push([zeit + 1 + i * 1.1, () => { const p = neu({ x: mitte[0], z: mitte[1], h: Math.atan2(sx * si, sz * si) }); if (!p) return; p.nach = weiter; const u = (rnd() < .5 ? 1 : -1) * (2 + rnd() * 4); lauf(p, (function* () { yield* geh(p, mitte[0] + sx * si * 1.6, mitte[1] + sz * si * 1.6, 1.3); yield* geh(p, mitte[0] + sx * si * 2.2 + fx * u, mitte[1] + sz * si * 2.2 + fz * u, 1.3); })()); }]);
  Z.halte++; return true; }
/* im Bild? (dann entsteht dort niemand) */
const _s = new THREE.Vector3(); function sicht(x, z) { const c = X().camera; _s.set(x, X().terrainH(x, z) + 1, z).project(c); return _s.z < 1 && Math.abs(_s.x) < 1.1 && Math.abs(_s.y) < 1.1; }
const spaeter = [], Z = { halte: 0, pakete: 0, tonnen: 0 };
/* Bus des simulierten Verkehrs: haelt an Haltestellen am rechten Rand; liefert die freie Strecke bis dorthin */
function bus(c, fx, fz, dt) { let b = null, bd = 32; for (const h of HS.values()) { if (c.lh === h) continue; const rx = h.x - c.x, rz = h.z - c.z, al = rx * fx + rz * fz, la = -rx * fz + rz * fx; if (al < c.len / 2 - 6 || al > bd || la < .8 || la > 7 || -h.ax * fz + h.az * fx < .6) continue; bd = al; b = h; } if (!b) return 99;
  const e = bd - c.len / 2 + 2.5; if (c.v < .25 && e < 3.6) { if (!c.ht) ankunft(c.x, c.z, fx, fz, c.len); c.ht = (c.ht || 0) + dt; if (c.ht > 9) { c.ht = 0; c.lh = b; return 99; } } return Math.max(0, e); }

/* ---------- Engstellen (haltende Wagen, Baustellen): traffic.js faehrt links daran vorbei, wenn niemand entgegenkommt ---------- */
const eng = [], VOR = 2.75;
function schwenk(x, z, fx, fz) { let m = 0; for (const e of eng) { const rx = e.x - x, rz = e.z - z; if (Math.abs(e.fx * fx + e.fz * fz) < .8 || Math.abs(-rx * fz + rz * fx) > 3.4) continue; const al = Math.abs(rx * fx + rz * fz) - e.halb; m = Math.max(m, Math.min(1, Math.max(0, (15 - al) / 10)) * VOR); } return m; }

/* ---------- Arbeit: Paketdienst und Muellabfuhr als Fahrzeuge des Verkehrs mit Auftrag ---------- */
const TONNE = []; let tonnen = null; const TF = ['#2b2d30', '#2b2d30', '#2a5fa8', '#7a5230', '#d8b21c'];
function wagen(art, px, pz) { if (typeof TR === 'undefined' || !TR.on || !TR.G || !TR_V.length) return; const G = TR.G, type = TR_V.findIndex(v => v.id === (art === 'paket' ? 'firma7' : 'muell')); if (type < 0) return;
  const K = []; for (let a = 0; a < G.xs.length; a++) { const d = Math.hypot(G.xs[a] - px, G.zs[a] - pz), l = G.adj[a]; if (d < 45 || d > 150) continue; for (let j = 0; j < l.length; j += 3) if (l[j + 2] < 1000 && l[j + 2] >= 5.5 && l[j + 2] <= 9 && l[j + 1] >= 28 && trEdge(G, l[j], a) >= 0) K.push(a, l[j]); } /* the fitting streets directly - drawing nodes at random rarely hit one */
  for (let k = 0; k < 6 && K.length; k++) { const q = 2 * ((rnd() * K.length / 2) | 0), a = K[q], b = K[q + 1]; if (TR.cars.some(c => Math.hypot(c.x - G.xs[a], c.z - G.zs[a]) < 14)) continue;
    const V = TR_V[type], c = { a, b, t: 0, seed: rnd() * .6, type, len: V.len, v: 0, x: G.xs[a], z: G.zs[a], y: 0, h: 0, col: null, pa: -1, n: -1, job: { art, n: art === 'paket' ? 4 : 7, seit: 12, t: 0 } };
    trSetEdge(c); c.h = Math.atan2(c.bx - c.ax, c.bz - c.az); c.x -= Math.cos(c.h) * c.off; c.z += Math.sin(c.h) * c.off; c.y = trY(c, 0); c.n = trNext(c); TR.cars.push(c); if (art === 'muell') { c.job.f = TF[(rnd() * TF.length) | 0]; } return c; } }
/* je Bild je Auftragswagen: liefert die erlaubte Geschwindigkeit; c.halt = steht am Rand, c.rand = Versatz zum Bordstein */
/* geparktes Auto im Umkreis r */
function parkt(x, z, r) { for (const a of X().PARK.values()) for (let i = 0; i < a.length; i += 6) if (a[i + 3] >= 0 && Math.abs(a[i] - x) < r && Math.abs(a[i + 1] - z) < r && Math.hypot(a[i] - x, a[i + 1] - z) < r) return true; return false; }
function job(c, dt) { const J = c.job, ux = (c.bx - c.ax) / c.L, uz = (c.bz - c.az) / c.L, G = TR.G, k = trEdge(G, c.a, c.b), w = k < 0 ? 99 : G.adj[c.a][k + 2]; if (w > 9) { if (c.halt) return 0; J.ziel = null; return 99; }
  if (J.art === 'muell' && !J.leute && PS() && PS().fig && PS().fig.muell !== undefined) { J.leute = [0, 1].map(i => { const p = neu({ x: c.x, z: c.z, h: c.h, var: PS().fig.muell }); if (p) { p.tritt = i ? 1 : -1; p.wait = 1; p.lb = () => mit(c, p); } return p; }).filter(Boolean); }
  if (c.halt) { J.t += dt; if (J.fertig || J.t > 40) { c.halt = false; c.rand = 0; J.n--; J.seit = 0; J.ziel = null; J.fertig = false; if (J.n <= 0) ende(c); } return 0; }
  J.seit += c.v * dt; if (J.ziel && (J.ziel.a !== c.a || J.ziel.b !== c.b || J.ziel.t < c.t - 3)) J.ziel = null;
  if (!J.ziel && J.seit > (J.art === 'muell' ? 16 : 45) && c.L > 26) { const t = Math.max(c.t + 11, c.len / 2 + 9) + rnd() * 3, tE = c.L - c.len / 2 - 9; if (t < tE) { const x = c.ax + ux * t, z = c.az + uz * t, ok = !NS.some(s => Math.hypot(s.x - x, s.z - z) < 24) && !Q.some(q => Math.hypot(q.x - x, q.z - z) < 14) && !eng.some(e => Math.hypot(e.x - x, e.z - z) < 25) && ![-12, -8, -4, 0, 4, 8].some(k => parkt(x + ux * k - uz * (w / 2 - 1), z + uz * k + ux * (w / 2 - 1), 2.6)) && !(w < 11 && [-10, -5, 0, 5, 10].some(k => parkt(x + ux * k + uz * (w / 2 - 1), z + uz * k - ux * (w / 2 - 1), 2.4)));
      if (ok && J.art === 'paket') { for (let m = 3; m < 15; m += .5) { const hx = x - uz * (w / 2 + m), hz = z + ux * (w / 2 + m); if (X().buildingAt(hx, hz)) { J.ziel = { a: c.a, b: c.b, t, tx: hx + uz * .8, tz: hz - ux * .8 }; break; } } }
      else if (ok) { const B = []; for (let i = 0, n = 2 + (rnd() * 3 | 0); i < n; i++) { const s = t - c.len / 2 - 1.2 - i * .8, bx = c.ax + ux * s - uz * (w / 2 + .65), bz = c.az + uz * s + ux * (w / 2 + .65); if (!X().buildingAt(bx, bz)) B.push(tonne(bx, bz, Math.atan2(uz, -ux), J.f)); } if (B.length) J.ziel = { a: c.a, b: c.b, t, B }; } } if (!J.ziel) J.seit -= 8; }
  if (J.ziel) { const r = J.ziel.t - c.t; if (r < 14) c.rand = Math.max(0, w / 2 - 1.15 - c.off); if (r < .4 || r < 1.2 && c.v < .5) { c.halt = true; J.t = 0; J.art === 'paket' ? zustellen(c, ux, uz) : leeren(c, ux, uz); return 0; } return Math.min(7, .6 + r * .7); }
  return J.art === 'muell' ? 5.5 : 8; }
function ende(c) { const J = c.job; if (J.leute) J.leute.forEach(weg); c.job = null; c.rand = 0; }
function zustellen(c, ux, uz) { const J = c.job, q = J.ziel, hx = c.x - ux * (c.len / 2 - .5) - uz * 1.25, hz = c.z - uz * (c.len / 2 - .5) + ux * 1.25, f = PS() && PS().fig, p = f ? neu({ x: hx, z: hz, h: c.h, var: f.paket }) : null; if (!p) { spaeter.push([zeit + 6, () => { J.fertig = true; }]); return; }
  p.nach = r => { weg(r); J.fertig = true; Z.pakete++; }; lauf(p, (function* () { yield* warte(p, 1.4, Math.atan2(ux, uz)); const k = paket(p); yield* geh(p, q.tx, q.tz, 1.7); yield* warte(p, 2.6); k.weg(); yield* geh(p, hx, hz, 1.9); yield* warte(p, .7); })()); }
const PAK = []; let pakNetz = null;
function paket(p) { const o = { p, weg: () => { const i = PAK.indexOf(o); if (i >= 0) PAK.splice(i, 1); } }; PAK.push(o); return o; }
/* Mitfahrer auf den Trittbrettern hinten */
function mit(c, p) { if (c.dead || !TR.cars.includes(c)) { weg(p); return; } const s = c.len / 2 + .12, fx = Math.sin(c.h), fz = Math.cos(c.h); p.x = c.x - fx * s - fz * .75 * p.tritt; p.z = c.z - fz * s + fx * .75 * p.tritt; p.y = (c.hB !== undefined ? c.hB : c.y) + .45; p.h = c.h; p.wait = 1; p.hy2 = undefined; }
function leeren(c, ux, uz) { const J = c.job, B = J.ziel.B.slice(), L = (J.leute || []).filter(lebt); if (!L.length) { spaeter.push([zeit + 7, () => { J.fertig = true; }]); return; } let da = L.length; const rx = c.x - ux * (c.len / 2 + .75), rz = c.z - uz * (c.len / 2 + .75);
  L.forEach(p => { const zu = () => { p.nach = null; p.lb = () => mit(c, p); if (--da <= 0) J.fertig = true; }; p.nach = zu; p.y -= .45; lauf(p, (function* () { while (B.length) { const b = B.shift(), ox = b.x, oz = b.z, oh = b.h, ax = rx - uz * .65 * p.tritt, az = rz + ux * .65 * p.tritt; yield* geh(p, ox + uz * .55, oz - ux * .55, 1.6); b.t = p; yield* geh(p, ax - ux * .5, az - uz * .5, 1.5); b.t = null; b.x = ax; b.z = az; b.h = Math.atan2(ux, uz); p.wait = 1; p.h = b.h; for (let t = 0; t < 2.4;) { t += yield; b.k = Math.sin(Math.min(1, t / 2.4) * Math.PI); } b.k = 0; Z.tonnen++; b.t = p; yield* geh(p, ox + uz * .55, oz - ux * .55, 1.5); b.t = null; b.x = ox; b.z = oz; b.h = oh; b.y = undefined; } yield* geh(p, rx - uz * .75 * p.tritt, rz + ux * .75 * p.tritt, 1.7); })()); }); }
function tonne(x, z, h, f) { const o = { x, z, h, f, k: 0 }; TONNE.push(o); if (TONNE.length > 60) TONNE.shift(); return o; }
const farbe = (L) => { const P = [], C = [], N = [], c0 = new THREE.Color(); for (const [x, y, z, w, h, d, f, kx] of L) { c0.set(f); const u = []; const n0 = P.length / 3; kasten(P, u, N, x, y, z, w, h, d, 6); for (let i = n0; i < P.length / 3; i++) { if (kx) { const q = (P[i * 3 + 1] - y) / h; P[i * 3] = x + (P[i * 3] - x) * (1 - kx + kx * q); P[i * 3 + 2] = z + (P[i * 3 + 2] - z) * (1 - kx + kx * q); } C.push(c0.r, c0.g, c0.b); } }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3)); return g; };
function kleinkram(px, pz) { if (!scene) return;
  if (!tonnen) { const m = new THREE.MeshLambertMaterial({ vertexColors: true }); tonnen = new THREE.InstancedMesh(farbe([[0, .08, 0, .56, .86, .62, '#ffffff', .18], [0, .94, .01, .6, .08, .68, '#ffffff', 0], [0, .88, -.36, .5, .05, .06, '#8a8a8a', 0], [0, 0, -.24, .5, .18, .16, '#3a3a3a', 0]]), m, 60); tonnen.frustumCulled = false; scene.add(tonnen); tonnen.setColorAt(0, new THREE.Color());
    pakNetz = new THREE.InstancedMesh(farbe([[0, 0, 0, .42, .3, .32, '#b98a55', 0], [0, .3, 0, .07, .005, .325, '#e2d2a4', 0]]), new THREE.MeshLambertMaterial({ vertexColors: true }) /* its own: a material shared with the bins expects their colours */, 6); pakNetz.frustumCulled = false; scene.add(pakNetz); }
  for (let i = TONNE.length - 1; i >= 0; i--) if (Math.hypot(TONNE[i].x - px, TONNE[i].z - pz) > 230) TONNE.splice(i, 1);
  TONNE.forEach((b, i) => { let x = b.x, z = b.z, h = b.h, n = 0; if (b.t) { h = b.t.h; x = b.t.x - Math.sin(h) * .55; z = b.t.z - Math.cos(h) * .55; n = -.45; b.y = undefined; } if (b.y === undefined || b.t && Math.abs(x - b.lx) + Math.abs(z - b.lz) > .5) { b.lx = x; b.lz = z; b.y = X().terrainH(x, z, b.y === undefined ? undefined : b.y + 1); } _e.set(b.k ? b.k * 2.1 : n, h, 0, 'YXZ'); tonnen.setMatrixAt(i, _m.compose(_p.set(x, b.y + (b.k || 0) * 1.25, z), _q.setFromEuler(_e), _1)); tonnen.setColorAt(i, FC(b.f)); });
  tonnen.count = TONNE.length; tonnen.visible = TONNE.length > 0; tonnen.instanceMatrix.needsUpdate = true; tonnen.instanceColor.needsUpdate = true;
  for (let i = PAK.length - 1; i >= 0; i--) if (!lebt(PAK[i].p)) PAK.splice(i, 1);
  let n = 0; for (const o of PAK) { if (n >= 6) break; const p = o.p; setz(pakNetz, n++, p.x + Math.sin(p.h) * .32, p.y + .95, p.z + Math.cos(p.h) * .32, p.h); } pakNetz.count = n; pakNetz.visible = n > 0; pakNetz.instanceMatrix.needsUpdate = true; }
const fc = {}, FC = f => fc[f] || (fc[f] = new THREE.Color(f));

/* ---------- kleine Baustellen: halbe Fahrbahn auf geraden Stuecken, Auswahl fest je Ort und Tag ---------- */
const BAU = []; let bauVer = -1, bauT = 0; const TAG = Math.floor(Date.now() / 864e5);
function suche(px, pz) { for (let i = BAU.length - 1; i >= 0; i--) if (Math.hypot(BAU[i].x - px, BAU[i].z - pz) > 650) { raeum(BAU[i]); BAU.splice(i, 1); }
  for (const t of X().tiles.values()) for (const r of t.roads || []) { if (r.k !== 'm' || r.a || r.b || r.o || r.w < 6.5 || r.w > 12) continue; const P = r.p; for (let i = 2; i < P.length; i += 2) { const ax = P[i - 2], az = P[i - 1], ex = P[i] - ax, ez = P[i + 1] - az, L = Math.hypot(ex, ez); if (L < 42) continue; const x = ax + ex / 2, z = az + ez / 2, d = Math.hypot(x - px, z - pz); if (d > 420 || d < 40 || hash(x / 5 + TAG * 13, z / 5) > .09) continue;
      if (BAU.some(b => Math.hypot(b.x - x, b.z - z) < 330) || S.some(s => Math.hypot(s.x - x, s.z - z) < 48) || Q.some(q => Math.hypot(q.x - x, q.z - z) < 22)) continue; const s = hash(z, x) < .5 ? 1 : -1, fx = ex / L * s, fz = ez / L * s, o = Math.min(r.w / 4, 2.2); if (!frei2(x, z, fx, fz, r) || [-6, -2, 2, 6].some(k => parkt(x + fx * k - fz * o, z + fz * k + fx * o, 2.7)) || [-14, -10, -6, -2, 2, 6, 10, 14].some(k => parkt(x + fx * k + fz * (r.w / 2 - 1), z + fz * k - fx * (r.w / 2 - 1), 2.5))) continue; /* also the other side: the traffic swings out there */ errichte({ x: x - fz * o, z: z + fx * o, fx, fz, halb: 7, w: r.w, o }); } } }
/* keine andere Strasse kreuzt oder muendet hier */
function frei2(x, z, fx, fz, r0) { for (const t of X().tiles.values()) for (const r of t.roads || []) { if (r === r0 || r.k === 'p' || r.k === 't') continue; const P = r.p; for (let i = 0; i < P.length; i += 2) { const rx = P[i] - x, rz = P[i + 1] - z; if (Math.abs(rx * fx + rz * fz) < 16 && Math.abs(rx * fz - rz * fx) < 9) return false; } } return true; }
let bauMat = null, lampMat2 = null;
function errichte(b) { const g = b.g = new THREE.Group(), R = '#d5291c', W = '#f2f0ea', O = '#ee8a1c', D = '#2c2e31', h = Math.atan2(b.fx, b.fz), y0 = X().terrainH(b.x, b.z); b.y = y0; bauMat = bauMat || new THREE.MeshLambertMaterial({ vertexColors: true }); lampMat2 = lampMat2 || new THREE.MeshBasicMaterial({ color: '#ffb52a' });
  const setze = (L, u, v, dreh, m) => { const x = b.x + b.fx * v - b.fz * u, z = b.z + b.fz * v + b.fx * u, q = new THREE.Mesh(L.isBufferGeometry ? L : farbe(L), m || bauMat); q.position.set(x, X().terrainH(x, z, y0 + 1), z); q.rotation.y = h + (dreh || 0); g.add(q); return q; }; /* u nach rechts, v in Fahrtrichtung */
  const schranke = () => { const L = [[-1.1, 0, 0, .08, 1.1, .4, D, 0], [1.1, 0, 0, .08, 1.1, .4, D, 0]]; for (let k = 0; k < 8; k++) for (const y of [.42, .85]) L.push([-1.225 + k * .35, y, 0, .35, .22, .05, k % 2 ? W : R, 0]); return L; };
  const bake = () => { const L = [[0, 0, 0, .42, .1, .5, D, 0]]; for (let k = 0; k < 5; k++) L.push([0, .12 + k * .19, 0, .26, .19, .06, k % 2 ? W : R, 0]); return L; };
  for (const v of [-6.6, 6.6]) { setze(schranke(), 0, v); for (const u of [-1.1, 0, 1.1]) b.l = (b.l || []).concat(setze(farbe([[u, 1.1, 0, .16, .18, .12, '#ffffff', 0]]), 0, v, 0, lampMat2)); }
  for (let v = -4.6; v < 5; v += 2.3) setze(bake(), -1.45, v, .5);
  setze([[0, .02, 0, 1.7, .03, 5, '#4d3b2a', 0], [0, .03, 0, 1.3, .03, 4.5, '#33271c', 0]], .1, 1.4); for (const [u, v, a, hh, f] of [[.1, -3.3, 1.25, 1.05, '#c39a5c'], [.35, -2.1, .85, .65, '#a87f47']]) { const k = new THREE.ConeGeometry(a, hh, 8, 2).toNonIndexed(), A = k.attributes.position, c = new THREE.Color(f), C = []; k.translate(0, hh / 2 - .04, 0); for (let i = 0; i < A.count; i++) { const y = A.getY(i) / hh; if (y > .3 && y < .7) { A.setX(i, A.getX(i) * 1.16); A.setZ(i, A.getZ(i) * 1.16); } } k.computeVertexNormals(); for (let i = 0; i < A.count; i++) C.push(c.r, c.g, c.b); k.setAttribute('color', new THREE.Float32BufferAttribute(C, 3)); k.deleteAttribute('uv'); setze(k, u, v); }
  { const L = [[0, 0, 0, .08, 2.1, .08, '#8a8f96', 0]]; for (let k = 0; k < 6; k++) L.push([0, 1.75 + k * .13, -.05, .95 - k * .15, .13, .04, R, 0]); for (let k = 0; k < 4; k++) L.push([0, 1.88 + k * .11, -.08, .55 - k * .13, .11, .03, W, 0]); L.push([0, 1.92, -.1, .12, .24, .02, D, 0]); setze(L, b.w / 2 - b.o + .6, -17); }
  setze([[-.55, 0, 0, .28, .4, 1.7, D, 0], [.55, 0, 0, .28, .4, 1.7, D, 0]], .1, 4.9); const o = b.ober = setze([[0, .4, -.15, 1.25, .55, 1.4, O, 0], [-.22, .95, -.25, .75, .95, .8, D, 0], [-.22, 1.9, -.25, .8, .08, .85, O, 0]], .1, 4.9);
  const a = b.arm = new THREE.Group(); a.position.set(.38, .85, .4); o.add(a); const m1 = new THREE.Mesh(farbe([[0, 0, 0, .18, 1.7, .22, O, 0]]), bauMat); m1.rotation.x = .75; a.add(m1); const st = b.stiel = new THREE.Group(); st.position.set(0, 1.24, 1.16); a.add(st); const m2 = new THREE.Mesh(farbe([[0, -1.3, 0, .15, 1.35, .18, O, 0], [0, -1.6, .05, .42, .38, .36, D, 0]]), bauMat); st.add(m2);
  scene.add(g); BAU.push(b); b.leute = []; }
function raeum(b) { scene.remove(b.g); b.g.traverse(m => m.geometry && m.geometry.dispose()); b.leute.forEach(weg); }
function baustellen(dt, px, pz) { const an = zeit % 1.2 < .7, tag = X().night < .45;
  for (const b of BAU) { const d = Math.hypot(b.x - px, b.z - pz); for (const l of b.l) l.visible = an; if (d > 160) { if (b.leute.length) { b.leute.forEach(weg); b.leute = []; } continue; }
    if (tag) { b.t = (b.t || 0) + dt; const s = Math.sin(b.t * .7), r = Math.sin(b.t * .35); b.ober.rotation.y = Math.atan2(b.fx, b.fz) + Math.PI + r * .45; b.stiel.rotation.x = -.35 + s * .45; b.arm.rotation.x = s * .12; }
    b.leute = b.leute.filter(lebt); const f = PS() && PS().fig; if (!tag || !f || f.bau === undefined) { b.leute.forEach(weg); b.leute = []; continue; }
    if (b.leute.length < 3 && (b.pt = (b.pt || 0) - dt) < 0) { b.pt = .5; const i = b.leute.length, u = [.95, -.95, .9][i], v = [1.6, -.6, -4.9][i], p = neu({ x: b.x + b.fx * v - b.fz * u, z: b.z + b.fz * v + b.fx * u, h: Math.atan2(b.fx, b.fz) + [Math.PI / 2 * -1, Math.PI / 2, 0][i], var: i === 1 ? f.bau : f.muell }); if (p) { b.leute.push(p); if (i === 2) lauf(p, (function* () { for (;;) { yield* geh(p, b.x + b.fx * 4 - b.fz * 1.15, b.z + b.fz * 4 + b.fx * 1.15, 1); yield* warte(p, 3 + rnd() * 4); yield* geh(p, b.x - b.fx * 4.9 - b.fz * 1.1, b.z - b.fz * 4.9 + b.fx * 1.1, 1); yield* warte(p, 3 + rnd() * 5); } })()); else p.wait = 1e9; } } } }

/* ---------- je Bild ---------- */
let jobT = { paket: 6, muell: 10 }, laT = 0;
function tick(dt) { const x = X(); if (!x || !heute()) return; dt = Math.min(dt, .1); zeit += dt; const P = x.DRV.on ? x.DV : x.P; if (!x.P.placed || x.PRUEF !== null || x.ISO !== null) return; const t0 = performance.now();
  if (dirty && zeit > dirty) bau();
  if ((nsT -= dt) <= 0) { nsT = .7; NS = S.filter(s => Math.abs(s.x - P.x) < 340 && Math.abs(s.z - P.z) < 340); }
  if ((laT -= dt) <= 0) { laT = .15; if (S.length) lampen(); if (mat) mat.emissiveIntensity = 1 + 1.6 * Math.min(1, x.night || 0); /* the night grading darkens every colour, a lamp has to shine through it */ }
  geher.length = 0; const zs = new Set(); if (PS()) for (const p of PS().list) { if (p.qr) geher.push(p); if (p.qz && p.qz.v === 1) zs.add(p.qz); } zebra = [...zs];
  for (let i = spaeter.length - 1; i >= 0; i--) if (zeit > spaeter[i][0]) spaeter.splice(i, 1)[0][1]();
  if ((hsT -= dt) <= 0) { hsT = .4; haltestellen(P.x, P.z); }
  eng.length = 0; for (const b of BAU) eng.push(b); if (window.HXSTADT) for (const e of HXSTADT.eng) eng.push(e); /* Runde 716: Radfahrer, Kehrmaschine */
  if (typeof TR !== 'undefined' && TR.on) { const da = { paket: 0, muell: 0 }; for (const c of TR.cars) if (c.job) { da[c.job.art]++; if (c.halt) eng.push({ x: c.x, z: c.z, fx: Math.sin(c.h), fz: Math.cos(c.h), halb: c.len / 2, wagen: c }); }
    if (x.night < .5) for (const a in da) if (!da[a] && (jobT[a] -= dt) < 0) { jobT[a] = wagen(a, P.x, P.z) ? 25 + rnd() * 30 : 3; }
    if ((bauT -= dt) < 0) { bauT = 4; if (bauVer !== x.TILEVER && scene) { bauVer = x.TILEVER; suche(P.x, P.z); } } }
  if (BAU.length) baustellen(dt, P.x, P.z); if (TONNE.length || PAK.length || tonnen && tonnen.visible) kleinkram(P.x, P.z);
  Z.ms = (Z.ms || 0) * .98 + (performance.now() - t0) * .02; }
window.HXLEBEN = { add, drop, tick, frei, quer, start, bus, schild, ankunft, job, eng, schwenk, VOR, Z, get S() { return S; }, get Q() { return Q; }, get CL() { return CL; }, HS, BAU, TONNE, phase, fuss, wagen: a => { const p = X().P; return wagen(a, p.x, p.z); } };
})();
