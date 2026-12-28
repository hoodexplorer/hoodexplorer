/* HoodExplorer – Ausbruch (Runde 396). Nutzer: "ganze Zombie-Horden in der Stadt loslassen, die vom Militär verfolgt und eingedämmt werden,
   niedergeschossen, Militär, Polizei"; "Hubschrauber, die mit Suchscheinwerfern leuchten und Soldaten herunterlassen"; "auf dem Handy
   spielbar, im Menü einstellbar".
   Ablauf: Einstellungen → Gore → Ausbruch starten. Etwa 70 m vor der Spielfigur bricht eine Horde aus; sie wächst aus der Quelle und
   steckt Passanten an (wer kann, flieht). Nach wenigen Sekunden fahren Streifenwagen mit Blaulicht über das echte Straßennetz an (der
   Einsatz-Verkehr aus traffic.js), Polizisten steigen aus und schießen. Danach Polizeihubschrauber mit Suchscheinwerfer, Militär
   (Lkw, Radpanzer, Geländewagen, Kampfpanzer) mit Absperrgittern auf einem Ring um die Horde; ein Transporthubschrauber seilt Soldaten
   ab, ein schwerer Transporthubschrauber landet und lässt sie über die Rampe heraus. Der Ring zieht sich mit der Horde zusammen; sind
   alle Zombies erledigt, ist der Ausbruch eingedämmt und die Kräfte ziehen ab. Gebissene Einsatzkräfte werden selbst zu Zombies.
   Leistung: Stärke klein/mittel/groß legt Zombies, Kräfte, Fahrzeuge und Hubschrauber fest (Handy: klein). Zombies und Kräfte sind je
   EINE Sprite-Menge (ein Zeichenaufruf), Fahrzeuge laufen im Verkehr mit, Hubschrauber sind wenige Instanzen, Lichtkegel sind Flächen
   ohne echte Lichtquelle, Mündungsfeuer und Leuchtspur je ein gemeinsamer Puffer; ferne Zombies rechnen seltener. */
