/* HoodExplorer – simulated traffic, minimal setup (Runde 81).
   Cars drive on the route graph of the autopilot (X.buildGraph: one-way streets, motorways, bridges, tunnels), only around the
   player (spawned 60-220 m away, removed beyond 260 m). At every junction a car turns at random (straight on is more likely),
   keeps its distance to the car ahead and stops for the player. Right-hand traffic: on two-way streets a quarter of the road
   width right of the centre line. Drawn with the parked-car models, one instanced draw call per type.
   Cost: graph rebuilt at most every 4 s when tiles changed; per frame O(n^2) distance check for n <= 40 (PC) / 18 (phone). */
const X = window.HXTR; // the app's state (app.js runs in its own scope)
const TR = { on: true, G: null, ver: -1, t: 0, cars: [], meshes: [], max: matchMedia('(pointer:coarse)').matches ? 18 : 40, ms: 0, msN: 0, msAvg: 0, cell: null, time: 0, vx: 0, vz: 0 };
const TR_R = 220, TR_KILL = 260, TR_PER = 12; // TR_PER: most of one variant at the same time
/* Runde 88: the vehicles come from the vehicle kit (fahrzeuge.js): ~50 variants - cars, sports cars, vans of firms, lorries, buses,
   police / ambulance / fire brigade. One instanced mesh per variant, hidden while none of it drives. */
const TR_SPORT = ['#c8201c', '#f2c200', '#2a63c4', '#e8641a', '#1f8a4a', '#111214', '#e9e9e6', '#7a1f8a'].map(c => new THREE.Color(self.HXPAL ? HXPAL.hex(c) : c));
let TR_V = [], TR_WSUM = [0, 0];
try { const v = localStorage.getItem('hx.traffic'); if (v === 'false') TR.on = false; } catch (e) {}
if (/[?&]verkehr=0/.test(location.search)) TR.on = false;
if (/^(west|mittel)$/.test(window.HX_WELT)) TR.on = false; // Runde 93: no cars in the Wild West and the Middle Ages
{ const m = /[?&]verkehr=(\d+)/.exec(location.search); if (m && +m[1] > 0) TR.max = Math.min(+m[1], 200); }

function trInit() {
  TR_V = window.HXFZ.build(); trFormen();
  const el = document.getElementById('tTraffic');
  if (el) { el.checked = TR.on; el.addEventListener('change', e => { TR.on = e.target.checked; try { localStorage.setItem('hx.traffic', TR.on); } catch (x) {} if (!TR.on) { TR.cars = []; trDraw(); } }); }
}
/* Runde 712: also for the variants that come after the start (motorcycles) */
function trFormen() {
  TR_V.slice(TR.meshes.length).forEach(v => {
    v.cap = v.rail || v.bus || v.id === 'reisebus' ? 64 : TR_PER; const cap = v.cap + 8; /* 8 Plätze bleiben für Abgestelltes, sonst verschwindet es bei dichtem Verkehr */ // Runde 89: rail cars and buses also come from the real timetable (oepnv.js)
    const m = new THREE.InstancedMesh(v.geo, v.mat || window.HXFZ.material, cap);
    m.geometry.setAttribute('iCol', new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3));
    m.geometry.setAttribute('iVar', new THREE.InstancedBufferAttribute(new Float32Array(cap), 1));
    m.count = 0; m.visible = false; m.frustumCulled = false; X.scene.add(m); TR.meshes.push(m);
    v.pm = (v.parts || []).map(pt => { const q = new THREE.InstancedMesh(pt.geo, window.HXFZ.material, cap); // Runde 140: trailer / rear section, same instance slot as the front
      q.geometry.setAttribute('iCol', new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3)); q.geometry.setAttribute('iVar', new THREE.InstancedBufferAttribute(new Float32Array(cap), 1));
      q.count = 0; q.visible = false; q.frustumCulled = false; X.scene.add(q); return q; });
  });
  TR_WSUM = [0, 1].map(main => TR_V.reduce((s, v) => s + (v.road && !main ? 0 : v.w), 0));
}

const trBase = w => w % 1000, trMw = w => Math.floor(w / 1000) % 2 === 1;
function trEdge(G, a, b) { const l = G.adj[a]; for (let k = 0; k < l.length; k += 3) if (l[k] === b) return k; return -1; }
function trNode(G, x, z) { // node of the (new) graph at a point, within 2 m
  const l = TR.cell.get(Math.floor(x / 4) * 100003 + Math.floor(z / 4)); let best = -1, bd = 4;
  for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) { const c = TR.cell.get((Math.floor(x / 4) + u) * 100003 + Math.floor(z / 4) + v); if (c) for (const n of c) { const d = (G.xs[n] - x) ** 2 + (G.zs[n] - z) ** 2; if (d < bd) { bd = d; best = n; } } }
  return best;
}
function trRebuild() {
  const px = X.DRV.on ? X.DV.x : X.P.x, pz = X.DRV.on ? X.DV.z : X.P.z; TR.gx = px; TR.gz = pz; /* Runde 486: only the roads within 650 m (cars live within 400 m, rebuilt after 220 m) */
  const keep = new Set(X.ONEW), G = X.buildGraph([px, pz, 650]); X.ONEW.clear(); keep.forEach(k => X.ONEW.add(k)); // the autopilot's one-way set stays as it was
  /* Runde 685: corners lying on one another (pieces of length nought) become one: over such a piece there is no curve, the car made a loop there */
  const rep = G.xs.map((q, n) => n), wer = n => { while (rep[n] !== n) n = rep[n]; return n; }; let zus = 0;
  for (let a = 0; a < G.adj.length; a++) for (let k = 0, l = G.adj[a]; k < l.length; k += 3) { const b = l[k]; if ((G.xs[a] - G.xs[b]) ** 2 + (G.zs[a] - G.zs[b]) ** 2 > 1 || G.ny && Math.abs(G.ny[a] - G.ny[b]) > .6) continue; const p = wer(a), q = wer(b); if (p !== q) { rep[Math.max(p, q)] = Math.min(p, q); zus++; } }
  if (zus) { const alt = G.adj; G.adj = alt.map(() => []); for (let a = 0; a < alt.length; a++) for (let k = 0, l = alt[a], p = wer(a); k < l.length; k += 3) { const q = wer(l[k]); if (p === q || trEdge(G, p, q) >= 0) continue; G.adj[p].push(q, Math.hypot(G.xs[p] - G.xs[q], G.zs[p] - G.zs[q]), l[k + 2]); if (G.hp && (p !== a || q !== l[k]) && !G.hp.has(p * 1e7 + q) && G.hp.has(a * 1e7 + l[k])) G.hp.set(p * 1e7 + q, G.hp.get(a * 1e7 + l[k])); } }
  TR.cell = new Map(); for (let n = 0; n < G.xs.length; n++) { if (rep[n] !== n) continue; const k = Math.floor(G.xs[n] / 4) * 100003 + Math.floor(G.zs[n] / 4); let l = TR.cell.get(k); if (!l) TR.cell.set(k, l = []); l.push(n); }
  /* Runde 685: the same street twice - once straight through, once by a point in between: cars circled on the thin triangle. The straight one goes */
  for (let a = 0; a < G.adj.length; a++) { const l = G.adj[a]; for (let k = l.length - 3; k >= 0; k -= 3) { const b = l[k], ex = G.xs[b] - G.xs[a], ez = G.zs[b] - G.zs[a], L = Math.hypot(ex, ez); if (L < 6) continue;
    for (let j = 0; j < l.length; j += 3) { const m = l[j]; if (m === b) continue; const rx = G.xs[m] - G.xs[a], rz = G.zs[m] - G.zs[a], t = (rx * ex + rz * ez) / L; if (t < 1 || t > L - 1 || Math.abs(rx * ez - rz * ex) / L > 2 || trEdge(G, m, b) < 0) continue; l.splice(k, 3); break; } } }
  TR.G = G; TR.ver = X.TILEVER; RES.clear();
  // cars keep their place: find their nodes in the new graph, or leave
  TR.cars = TR.cars.filter(c => { const a = trNode(G, c.ax, c.az), b = trNode(G, c.bx, c.bz); if (a < 0 || b < 0 || trEdge(G, a, b) < 0) return !!c.park; c.a = a; c.b = b; c.pa = -1; c.vn = null; c.gk = -1; c.kb = -9; c.sa = -1;
    if (c.dest && !c.park) { const t = trNear(G, c.tx, c.tz), p = t >= 0 && window.HXD ? HXD.aStar(G, b, t) : null; if (p) { c.path = [a].concat(p); c.pi = 1; c.n = p.length > 1 ? p[1] : -1; return true; } c.dest = 0; c.path = null; } // Runde 171: the run goes on in the new graph
    if (!c.park) { let n = -1; if (c.spur) { const l = G.adj[c.b], e = c.spur.length - 2; for (let k = 0; k < l.length; k += 3) if (Math.abs(G.xs[l[k]] - c.spur[e]) + Math.abs(G.zs[l[k]] - c.spur[e + 1]) < 2) n = l[k]; } if (n >= 0 && n !== c.a) c.n = n; else { c.n = trNext(c); if (c.spur) { c.spur = [c.ax, c.az, c.bx, c.bz]; trMerk(G, c); } } } return true; });
}
function trNear(G, x, z) { let t = -1, td = 60 * 60; for (let n = 0; n < G.xs.length; n++) { if (!G.adj[n].length) continue; const d = (G.xs[n] - x) ** 2 + (G.zs[n] - z) ** 2; if (d < td) { td = d; t = n; } } return t; }
/* Runde 171: an emergency run (gore scene) - a police car or ambulance starts out of the picture 90-230 m away, drives with blue light
   along the shortest way (aStar of the autopilot) to the place, parks at the kerb with the blue light still on; release() lets it drive
   off without it. Parked/dispatched cars are not removed by distance. */
TR.dispatch = (x, z, id, hint) => { // Runde 172: hint = {x, z} - start there (ahead of the driver): the car comes towards him
  const G = TR.G, A = window.HXD && HXD.aStar; if (!G || !A || !TR.on || !TR_V.length) return null; const type = TR_V.findIndex(v => v.id === id); if (type < 0) return null;
  const t = trNear(G, x, z); if (t < 0) return null; const cam = X.camera, P = new THREE.Vector3(), starts = [];
  /* Runde 177 (test at 20 m/s: one came on a parallel street 95 m to the side, one fell back to a random start): first try the points ahead
     strictly - a node at most 15 m from the driver's way, and a way to the scene that passes within 25 m of him (really oncoming) */
  if (hint && hint.ox !== undefined) for (const hp of [hint].concat(hint.alt || [])) { const cand = []; // the 3 nearest nodes within 30 m (divided roads: the other carriageway)
    for (let n = 0; n < G.xs.length; n++) { if (!G.adj[n].length) continue; const d = (G.xs[n] - hp.x) ** 2 + (G.zs[n] - hp.z) ** 2; if (d < 30 * 30 && (G.xs[n] - hint.ox) * hint.fx + (G.zs[n] - hint.oz) * hint.fz > 20) cand.push([d, n]); }
    cand.sort((p, q) => p[0] - q[0]);
    for (const [, a] of cand.slice(0, 3)) { if (hint.seen && hint.seen(G.xs[a], G.zs[a])) continue; const path = A(G, a, t); // the start itself out of sight if (!path || path.length < 2 || path.length > 250) continue;
      let pass = 1e9; for (const n of path) pass = Math.min(pass, Math.hypot(G.xs[n] - hint.ox, G.zs[n] - hint.oz)); if (pass > 35) continue;
      const c = trRun(type, path, x, z); c.fromHint = 2; return c; } }
  if (hint) { const near = []; for (let n = 0; n < G.xs.length; n++) { if (!G.adj[n].length) continue; const d = Math.hypot(G.xs[n] - hint.x, G.zs[n] - hint.z); if (d < 40 && Math.hypot(G.xs[n] - x, G.zs[n] - z) > 30 && (hint.fx === undefined || (G.xs[n] - hint.ox) * hint.fx + (G.zs[n] - hint.oz) * hint.fz > 20)) near.push([d, n]); } // ahead of the driver only
    near.sort((p, q) => p[0] - q[0]); for (const q of near.slice(0, 3)) starts.push(q[1]); }
  for (let tr = 0, tries = 0; tr < 150 + starts.length && tries < 4 + starts.length; tr++) { let a;
    if (tr < starts.length) a = starts[tr];
    else { a = (Math.random() * G.xs.length) | 0; const d = Math.hypot(G.xs[a] - x, G.zs[a] - z); if (d < 90 || d > 230 || !G.adj[a].length) continue;
      P.set(G.xs[a], X.terrainH(G.xs[a], G.zs[a]) + 1, G.zs[a]).project(cam); if (tr < 120 && P.z < 1 && Math.abs(P.x) < 1.1 && Math.abs(P.y) < 1.1) continue; } // fallback: from out of the picture
    tries++; const path = A(G, a, t); if (!path || path.length < 2 || path.length > 120) continue;
    const V = TR_V[type], c = { fromHint: tr < starts.length, a: path[0], b: path[1], path, pi: 1, dest: 1, tx: x, tz: z, t: 0, seed: Math.random(), type, len: V.len, siren: true, v: 0, x: G.xs[a], z: G.zs[a], y: 0, h: 0, col: null };
    trSetEdge(c); c.v = c.vmax * .6; c.h = Math.atan2(c.bx - c.ax, c.bz - c.az); c.x -= Math.cos(c.h) * c.off; c.z += Math.sin(c.h) * c.off; c.pa = -1; c.n ??= -1; c.y = trY(c, 0); c.n = path.length > 2 ? path[2] : -1;
    TR.cars.push(c); return c; }
  return null;
};
function trRun(type, path, x, z) { // an emergency car starting at path[0], on its way to (x, z)
  const G = TR.G, V = TR_V[type], c = { a: path[0], b: path[1], path, pi: 1, dest: 1, tx: x, tz: z, t: 0, seed: Math.random(), type, len: V.len, siren: true, v: 0, x: G.xs[path[0]], z: G.zs[path[0]], y: 0, h: 0, col: null };
  trSetEdge(c); c.v = c.vmax * .6; c.h = Math.atan2(c.bx - c.ax, c.bz - c.az); c.x -= Math.cos(c.h) * c.off; c.z += Math.sin(c.h) * c.off; c.pa = -1; c.n ??= -1; c.y = trY(c, 0); c.n = path.length > 2 ? path[2] : -1;
  TR.cars.push(c); return c;
}
TR.release = c => { if (!c || TR.cars.indexOf(c) < 0) return; c.dest = 0; c.path = null; c.park = 0; c.siren = false; c.n = trNext(c); };
/* Runde 685 (Nutzer: cars turning on the spot in the middle of a junction): a stub of a few metres with nothing behind it - the car turned round
   at both its ends for ever. Such stubs are not entered; one that is on it already leaves by any street, also a sharp one, before it turns round */
/* Runde 686 (Nutzer: two cars side by side in the same direction): how many lanes one direction has (from the map; not known: one-way carriageways two from
   7 m on) and where a lane lies right of the middle. Lane 0 is the right one; the same rule as spurLinien in worker.js, which paints the lines */
function trNL(G, a, b) { const r = G.hp && G.hp.get(a * 1e7 + b), ln = r && r[0].ln || 0, k = trEdge(G, a, b), base = k < 0 ? 0 : trBase(G.adj[a][k + 2]); if (trEdge(G, b, a) >= 0) return ln >= 4 ? Math.max(1, Math.min(3, ln >> 1, Math.floor(base / 5.2))) : 1; return ln ? Math.max(1, Math.min(4, ln, Math.floor(base / 2.6))) : base >= 7 ? 2 : 1; }
function trLage(G, a, b, ln) { const n = trNL(G, a, b), base = trBase(G.adj[a][trEdge(G, a, b) + 2]), j = Math.min(ln || 0, n - 1); if (trEdge(G, b, a) >= 0) return n === 1 ? (base >= 6 && window.HX_WELT === 'cyber' ? 2.2 /* Runde 708: pillars on the centre line */ : Math.min(base / 4, 2.2)) : Math.min(base / 2 / n, 3.75) * (n - .5 - j); return Math.min(base / n, 3.75) * ((n - 1) / 2 - j); }
/* overtaking: whoever is held up changes to a lane with room, on fast roads back to the right when that is free again. Asked at most every 0.4 s and only on streets
   with several lanes. The way over is c.sw (metres still to go), after 0.7 s of indicator */
const _sp = { gf: new Float64Array(5), vf: new Float64Array(5), gr: new Float64Array(5), vr: new Float64Array(5) };
function trWechsel(G, c, gap, cs, dt) { c.wz = (c.wz || 0) + dt; c.ws = (c.ws || 0) + dt; if (c.wz < .4) return; c.wz = 0;
  if (c.nl < 2 || c.job || c.halt || c.dest || c.park || c.siren || Math.abs(c.sw || 0) > .2 || c.ov > .1 || c.v < 4 || c.sig) return; const n = Math.min(c.nl, trSpur(G, c)), max = c.len > 7 ? (c.fast ? Math.min(1, n - 1) : 0) : n - 1; if (n < 2) return;
  for (let k = 5; k < c.ch.length; k += 5) if (c.ch[k + 2] - c.t < 8 + c.v * 3.5 && c.ch[k + 4] < .85) return; if (c.cd - c.t < 8 + c.v * 2.5) return; /* a bend or a junction right ahead */
  if (c.k0 && c.t < c.k0.r + 4 && c.pa >= 0 && ((c.ax - G.xs[c.pa]) * (c.bx - c.ax) + (c.az - G.zs[c.pa]) * (c.bz - c.az)) < .94 * c.L * Math.hypot(c.ax - G.xs[c.pa], c.az - G.zs[c.pa])) return; /* not in a bend */
  const { gf, vf, gr, vr } = _sp; gf.fill(99); vf.fill(99); gr.fill(99); vr.fill(0); const fx = Math.sin(c.h), fz = Math.cos(c.h);
  const da = (x, z, y, v, len, ln) => { const rx = x - c.x, rz = z - c.z; if (Math.abs(rx) > 80 || Math.abs(rz) > 80 || Math.abs((y || 0) - (c.y || 0)) > 4) return; const al = rx * fx + rz * fz, q = rz * fx - rx * fz; if (Math.abs(q) > 4 * c.nl + Math.abs(al) * .15) return;
    const g = Math.max(0, Math.abs(al) - (len + c.len) / 2), ein = l => { if (l < 0 || l > 4) return; if (al > 0) { if (g < gf[l]) { gf[l] = g; vf[l] = v; } } else if (g < gr[l]) { gr[l] = g; vr[l] = v; } }; if (ln >= 0) ein(ln); if (ln < 0 || Math.abs(al) < 14) ein(c.ln - Math.round(q / 3.4)); };
  for (const o of cs) if (o !== c && Math.cos(o.h - c.h) > .7) da(o.x, o.z, o.y, o.v, o.len, o.nl === c.nl ? o.ln : -1);
  if (window.OEPNV) for (const o of OEPNV.items) if (!o.rl && Math.cos(o.h - c.h) > .7) da(o.x, o.z, o.y, 6, o.len, -1);
  if (TR.lx !== undefined) da(TR.lx, TR.lz, c.y, Math.hypot(TR.vx, TR.vz), 5, -1);
  const l = c.ln, frei = k => gf[k] > 4 + Math.max(0, c.v - vf[k]) * 2.2 && gr[k] > 4 + Math.max(0, vr[k] - c.v) * 3, eng = gf[l] < 10 + c.v * 1.4 && vf[l] < c.vmax - 1.5, besser = k => eng && (vf[k] > vf[l] + 1.5 || gf[k] > gf[l] + 12);
  if (gf[l] < 4 + Math.max(0, c.v - vf[l]) * 2.4) return; /* too close for the way over: it would stand across both lanes */
  if (l < max && besser(l + 1) && frei(l + 1)) return trSpurZu(G, c, l + 1); if (l > 0 && frei(l - 1) && (l > max || (c.fast ? c.ws > 4 && (gf[l - 1] > 20 + c.v || vf[l - 1] > c.vmax - .5) : besser(l - 1)))) trSpurZu(G, c, l - 1); }