(() => {
  'use strict';
  const X = window.HXTR; if (!X || !window.THREE || !window.HXFS || !window.HXFZ) return;
  const T = THREE, FS = window.HXFS, PHONE = matchMedia('(pointer:coarse)').matches;
  const STUFEN = {
    klein: { z: 70, pol: 3, mil: 3, sold: 14, heli: 2, zv: 5 },
    mittel: { z: 130, pol: 4, mil: 5, sold: 24, heli: 3, zv: 7 },
    gross: { z: 220, pol: 6, mil: 7, sold: 40, heli: 3, zv: 9 } };
  const A = { on: false, list: [], units: [], helis: [], cars: [], sperren: [], t: 0, cx: 0, cz: 0, R: 0, hr: 0, peak: 0, killed: 0, lost: 0, state: '', stufe: 'mittel' };
  try { A.stufe = localStorage.getItem('hx.ausbruchStufe') || (PHONE ? 'klein' : 'mittel'); } catch (e) { }
  const rr = (a, b) => a + (b - a) * Math.random(), pick = a => a[(Math.random() * a.length) | 0];
  const free = (x, z) => !X.buildingAt(x, z) && !X.waterAt(x, z) && !(X.inPool && X.inPool(x, z));
  const S = () => STUFEN[A.stufe] || STUFEN.mittel;
  function freeNear(x, z, rmax) { if (free(x, z)) return [x, z]; for (let r = 1.5; r <= rmax; r += 1.5) for (let k = 0; k < 8; k++) { const a = k * .785 + r, xx = x + Math.sin(a) * r, zz = z + Math.cos(a) * r; if (free(xx, zz)) return [xx, zz]; } return null; }
  function openAround(x, z, r) { if (!free(x, z)) return false; for (let k = 0; k < 8; k++) for (const d of [r * .5, r]) { const a = k * .785; if (X.buildingAt(x + Math.sin(a) * d, z + Math.cos(a) * d)) return false; } return true; }

  /* ---------------- figures: zombies and the forces, one sprite crowd each ---------------- */
  let ZC = null, UC = null, NZV = 0;
  function buildCrowds() {
    const s = S(), sd = (Date.now() % 99991) + 11, L = []; NZV = s.zv;
    for (let v = 0; v < NZV; v++) { const b = FS.passant(sd + v * 53), art = v % 2 ? 'zombie' : 'zombie2'; L.push({ r: b.r, kl: FS.zombie(b.kl, v + 1, 'gruen'), art, stand: art }); }
    ZC = FS.crowd(L, STUFEN.gross.z + 20, X.scene);
    const U = [];
    for (let v = 0; v < 5; v++) { const b = FS.beruf(v < 2 ? 'Polizei' : 'Soldat', FS.rng(sd * 3 + v * 71)); b.kl.gewehr = '#1c1d1a'; if (v < 2) { delete b.kl.rucksack; } U.push({ r: b.r, kl: b.kl, art: 'zielen', stand: 'anschlag' }); }
    UC = FS.crowd(U, 90, X.scene); }

  /* ---------------- zombies ---------------- */
  function addZombie(x, z, fast) { if (A.list.length >= S().z) return null; const y = X.terrainH(x, z); if (!isFinite(y)) return null;
    const p = { x, z, y, h: Math.random() * 6.283, v: rr(.35, .7), chase: fast ? rr(2.4, 3.1) : rr(.95, 1.7), var: (Math.random() * NZV) | 0, step: Math.random() * 4, turn: rr(1, 4), hy: 1, hx: x, hz: z, wob: Math.random() * 6, own: A, tt: Math.random() * .5, tg: null, far: 0 };
    A.list.push(p); A.peak = Math.max(A.peak, A.list.length); return p; }
  function burst(p, vx, vz) { if (p.tod) return window.HXZAUBER.zerfall(p); /* Runde 617 */ if (window.HXGORE && HXGORE.burst && ZC) HXGORE.burst({ x: p.x, y: p.y, z: p.z, var: 0, cols: ZC.cols[p.var % ZC.cols.length], blut: .55 }, vx, vz, 9); }
  A.shot = (p, vx, vz) => { const i = A.list.indexOf(p); if (i < 0) return; A.list.splice(i, 1); A.killed++; window.HXSTAT && HXSTAT.add('zombies'); burst(p, vx, vz); };
  function retarget(p) { const P = X.P, D = X.DRV; let best = null, bd = 1e9;
    if (!D.on && P.placed) { const d = Math.hypot(P.x - p.x, P.z - p.z); if (d < 35) { bd = d; best = { k: 'p', o: P }; } }
    for (const u of A.units) { if (u.rope) continue; const d = Math.hypot(u.x - p.x, u.z - p.z); if (d < 30 && d < bd) { bd = d; best = { k: 'u', o: u }; } }
    const PS = window.HXPASS; if (PS && PS.list) for (const q of PS.list) { const d = Math.hypot(q.x - p.x, q.z - p.z); if (d < 22 && d < bd) { bd = d; best = { k: 'q', o: q }; } }
    p.tg = best; }
  function zStep(p, dt) {
    if (p.stun && p.stun > performance.now()) return; /* Runde 573: sword */
    if ((p.tt -= dt) < 0) { p.tt = .45 + Math.random() * .2; retarget(p); }
    let sp = p.v, tg = p.tg;
    if (tg && tg.k === 'q' && window.HXPASS && HXPASS.list.indexOf(tg.o) < 0) tg = p.tg = null;
    if (tg && tg.k === 'u' && A.units.indexOf(tg.o) < 0) tg = p.tg = null;
    if (tg) { const dx = tg.o.x - p.x, dz = tg.o.z - p.z, d = Math.hypot(dx, dz); let dh = Math.atan2(dx, dz) - p.h; dh = Math.atan2(Math.sin(dh), Math.cos(dh)); p.h += dh * Math.min(1, dt * 3); sp = d > 1.0 ? p.chase : 0;
      if (d < .9 && tg.k === 'q') { const PS = window.HXPASS, i = PS.list.indexOf(tg.o); if (i >= 0) { PS.list.splice(i, 1); addZombie(tg.o.x, tg.o.z, Math.random() < .2); } p.tg = null; } }
    else { if ((p.turn -= dt) < 0) { p.turn = rr(2, 6); const away = Math.atan2(p.x - A.cx, p.z - A.cz); p.h = away + rr(-1.4, 1.4); } } /* wander, drifting away from the source: the horde spreads */
    p.wob += dt * 2.2; const hh = p.h + Math.sin(p.wob) * .22, nx = p.x + Math.sin(hh) * sp * dt, nz = p.z + Math.cos(hh) * sp * dt;
    if (sp > 0 && !free(nx, nz)) { p.h += rr(1.5, 3); p.turn = rr(1, 3); return; }
    p.step += Math.hypot(nx - p.x, nz - p.z) / .32; p.x = nx; p.z = nz;
    if (Math.abs(nx - p.hx) + Math.abs(nz - p.hz) > 1) { p.hx = nx; p.hz = nz; p.y = X.terrainH(nx, nz, p.y + 1); } }
  /* passers-by near the horde run away (the same flight as in gore.js) */
  function scare() { const PS = window.HXPASS; if (!PS || !PS.list) return;
    for (const q of PS.list) { if (q.fleeing) continue; let near = null, nd = 18; for (const p of A.list) { const d = Math.hypot(p.x - q.x, p.z - q.z); if (d < nd) { nd = d; near = p; } }
      if (near) { q.fleeing = 1; q.fled = 1; Object.assign(q, { free: true, h: Math.atan2(q.x - near.x, q.z - near.z), v: 3.2 + Math.random() * 1.4, sx: q.x, sz: q.z, stop: 12 + Math.random() * 8, wait: 0 }); } } }
  /* hit by the player's car (as zombies.js) */
  function carHits() { const D = X.DRV, V = X.DV; if (!D.on || !D.car || !A.list.length) return;
    const sp = Math.hypot(V.vx, V.vz), fx = Math.sin(V.h), fz = Math.cos(V.h), rx = Math.cos(V.h), rz = -Math.sin(V.h), L = D.car.len / 2 + .6, W = 1.3;
    for (let i = A.list.length - 1; i >= 0; i--) { const p = A.list[i], dx = p.x - V.x, dz = p.z - V.z; if (dx * dx + dz * dz > 400 || Math.abs(p.y - V.y) > 2) continue;
      const al = dx * fx + dz * fz, la = dx * rx + dz * rz; if (Math.abs(al) >= L || Math.abs(la) >= W) continue;
      if (sp >= 2.5) { A.list.splice(i, 1); A.killed++; window.HXSTAT && HXSTAT.add('zombies'); burst(p, V.vx, V.vz); continue; }
      if (sp > .3) { const na = (al >= 0 ? 1 : -1) * (L + .15); p.x = V.x + fx * na + rx * la; p.z = V.z + fz * na + rz * la; p.hx = 1e9; } } }

  /* ---------------- the forces on foot ---------------- */
  function addUnit(kind, x, z, ang, extra) { const n = A.units.filter(u => u.kind === 'sold').length; if (kind === 'sold' && n >= S().sold) return null;
    const y = X.terrainH(x, z), u = Object.assign({ kind, x, z, y, h: 0, var: kind === 'pol' ? (Math.random() * 2) | 0 : 2 + ((Math.random() * 3) | 0), step: 0, stand: true, ang, off: 0, gx: x, gz: z, cd: rr(.5, 1.5), hp: 1, hy: 1, hx: x, hz: z }, extra || {});
    A.units.push(u); return u; }
  function goalOf(u) { if (u.kind === 'pol' && u.car) return; /* police stay at their car */
    const a = u.ang + u.off / Math.max(20, A.R), gx = A.cx + Math.sin(a) * A.R, gz = A.cz + Math.cos(a) * A.R, f = freeNear(gx, gz, 12); if (f) { u.gx = f[0]; u.gz = f[1]; } }
  function los(x0, z0, x1, z1) { const d = Math.hypot(x1 - x0, z1 - z0); for (let s = 1.5; s < d - 1; s += 2) if (X.buildingAt(x0 + (x1 - x0) * s / d, z0 + (z1 - z0) * s / d)) return false; return true; }
  function uStep(u, dt) {
    if (u.rope) { const r = u.rope; r.t += dt; const k = Math.min(1, r.t / 2.2); u.y = r.y0 + (r.y1 - r.y0) * k; u.stand = true; if (k >= 1) { u.rope = null; u.hy = 0; } return; }
    if (u.leave) { const dx = u.leave[0] - u.x, dz = u.leave[1] - u.z, d = Math.hypot(dx, dz); if (d < 1.2) { u.dead = 1; return; } u.h = Math.atan2(dx, dz); const v = Math.min(d, 2.6 * dt); u.x += dx / d * v; u.z += dz / d * v; u.step += v / .32; u.stand = false; }
    else { /* shoot first, walk when nothing is in reach */
      let tg = null, td = u.kind === 'pol' ? 32 : 46; for (const p of A.list) { const d = Math.hypot(p.x - u.x, p.z - u.z); if (d < td) { td = d; tg = p; } }
      if (tg && td < 1.0) { u.hp -= dt * (u.kind === 'pol' ? .7 : .45); if (u.hp <= 0) { u.dead = 2; return; } }
      if ((u.cd -= dt) <= 0 && tg) { u.cd = (u.kind === 'pol' ? .95 : .55) * rr(.8, 1.3);
        if (los(u.x, u.z, tg.x, tg.z)) { u.h = Math.atan2(tg.x - u.x, tg.z - u.z); fire(u, tg, td); } }
      if (u.kind === 'pol' && (!tg || td > 20) && A.list.length) { const cx = A.cx - u.x, cz = A.cz - u.z, cd = Math.hypot(cx, cz) || 1; if (cd > 8) { u.gx = u.x + cx / cd * 2; u.gz = u.z + cz / cd * 2; } } /* police close in until the horde is in reach */
      const dx = u.gx - u.x, dz = u.gz - u.z, d = Math.hypot(dx, dz), busy = tg && td < 14;
      if (d > .8 && !busy) { const v = Math.min(d, (d > 10 ? 3.2 : 1.6) * dt), nx = u.x + dx / d * v, nz = u.z + dz / d * v; if (free(nx, nz) || !free(u.x, u.z)) { u.x = nx; u.z = nz; } else { u.gx = u.x; u.gz = u.z; }
        if (!tg || td > 14) u.h = Math.atan2(dx, dz); u.step += v / .32; u.stand = false; } else u.stand = true; }
    if (Math.abs(u.x - u.hx) + Math.abs(u.z - u.hz) > 1 || !u.hy) { u.hx = u.x; u.hz = u.z; u.y = X.terrainH(u.x, u.z, u.y + 1); u.hy = 1; } }
  function fire(u, p, d) { const hit = Math.random() < (u.kind === 'pol' ? .42 : .58) - d / 140, fx = (p.x - u.x) / d, fz = (p.z - u.z) / d;
    const mx = u.x + fx * .7, my = u.y + 1.3, mz = u.z + fz * .7; flash(mx, my, mz);
    if (hit) { tracer(mx, my, mz, p.x, p.y + 1.0, p.z); p.treffer = (p.treffer || 0) + 1; if (p.treffer >= 2 || Math.random() < .45) A.shot(p, fx * 9, fz * 9); else { p.x += fx * .4; p.z += fz * .4; } }
    else tracer(mx, my, mz, p.x + rr(-2, 2), p.y + rr(.3, 2.2), p.z + rr(-2, 2));
    bang(u.x, u.z); }

  /* ---------------- tracers and muzzle flashes: one buffer each ---------------- */
  const NT = 48, tPos = new Float32Array(NT * 6), tLife = new Float32Array(NT), tGeo = new T.BufferGeometry(); tGeo.setAttribute('position', new T.BufferAttribute(tPos, 3));
  const TRC = new T.LineSegments(tGeo, new T.LineBasicMaterial({ color: 0xffe2a0, transparent: true, opacity: .85, blending: T.AdditiveBlending, depthWrite: false })); TRC.frustumCulled = false;
  const NF = 32, fPos = new Float32Array(NF * 3), fLife = new Float32Array(NF), fGeo = new T.BufferGeometry(); fGeo.setAttribute('position', new T.BufferAttribute(fPos, 3));
  const FLA = new T.Points(fGeo, new T.PointsMaterial({ color: 0xffd070, size: .9, sizeAttenuation: true, transparent: true, blending: T.AdditiveBlending, depthWrite: false, map: X.glowTex ? X.glowTex() : null })); FLA.frustumCulled = false;
  let ti = 0, fi = 0;
  function tracer(x0, y0, z0, x1, y1, z1) { const o = ti * 6; tPos[o] = x0; tPos[o + 1] = y0; tPos[o + 2] = z0; tPos[o + 3] = x1; tPos[o + 4] = y1; tPos[o + 5] = z1; tLife[ti] = .07; ti = (ti + 1) % NT; }
  function flash(x, y, z) { fPos[fi * 3] = x; fPos[fi * 3 + 1] = y; fPos[fi * 3 + 2] = z; fLife[fi] = .06; fi = (fi + 1) % NF; }
  function fxStep(dt) { for (let i = 0; i < NT; i++) if (tLife[i] > 0 && (tLife[i] -= dt) <= 0) tPos.fill(0, i * 6, i * 6 + 6);
    for (let i = 0; i < NF; i++) if (fLife[i] > 0 && (fLife[i] -= dt) <= 0) { fPos[i * 3 + 1] = -1e4; }
    tGeo.attributes.position.needsUpdate = true; fGeo.attributes.position.needsUpdate = true; }

  /* ---------------- vehicles: emergency runs of the traffic (traffic.js), barriers ---------------- */
  function dispatch(id, ang, R, kind) { const TR = window.TR, x = A.cx + Math.sin(ang) * R, z = A.cz + Math.cos(ang) * R;
    const e = { id, ang, R, kind, c: null, tries: 0, done: false, x, z, t: 0 }; A.cars.push(e); return e; }
  function carStep(e, dt) { const TR = window.TR; e.t += dt; if (e.done) return;
    if (!e.c) { if ((e.tries === 0 || e.t > e.tries * 2) && TR && TR.on && TR.G && TR.dispatch) { e.tries++; e.c = TR.dispatch(e.x, e.z, e.id); if (e.c && e.kind === 'mil') e.c.siren = false; }
      if (!e.c && (e.t > 22 || !TR || !TR.on)) arrive(e, e.x, e.z, Math.atan2(A.cx - e.x, A.cz - e.z), true); return; }
    if (TR.cars.indexOf(e.c) < 0) { e.c = null; return; }
    if (e.c.park) arrive(e, e.c.x, e.c.z, e.c.h, false); }
  const MANN = { polKombi: 2, polSuv: 2, polBulli: 3, milLkw: 6, milBoxer: 4, milWolf: 2, milPanzer: 0 };
  function arrive(e, x, z, h, foot) { e.done = true; const dx = A.cx - x, dz = A.cz - z, d = Math.hypot(dx, dz) || 1, fx = dx / d, fz = dz / d, rx = fz, rz = -fx;
    const n = MANN[e.id] || 2;
    if (e.kind === 'pol') for (let k = 0; k < n; k++) { const s = (k - (n - 1) / 2) * 1.6, f = freeNear(x + fx * 2.5 + rx * s, z + fz * 2.5 + rz * s, 6); if (!f) continue;
        const u = addUnit('pol', foot ? f[0] - fx * 30 : x + rx * s * .5, foot ? f[1] - fz * 30 : z + rz * s * .5, Math.atan2(-dx, -dz)); if (u) { u.car = e; u.gx = f[0]; u.gz = f[1]; } }
    else { const ang = Math.atan2(x - A.cx, z - A.cz); for (let k = 0; k < n; k++) { const u = addUnit('sold', x + rx * rr(-1, 1) - fx * (foot ? 30 : 1), z + rz * rr(-1, 1) - fz * (foot ? 30 : 1), ang); if (u) u.off = (k - (n - 1) / 2) * 2.4; }
      const s = freeNear(x + fx * 6, z + fz * 6, 4); if (s && e.id !== 'milPanzer') A.sperren.push({ x: s[0], z: s[1], y: X.terrainH(s[0], s[1]), h: Math.atan2(fx, fz) }); }
    for (const u of A.units) goalOf(u); }
  let SP = null; /* barriers: one instanced mesh of the kit's barrier */
  function drawSperren() { if (!SP) { const v = HXFZ.build()[HXFZ.index('sperre')]; if (!v) return; const g = v.geo.clone(), n = 16; g.setAttribute('iCol', new T.InstancedBufferAttribute(new Float32Array(n * 3).fill(-1), 3));
      const iv = new Float32Array(n); for (let i = 0; i < n; i++) iv[i] = 2 + i * .13 % 1; g.setAttribute('iVar', new T.InstancedBufferAttribute(iv, 1)); SP = new T.InstancedMesh(g, HXFZ.material, n); SP.frustumCulled = false; X.scene.add(SP); }
    const m = new T.Matrix4(), q = new T.Quaternion(), e = new T.Euler(), one = new T.Vector3(1, 1, 1), p = new T.Vector3(); let n = 0;
    for (const s of A.sperren) { if (n >= 16) break; e.set(0, s.h, 0); q.setFromEuler(e); p.set(s.x, s.y, s.z); m.compose(p, q, one); SP.setMatrixAt(n++, m); }
    SP.count = n; SP.instanceMatrix.needsUpdate = true; }

  /* ---------------- helicopters ---------------- */
  let HMAT = null; const coneMat = new T.ShaderMaterial({ transparent: true, depthWrite: false, blending: T.AdditiveBlending, side: T.DoubleSide, uniforms: { uA: { value: 0 } },
    vertexShader: 'varying float vT; varying vec3 vN; varying vec3 vV; void main(){ vT = -position.y; vec4 mv = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix*mv; }',
    fragmentShader: 'uniform float uA; varying float vT; varying vec3 vN; varying vec3 vV; void main(){ float e = abs(dot(vN, vV)); float a = (0.12 + 0.5 * vT) * pow(e, 1.5) * uA; gl_FragColor = vec4(vec3(1.0,0.96,0.82)*a, 1.0); }' });
  const coneGeo = (() => { const g = new T.CylinderGeometry(.02, 1, 1, 16, 1, true); g.translate(0, -.5, 0); return g; })(), spotGeo = (() => { const g = new T.CircleGeometry(1, 24); g.rotateX(-Math.PI / 2); return g; })();
  const spotMat = new T.MeshBasicMaterial({ color: 0xfff0c0, transparent: true, depthWrite: false, blending: T.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -4, map: X.glowTex ? X.glowTex() : null });
  const ropeGeo = new T.BufferGeometry(); ropeGeo.setAttribute('position', new T.BufferAttribute(new Float32Array(12), 3));
  const ROPE = new T.LineSegments(ropeGeo, new T.LineBasicMaterial({ color: 0x24221c })); ROPE.frustumCulled = false; ROPE.visible = false;
  function inst(geo) { const g = geo.clone(); g.setAttribute('iCol', new T.InstancedBufferAttribute(Float32Array.from([-1, 0, 0]), 3)); g.setAttribute('iVar', new T.InstancedBufferAttribute(new Float32Array([.5]), 1));
    const m = new T.InstancedMesh(g, HMAT, 1); m.frustumCulled = false; m.instanceMatrix.setUsage(T.DynamicDrawUsage); X.scene.add(m); return m; }
  function addHeli(id, job) { const v = HXFZ.build()[HXFZ.index(id)]; if (!v || !v.rot) return null;
    if (!HMAT) { HMAT = HXFZ.material.clone(); HMAT.onBeforeCompile = HXFZ.material.onBeforeCompile; HMAT.emissive = new T.Color(0, 0, 0); }
    const a = Math.random() * 6.283, x = A.cx + Math.sin(a) * 380, z = A.cz + Math.cos(a) * 380, y = X.terrainH(x, z);
    const h = { id, v, job, x, z, y: (isFinite(y) ? y : 0) + 70, h: a + Math.PI, vx: 0, vz: 0, spin: 0, t: 0, mode: 'fly', tx: A.cx, tz: A.cz, alt: 40, drop: 0, dropT: 0, lx: A.cx, lz: A.cz,
      body: inst(v.geo), rot: v.rot.map(r => inst(r.geo)), cone: new T.Mesh(coneGeo, coneMat), spot: new T.Mesh(spotGeo, spotMat) };
    h.cone.frustumCulled = h.spot.frustumCulled = false; X.scene.add(h.cone); X.scene.add(h.spot); A.helis.push(h); return h; }
  function dropHeli(h) { for (const m of [h.body].concat(h.rot)) { X.scene.remove(m); m.geometry.dispose(); } X.scene.remove(h.cone); X.scene.remove(h.spot); }
  const _m = new T.Matrix4(), _r = new T.Matrix4(), _q = new T.Quaternion(), _e = new T.Euler(), _p = new T.Vector3(), _one = new T.Vector3(1, 1, 1), _v = new T.Vector3(), _d = new T.Vector3(), DOWN = new T.Vector3(0, -1, 0);
  function heliStep(h, dt) { h.t += dt;
    const gy = X.terrainH(h.x, h.z); let ty = (isFinite(gy) ? gy : h.y - h.alt) + h.alt, maxV = 17;
    if (h.mode === 'orbit') { h.oa = (h.oa || 0) + dt * .13; const r = Math.max(35, A.hr + 12); h.tx = A.cx + Math.sin(h.oa) * r; h.tz = A.cz + Math.cos(h.oa) * r; maxV = 9; }
    const dx = h.tx - h.x, dz = h.tz - h.z, d = Math.hypot(dx, dz);
    if (h.mode === 'fly' && d < 6) { h.mode = h.job === 'pol' ? 'orbit' : h.job === 'seil' ? 'hover' : 'land'; h.t = 0; }
    if (h.mode === 'land') { const g2 = X.terrainH(h.x, h.z); ty = g2; if (h.y - g2 < .15) { h.mode = 'ground'; h.t = 0; } }
    if (h.mode === 'ground') { ty = X.terrainH(h.x, h.z); if (h.t > .8 && h.drop < 8 && h.t > h.dropT) { h.dropT = h.t + .5; h.drop++; const v = h.v.door, c = Math.cos(h.h), s = Math.sin(h.h);
        const x = h.x + v.x * c + v.z * s, z = h.z - v.x * s + v.z * c, f = freeNear(x, z, 4); if (f) addUnit('sold', f[0], f[1], Math.atan2(h.x - A.cx, h.z - A.cz), { off: (h.drop - 4.5) * 2.2 }); goalOfAll(); }
      if (h.drop >= 8 && h.t > 7) leaveHeli(h); }
    if (h.mode === 'hover') { if (h.drop < 6 && h.t > h.dropT + 1.4) { h.dropT = h.t; h.drop++; const v = h.v.door, c = Math.cos(h.h), s = Math.sin(h.h);
        const x = h.x + v.x * c + v.z * s, z = h.z - v.x * s + v.z * c, g3 = X.terrainH(x, z); const u = addUnit('sold', x, z, Math.atan2(h.x - A.cx, h.z - A.cz), { off: (h.drop - 3.5) * 2.4, rope: { t: 0, y0: h.y + v.y, y1: g3 } }); if (u) u.y = h.y + v.y; }
      if (h.drop >= 6 && h.t > h.dropT + 3) leaveHeli(h); }
    if (h.mode === 'leave' && Math.hypot(h.x - X.P.x, h.z - X.P.z) > 480) { h.dead = 1; return; }
    /* motion: towards the target, slowing down near it; height eases to ground + alt */
    const want = h.mode === 'ground' ? 0 : Math.min(maxV, d * .5), wx = d > .01 ? dx / d * want : 0, wz = d > .01 ? dz / d * want : 0;
    h.vx += (wx - h.vx) * Math.min(1, dt * .8); h.vz += (wz - h.vz) * Math.min(1, dt * .8); h.x += h.vx * dt; h.z += h.vz * dt;
    h.y += (ty - h.y) * Math.min(1, dt * (h.mode === 'land' ? .7 : .5)); if (h.mode === 'land' && Math.abs(ty - h.y) < 2) h.y = Math.max(ty, h.y - dt * 1.2);
    const sp = Math.hypot(h.vx, h.vz); if (sp > 1.5 && h.mode !== 'orbit') { let dh = Math.atan2(h.vx, h.vz) - h.h; dh = Math.atan2(Math.sin(dh), Math.cos(dh)); h.h += dh * Math.min(1, dt * 1.2); }
    if (h.mode === 'orbit') { let dh = Math.atan2(A.cx - h.x, A.cz - h.z) + .9 - h.h; dh = Math.atan2(Math.sin(dh), Math.cos(dh)); h.h += dh * Math.min(1, dt); }
    if (h.mode !== 'ground') h.spin += dt * 17;
    else h.spin += dt * (h.t > 5 ? 17 : 10);
    _e.set(Math.min(.22, sp * .013), h.h, 0, 'YXZ'); _q.setFromEuler(_e); _p.set(h.x, h.y, h.z); _m.compose(_p, _q, _one); h.body.setMatrixAt(0, _m); h.body.instanceMatrix.needsUpdate = true;
    h.v.rot.forEach((r, i) => { _r.makeTranslation(r.x, r.y, r.z); _v.set(0, 0, 0); const a = h.spin * (r.axis === 'x' ? 2.6 : 1) * (r.dir || 1); const R = new T.Matrix4(); if (r.axis === 'x') R.makeRotationX(a); else R.makeRotationY(a);
      const M = _m.clone().multiply(_r).multiply(R); h.rot[i].setMatrixAt(0, M); h.rot[i].instanceMatrix.needsUpdate = true; });
    /* searchlight: police at the horde, the others at the ground ahead */
    const L = _v.set(h.v.lamp.x, h.v.lamp.y, h.v.lamp.z).applyMatrix4(_m); let gx, gz;
    if (h.job === 'pol' && A.list.length) { let sx = 0, sz = 0, n = 0; for (let i = 0; i < A.list.length; i += 3) { sx += A.list[i].x; sz += A.list[i].z; n++; } gx = sx / n + Math.sin(h.t * .7) * 9; gz = sz / n + Math.cos(h.t * .53) * 9; }
    else { gx = h.x + Math.sin(h.h) * 18 + Math.sin(h.t * .6) * 5; gz = h.z + Math.cos(h.h) * 18; }
    h.lx += (gx - h.lx) * Math.min(1, dt * 1.5); h.lz += (gz - h.lz) * Math.min(1, dt * 1.5); const ly = X.terrainH(h.lx, h.lz);
    _d.set(h.lx - L.x, (isFinite(ly) ? ly : L.y - 30) - L.y, h.lz - L.z); const len = _d.length(), rad = len * .13; h.cone.visible = h.spot.visible = coneMat.uniforms.uA.value > .02 && len > 3 && h.mode !== 'ground';
    h.cone.position.copy(L); h.cone.quaternion.setFromUnitVectors(DOWN, _d.normalize()); h.cone.scale.set(rad, len, rad);
    h.spot.position.set(h.lx, (isFinite(ly) ? ly : 0) + .3, h.lz); h.spot.scale.setScalar(rad * 1.2); h.spot.material.opacity = coneMat.uniforms.uA.value / FLK.cone * FLK.spot; }
  function leaveHeli(h) { h.mode = 'leave'; h.alt = 60; const a = Math.atan2(h.x - A.cx, h.z - A.cz); h.tx = A.cx + Math.sin(a) * 700; h.tz = A.cz + Math.cos(a) * 700; }
  function goalOfAll() { for (const u of A.units) goalOf(u); }
  function lz() { /* a landing place: open ground (no house within 12 m) on or just outside the ring */
    for (let k = 0; k < 80; k++) { const a = Math.random() * 6.283, d = A.R + rr(5, 45), x = A.cx + Math.sin(a) * d, z = A.cz + Math.cos(a) * d; if (openAround(x, z, 13)) return [x, z]; } return null; }
  function hoverPt() { for (let k = 0; k < 60; k++) { const a = Math.random() * 6.283, d = A.R + rr(0, 15), x = A.cx + Math.sin(a) * d, z = A.cz + Math.cos(a) * d; if (openAround(x, z, 5)) return [x, z]; } return [A.cx + A.R, A.cz]; }

  /* ---------------- sound: gunfire and rotors (category "Einsatz") ---------------- */
  let AC = null, NB = null, lastBang = 0, rotor = null;
  function audio() { if (AC) return AC; try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return null; }
    NB = AC.createBuffer(1, AC.sampleRate, AC.sampleRate); const d = NB.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; return AC; }
  const out = () => window.HXSND ? HXSND.node(AC, 'einsatz') : AC.destination;
  function bang(x, z) { if (!AC || AC.state !== 'running') return; const now = AC.currentTime; if (now - lastBang < .05) return; const P = X.DRV.on ? X.DV : X.P, d = Math.hypot(x - P.x, z - P.z); if (d > 260) return; if (window.HXSND && HXSND.voice && !HXSND.voice('einsatz', .25)) return; lastBang = now;
    const vol = Math.min(.5, 14 / (d + 10)), n = AC.createBufferSource(), f = AC.createBiquadFilter(), g = AC.createGain(); n.buffer = NB; n.playbackRate.value = rr(.8, 1.1);
    f.type = 'lowpass'; f.frequency.value = d < 60 ? 2600 : 1100; g.gain.setValueAtTime(vol, now); g.gain.exponentialRampToValueAtTime(.001, now + .16 + d / 900);
    n.connect(f); f.connect(g); g.connect(out()); n.start(now, Math.random() * .5, .4); }
  function rotorSound() { if (!AC) return; const P = X.DRV.on ? X.DV : X.P; let bd = 1e9; for (const h of A.helis) bd = Math.min(bd, Math.hypot(h.x - P.x, h.z - P.z, h.y - P.y));
    if (!rotor && bd < 600) { const n = AC.createBufferSource(), f = AC.createBiquadFilter(), am = AC.createGain(), g = AC.createGain(), lfo = AC.createOscillator(), lg = AC.createGain();
      n.buffer = NB; n.loop = true; f.type = 'lowpass'; f.frequency.value = 320; am.gain.value = .5; lfo.type = 'square'; lfo.frequency.value = 15; lg.gain.value = .45; lfo.connect(lg); lg.connect(am.gain);
      g.gain.value = 0; n.connect(f); f.connect(am); am.connect(g); g.connect(out()); n.start(); lfo.start(); rotor = { n, lfo, g }; }
    if (rotor) { rotor.g.gain.setTargetAtTime(bd < 600 ? Math.min(.6, 30 / (bd + 20)) : 0, AC.currentTime, .3); if (!A.helis.length) { try { rotor.n.stop(); rotor.lfo.stop(); } catch (e) { } rotor = null; } } }

  /* ---------------- status badge, map ---------------- */
  const badge = document.createElement('div'); badge.id = 'ausbruchStatus';
  badge.style.cssText = 'position:fixed;left:calc(14px + env(safe-area-inset-left,0px));top:calc(132px + env(safe-area-inset-top,0px));z-index:5;padding:4px 10px;border-radius:12px;background:rgba(40,12,12,.86);color:#ffd0c0;font:600 12px/1.45 sans-serif;pointer-events:none;display:none;max-width:70vw';
  document.body.appendChild(badge);
  function showStatus() { if (!A.on) { badge.style.display = 'none'; return; } badge.style.display = 'block';
    const pol = A.units.filter(u => u.kind === 'pol').length, so = A.units.length - pol;
    badge.innerHTML = '<b>' + (A.state || 'Ausbruch') + '</b><br>Zombies ' + A.list.length + ' · erledigt ' + A.killed + (pol ? ' · Polizei ' + pol : '') + (so ? ' · Soldaten ' + so : '') + (A.lost ? ' · gebissen ' + A.lost : ''); }
  A.drawMini = (g, MS) => { g.save(); g.fillStyle = 'rgba(210,30,30,.28)'; g.beginPath(); g.arc(A.cx * MS, A.cz * MS, Math.max(8, A.hr) * MS, 0, 7); g.fill();
    if (A.mil) { g.strokeStyle = 'rgba(220,30,30,.9)'; g.lineWidth = 2; g.setLineDash([5, 4]); g.beginPath(); g.arc(A.cx * MS, A.cz * MS, A.R * MS, 0, 7); g.stroke(); g.setLineDash([]); }
    g.fillStyle = '#c81e1e'; for (let i = 0; i < A.list.length; i += 2) { const p = A.list[i]; g.fillRect(p.x * MS - 1, p.z * MS - 1, 2, 2); } g.restore(); };
  A.drawBig = (g, toScr, d) => { const [x, y] = toScr(A.cx, A.cz), [x2, y2] = toScr(A.cx + 1, A.cz), k = Math.hypot(x2 - x, y2 - y); g.save();
    g.fillStyle = 'rgba(210,30,30,.25)'; g.beginPath(); g.arc(x, y, Math.max(8, A.hr) * k, 0, 7); g.fill();
    if (A.mil) { g.strokeStyle = 'rgba(220,30,30,.95)'; g.lineWidth = 2.5 * d; g.setLineDash([8 * d, 6 * d]); g.beginPath(); g.arc(x, y, A.R * k, 0, 7); g.stroke(); g.setLineDash([]); }
    g.fillStyle = '#c81e1e'; for (const p of A.list) { const [px, py] = toScr(p.x, p.z); g.fillRect(px - 1.5 * d, py - 1.5 * d, 3 * d, 3 * d); }
    g.font = 'bold ' + Math.round(13 * d) + 'px sans-serif'; g.textAlign = 'center'; g.lineWidth = 3 * d; g.strokeStyle = 'rgba(255,240,230,.95)'; g.fillStyle = '#8a1010';
    const t = A.mil ? 'Sperrgebiet' : 'Ausbruch'; g.strokeText(t, x, y - Math.max(8, A.R) * k - 6 * d); g.fillText(t, x, y - Math.max(8, A.R) * k - 6 * d); g.restore(); };

  /* ---------------- the run ---------------- */
  function start(yaw) { const P = X.P; if (!P.placed || !X.tiles.size) return false; stop(true);
    const cam = X.camera, fx = typeof yaw === 'number' ? Math.sin(yaw) : P.x - cam.position.x, fz = typeof yaw === 'number' ? Math.cos(yaw) : P.z - cam.position.z, /* yaw: from a phone booth, ahead of its door */ fl = Math.hypot(fx, fz) || 1; let c = null;
    for (let k = 0; k < 30 && !c; k++) { const a = Math.atan2(fx, fz) + rr(-.6, .6) * (k / 10), d = rr(55, 85), x = P.x + Math.sin(a) * d, z = P.z + Math.cos(a) * d; if (free(x, z)) c = [x, z]; }
    if (!c) c = freeNear(P.x + fx / fl * 60, P.z + fz / fl * 60, 30) || [P.x + 40, P.z]; A.cx = c[0]; A.cz = c[1];
    Object.assign(A, { on: true, t: 0, list: [], units: [], helis: [], cars: [], sperren: [], R: 40, hr: 6, peak: 0, killed: 0, lost: 0, state: 'Ausbruch!', mil: false, end: 0, gone: 0, src: 0, plan: plan() });
    if (!ZC) buildCrowds(); if (!TRC.parent) { X.scene.add(TRC); X.scene.add(FLA); X.scene.add(ROPE); } audio(); if (AC && AC.state === 'suspended') AC.resume();
    for (let k = 0; k < 10; k++) { const a = Math.random() * 6.283, d = rr(0, 6), f = freeNear(A.cx + Math.sin(a) * d, A.cz + Math.cos(a) * d, 5); if (f) addZombie(f[0], f[1], k < 2); }
    ui(); return true; }
  function plan() { const s = S(), a0 = Math.random() * 6.283, ev = [];
    const pt = ['polBulli', 'polKombi', 'polSuv', 'polKombi', 'polBulli', 'polSuv']; for (let i = 0; i < s.pol; i++) ev.push([7 + i * 1.6, 'pol', pt[i], a0 + i * 6.283 / s.pol]);
    if (s.heli >= 1) ev.push([22, 'heli', 'heliPol', 'pol']);
    const mt = ['milLkw', 'milBoxer', 'milWolf', 'milPanzer', 'milLkw', 'milBoxer', 'milWolf']; for (let i = 0; i < s.mil; i++) ev.push([34 + i * 2, 'mil', mt[i], a0 + .4 + i * 6.283 / s.mil]);
    if (s.heli >= 2) ev.push([44, 'heli', 'heliMil', 'seil']); if (s.heli >= 3) ev.push([56, 'heli', 'heliSchwer', 'rampe']); return ev; }
  function stop(quiet) { const TR = window.TR; for (const e of A.cars) if (e.c && TR) TR.release(e.c); for (const h of A.helis) dropHeli(h);
    Object.assign(A, { on: false, list: [], units: [], helis: [], cars: [], sperren: [] }); if (SP) SP.count = 0; ROPE.visible = false; if (ZC) ZC.draw([], X.camera.position); if (UC) UC.draw([], X.camera.position);
    tPos.fill(0); fPos.fill(-1e4); tGeo.attributes.position.needsUpdate = true; fGeo.attributes.position.needsUpdate = true; if (rotor) { try { rotor.n.stop(); rotor.lfo.stop(); } catch (e) { } rotor = null; } showStatus(); if (!quiet) ui(); }
  A.start = y => { const ok = start(y); if (ok !== false) window.HXSTAT && HXSTAT.add('ausbruch'); return ok; }; A.stop = stop;
  A.callMil = () => { if (!A.on) return; let k = 0; for (const e of A.plan) if (e[1] === 'mil' || e[1] === 'heli') e[0] = A.t + .5 + (k++) * 1.5; A.plan.sort((a, b) => a[0] - b[0]); }; /* Runde 405: called from a phone booth - the army (and the helicopters) come now */
  let last = performance.now(), sec = 0, frame = 0;
  /* Runde 407 (Nutzer: nachts sollen Militär und Feuerwehr die Szene mit Scheinwerfern ausleuchten, oben auf den Wagen montiert): every
     parked army vehicle and fire engine at a scene points a roof floodlight - a light cone (the helicopter's material) and a lit spot on the
     ground - at the nearest zombie within 45 m (else the middle of the horde) or at the burning house; it pans slowly. At most 6, only at night */
  const FL = [], FLK = A.FLK = { cone: .7, spot: .4 }; const FMAT = coneMat.clone(); FMAT.uniforms = { uA: { value: 0 } };
  function floods(t) { const night = X.night || 0, a = Math.max(0, Math.min(1, (night - .2) / .6)); FMAT.uniforms.uA.value = a * FLK.cone; const src = []; /* Runde 608 (Nutzer: Ausleuchten nachts überstrahlt zu sehr): cone 2.2 -> .7, ground spot 1 -> .4 (both add up, the cone counts front and back) */
    if (a > .02) { if (A.on) for (const e of A.cars) { const c = e.c; if (!c || !c.park || e.kind !== 'mil' || e.id === 'milPanzer') continue; let tx = A.cx, tz = A.cz, bd = 45;
        for (const p of A.list) { const d = Math.hypot(p.x - c.x, p.z - c.z); if (d < bd) { bd = d; tx = p.x; tz = p.z; } } src.push([c, tx, tz, e.id === 'milLkw' ? 3.4 : 2.3]); }
      const F = window.HXFIRE; if (F && F.crews) for (const S of F.crews) { const o = S.h && S.h.obb; if (o) for (const c of S.cars) if (c.park) src.push([c, o.cx, o.cz, 3.3]); } }
    if (src.length > 6) src.length = 6;
    while (FL.length < src.length) { const f = { cone: new T.Mesh(coneGeo, FMAT), spot: new T.Mesh(spotGeo, spotMat.clone()), lamp: new T.Sprite(new T.SpriteMaterial({ map: spotMat.map, color: 0xfff4d0, transparent: true, depthWrite: false, blending: T.AdditiveBlending })), ph: Math.random() * 6 }; f.lamp.scale.setScalar(1.6); f.cone.frustumCulled = f.spot.frustumCulled = false; X.scene.add(f.cone); X.scene.add(f.spot); X.scene.add(f.lamp); FL.push(f); }
    FL.forEach((f, i) => { const s = src[i]; f.cone.visible = f.spot.visible = f.lamp.visible = !!s; if (!s) return; const [c, tx0, tz0, hh] = s, sw = Math.sin(t * .4 + f.ph) * 2.5,
        dx0 = tx0 - c.x, dz0 = tz0 - c.z, d0 = Math.hypot(dx0, dz0) || 1, tx = tx0 + dz0 / d0 * sw, tz = tz0 - dx0 / d0 * sw, gy = X.terrainH(tx, tz), oy = X.terrainH(c.x, c.z) + hh;
      _p.set(c.x, oy, c.z); _d.set(tx - c.x, gy - oy, tz - c.z); const len = Math.min(60, _d.length()), rad = Math.max(1.6, len * .2); _d.normalize();
      f.cone.position.copy(_p); f.cone.quaternion.setFromUnitVectors(DOWN, _d); f.cone.scale.set(rad, len, rad);
      f.spot.position.set(c.x + _d.x * len, gy + .3, c.z + _d.z * len); f.spot.scale.setScalar(rad * 2.2); f.spot.material.opacity = a * FLK.spot; f.lamp.position.copy(_p); f.lamp.visible = true; f.lamp.material.opacity = a; }); }
  function loop(now) { requestAnimationFrame(loop); const dt = Math.min(.1, (now - last) / 1000); last = now; try { floods(now / 1000); } catch (e) { } if (!A.on) return;
    if (X.ISO !== null || X.PRUEF !== null) return; const P = X.P, D = X.DRV, px = D.on ? X.DV.x : P.x, pz = D.on ? X.DV.z : P.z;
    if (Math.hypot(px - A.cx, pz - A.cz) > 750) { stop(); return; } /* left the area: the run is over */
    A.t += dt; frame++; const s = S();
    /* the source: the horde grows for the first 40 s */
    if (A.t < 40 && A.list.length < s.z * .55 && (A.src -= dt) < 0) { A.src = .8; const a = Math.random() * 6.283, f = freeNear(A.cx + Math.sin(a) * 3, A.cz + Math.cos(a) * 3, 6); if (f) addZombie(f[0], f[1], Math.random() < .15); }
    /* timetable */
    while (A.plan.length && A.plan[0][0] <= A.t) { const [, k, id, a] = A.plan.shift();
      if (k === 'pol') dispatch(id, a, Math.max(30, Math.min(80, A.hr + 22)), 'pol');
      else if (k === 'mil') { if (!A.mil) { A.mil = true; A.R = Math.max(45, Math.min(110, A.hr + 28)); A.state = 'Militär riegelt ab'; } dispatch(id, a, A.R + 4, 'mil'); }
      else if (k === 'heli') { const h = addHeli(id, a); if (h) { if (a === 'pol') { h.tx = A.cx; h.tz = A.cz; h.alt = 38; if (!A.mil) A.state = 'Polizei vor Ort'; }
          else if (a === 'seil') { const q = hoverPt(); h.tx = q[0]; h.tz = q[1]; h.alt = 18; } else { const q = lz(); if (q) { h.tx = q[0]; h.tz = q[1]; h.alt = 30; } else { h.job = 'seil'; const q2 = hoverPt(); h.tx = q2[0]; h.tz = q2[1]; h.alt = 18; } } } } }
    for (const e of A.cars) carStep(e, dt);
    /* zombies: near ones every frame, far ones every 3rd frame */
    for (const p of A.list) { const far = Math.abs(p.x - px) + Math.abs(p.z - pz) > 160; if (far) { p.far += dt; if (frame % 3) continue; zStep(p, p.far); p.far = 0; } else zStep(p, dt); }
    for (const u of A.units) uStep(u, dt);
    for (let i = A.units.length - 1; i >= 0; i--) { const u = A.units[i]; if (!u.dead) continue; A.units.splice(i, 1); if (u.dead === 2) { A.lost++; addZombie(u.x, u.z, false); } }
    for (const h of A.helis) heliStep(h, dt); for (let i = A.helis.length - 1; i >= 0; i--) if (A.helis[i].dead) { dropHeli(A.helis[i]); A.helis.splice(i, 1); }
    carHits(); fxStep(dt);
    /* rope of the hovering helicopter */
    const hv = A.helis.find(h => h.mode === 'hover' && A.units.some(u => u.rope)); ROPE.visible = !!hv;
    if (hv) { const v = hv.v.door, c = Math.cos(hv.h), sn = Math.sin(hv.h), x = hv.x + v.x * c + v.z * sn, z = hv.z - v.x * sn + v.z * c, a = ropeGeo.attributes.position.array, gy = X.terrainH(x, z);
      a.set([x, hv.y + v.y + 1.4, z, x, gy, z, x + .3, hv.y + v.y + 1.4, z, x + .3, gy + 2, z]); ropeGeo.attributes.position.needsUpdate = true; }
    if ((sec += dt) > 1) { sec = 0; scene(); }
    const night = X.night || 0; coneMat.uniforms.uA.value = Math.max(0, Math.min(1, (night - .2) / .6)) * FLK.cone; /* Runde 608: the helicopter's searchlight as dimmed as the floodlights */ if (HMAT) HMAT.emissive.setRGB(.16 * night, .2 * night, .26 * night);
    if (ZC) ZC.draw(A.list, X.camera.position, 1.9); if (UC) UC.draw(A.units, X.camera.position, 1.6); drawSperren(); rotorSound(); }
  function scene() { /* once a second: horde radius, ring, end */
    const n = A.list.length; if (n) { const ds = A.list.map(p => Math.hypot(p.x - A.cx, p.z - A.cz)).sort((a, b) => a - b); A.hr = ds[Math.min(n - 1, (n * .8) | 0)] + 3;
      let sx = 0, sz = 0; for (const p of A.list) { sx += p.x; sz += p.z; } const mx = sx / n, mz = sz / n; A.cx += (mx - A.cx) * .08; A.cz += (mz - A.cz) * .08; } else A.hr = 0;
    if (A.mil) { const want = Math.max(16, A.hr + 12); if (A.R > want) { A.R = Math.max(want, A.R - .8); goalOfAll(); } }
    scare();
    const forces = A.units.length;
    if (!A.end && A.t > 45 && !n && forces) { A.end = A.t; A.state = 'Eingedämmt!'; }
    else if (!A.end && A.mil && n >= S().z * .95 && forces < 3) A.state = 'Die Horde bricht durch!';
    else if (!A.end && A.mil && n && A.state !== 'Militär riegelt ab' && n < A.peak * .3) A.state = 'Ring zieht sich zu';
    if (A.end && A.t - A.end > 12 && !A.gone) { A.gone = 1; A.state = 'Kräfte ziehen ab'; const TR = window.TR; for (const e of A.cars) if (e.c && TR) TR.release(e.c); for (const h of A.helis) if (h.mode !== 'leave') leaveHeli(h);
      for (const u of A.units) { const a = Math.atan2(u.x - A.cx, u.z - A.cz), f = freeNear(u.x + Math.sin(a) * 40, u.z + Math.cos(a) * 40, 10); u.leave = f || [u.x + Math.sin(a) * 40, u.z + Math.cos(a) * 40]; } A.sperren = []; }
    if (A.gone && (!A.units.length && !A.helis.length || A.t - A.end > 60)) { stop(); return; }
    showStatus(); }
  requestAnimationFrame(loop);

  /* ---------------- menu ---------------- */
  const bS = document.getElementById('bAusbruch'), sS = document.getElementById('sAusbruch');
  function ui() { if (bS) bS.textContent = A.on ? 'Ausbruch beenden' : 'Ausbruch starten'; if (sS) { sS.value = A.stufe; sS.disabled = A.on; } showStatus(); }
  if (sS) sS.addEventListener('change', () => { A.stufe = sS.value; try { localStorage.setItem('hx.ausbruchStufe', A.stufe); } catch (e) { } });
  if (bS) bS.addEventListener('click', () => { if (A.on) stop(); else if (A.start() === false) { bS.textContent = 'Erst die Welt laden'; setTimeout(ui, 1500); } });
  ui();
  window.HXAUSBRUCH = A;
})();