function trSpurZu(G, c, l) { const alt = c.off; c.la = c.ln; c.ln = l; c.off = trLage(G, c.a, c.b, l); c.sw = (c.sw || 0) + alt - c.off; c.bli = .7; c.ws = 0; TR.wechsel = (TR.wechsel || 0) + 1; c.k1 = trKurve(G, c);
  if (c.k0) { const p = c.pa, X0 = G.xs[p], Z0 = G.zs[p]; c.k0 = p >= 0 && trEdge(G, p, c.a) >= 0 ? trKurve(G, { a: p, b: c.a, n: c.b, ax: X0, az: Z0, L: Math.hypot(c.ax - X0, c.az - Z0) || .01, off: trLage(G, p, c.a, l), ln: l }) : null; } }
/* turning lanes: at a corner the lane of the next street begins beside, on the inner side even behind the end of this one - the car drove back and
   made a loop. Now a curve (quadratic Bezier) joins the two lanes, r metres before to r metres after the corner; its middle is where the lanes cross */
function trOff(G, a, b, c) { return trLage(G, a, b, c.ln); }
function trKurve(G, c) { const { a, b, n } = c; if (n < 0 || trEdge(G, b, n) < 0) return null; const X0 = G.xs[b], Z0 = G.zs[b], L2 = Math.hypot(G.xs[n] - X0, G.zs[n] - Z0) || .01, ux = (X0 - c.ax) / c.L, uz = (Z0 - c.az) / c.L, vx = (G.xs[n] - X0) / L2, vz = (G.zs[n] - Z0) / L2;
  const o1 = c.off, o2 = trOff(G, b, n, c), co = ux * vx + uz * vz, si = ux * vz - uz * vx, r = Math.min(c.L / 2, L2 / 2, co < -.9 ? 3 : 99, Math.max(Math.abs(o1), Math.abs(o2)) * Math.sqrt((1 - co) / Math.max(.05, 1 + co)) + 3), K = { r, ux, uz, vx, vz, dreh: co > -.9, x0: X0 - ux * r - uz * o1, z0: Z0 - uz * r + ux * o1, x2: X0 + vx * r - vz * o2, z2: Z0 + vz * r + vx * o2 };
  K.x1 = (K.x0 + K.x2) / 2; K.z1 = (K.z0 + K.z2) / 2; if (co < -.9) { K.x1 = X0 + ux * r; K.z1 = Z0 + uz * r; } /* turning round: an arc to the end of the street */ else if (Math.abs(si) > .2) { const w = ((K.x2 - K.x0) * vz - (K.z2 - K.z0) * vx) / si, e = ((K.x2 - K.x0) * uz - (K.z2 - K.z0) * ux) / si; if (w > 0 && e < 0) { K.x1 = K.x0 + ux * w; K.z1 = K.z0 + uz * w; } } return K; }
const _pos = [0, 0, 0]; let _posK = false; /* Runde 686: in a bend the heading comes from the bend (_pos[2]): on short pieces its inner side shrinks to a point, and the heading out of millimetres of movement spun the car on the spot */
function trPos(c, ux, uz, q) { if (c.ka !== c.a || c.kb !== c.b || c.kn !== c.n) { c.k0 = c.kb === c.a && c.kn === c.b ? c.k1 : null; c.ka = c.a; c.kb = c.b; c.kn = c.n; c.k1 = trKurve(TR.G, c); }
  const A = c.k0 && c.t < c.k0.r ? c.k0 : null, K = A || (c.k1 && !c.park && c.t > c.L - c.k1.r ? c.k1 : null); _posK = !!K && K.dreh; if (!K) { q += c.off; _pos[0] = c.ax + ux * c.t - uz * q; _pos[1] = c.az + uz * c.t + ux * q; return _pos; }
  const u = A ? .5 + c.t / K.r / 2 : (c.t - c.L + K.r) / K.r / 2, w = 1 - u; if (K.dreh) _pos[2] = Math.atan2(K.ux * w + K.vx * u, K.uz * w + K.vz * u); _pos[0] = w * w * K.x0 + 2 * u * w * K.x1 + u * u * K.x2 - uz * q; _pos[1] = w * w * K.z0 + 2 * u * w * K.z1 + u * u * K.z2 + ux * q; return _pos; }
/* the junction gives way (as in Midtown Madness, SUMO): a car takes the junction before it drives in, a car whose way crosses waits; and nobody drives
   in while there is no room behind it. First come, first served; after 5 s of standing it edges in, so nothing can block for ever */
const RES = new Map();
function trGrad(G, n) { const l = G.adj[n], q = new Set(); for (let k = 0; k < l.length; k += 3) if (trBase(l[k + 2]) >= 5.5 || trBase(l[k + 2]) === 10) q.add(l[k]); return q.size; }
function trKreuzt(G, b, a1, n1, a2, n2) { if (a1 === a2) return false; if (n1 === n2) return true; const P = (m, ein) => { let x = G.xs[m] - G.xs[b], z = G.zs[m] - G.zs[b]; const l = Math.hypot(x, z) || 1; x /= l; z /= l; return ein ? [x * 8 + z * 2, z * 8 - x * 2] : [x * 8 - z * 2, z * 8 + x * 2]; };
  const A = P(a1, 1), B = P(n1, 0), C = P(a2, 1), D = P(n2, 0), s = (p, q, w) => (q[0] - p[0]) * (w[1] - p[1]) - (q[1] - p[1]) * (w[0] - p[0]); return s(A, B, C) * s(A, B, D) < 0 && s(C, D, A) * s(C, D, B) < 0; }
/* the next real junction on the way: many streets have a corner every 4 m, asked only at the last one the car stood in the junction already. Between them
   there is no choice; the turn at the junction is drawn now and kept (c.vn) */
function trVor(G, c) { const D = c.L - c.t; if (D > 30 || c.n < 0) return null; const gr = G.gr || (G.gr = new Int8Array(G.xs.length).fill(-1)), g = n => gr[n] < 0 ? gr[n] = trGrad(G, n) : gr[n]; if (g(c.b) > 2) return { a: c.a, b: c.b, n: c.n, d: 0 };
  if (c.path) return null; let a = c.b, b = c.n, d = Math.hypot(G.xs[b] - G.xs[a], G.zs[b] - G.zs[a]); for (let k = 0; k < 7 && D + d < 26; k++) { if (g(b) > 2) { if (!c.vn || c.vn.a !== a || c.vn.b !== b) c.vn = { a, b, n: trNext({ a, b, pa: -1, fu: c.fu }) }; return c.vn.n < 0 ? null : { a, b, n: c.vn.n, d }; }
    let m = -1; const l = G.adj[b]; for (let q = 0; q < l.length; q += 3) if (l[q] !== a && (trBase(l[q + 2]) >= 5.5 || trBase(l[q + 2]) === 10)) m = l[q]; if (m < 0) return null; d += Math.hypot(G.xs[m] - G.xs[b], G.zs[m] - G.zs[b]); a = b; b = m; } return null; }
function trFrei(G, c, gap, dt, cs) { if (c.n < 0 || c.siren) return gap; const V = trVor(G, c); if (!V) return gap; if (c.gk !== V.b) { c.gk = V.b; c.wa = 0; }
  const e = c.L - c.t + V.d - c.len / 2 - 2; if (e < -2 || e > 6 + c.v * 1.3) return gap; let l = RES.get(V.b); if (!l) RES.set(V.b, l = []);
  let hab = false, zu = false, drin = false; for (let i = l.length - 1; i >= 0; i--) { const q = l[i], o = q.c; if (o.dead || !cs.includes(o) || !(o.b === V.b || o.vn && o.vn.b === V.b && o.a !== V.b || o.a === V.b && o.t < o.len / 2 + 3 || o.pa === V.b && o.t + 4 < o.len / 2 + 3)) { l.splice(i, 1); continue; } if (o === c) { hab = true; q.n = V.n; } else if (trKreuzt(G, V.b, V.a, V.n, q.a, q.n)) { zu = true; if (Math.hypot(o.x - G.xs[V.b], o.z - G.zs[V.b]) < o.len / 2 + 1.5) drin = true; } }
  if (hab) return gap; if (gap < e + 1.5) return gap; /* something stands before the junction already (queue, red light): do not take it */
  if (!zu && window.OEPNV) { const nx = G.xs[V.b], nz = G.zs[V.b], ux = (c.bx - c.ax) / c.L, uz = (c.bz - c.az) / c.L; for (const o of OEPNV.items) { const rx = nx - o.x, rz = nz - o.z; if (Math.abs(rx) > 30 || Math.abs(rz) > 30 || Math.abs((o.y || 0) - (c.y || 0)) > 2) continue; const s = Math.sin(o.h), k = Math.cos(o.h), al = rx * s + rz * k; if (Math.abs(rx * k - rz * s) > 4.5 || al < -o.len / 2 - 3 || al > o.len / 2 + 9 || ux * s + uz * k > .8) continue; zu = true; break; } } /* buses and trams go first */
  if (!zu) for (const o of cs) if (o !== c && o.a === V.b && o.b === V.n && o.v < 1 && !o.halt && o.t - o.len / 2 < c.len + 1.5) { zu = true; break; } /* no room behind it: keep the junction clear */
  if (zu && c.v < .4) c.wa += dt; if (!zu || c.wa > (drin ? 14 : 5) /* Runde 686: not into a car that stands in the junction */) { l.push({ c, a: V.a, n: V.n }); return gap; } return Math.min(gap, e); }
/* parked cars at the right kerb: drive round them, but keep to the own half */
const PKG = { v: -1, g: new Map() };
function trPark(c, ux, uz) { if (PKG.v !== X.PARKV) { PKG.v = X.PARKV; PKG.g.clear(); for (const a of X.PARK.values()) for (let i = 0; i < a.length; i += 6) { if (a[i + 3] < 0 || a[i + 3] >= 8) continue; const k = Math.floor(a[i] / 8) * 100003 + Math.floor(a[i + 1] / 8); let l = PKG.g.get(k); if (!l) PKG.g.set(k, l = []); l.push(a[i], a[i + 1]); } }
  let m = 0; const vor = c.len / 2 + 8, seen = new Set(); for (let d = -c.len / 2; d <= vor; d += 5) { const px = c.ax + ux * (c.t + d) - uz * 2.5, pz = c.az + uz * (c.t + d) + ux * 2.5, i0 = Math.floor(px / 8), k0 = Math.floor(pz / 8); for (let i = -1; i <= 1; i++) for (let k = -1; k <= 1; k++) { const key = (i0 + i) * 100003 + k0 + k; if (seen.has(key)) continue; seen.add(key); const l = PKG.g.get(key); if (!l) continue;
    for (let j = 0; j < l.length; j += 2) { const rx = l[j] - c.ax, rz = l[j + 1] - c.az, al = rx * ux + rz * uz - c.t, q = -rx * uz + rz * ux; if (al < -c.len / 2 - 2.5 || al > vor + 2 || q < c.off - .6 || q > c.off + 2.4) continue; m = Math.max(m, c.off - (q - 1.9)); } } }
  return Math.max(0, Math.min(m, c.off - .85)); }
/* Runde 686: the way ahead as far as it is certain - the own edge, the next one, then on while there is only one way: c.ch = [a, b, metres from c.a to there, lanes, cosine to the own
   direction]. Many bends have a corner every 4 m: only the next two pieces were looked at, a queue behind a bend was not seen. Built once per edge */
function trKette(G, c) { if (c.sa === c.a && c.sb === c.b && c.sn === c.n) return c.ch; c.sa = c.a; c.sb = c.b; c.sn = c.n; const ch = c.ch = [], fx = (c.bx - c.ax) / c.L, fz = (c.bz - c.az) / c.L; let a = c.a, b = c.b, n = c.n, d = 0;
  for (let k = 0; k < 20 && d < c.L + 50; k++) { const q = trEdge(G, a, b); if (q < 0) break; const L = Math.hypot(G.xs[b] - G.xs[a], G.zs[b] - G.zs[a]) || .01; ch.push(a, b, d, trNL(G, a, b), ((G.xs[b] - G.xs[a]) * fx + (G.zs[b] - G.zs[a]) * fz) / L); d += L;
    if (n < 0) { const l = G.adj[b]; let m = -1, z = 0; for (let j = 0; j < l.length; j += 3) if (l[j] !== a && l[j] !== m && (trBase(l[j + 2]) >= 5.5 || trBase(l[j + 2]) === 10)) { m = l[j]; z++; } if (z !== 1) break; n = m; } a = b; b = n; n = -1; } c.cd = d; return ch; }
/* the fewest lanes within the next 45 m: cars whose lanes become one there count for each other already, one after the other (zip) */
function trSpur(G, c) { const ch = trKette(G, c); let m = c.nl; for (let k = 5; k < ch.length; k += 5) if (ch[k + 2] - c.t < 45) m = Math.min(m, ch[k + 3]); return c.cd - c.t < 12 ? 1 : m; }

function trStub(G, a, b, L) { if (L > 25) return false; const l = G.adj[b]; for (let k = 0; k < l.length; k += 3) if (l[k] !== a && (trBase(l[k + 2]) >= 5.5 || trBase(l[k + 2]) === 10)) return false; return true; }
function trNext(c) { // the next node after b: random, straight on preferred, never back unless it is a dead end
  if (c.fu) { const n = trFolge(TR.G, c); if (n >= 0) return n; }
  if (c.vn && c.vn.a === c.a && c.vn.b === c.b) { const n = c.vn.n; c.vn = null; return n; }
  const G = TR.G, l = G.adj[c.b], dx = G.xs[c.b] - G.xs[c.a], dz = G.zs[c.b] - G.zs[c.a], dl = Math.hypot(dx, dz) || 1, opts = [];
  let sum = 0, sharp = -1, bestS = -2;
  for (let k = 0; k < l.length; k += 3) { const m = l[k]; if (m === c.a || trBase(l[k + 2]) < 5.5 && trBase(l[k + 2]) !== 10) continue;
    const ex = G.xs[m] - G.xs[c.b], ez = G.zs[m] - G.zs[c.b], co = (ex * dx + ez * dz) / ((Math.hypot(ex, ez) || 1) * dl); if (trStub(G, c.b, m, Math.hypot(ex, ez))) continue; if (co < -.6) { if (co > bestS) { bestS = co; sharp = m; } continue; } // no sharp U-turns
    const wgt = (1.2 + co) ** 2 * (trMw(l[k + 2]) === trMw(G.adj[c.a][trEdge(G, c.a, c.b) + 2] || 0) ? 1 : .35); opts.push(m, wgt); sum += wgt; }
  if (!opts.length && sharp >= 0) return sharp; if (!opts.length) return trEdge(G, c.b, c.a) >= 0 && !(c.pa === c.b || dl < 25) ? c.a : -1; // dead end: turn round if the street is two-way
  let r = Math.random() * sum; for (let i = 0; i < opts.length; i += 2) { r -= opts[i + 1]; if (r <= 0) return opts[i]; } return opts[opts.length - 2];
}
/* Runde 653: the height of the street the car drives on (X.edgeY), d metres before or behind its middle - over a junction on the edge it came from or goes to */
function trY(c, d) { const G = TR.G, t = ((c.x - c.ax) * (c.bx - c.ax) + (c.z - c.az) * (c.bz - c.az)) / c.L + d; let y;
  if (t < 0 && c.pa >= 0) y = X.edgeY(G, c.pa, c.a, Math.hypot(G.xs[c.a] - G.xs[c.pa], G.zs[c.a] - G.zs[c.pa]) + t); else if (t > c.L && c.n >= 0) y = X.edgeY(G, c.b, c.n, t - c.L); else y = X.edgeY(G, c.a, c.b, t);
  if (y === null) return X.terrainH(c.x, c.z, c.y ? c.y + 1 : undefined);
  /* Runde 673 (Dresden, junction beside the main station: cars 0.4 m deep in the asphalt): in a junction the carriageway drawn on top can be the crossing street's, a little higher - the car drives on what is seen */
  const h = X.terrainH(c.x + (c.bx - c.ax) / c.L * d, c.z + (c.bz - c.az) / c.L * d, y + .6); return h > y + .06 && h < y + .6 ? h : y; }
function trSetEdge(c) { const G = TR.G, k = trEdge(G, c.a, c.b), w = G.adj[c.a][k + 2]; const base = trBase(w), hp = G.hp && G.hp.get(c.a * 1e7 + c.b), r = hp && hp[0];
  c.ax = G.xs[c.a]; c.az = G.zs[c.a]; c.bx = G.xs[c.b]; c.bz = G.zs[c.b]; c.L = Math.hypot(c.bx - c.ax, c.bz - c.az) || .01;
  c.br = base; c.nl = trNL(G, c.a, c.b); c.fast = trMw(w) || !!(r && r.t); if (c.ln === undefined) c.ln = c.seed > .7 && c.len <= 7 && !c.job ? 1 + Math.floor((c.seed - .7) * 3.3 * (c.nl - 1)) : 0; c.ln = Math.max(0, Math.min(c.ln, c.nl - 1)); c.off = trLage(G, c.a, c.b, c.ln); // right-hand traffic, on its lane
  c.vmax = (c.fu ? 1.15 : 1) * (trMw(w) ? (c.len > 7 ? 23 : 30) : base >= 8 ? 14 : 9.5) * (.85 + .25 * c.seed) * (c.siren ? 1.25 : 1); } // lorries and buses slower on the motorway, blue-light runs faster
function trSpawn(px, pz) {
  const G = TR.G, N = G.xs.length; if (!N) return;
  /* Runde 89 (motorway at 130 km/h = 36 m/s: new cars appeared all round, half of them behind the player and gone at once - ahead it
     thinned out): when moving fast, new cars come ahead (in a cone of +-70 deg) and up to 3 s of travel farther out */
  const sp = Math.hypot(TR.vx, TR.vz), fast = sp > 10 && !TR.nobias, R = TR_R + (fast ? Math.min(140, sp * 3) : 0);
  for (let tr = 0; tr < 40; tr++) { const a = (Math.random() * N) | 0, ex = G.xs[a] - px, ez = G.zs[a] - pz, d = Math.hypot(ex, ez); if (d < 60 || d > R) continue;
    if (fast && (ex * TR.vx + ez * TR.vz) / (d * sp) < .35) continue;
    const l = G.adj[a]; if (!l.length) continue; const k = 3 * ((Math.random() * l.length / 3) | 0), b = l[k], w = l[k + 2]; if (trBase(w) < 5.5 && trBase(w) !== 10) continue; // not on service ways
    if (Math.random() > Math.min(1, trBase(w) / 11)) continue; // more cars on the main roads than in side streets
    if (TR.cars.some(c => (c.a === a && c.b === b) || Math.hypot(c.x - G.xs[a], c.z - G.zs[a]) < 14 + c.len / 2 + Math.min(12, c.v)) || window.OEPNV && OEPNV.items.some(o => !o.rl && Math.hypot(o.x - G.xs[a], o.z - G.zs[a]) < 10 + o.len / 2)) continue; /* Runde 687: nor inside a bus or tram */
    const main = trBase(w) >= 7 || trMw(w) ? 1 : 0, noBus = window.OEPNV && !window.OEPNV.simBuses(); // lorries and buses only on main roads; no simulated buses where the real ones run
    let sum = 0; for (const v of TR_V) if (!(v.road && !main) && !(noBus && v.bus)) sum += v.w;
    let r = Math.random() * sum, type = 0; for (let i = 0; i < TR_V.length; i++) { const v = TR_V[i]; if ((v.road && !main) || (noBus && v.bus)) continue; r -= v.w; if (r <= 0) { type = i; break; } }
    const V = TR_V[type], c = { a, b, t: 0, seed: Math.random(), type, len: V.len, siren: V.em && Math.random() < .55, v: 0, x: G.xs[a], z: G.zs[a], y: 0, h: 0 };
    c.col = V.cls === 'car' ? CAR_COLOURS[(Math.random() * 12) | 0] : V.cls === 'sport' ? TR_SPORT[(Math.random() * TR_SPORT.length) | 0] : null;
    trSetEdge(c); c.v = c.vmax * .6; c.h = Math.atan2(c.bx - c.ax, c.bz - c.az); c.x -= Math.cos(c.h) * c.off; c.z += Math.sin(c.h) * c.off; c.pa = -1; c.n ??= -1; c.y = trY(c, 0); c.n = trNext(c);
    TR.cars.push(c); if (V.moto && !V.em && V.id !== 'mRoller') { c.spur = [c.ax, c.az, c.bx, c.bz]; trMerk(G, c); if (Math.random() < .65 && TR.cars.length < TR.max - 1) TR.trupp = { c, G, n: 1 + (Math.random() * 3 | 0), v: 1, a: c.a, b: c.b }; } return; }
}
/* Runde 717: motorcyclists ride in groups of two to four. The others start one after the other where the first one did, take the turns it took
   (c.spur: the corners it passed, as places - the numbers change with every new net) and ride staggered (c.st) */
function trMerk(G, c) { if (c.n < 0) return; c.spur.push(G.xs[c.n], G.zs[c.n]); if (c.spur.length > 80) c.spur.splice(0, 2); }
function trFolge(G, c) { const s = c.fu.spur; if (!s) return -1; const da = (i, n) => Math.abs(s[i] - G.xs[n]) + Math.abs(s[i + 1] - G.zs[n]) < 2; for (let i = s.length - 6; i >= 0; i -= 2) if (da(i, c.a) && da(i + 2, c.b)) { const l = G.adj[c.b]; for (let k = 0; k < l.length; k += 3) if (da(i + 4, l[k])) return l[k]; return -1; }
  const v = c.fu.vn; return v && v.a === c.a && v.b === c.b ? v.n : -1; }
function trTrupp() { const Q = TR.trupp, L = Q.c, G = TR.G; if (Q.G !== G || !TR.cars.includes(L) || Q.v > Q.n || TR.cars.length >= TR.max) { TR.trupp = null; return; }
  const vor = Q.letzt || L; if (Math.hypot(vor.x - G.xs[Q.a], vor.z - G.zs[Q.a]) < 8) return; const art = TR_V.map((v, i) => v.moto && !v.em && v.id !== 'mRoller' && v.w > 0 ? i : -1).filter(i => i >= 0), type = Math.random() < .5 ? L.type : art[Math.random() * art.length | 0];
  const c = { a: Q.a, b: Q.b, t: 0, seed: Math.random(), type, len: TR_V[type].len, siren: false, x: G.xs[Q.a], z: G.zs[Q.a], y: 0, h: 0, fu: L, st: Q.v % 2 ? -.8 : 0, ln: 0, pa: -1, n: -1, col: TR_SPORT[(Math.random() * TR_SPORT.length) | 0] };
  trSetEdge(c); c.v = Math.max(3, vor.v); c.h = Math.atan2(c.bx - c.ax, c.bz - c.az); c.x -= Math.cos(c.h) * c.off; c.z += Math.sin(c.h) * c.off; c.y = trY(c, 0); c.n = trNext(c); TR.cars.push(c); Q.letzt = c; Q.v++; }
/* Runde 174: siren - the German two-tone horn (a1 440 Hz / d2 587 Hz, 0.65 s each) for the nearest emergency vehicle on a run within
   160 m; silent while it stands or is parked. Volume by distance, left/right by the camera, the pitch drops as it passes (Doppler).
   One voice for all (only the nearest sounds); the audio context starts with the first touch or key (browser rule). */
const TR_S = { ac: null };
function trSirenAudio() { if (TR_S.ac) return TR_S.ac; try { const ac = new (window.AudioContext || window.webkitAudioContext)(), o = ac.createOscillator(), f = ac.createBiquadFilter(), g = ac.createGain(), p = ac.createStereoPanner ? ac.createStereoPanner() : null;
  o.type = 'sawtooth'; o.frequency.value = 440; f.type = 'lowpass'; f.frequency.value = 1900; f.Q.value = .7; g.gain.value = 0; o.connect(f); f.connect(g); if (p) { g.connect(p); p.connect((window.HXSND ? HXSND.node(ac, 'sirene') : ac.destination)); } else g.connect((window.HXSND ? HXSND.node(ac, 'sirene') : ac.destination)); o.start();
  Object.assign(TR_S, { ac, o, g, p }); return ac; } catch (e) { return null; } }
['pointerdown', 'keydown', 'touchstart'].forEach(ev => addEventListener(ev, () => { const ac = trSirenAudio(); if (ac && ac.state !== 'running') ac.resume(); }, { passive: true }));
function trSiren(px, pz) {
  const ac = TR_S.ac; if (!ac || ac.state !== 'running') return; const t = ac.currentTime; let best = null, bd = 160;
  if (TR.on) for (const c of TR.cars) if (c.siren && c.dest && !c.park && c.v > .8) { /* Runde 175: only on a real run to a scene, not the blue-light cars of the ordinary traffic */ const d = Math.hypot(c.x - px, c.z - pz); if (d < bd) { bd = d; best = c; } }
  if (!best) { TR_S.g.gain.setTargetAtTime(0, t, .12); return; }
  const dx = best.x - px, dz = best.z - pz, d = Math.hypot(dx, dz) || 1, away = (Math.sin(best.h) * dx + Math.cos(best.h) * dz) / d * best.v; // > 0: moving away
  const f0 = Math.floor(performance.now() / 650 + best.seed * 2) % 2 ? 587 : 440;
  TR_S.o.frequency.setTargetAtTime(f0 * 343 / (343 + away), t, .012);
  TR_S.g.gain.setTargetAtTime(Math.pow(1 - bd / 160, 2) * .14, t, .12);
  if (TR_S.p && X.camera) { const e = X.camera.matrixWorld.elements, rl = Math.hypot(e[0], e[2]) || 1; TR_S.p.pan.setTargetAtTime(Math.max(-.85, Math.min(.85, (dx * e[0] + dz * e[2]) / (d * rl))), t, .05); }
}
function updateTraffic(dt) {
  if (!TR.meshes.length) trInit();
  if (!X.P.placed || X.PRUEF !== null || X.ISO !== null) { if (TR.cars.length) { TR.cars = []; trDraw(); } if (TR_S.ac) trSiren(0, 0); return; }
  if (!TR.on) { // Runde 91: no cars, but buses and trains can still run
    if (TR.cars.length) TR.cars = []; if (TR_S.ac) trSiren(0, 0); // silent when traffic is switched off
    const ox = X.DRV.on ? X.DV.x : X.P.x, oz = X.DRV.on ? X.DV.z : X.P.z;
    if (window.updateOepnv) try { window.updateOepnv(ox, oz, 0, 0, Math.min(dt, .1)); } catch (e) { console.warn('oepnv', e); }
    trDraw(); return; }
  const t0 = performance.now(); dt = Math.min(dt, .1); TR.t += dt;
  const px = X.DRV.on ? X.DV.x : X.P.x, pz = X.DRV.on ? X.DV.z : X.P.z;
  if (!TR.G || Math.hypot(px - TR.gx, pz - TR.gz) > 220 && TR.t > 2 || X.TILEVER !== TR.ver && TR.t > 5 /* Runde 668: tiles built again come every 1-2 s while driving, each cost a quarter of a second on a phone */) { TR.t = 0; trRebuild(); } // Runde 486: also when the player has left the middle of the built part
  if (!TR.G) return;
  if (TR.lx !== undefined && dt > 0 && Math.hypot(px - TR.lx, pz - TR.lz) < 50) { const k = 1 - Math.exp(-dt * 2); TR.vx += ((px - TR.lx) / dt - TR.vx) * k; TR.vz += ((pz - TR.lz) / dt - TR.vz) * k; } TR.lx = px; TR.lz = pz; // player's velocity, smoothed
  const kill = TR_KILL + Math.min(140, Math.hypot(TR.vx, TR.vz) * 3);
  TR.cars = TR.cars.filter(c => c.dest || Math.hypot(c.x - px, c.z - pz) < kill);
  if (window.OEPNV && !(OEPNV.on && OEPNV.bus)) TR.cars = TR.cars.filter(c => !TR_V[c.type].bus); // buses switched off (Runde 91)
  if (TR.trupp) trTrupp(); for (let k = 0; k < 2 && TR.cars.length < TR.max; k++) trSpawn(px, pz);
  TR.fr = (TR.fr || 0) + 1; const G = TR.G, cs = TR.cars, ks = 1 - Math.exp(-dt * 6);
  for (let i = 0; i < cs.length; i++) { const c = cs[i], fx = Math.sin(c.h), fz = Math.cos(c.h);
    // gap to whatever is ahead in the lane: other cars, the player
    // gap = free road between the bumpers (vehicles are 3.9-18 m long)
    let gap = 99, vj = 99, ovw = 0; if (!c.job && c.gp !== undefined && (i + TR.fr) % 2 && c.ga === c.a) { gap = c.gp - c.v * dt; vj = c.gv; ovw = c.go; } else { const dt9 = c.job ? dt : 2 * dt; /* Runde 685: every car looks round every second frame - half the cost */ const look = (ox, oz, lat, j, half) => { const rx = ox - c.x, rz = oz - c.z, al = rx * fx + rz * fz; if (al <= 0 || al > 40) return; if (Math.abs(rx * fz - rz * fx) > lat) return; if (j >= 0) { const o = cs[j], co = Math.sin(o.h) * fx + Math.cos(o.h) * fz; if (o.halt || co < -.5 && !(o.ov > .8 && !(c.ov > .3))) return; /* Runde 685: standing vans are passed on the left (below); a car coming out towards us counts */ if (Math.abs(co) < .5 && j > i) return; } const free = al - c.len / 2 - half; if (free < gap) gap = free; };
    for (let j = 0; j < cs.length; j++) if (j !== i) look(cs[j].x, cs[j].z, 1.6, j, cs[j].len / 2);
    look(px, pz, X.DRV.on && window.HXSTOSS ? 1.95 : 2.2, -1, .5);
    /* Runde 685: the look above is a straight strip - a queue behind a bend was not seen, the cars drove into each other. So also along the
       own way: the same edge and the next one (o.t = metres along it); of two cars at the same place the later in the list waits */
    const eng9 = trSpur(G, c); let gapH = 99; /* to a van standing at the kerb: counts unless it is being passed (below) */
    for (let j = 0; j < cs.length; j++) { const o = cs[j]; if (j === i || Math.abs(o.off - c.off) > 2.4 && Math.min(o.ln, eng9 - 1) !== Math.min(c.ln, eng9 - 1) && !(Math.abs(c.sw || 0) > 1 && o.ln === c.la) && !(Math.abs(o.sw || 0) > 1 && o.la === c.ln) /* the other lane, and nobody on the way over */) continue; let al = -1; if (o.a === c.a && o.b === c.b) al = o.t - c.t; else { for (let k = 5; k < c.ch.length; k += 5) if (c.ch[k] === o.a && c.ch[k + 1] === o.b) { al = c.ch[k + 2] - c.t + o.t; break; } if (al < 0 && c.n >= 0 && o.a === c.b && o.b !== c.a && o.t < o.len / 2 + .5 /* its tail is still on the junction */) al = c.L - c.t + o.t; } if (al < 0 || al > 40 || al === 0 && j > i) continue; al -= (c.len + o.len) / 2; if (o.halt) { if (al < gapH) gapH = al; } else if (al < gap) gap = al; }
    if (window.HXLEBEN) { /* Runde 685: red lights, people on a crossing, buses at a stop, vans and road works in the lane */
      const V = TR_V[c.type]; if (!c.siren) { gap = Math.min(gap, HXLEBEN.frei(c.x, c.z, fx, fz, c.len / 2, c.v)); if (V.bus) gap = Math.min(gap, HXLEBEN.bus(c, fx, fz, dt9)); }
      if (window.OEPNV) for (const o of OEPNV.items) { if (o.rl || Math.sin(o.h) * fx + Math.cos(o.h) * fz < .3) continue; look(o.x, o.z, 1.7, -1, o.len / 2); if (o.len > 8) look(o.x - Math.sin(o.h) * (o.len / 2 - 1), o.z - Math.cos(o.h) * (o.len / 2 - 1), 1.9, -1, 1); /* its tail: in a bend the middle lies beside the own strip */ }
      if (c.job) vj = HXLEBEN.job(c, dt);
      for (const e of HXLEBEN.eng) { if (e.wagen === c || e.fx * fx + e.fz * fz < .7) continue; const rx = e.x - c.x, rz = e.z - c.z, al = rx * fx + rz * fz, r = e.halb + c.len / 2; if (al < -r - 1 || al > 34 + r || Math.abs(-rx * fz + rz * fx - (c.ov || 0)) > 2.3) continue;
        if (!(c.ov > .8) && al > r + 13) continue; let da = false; if (!(c.ov > .8)) for (const o of cs) { if (o === c || o.halt || Math.sin(o.h) * fx + Math.cos(o.h) * fz > -.5) continue; const qx = o.x - c.x, qz = o.z - c.z, a2 = qx * fx + qz * fz; if (o.v < .4 && a2 > al + r + 5) continue; if (a2 > -4 && a2 < al + r + 32 && Math.abs(qx * fz - qz * fx) < 7) { da = true; break; } }
        if (da) gap = Math.min(gap, al - r - 2.5); else { ovw = HXLEBEN.VOR; vj = Math.min(vj, 7); } } }
    if (gapH < gap && !ovw && !(c.ov > .8)) gap = gapH;
    if (c.nl > 1) trWechsel(G, c, gap, cs, dt9);
    gap = trFrei(G, c, gap, dt9, cs);
    if (c.pt === undefined || Math.abs(c.t - c.pt) > 2.5 || c.pe !== c.b) { c.pt = c.t; c.pe = c.b; c.pz = trPark(c, (c.bx - c.ax) / c.L, (c.bz - c.az) / c.L); } c.pk = (c.pk || 0) + Math.max(-1.2 * dt9, Math.min(1.2 * dt9, (c.halt ? 0 : c.pz) - (c.pk || 0))) * Math.min(1, c.v / 4);
    c.ov = c.ov || ovw ? (c.ov || 0) + Math.max(-1.7 * dt9, Math.min(1.7 * dt9, ovw - (c.ov || 0))) * Math.min(1, c.v / 3) : 0; c.ra = c.ra || c.rand ? (c.ra || 0) + Math.max(-dt9, Math.min(dt9, (c.rand || 0) - (c.ra || 0))) * Math.min(1, c.v / 2) : 0;
    /* Runde 567: a level crossing with its lights on - stop at the boom (a car already past it drives on) */
    if (window.HXBUE) for (const s of HXBUE.stops) { const rx = s[0] - c.x, rz = s[1] - c.z, al = rx * fx + rz * fz; if (al <= 0 || al > 70 || Math.abs(rx * fz - rz * fx) > 4.5) continue; const free = al - c.len / 2 - s[2]; if (free > -.5 && free < gap) gap = free; }
    if (window.HXSTOSS) gap = HXSTOSS.platz(c, fx, fz, dt9, gap); /* Runde 717: room for the player */
    c.gp = gap; c.gv = vj; c.go = ovw; c.ga = c.a; }
    let vt = Math.min(c.vmax, Math.max(0, (gap - 2.5) * 1.1)); vt = Math.min(vt, vj); if (window.HXSTOSS) HXSTOSS.wagen(c, dt); if (c.park || c.still > 0) vt = 0; else if (c.dest && c.n < 0) vt = Math.min(vt, 2 + (c.L - c.t) * .6); // parked at the scene / slowing down to it
    if (c.n >= 0) { const nx = G.xs[c.n] - c.bx, nz = G.zs[c.n] - c.bz, co = (nx * (c.bx - c.ax) + nz * (c.bz - c.az)) / ((Math.hypot(nx, nz) || 1) * c.L); if (co < .75) vt = Math.min(vt, 4.5 + (c.L - c.t) * .55); } // slow down before turning
    c.brk = vt < c.v - .4 || (c.v < .6 && vt < 1); // Runde 95: brake lights when slowing down or standing in the queue
    c.sig = 0; if (c.n >= 0 && c.L - c.t < 30) { const nx = G.xs[c.n] - c.bx, nz = G.zs[c.n] - c.bz; let dh = Math.atan2(nx, nz) - Math.atan2(c.bx - c.ax, c.bz - c.az); dh = Math.atan2(Math.sin(dh), Math.cos(dh)); if (Math.abs(dh) > .5) c.sig = dh > 0 ? 1 : 2; } // indicator before a turn (heading grows towards the car's left)
    if (c.halt || c.still > .3) c.sig = 3; else if (c.ov > .1 && ovw && c.ov < ovw - .3) c.sig = 1; else if (Math.abs(c.sw || 0) > .5) c.sig = c.sw > 0 ? 1 : 2;
    c.v += Math.max(-10 * dt, Math.min(3 * dt, vt - c.v)); if (c.v < 0) c.v = 0;
    if (c.dest && !c.park) { const dd = Math.hypot(c.x - c.tx, c.z - c.tz); c.stk = c.v < .4 ? (c.stk || 0) + dt : 0; if ((dd < 16 && c.v < 1.5) || (dd < 45 && c.stk > 4)) { c.park = 1; c.v = 0; c.off = Math.max(c.off, 0) + 1.3; } } // Runde 171: near the place and held up (the player, a queue): park here
    if (c.sw) { if (c.bli > 0) c.bli -= dt; else { const s = Math.min(1.5, .25 + Math.abs(c.sw)) * dt * Math.min(1, c.v / 5); c.sw = Math.abs(c.sw) <= s ? 0 : c.sw - Math.sign(c.sw) * s; } }
    c.t += c.v * dt;
    while (c.t >= c.L) { if (c.n < 0) { if (c.dest) { c.t = c.L; if (!c.park) { c.park = 1; c.v = 0; c.off = Math.max(c.off, 0) + 1.3; } break; } c.dead = 1; break; } // Runde 171: at the scene: park at the kerb
      c.t -= c.L; c.pa = c.a; c.a = c.b; c.b = c.n; trSetEdge(c); c.n = c.path ? (++c.pi + 1 < c.path.length ? c.path[c.pi + 1] : -1) : trNext(c); if (c.spur) trMerk(G, c); }
    if (c.dead) continue;
    const ux = (c.bx - c.ax) / c.L, uz = (c.bz - c.az) / c.L, q9 = trPos(c, ux, uz, (c.ra || 0) + (c.sw || 0) + (c.wi || 0) + (c.st || 0) - Math.max(c.ov || 0, c.pk || 0)), tx = q9[0] + (c.kx || 0), tz = q9[1] + (c.kz || 0); // right of travel = (-uz, ux)
    const ox = c.x, oz = c.z; c.x += (tx - c.x) * ks; c.z += (tz - c.z) * ks;
    if (Math.hypot(c.x - ox, c.z - oz) > .002 && !(c.still > 0) && c.v > .3) { const hh = _posK ? q9[2] : Math.atan2(c.x - ox, c.z - oz); let dh = hh - c.h; dh = Math.atan2(Math.sin(dh), Math.cos(dh)); c.h += dh * Math.min(1, dt * 10); }
    if (c.hx === undefined || Math.abs(c.x - c.hx) + Math.abs(c.z - c.hz) > .8) { // Runde 88: terrainH costs ~0.035 ms (decks, troughs) - height and pitch only every 80 cm
      c.hx = c.x; c.hz = c.z; c.y = trY(c, 0); const hl = Math.max(1.9, c.len / 2 - .8); c.hF = trY(c, hl); c.hB = trY(c, -hl); c.hl = hl; } }
  TR.cars = cs.filter(c => !c.dead);
  if (window.updateOepnv) try { window.updateOepnv(px, pz, TR.vx, TR.vz, dt); } catch (e) { console.warn('oepnv', e); }
  trDraw(); trSiren(px, pz);
  TR.ms += performance.now() - t0; if (++TR.msN >= 60) { TR.msAvg = TR.ms / TR.msN; TR.ms = 0; TR.msN = 0; }
}
const _tq0 = new THREE.Quaternion(), _tsP = new THREE.Vector3(), _tc = new THREE.Color(), _tsZ = new THREE.Vector3(1.15, 1, 2), TR_GLOW = 600, _lv = new THREE.Vector3(), _tm2 = new THREE.Matrix4(), _tp2 = new THREE.Vector3(), _tq2 = new THREE.Quaternion(), _ts2 = new THREE.Vector3();
const _tm3 = new THREE.Matrix4(), _te = new THREE.Euler(), _tm = new THREE.Matrix4(), _tq = new THREE.Quaternion(), _tp = new THREE.Vector3(), _ts = new THREE.Vector3(1, 1, 1);
function trDraw() {
  if (TR_V.length > TR.meshes.length) trFormen();
  const cnt = new Array(TR.meshes.length).fill(0);
  const night = Math.min(1, X.night * 1.4); TR.time += 1 / 60; window.HXFZ.tick(performance.now() / 1000, night);
  if (!TR.beam) { // Runde 98: the same lights as the own car (app.js makeCarLights): two light cones per vehicle and a glow on every lamp
    const geo = new THREE.PlaneGeometry(3.4, 13); geo.rotateX(-Math.PI / 2); geo.translate(0, 0, 6.3);
    TR.beamMat = new THREE.MeshBasicMaterial({ map: X.beamTex(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 });
    TR.beam = new THREE.InstancedMesh(geo, TR.beamMat, 240); TR.beam.frustumCulled = false; TR.beam.count = 0; X.scene.add(TR.beam);
    const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TR_GLOW * 3), 3)); pg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(TR_GLOW * 3), 3));
    TR.glow = new THREE.Points(pg, new THREE.PointsMaterial({ map: X.glowTex(), vertexColors: true, size: 1.25, sizeAttenuation: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    TR.glow.frustumCulled = false; X.scene.add(TR.glow);
    /* Runde 99: blue light at night - a flashing pool of light on the ground under each beacon (in step with the beacon shader:
       on = fract(t * 2.4 + seed + side * .5) >= .5), and for the own emergency vehicle a real point light that lights the walls */
    { const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(.45, 'rgba(255,255,255,.45)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
      const pg = new THREE.PlaneGeometry(1, 1); pg.rotateX(-Math.PI / 2);
      TR.pool = new THREE.InstancedMesh(pg, new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }), 64);
      TR.pool.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(64 * 3), 3); TR.pool.frustumCulled = false; TR.pool.count = 0; X.scene.add(TR.pool);
      TR.siren = { position: new THREE.Vector3(), intensity: 0 }; } } // Runde 102: the blue light is lamp 1 of the per-pixel lamps (app.js hxLamp)
  if ((TR.lampN || 0) < TR_V.length) {
    for (const v of TR_V.slice(TR.lampN || 0)) { // lamp centres per side from the kit geometry (aK 6 head, 7 tail); trailer parts have their own (Runde 140)
      for (const o of [v].concat(v.parts || [])) { const P = o.geo.attributes.position, K = o.geo.attributes.aK, acc = {}; o.lamps = [];
      for (let i = 0; i < P.count; i++) { const k = K.getX(i); if (k !== 6 && k !== 7 && k !== 9) continue; const key = k === 9 ? 'T' : k + (P.getX(i) < 0 ? 'R' : 'L'), a = acc[key] || (acc[key] = [0, 0, 0, 0, -1e9, k]); a[0] += P.getX(i); a[1] += P.getY(i); a[2] += P.getZ(i); a[3]++; a[4] = Math.max(a[4], k !== 7 ? P.getZ(i) : -P.getZ(i)); }
      for (const key in acc) { const a = acc[key]; o.lamps.push({ x: a[0] / a[3], y: a[1] / a[3], z: a[2] / a[3], head: a[5] !== 7, top: a[5] === 9, edge: a[5] !== 7 ? a[4] : -a[4] }); } }
      const P = v.geo.attributes.position, K = v.geo.attributes.aK;
      const bc = {}; v.beacons = []; for (let i = 0; i < P.count; i++) { const k = K.getX(i); if (k !== 2 && k !== 3) continue; const key = k + (P.getX(i) >= 0 ? 'L' : 'R'), a = bc[key] || (bc[key] = [0, 0, 0, 0, k, P.getX(i) >= 0 ? .5 : 0]); a[0] += P.getX(i); a[1] += P.getY(i); a[2] += P.getZ(i); a[3]++; }
      for (const key in bc) { const a = bc[key]; v.beacons.push({ x: a[0] / a[3], y: a[1] / a[3], z: a[2] / a[3], blue: a[4] === 2, ph: a[5] }); } }
    TR.lampN = TR_V.length; }
  const tNow = performance.now() / 1000; let np = 0, sirenAt = null;
  const pools = (v, seed, own) => { if (night < .05 || !v.beacons || !v.beacons.length) return;
    for (const b of v.beacons) { if (np >= 64) break; const on = ((tNow * 2.4 + seed + b.ph) % 1) >= .5 ? 1 : 0;
      _lv.set(b.x * 2.2, .2, b.z); _lv.applyMatrix4(_tm); _tm2.compose(_lv, _tq0, _tsP.set(13, 1, 13)); TR.pool.setMatrixAt(np, _tm2);
      const k = on * night * (own ? .55 : .5); if (b.blue) TR.pool.setColorAt(np, _tc.setRGB(.15 * k, .35 * k, 1 * k)); else TR.pool.setColorAt(np, _tc.setRGB(k, .6 * k, .15 * k)); np++;
      if (own && on && b.blue) { _lv.set(b.x * 2.5, b.y + .6, b.z); _lv.applyMatrix4(_tm); sirenAt = _lv.clone(); } } };
  TR.beamMat.opacity = night * .9; let nb = 0, ng = 0; const gp = TR.glow.geometry.attributes.position, gc = TR.glow.geometry.attributes.color;
  const lights = (v, moving, brk, zug) => { if (night < .05) return; const rot = zug === 2; // _tm: the vehicle's world matrix (v: the variant or one of its parts)
    for (const l of v.lamps) {
      if (l.top && rot) continue;
      if (l.head && !l.top && !rot && nb < 240) { _lv.set(l.x, .12 - 0, l.edge); _lv.applyMatrix4(_tm); _tm.decompose(_tp2, _tq2, _ts2);
        if (zug) { const e = _tm.elements, y1 = X.terrainH(_lv.x + e[8] * 20, _lv.z + e[10] * 20, _lv.y + 1); _te.set(-Math.max(-.12, Math.min(.12, Math.atan2(y1 + .12 - _lv.y, 20))), Math.atan2(e[8], e[10]), 0, 'YXZ'); _tq2.setFromEuler(_te); _tm2.compose(_lv, _tq2, _tsZ); } /* Runde 616: a train lights twice as far, the cone follows the slope of the track */
        else _tm2.compose(_lv, _tq2, _ts); TR.beam.setMatrixAt(nb++, _tm2); }
      if (ng < TR_GLOW) { _lv.set(l.x, l.y, l.z + (l.head ? .12 : -.12)); _lv.applyMatrix4(_tm); gp.setXYZ(ng, _lv.x, _lv.y, _lv.z);
        const k = l.head && !rot ? night * .85 : night * (brk ? 1 : moving ? .55 : .3) + (brk ? .25 : 0); if (l.head && !rot) gc.setXYZ(ng, k, k * .94, k * .78); else gc.setXYZ(ng, k, k * .14, k * .08); ng++; } } };
  const parts = (V, st, slot, iv, col, moving, brk) => { if (!V.pm || !V.pm.length) return; // Runde 140: trailer parts follow the front (HXFZ.artic)
    _tm3.copy(_tm); window.HXFZ.artic(V, st, _tm3, st.hd !== undefined ? (x, z, y) => X.terrainH(x, z, y, st.hd) : X.terrainH, (k, M) => { const q = V.pm[k]; q.setMatrixAt(slot, M); if (window.HXSCHAT) HXSCHAT.dazu('fahr', V.parts[k], M); q.geometry.attributes.iVar.setX(slot, iv);
      if (col) q.geometry.attributes.iCol.setXYZ(slot, col.r, col.g, col.b); else q.geometry.attributes.iCol.setXYZ(slot, -1, 0, 0);
      if (night >= .05 && V.parts[k].lamps.length) { _tm.copy(M); lights(V.parts[k], moving, brk); } }); _tm.copy(_tm3); };
  const SH = window.HXSCHAT; if (SH) SH.los('fahr'); /* Runde 717: ground shadows (autoschatten.js) */
  if (window.OEPNV) for (const o of window.OEPNV.items) { const m = TR.meshes[o.type]; if (!m || cnt[o.type] >= TR_V[o.type].cap || !o.k && o.key && o.key === OEPNV.riding && window.HXEGO && HXEGO.on) continue; // real buses and trains (oepnv.js)
    _te.set(0, o.h, 0, 'YXZ'); _tq.setFromEuler(_te); _tp.set(o.x, o.y, o.z); _tm.compose(_tp, _tq, _ts); m.setMatrixAt(cnt[o.type], _tm); if (SH) SH.dazu('fahr', TR_V[o.type], _tm);
    lights(TR_V[o.type], true, false, o.zl); m.geometry.attributes.iVar.setX(cnt[o.type], (o.zl || 0) * 32); m.geometry.attributes.iCol.setXYZ(cnt[o.type], -1, 0, 0); if (o.st) parts(TR_V[o.type], o.st, cnt[o.type], 0, null, true, false); cnt[o.type]++; }
  for (const c of TR.cars) { const m = TR.meshes[c.type]; if (!m || cnt[c.type] >= TR_V[c.type].cap) continue; const fx = Math.sin(c.h), fz = Math.cos(c.h), hl = Math.max(1.9, c.len / 2 - .8);
    const hF = c.hF !== undefined ? c.hF : c.y, hB = c.hB !== undefined ? c.hB : c.y;
    let nei = 0; if (TR_V[c.type].moto) { let dh = c.h - (c.nh === undefined ? c.h : c.nh); dh = Math.atan2(Math.sin(dh), Math.cos(dh)); c.nh = c.h; c.nei = (c.nei || 0) + (Math.max(-.6, Math.min(.6, -Math.atan(c.v * dh * 60 / 9.8))) - (c.nei || 0)) * .08; nei = c.nei; } /* Runde 712: motorcycles lean into the bend */
    _te.set(-Math.atan2(hF - hB, 2 * hl), c.h, nei, 'YXZ'); _tq.setFromEuler(_te); _tp.set(c.x, (hF + hB) / 2, c.z); _tm.compose(_tp, _tq, _ts); m.setMatrixAt(cnt[c.type], _tm); if (SH) SH.dazu('fahr', TR_V[c.type], _tm);
    lights(TR_V[c.type], c.v > .3, c.brk); if (c.siren) pools(TR_V[c.type], Math.min(c.seed, .999), false);
    const iv = Math.min(c.seed, .999) + (c.siren || c.job && c.job.art === 'muell' ? 2 : 0) + (c.sig === 1 ? 4 : c.sig === 2 ? 8 : c.sig === 3 ? 12 : 0) + (c.brk ? 16 : 0); m.geometry.attributes.iVar.setX(cnt[c.type], iv); const col = c.col; if (col) m.geometry.attributes.iCol.setXYZ(cnt[c.type], col.r, col.g, col.b); else m.geometry.attributes.iCol.setXYZ(cnt[c.type], -1, 0, 0);
    (c.art || (c.art = {})).hd = c.h; parts(TR_V[c.type], c.art, cnt[c.type], iv, col, c.v > .3, c.brk); cnt[c.type]++; }
  for (const o of X.PARKFZ || []) { const V = TR_V[o.v], m = TR.meshes[o.v]; if (!m || cnt[o.v] >= V.cap + 8) continue; const n = cnt[o.v]++; _tm.copy(o.m); m.setMatrixAt(n, _tm); if (SH) SH.dazu('fahr', V, _tm); m.geometry.attributes.iVar.setX(n, -1); if (o.k) m.geometry.attributes.iCol.setXYZ(n, o.c.r, o.c.g, o.c.b); else m.geometry.attributes.iCol.setXYZ(n, -1, 0, 0); // Runde 712: standing motorcycles and vehicles left by the player
    if (V.pm && V.pm.length) { _tm3.copy(_tm); window.HXFZ.artic(V, o.st, _tm3, X.terrainH, (k, M) => { const q = V.pm[k]; q.setMatrixAt(n, M); q.geometry.attributes.iVar.setX(n, -1); if (o.k) q.geometry.attributes.iCol.setXYZ(n, o.c.r, o.c.g, o.c.b); else q.geometry.attributes.iCol.setXYZ(n, -1, 0, 0); }); } }
  { const D = X.DRV; if (D && D.on && D.mesh && D.car && D.car.fz !== undefined && TR_V[D.car.fz] && TR_V[D.car.fz].em) { D.mesh.getMatrixAt(0, _tm); pools(TR_V[D.car.fz], .5, true); } }
  if (SH) SH.fertig('fahr');
  TR.pool.count = np; TR.pool.visible = np > 0; TR.pool.instanceMatrix.needsUpdate = true; TR.pool.instanceColor.needsUpdate = true;
  if (X.HXL) { if (sirenAt) { X.HXL.uHxLP.value[1].copy(sirenAt); X.HXL.uHxLC.value[1].setRGB(.19, .38, 1).multiplyScalar(night * 1.2); } else X.HXL.uHxLC.value[1].setRGB(0, 0, 0); }
  TR.beam.count = night > .05 ? nb : 0; TR.beam.visible = TR.beam.count > 0; TR.beam.instanceMatrix.needsUpdate = true;
  TR.glow.geometry.setDrawRange(0, ng); TR.glow.visible = ng > 0; gp.needsUpdate = true; gc.needsUpdate = true;
  TR.meshes.forEach((m, t) => { for (const q of [m].concat(TR_V[t].pm || [])) { q.count = cnt[t]; q.visible = cnt[t] > 0; q.instanceMatrix.needsUpdate = true; q.geometry.attributes.iCol.needsUpdate = true; q.geometry.attributes.iVar.needsUpdate = true; } });
}
window.updateTraffic = updateTraffic; window.TR = TR; TR.S = TR_S;
