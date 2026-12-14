/* Runde 152: Gore (Einstellungen → Gore, both off by default)
   - "Passanten zerplatzen": a car that hits a pedestrian at speed bursts them into chunks and blood splats, every time different
     (count, sizes, directions, spin, stains are random; the chunks take the colours of that pedestrian's clothes and skin)
   - "Autopilot fährt Passanten gezielt an": the autopilot steers at a pedestrian ahead when one is close to its route
   Cost: two draws in all (splats: instanced camera-facing discs - drops, a red burst and flesh/cloth pieces; stains: instanced
   ground quads; Runde 153: the 3D cube chunks are gone, the pieces are splats too);
   the CPU only walks the live pieces, nothing runs while nothing flies. */
(function () {
'use strict';
const X = window.HXTR; if (!X || !window.THREE) return;
const G = { on: false, hunt: false };
try { G.on = localStorage.getItem('hx.gore') === 'true'; G.hunt = localStorage.getItem('hx.goreAuto') === 'true'; } catch (e) { }
/* Runde 194: how long blood stays (spur, s), emergency from the n-th victim (eins, 0 = never) */
G.spur = 30; G.eins = 3; G.vict = 0;
try { const o = JSON.parse(localStorage.getItem('hx.goreOpt') || 'null'); if (o) { if (o.spur) G.spur = +o.spur; if (o.eins !== undefined) G.eins = +o.eins; } } catch (e) { }
const R = Math.random, rr = (a, b) => a + (b - a) * R();

// ------------------------------------------------------------------ splats: camera-facing discs (blood drops and a short red burst), hard pixel edge, dithered fade
const MAXS = 900;
const sGeo = new THREE.InstancedBufferGeometry(); sGeo.index = new THREE.PlaneGeometry(1, 1).index; sGeo.setAttribute('position', new THREE.PlaneGeometry(1, 1).attributes.position);
const sPos = new THREE.InstancedBufferAttribute(new Float32Array(MAXS * 3), 3), sCol = new THREE.InstancedBufferAttribute(new Float32Array(MAXS * 3), 3), sSA = new THREE.InstancedBufferAttribute(new Float32Array(MAXS * 2), 2);
for (const a of [sPos, sCol, sSA]) a.setUsage(THREE.DynamicDrawUsage);
sGeo.setAttribute('iPos', sPos); sGeo.setAttribute('iCol', sCol); sGeo.setAttribute('iSA', sSA); sGeo.instanceCount = 0;
const sU = { uDim: { value: 1 } };
const sMat = new THREE.ShaderMaterial({ uniforms: sU,
  vertexShader: `attribute vec3 iPos, iCol; attribute vec2 iSA; varying vec3 vC; varying vec2 vP; varying float vA;
    void main(){ vC = iCol; vA = iSA.y; vP = position.xy * 2.0; vec4 mv = modelViewMatrix * vec4(iPos, 1.0); mv.xy += position.xy * iSA.x; gl_Position = projectionMatrix * mv; }`,
  fragmentShader: `uniform float uDim; varying vec3 vC; varying vec2 vP; varying float vA;
    void main(){ float r = dot(vP, vP); if (r > 1.0) discard;
      vec2 q = floor(mod(gl_FragCoord.xy, 4.0)); float b = mod(q.x * 8.0 + q.y * 4.0 + mod(q.x + q.y, 2.0) * 2.0, 16.0) / 16.0; // ordered dither: fade without blending
      if (b + .03 > vA) discard;
      gl_FragColor = vec4(vC * (r > .55 ? .72 : 1.0) * uDim, 1.0); }` });
const sMesh = new THREE.Mesh(sGeo, sMat); sMesh.frustumCulled = false; X.scene.add(sMesh);
const SP = []; // {x,y,z,vx,vy,vz,s,grow,r,g,b,life,max,mist,piece,rest,stain}

// ------------------------------------------------------------------ stains on the ground: four pixel splat shapes in one texture, a ring buffer
const MAXD = 400;
const dTex = (() => { const N = 32, cv = document.createElement('canvas'); cv.width = cv.height = N * 2; const g = cv.getContext('2d'); let sd = 11; const q = () => (sd = (sd * 16807) % 2147483647) / 2147483647;
  for (let c = 0; c < 4; c++) { const ox = (c % 2) * N, oy = (c >> 1) * N; g.fillStyle = '#fff';
    const blob = (x, y, r) => { g.beginPath(); g.arc(ox + x, oy + y, r, 0, 7); g.fill(); };
    blob(16, 16, 6 + q() * 3); for (let i = 0; i < 7 + c * 2; i++) { const a = q() * 6.283, d = 4 + q() * 9; blob(16 + Math.cos(a) * d, 16 + Math.sin(a) * d, .8 + q() * 3); }
    for (let i = 0; i < 3; i++) { const a = q() * 6.283; for (let k = 0; k < 5; k++) blob(16 + Math.cos(a) * (8 + k * 1.6), 16 + Math.sin(a) * (8 + k * 1.6), 1.6 - k * .25); } } // drips running out
  if (self.HXPAL) HXPAL.canvas(cv); const t = new THREE.CanvasTexture(cv); t.magFilter = t.minFilter = THREE.NearestFilter; t.generateMipmaps = false; return t; })();
const dGeo = new THREE.PlaneGeometry(1, 1); dGeo.rotateX(-Math.PI / 2);
const dCell = new THREE.InstancedBufferAttribute(new Float32Array(MAXD * 2), 2); dGeo.setAttribute('aCell', dCell);
const dMat = new THREE.MeshLambertMaterial({ map: dTex, alphaTest: .5, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
dMat.onBeforeCompile = sh => { sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec2 aCell;').replace('#include <uv_vertex>', '#include <uv_vertex>\n#ifdef USE_UV\nvUv = vUv * .5 + aCell;\n#endif'); };
dMat.customProgramCacheKey = () => 'hxgore';
const dMesh = new THREE.InstancedMesh(dGeo, dMat, MAXD); dMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAXD * 3), 3);
dMesh.count = 0; dMesh.frustumCulled = false; X.scene.add(dMesh); let dI = 0;
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const dInfo = new Array(MAXD); let curSc = null; // Runde 171: every stain knows when it goes (or which scene clears it away)
function stain(x, z, size, stretch, ang, dark) {
  const y = X.terrainH(x, z) + .03 + (dI % 7) * .002; dInfo[dI] = { x, y, z, size, stretch, ang, born: performance.now() / 1000, life: G.spur * rr(.75, 1.25), sc: curSc }; _e.set(0, ang, 0); _q.setFromEuler(_e); _p.set(x, y, z); _s.set(size, 1, size * stretch); _m.compose(_p, _q, _s);
  dMesh.setMatrixAt(dI, _m); const k = dark ? rr(.28, .4) : rr(.42, .62); dMesh.instanceColor.setXYZ(dI, k, k * rr(.02, .08), k * rr(.03, .07));
  dCell.setXY(dI, (R() * 2 | 0) * .5, (R() * 2 | 0) * .5);
  dI = (dI + 1) % MAXD; dMesh.count = Math.min(MAXD, dMesh.count + 1); dMesh.instanceMatrix.needsUpdate = true; dMesh.instanceColor.needsUpdate = true; dCell.needsUpdate = true;
}

// ------------------------------------------------------------------ sound: a dull thump and a wet crunch (noise), made on the spot
let AC = null, NB = null;
function noise() { if (!NB) { NB = AC.createBuffer(1, AC.sampleRate, AC.sampleRate); const d = NB.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = R() * 2 - 1; } const n = AC.createBufferSource(); n.buffer = NB; return n; }
function squish(t, f0, f1, dur, q, vol) { // a band of noise sliding down: the wet part
  if (window.HXSND && HXSND.voice && !HXSND.voice('gore', dur + (t - AC.currentTime))) return; /* Runde 409: voice budget */
  const n = noise(), f = AC.createBiquadFilter(), g = AC.createGain(); f.type = 'bandpass'; f.Q.value = q; f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(f1, t + dur);
  g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + .008); g.gain.exponentialRampToValueAtTime(.0001, t + dur);
  n.connect(f).connect(g).connect((window.HXSND ? HXSND.node(AC, 'gore') : AC.destination)); n.start(t, R() * .5, dur + .05); }
function splat(k) { // Runde 153: a squelchy burst instead of a thump - a wet splash sliding down, a soft low body and a few drips
  try { AC = AC || new (window.AudioContext || window.webkitAudioContext)(); const t = AC.currentTime + .005, v = Math.min(1, .45 + .35 * k);
    squish(t, rr(2200, 3200), rr(250, 420), rr(.22, .32), rr(2.5, 4), .9 * v);
    squish(t + rr(.01, .03), rr(900, 1300), rr(120, 200), rr(.18, .26), rr(1.2, 2), .7 * v);
    const o = AC.createOscillator(), g = AC.createGain(); o.type = 'sine'; o.frequency.setValueAtTime(rr(75, 95), t); o.frequency.exponentialRampToValueAtTime(38, t + .12);
    g.gain.setValueAtTime(.35 * v, t); g.gain.exponentialRampToValueAtTime(.0001, t + .14); o.connect(g).connect((window.HXSND ? HXSND.node(AC, 'gore') : AC.destination)); o.start(t); o.stop(t + .16);
    for (let i = 0, nd = 3 + (R() * 5 | 0); i < nd; i++) squish(t + rr(.08, .55), rr(1400, 2600), rr(500, 900), rr(.03, .07), rr(5, 9), rr(.12, .3) * v); // drips and bits landing
  } catch (e) { } }

// ------------------------------------------------------------------ the burst
const colCache = new Map();
function coloursOf(p) { // the pedestrian's own colours: sampled from its baked figure
  const S = window.HXPASS; if (p.cols) return p.cols; if (S && S.cols && S.cols[p.var]) return S.cols[p.var]; /* Runde 349: sprite figures know their colours */
  let c = colCache.get(p.var); if (c) return c; c = [];
  const m = S && S.meshes[p.var] && S.meshes[p.var][0]; const a = m && m.geometry.attributes.color;
  if (a) for (let i = 0; i < 40; i++) { const j = (R() * a.count) | 0; c.push([a.getX(j), a.getY(j), a.getZ(j)]); }
  if (!c.length) c.push([.6, .5, .4]); colCache.set(p.var, c); return c;
}
let tireBlood = 0, tireAcc = 0;
/* Runde 397 (Nutzer: Einbrüche bei Dauerfeuer in eine Menge Zombies): a burst budget. LOAD counts recent bursts (decays ~0.5 s half-life);
   the more at once and the farther from the camera, the fewer pieces and drops (pool stain always, smear and sound only now and then).
   Full buffer: the oldest are dropped in ONE splice instead of a shift per particle (that was O(n) for each of ~200 particles). */
let LOAD = 0, LT = 0, lastSplat = 0;
function burst(p, vx, vz, sp) {
  const now = performance.now() / 1000; LOAD = LOAD * Math.exp(-(now - LT) * 1.5) + 1; LT = now;
  const cam = X.camera.position, dist = Math.hypot(p.x - cam.x, p.z - cam.z), q = Math.min(1, 1.6 / LOAD) * (dist > 70 ? .35 : dist > 40 ? .65 : 1);
  const k = Math.max(.45, Math.min(1.6, sp / 18)), cols = coloursOf(p), y0 = p.y, h = Math.atan2(vx, vz);
  const nC = Math.max(4, Math.round((12 + R() * 10 + k * 12) * Math.max(.3, q))), big = 1 + (R() * 3 | 0); // pieces: flesh and cloth as splats that fly, bounce and lie a while
  const nS = Math.round((70 + 110 * k * rr(.7, 1.2)) * q), nM = q > .5 ? 5 : 2, over = SP.length + nC + nS + nM - MAXS; if (over > 0) SP.splice(0, over);
  for (let i = 0; i < nC; i++) {
    const flesh = R() < .4, c = flesh ? [rr(.45, .7), rr(.03, .1), rr(.04, .1)] : cols[(R() * cols.length) | 0], spread = rr(1.5, 5) * k, a = R() * 6.283;
    SP.push({ x: p.x + rr(-.2, .2), y: y0 + rr(.3, 1.6), z: p.z + rr(-.2, .2), vx: vx * rr(.45, 1.15) + Math.cos(a) * spread, vy: rr(1.5, 6.5) * k, vz: vz * rr(.45, 1.15) + Math.sin(a) * spread,
      s: i < big ? rr(.26, .36) : rr(.1, .22), grow: 0, r: c[0], g: c[1], b: c[2], life: 0, max: curSc ? 1e9 : Math.min(rr(22, 34), G.spur * rr(.6, .9)), mist: false, piece: true, rest: false, stain: true, sc: curSc }); } // with a scene the pieces lie until it is cleared
  for (let i = 0; i < nS; i++) { const a = R() * 6.283, spread = rr(.5, 6) * k, dk = rr(.55, 1);
    SP.push({ x: p.x + rr(-.25, .25), y: y0 + rr(.4, 1.5), z: p.z + rr(-.25, .25), vx: vx * rr(.3, 1.1) + Math.cos(a) * spread, vy: rr(.5, 7) * k, vz: vz * rr(.3, 1.1) + Math.sin(a) * spread,
      s: rr(.05, .13), grow: 0, r: .62 * dk, g: .04 * dk, b: .05 * dk, life: 0, max: rr(.8, 2.2), mist: false }); }
  for (let i = 0; i < nM; i++) { // a short red burst where it hit
    SP.push({ x: p.x + rr(-.4, .4), y: y0 + rr(.6, 1.3), z: p.z + rr(-.4, .4), vx: vx * .25 + rr(-1, 1), vy: rr(.2, 1.2), vz: vz * .25 + rr(-1, 1), s: rr(.3, .6), grow: rr(2.2, 3.6), r: .55, g: .03, b: .04, life: 0, max: rr(.35, .6), mist: true }); }
  stain(p.x, p.z, rr(1.4, 2.4) * Math.min(1.3, k + .3), 1, R() * 6.283, true); // pool
  if (q > .5) { const sl = rr(2, 5) * Math.min(1.4, k); stain(p.x + Math.sin(h) * sl * .5, p.z + Math.cos(h) * sl * .5, rr(.8, 1.3), sl / 1.1, h, false); } // smear along the car
  tireBlood = rr(25, 45); if (now - lastSplat > .09) { lastSplat = now; splat(k * (dist > 60 ? .5 : 1)); }
}

// ------------------------------------------------------------------ hits: the car's box against the pedestrians
function hits() {
  const S = window.HXPASS, D = X.DRV, V = X.DV; if (!S || !D.on || !D.car || !S.list.length) return;
  const sp = Math.hypot(V.vx, V.vz);
  const fx = Math.sin(V.h), fz = Math.cos(V.h), rx = Math.cos(V.h), rz = -Math.sin(V.h), L = D.car.len / 2 + .7, W = 1.25, vF = V.vx * fx + V.vz * fz;
  for (let i = S.list.length - 1; i >= 0; i--) { const p = S.list[i], dx = p.x - V.x, dz = p.z - V.z; if (dx * dx + dz * dz > 400) continue;
    if (p.unit) continue;
    const al = dx * fx + dz * fz, la = dx * rx + dz * rz; if (Math.abs(p.y - V.y) > 2) continue;
    if (Math.abs(al) < L && Math.abs(la) < W) {
      if (G.on && sp >= 3.5) { S.list.splice(i, 1); G.vict++; window.HXSTAT && HXSTAT.add('passanten'); curSc = G.eins > 0 && G.vict >= G.eins ? maybeScene(p.x, p.z) : null; if (curSc) G.vict = 0; burst(p, V.vx, V.vz, sp); curSc = null; if (hunted === p) hunted = null; G.count = (G.count || 0) + 1; continue; }
      /* Runde 203: too slow to run someone over (or gore off): the car pushes them ahead of it, and they start to run */
      if (sp > .3) { const na = (al >= 0 ? 1 : -1) * (L + .15); p.x = V.x + fx * na + rx * la; p.z = V.z + fz * na + rz * la; p.hy = 0; flee(p, la, al >= 0 ? 1 : -1); }
      continue; }
    /* Runde 203: someone in the car's way sees it coming and tries to get away - starts to run when it would hit within ~1.3 s
       (once, 70 %); at speed there is little time, so many still don't make it */
    if (!p.fled && vF > 2 && al > 0 && Math.abs(la) < W + .6 && (al - L) / vF < 1.3) { p.fled = 1; if (R() < .7) { flee(p, la, 1); p.wait = rr(.25, .6); } } // a moment of shock first
  }
}
function flee(p, la, ahead) { if (p.fleeing) return; p.fleeing = 1; p.fled = 1; const V = X.DV, fx = Math.sin(V.h), fz = Math.cos(V.h), rx = Math.cos(V.h), rz = -Math.sin(V.h);
  const sd = Math.abs(la) > .15 ? Math.sign(la) : (R() < .5 ? -1 : 1), hx = rx * sd * .85 + fx * ahead * .5, hz = rz * sd * .85 + fz * ahead * .5; // sideways out of the way, a little ahead
  Object.assign(p, { free: true, h: Math.atan2(hx, hz), v: 3.2 + R() * 1.4, sx: p.x, sz: p.z, stop: 9 + R() * 8, wait: 0 }); if (window.HXPASS && HXPASS.fleeSound) HXPASS.fleeSound(p); }

// ------------------------------------------------------------------ autopilot: a pedestrian ahead near the route becomes the target
let hunted = null, huntT = 0;
/* Runde 170: ambush - now and then a pedestrian turns up on the route ahead, just outside the picture (beyond the edge of the view or
   behind a house), standing or walking in the way, or crossing so that it is in the middle of the road when the car gets there */
let ambT = 2; const PV = new THREE.Vector3();
function hidden(cam, x, y, z) { for (let t = .15; t < .95; t += .1) if (X.buildingAt(cam.position.x + (x - cam.position.x) * t, cam.position.z + (z - cam.position.z) * t) && cam.position.y + (y - cam.position.y) * t < 12) return true; return false; }
function ambush(Rt, idx, n) {
  const S = window.HXPASS, V = X.DV, cam = X.camera; if (!S || !S.add || !cam) return;
  if ((ambT -= 1 / 60) > 0) return; const sp = Math.hypot(V.vx, V.vz); if (sp < 4) return;
  if (S.list.filter(p => p.gore).length >= 2) { ambT = 1; return; }
  ambT = 2.5 + R() * 3.5; let acc = 0, px = V.x, pz = V.z;
  for (let k = idx; k < n - 1; k++) { const x = Rt[k * 2], z = Rt[k * 2 + 1]; acc += Math.hypot(x - px, z - pz); px = x; pz = z;
    if (acc < 18) continue; if (acc > 110) return;
    const y = X.terrainH(x, z); PV.set(x, y + 1, z).project(cam);
    if (!(PV.z > 1 || Math.abs(PV.x) > 1.06 || Math.abs(PV.y) > 1.06 || hidden(cam, x, y + 1, z))) continue; // still in the picture
    const k2 = Math.min(n - 1, k + 1), ex = Rt[k2 * 2] - x, ez = Rt[k2 * 2 + 1] - z, L = Math.hypot(ex, ez) || 1, dx = ex / L, dz = ez / L;
    if (R() < .5) { const off = (R() - .5) * 1.6, sg = R() < .5 ? 1 : -1; S.add({ x: x - dz * off, z: z + dx * off, h: Math.atan2(dx * sg, dz * sg), v: R() < .5 ? 0 : .7 + R() * .5, stop: 0 }); } // in the way
    else { const sd = R() < .5 ? -1 : 1, off = 5 + R() * 2, v = Math.max(1, Math.min(3.2, off / Math.max(1, acc / sp))); // crossing: in the middle when the car arrives
      S.add({ x: x - dz * off * sd, z: z + dx * off * sd, h: Math.atan2(dz * sd, -dx * sd), v, stop: off * 2 + 2 }); }
    return; }
}
let ROUTE = null; // Runde 172: the autopilot's route, for the emergency cars to come towards the driver
G.huntTarget = (Rt, idx, n) => {
  ROUTE = { Rt, idx, n, at: performance.now() };
  if (!G.on || !G.hunt) return null; const S = window.HXPASS, V = X.DV; if (!S) return null;
  ambush(Rt, idx, n);
  const fx = Math.sin(V.h), fz = Math.cos(V.h), rx = Math.cos(V.h), rz = -Math.sin(V.h);
  if (hunted) { const dx = hunted.x - V.x, dz = hunted.z - V.z, al = dx * fx + dz * fz; if (S.list.indexOf(hunted) < 0 || al < -1 || al > 45 || (huntT += 1 / 60) > 8) hunted = null; else return hunted; }
  let best = null, bd = 1e9;
  for (const p of S.list) { if (p.unit) continue; const dx = p.x - V.x, dz = p.z - V.z, al = dx * fx + dz * fz, la = Math.abs(dx * rx + dz * rz); if (al < 6 || al > 38 || la > al * .55) continue;
    let near = 1e9; for (let k = idx; k < Math.min(n, idx + 50); k++) { const d = (Rt[k * 2] - p.x) ** 2 + (Rt[k * 2 + 1] - p.z) ** 2; if (d < near) near = d; } // close to the route: it fits the way
    if (near > 81 || X.buildingAt((p.x + V.x) / 2, (p.z + V.z) / 2)) continue;
    if (al < bd) { bd = al; best = p; } }
  if (best) { hunted = best; huntT = 0; } return best;
};

// ------------------------------------------------------------------ Runde 171: remains go by themselves; now and then an emergency scene
let dChk = 0;
function stainsFade(t) { // stains shrink away after 1-2 min, or with the end of their scene
  if ((dChk -= 1 / 60) > 0) return; dChk = .2; let ch = false;
  for (let i = 0; i < MAXD; i++) { const d = dInfo[i]; if (!d || d.gone) continue; const end = d.sc ? (d.sc.clean || Infinity) : d.born + d.life; if (t < end) continue;
    const f = 1 - (t - end) / 2.5; if (f <= 0) { d.gone = 1; _m.makeScale(0, 0, 0); } else { _e.set(0, d.ang, 0); _q.setFromEuler(_e); _p.set(d.x, d.y, d.z); _s.set(d.size * f, 1, d.size * d.stretch * f); _m.compose(_p, _q, _s); }
    dMesh.setMatrixAt(i, _m); ch = true; }
  if (ch) dMesh.instanceMatrix.needsUpdate = true;
}
/* The scene (only where traffic drives - today's world, cyberpunk; one at a time): police and ambulance (sometimes an emergency doctor)
   come with blue light from out of the picture, park beside the place with the light flashing on; the police tape it off; officers and
   doctors walk about. About half a minute after the last one arrived the remains go, the tape comes down, everyone walks back and the
   cars drive off without blue light. The place is marked on the minimap and the big map while it lasts (G.scene). */
let SC = null; G.scene = null;
function maybeScene(x, z) { const T = window.TR, PS = window.HXPASS; if (SC || !T || !T.on || !T.G || !T.dispatch || !PS || !PS.fig || PS.fig.polizist === undefined) return null; /* Runde 194: no dice any more - it comes with the n-th victim */
  SC = { x, z, t: 0, cars: [], figs: [], tape: null, clean: 0, arr: 0, nef: R() < .35, next: 0, want: ['pol', 'rtw'] }; if (SC.nef) SC.want.push('nef'); G.scene = SC; return SC; }
const TAPE_TEX = (() => { const c = document.createElement('canvas'); c.width = 16; c.height = 4; const g = c.getContext('2d'); for (let i = 0; i < 4; i++) { g.fillStyle = i % 2 ? '#f4f4f0' : '#d8202a'; g.fillRect(i * 4, 0, 4, 4); }
  const t = new THREE.CanvasTexture(c); t.wrapS = THREE.RepeatWrapping; t.magFilter = t.minFilter = THREE.NearestFilter; t.generateMipmaps = false; return t; })();
const TAPE_MAT = new THREE.MeshLambertMaterial({ map: TAPE_TEX, side: THREE.DoubleSide });
function makeTape(x, z) { // eight posts on a ring (pulled in where a house stands), red-and-white tape between them at 0.9 m
  const g = new THREE.Group(), N = 8, pts = [];
  for (let i = 0; i < N; i++) { const a = i / N * 6.283 + .2; let r = 7.5, px = x, pz = z; for (; r > 2.5; r -= .5) { px = x + Math.cos(a) * r; pz = z + Math.sin(a) * r; if (!X.buildingAt(px, pz)) break; } pts.push([px, X.terrainH(px, pz), pz]); }
  for (let i = 0; i < N; i++) { const [ax, ay, az] = pts[i], [bx, by, bz] = pts[(i + 1) % N], L = Math.hypot(bx - ax, bz - az);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(.045, .045, 1.05, 5), TAPE_MAT); post.position.set(ax, ay + .52, az); g.add(post);
    const geo = new THREE.PlaneGeometry(L, .09), uv = geo.attributes.uv; for (let k = 0; k < uv.count; k++) uv.setX(k, uv.getX(k) * L / .5);
    const tp = new THREE.Mesh(geo, TAPE_MAT); tp.position.set((ax + bx) / 2, (ay + by) / 2 + .9, (az + bz) / 2); tp.rotation.y = -Math.atan2(bz - az, bx - ax); tp.rotation.z = Math.atan2(by - ay, L); g.add(tp); }
  X.scene.add(g); return g;
}
/* Runde 176 (test at speed with the autopilot: the police car popped up 48 m ahead in the middle of the picture and was past in 1.8 s):
   the start is the first point ahead - at least dist (55 m, at speed 4.5 s of travel) - where nobody can see a car: outside the picture,
   behind houses, or in the haze (fog factor < 0.2, about 280 m). The points follow the autopilot's route, else the street the driver is
   on through the graph (at each junction the way closest to his heading, only if it really leads ahead), else straight ahead. */
function aheadPts(ox, oz, h, maxD) { // points ahead every ~10 m up to maxD
  const pts = [], add = (x, z, acc) => { if (!pts.length || acc - pts[pts.length - 1].acc >= 9) pts.push({ x, z, acc }); };
  if (X.DRV && X.DRV.on && ROUTE && performance.now() - ROUTE.at < 1500) { const { Rt, idx, n } = ROUTE; let acc = 0, px = ox, pz = oz;
    for (let k = idx; k < n && acc < maxD; k++) { const x = Rt[k * 2], z = Rt[k * 2 + 1], L = Math.hypot(x - px, z - pz), m = Math.max(1, Math.ceil(L / 9));
      for (let j = 1; j <= m; j++) add(px + (x - px) * j / m, pz + (z - pz) * j / m, acc + L * j / m); acc += L; px = x; pz = z; }
    if (pts.length && pts[pts.length - 1].acc > 30) return pts; pts.length = 0; }
  const T = window.TR, G = T && T.G;
  if (G) { let a = -1, ad = 20 * 20; for (let k = 0; k < G.xs.length; k++) { const d = (G.xs[k] - ox) ** 2 + (G.zs[k] - oz) ** 2; if (d < ad && G.adj[k].length) { ad = d; a = k; } }
    if (a >= 0) { let hx = Math.sin(h), hz = Math.cos(h), acc = 0, prev = -1;
      for (let st = 0; st < 120 && acc < maxD; st++) { const l = G.adj[a]; let b = -1, bc = -.3, bl = 0;
        for (let k = 0; k < l.length; k += 3) { const m = l[k]; if (m === prev) continue; const ex = G.xs[m] - G.xs[a], ez = G.zs[m] - G.zs[a], L = Math.hypot(ex, ez) || 1, co = (ex * hx + ez * hz) / L; if (co > bc) { bc = co; b = m; bl = L; } }
        if (b < 0) break; const m = Math.max(1, Math.ceil(bl / 9)); for (let j = 1; j <= m; j++) add(G.xs[a] + (G.xs[b] - G.xs[a]) * j / m, G.zs[a] + (G.zs[b] - G.zs[a]) * j / m, acc + bl * j / m);
        acc += bl; hx = (G.xs[b] - G.xs[a]) / bl; hz = (G.zs[b] - G.zs[a]) / bl; prev = a; a = b; }
      const ok = pts.filter(q => (q.x - ox) * Math.sin(h) + (q.z - oz) * Math.cos(h) > 25); if (ok.length > 2) return ok; pts.length = 0; } } // only if it really leads ahead (one-way streets, dead ends)
  for (let d = 10; d <= maxD; d += 10) pts.push({ x: ox + Math.sin(h) * d, z: oz + Math.cos(h) * d, acc: d }); return pts;
}
function seen(cam, x, z) { // could the player see a car standing here?
  const y = X.terrainH(x, z) + 1.4; PV.set(x, y, z); const d = PV.distanceTo(cam.position), fog = X.scene && X.scene.fog, dens = fog && fog.density ? fog.density : 0;
  if (dens && Math.exp(-(d * dens) * (d * dens)) < .2) return false; // lost in the haze
  PV.project(cam); if (PV.z > 1 || Math.abs(PV.x) > 1.05 || Math.abs(PV.y) > 1.05) return false; return !hidden(cam, x, y, z);
}
function aheadHint(dist) {
  const D = X.DRV, V = X.DV, P = X.P, drv = D && D.on, ox = drv ? V.x : P.x, oz = drv ? V.z : P.z, h = drv ? V.h : P.yaw, cam = X.camera;
  const pts = aheadPts(ox, oz, h, dist + 320), alt = []; let pick = null;
  for (const q of pts) { if (q.acc < dist) continue; if (!pick) { pick = q; if (cam && seen(cam, q.x, q.z)) { pick = null; continue; } } else if (alt.length < 6 && q.acc - (alt.length ? alt[alt.length - 1].acc : pick.acc) >= 25 && (!cam || !seen(cam, q.x, q.z))) alt.push(q); } // the first ones out of sight
  if (!pick) pick = pts[pts.length - 1] || { x: ox + Math.sin(h) * dist, z: oz + Math.cos(h) * dist };
  return { x: pick.x, z: pick.z, alt, fx: Math.sin(h), fz: Math.cos(h), ox, oz, seen: (x, z) => !!cam && seen(cam, x, z) };
}
function walkTo(f, tx, tz) { const d = Math.hypot(tx - f.x, tz - f.z); f.sx = f.x; f.sz = f.z; f.h = Math.atan2(tx - f.x, tz - f.z); f.v = 1.25; f.stop = Math.max(.2, d); f.wait = 0; }
function sceneStep(dt) {
  const S = SC; if (!S) return; const T = window.TR, PS = window.HXPASS, t = performance.now() / 1000; S.t += dt;
  if (S.want.length && S.t > S.next) { const k = S.want[0], id = k === 'pol' ? (R() < .6 ? 'polKombi' : 'polSuv') : k; const sp = X.DRV && X.DRV.on ? Math.hypot(X.DV.vx, X.DV.vz) : 0, c = T.dispatch(S.x, S.z, id, aheadHint(Math.max(55, sp * 4.5) + S.cars.length * 25 + R() * 20)); // fast: farther ahead, so they still come towards him // one car after the other, 3 s apart; ahead of the driver: oncoming
    if (c) { c.kind = k; S.cars.push(c); S.want.shift(); S.next = S.t + 2.5; } else S.next = S.t + 1.5; if (S.t > 25) S.want = []; }
  for (const c of S.cars) if (c.park && !c.arrived) { c.arrived = 1; S.arr = t; // out they get, and to the place
    const ids = c.kind === 'pol' ? ['polizist', 'polizistin'] : c.kind === 'rtw' ? ['notaerztin', 'notaerztin'] : ['notaerztin'], rx = Math.cos(c.h), rz = -Math.sin(c.h);
    ids.forEach((id, i) => { const f = PS.add({ x: c.x + rx * 1.5 * (i ? -1 : 1) - Math.sin(c.h) * i, z: c.z + rz * 1.5 * (i ? -1 : 1) - Math.cos(c.h) * i, h: c.h, v: 0, var: PS.fig[id], unit: true, gore: false, car: c });
      if (f) { S.figs.push(f); walkTo(f, S.x + rr(-2.5, 2.5), S.z + rr(-2.5, 2.5)); } });
    if (c.kind === 'pol' && !S.tape) S.tape = makeTape(S.x, S.z); }
  if (!S.clean) {
    for (const f of S.figs) if (f.wait > 1e8 && R() < dt * .4) walkTo(f, S.x + rr(-4.5, 4.5), S.z + rr(-4.5, 4.5)); // walking about, looking, noting
    const all = !S.want.length && S.cars.every(c => c.arrived);
    if ((all && S.arr && t - S.arr > 30) || S.t > 120 || (!S.cars.length && !S.want.length)) { S.clean = t; // tidy up: remains go, tape down, back to the cars
      for (const s of SP) if (s.sc === S) s.max = s.life + rr(1, 2.5);
      if (S.tape) { X.scene.remove(S.tape); S.tape.traverse(o => { if (o.geometry) o.geometry.dispose(); }); S.tape = null; }
      for (const f of S.figs) walkTo(f, f.car.x, f.car.z); }
    return; }
  for (let i = S.figs.length - 1; i >= 0; i--) { const f = S.figs[i]; if (f.wait > 1e8 || t - S.clean > 15) { const j = PS.list.indexOf(f); if (j >= 0) PS.list.splice(j, 1); S.figs.splice(i, 1); } } // in and doors shut
  if (!S.figs.length && t - S.clean > 3) { for (const c of S.cars) T.release(c); SC = null; G.scene = null; } // off they drive, without blue light
}

// ------------------------------------------------------------------ per frame
const col = new THREE.Color();
let last = performance.now();
function loop(now) {
  requestAnimationFrame(loop); const dt = Math.min(.05, (now - last) / 1000); last = now;
  hits(); /* Runde 203: also without gore - pushing and running away */
  stainsFade(now / 1000); try { sceneStep(dt); } catch (e) { console.warn('gore scene', e); SC = null; G.scene = null; }
  // bloody tyres after a hit: marks behind the rear wheels, thinning out
  const D = X.DRV, V = X.DV;
  if (tireBlood > 0 && D.on && D.car) { const d = Math.hypot(V.vx, V.vz) * dt; tireBlood -= d; tireAcc += d;
    if (tireAcc > .45) { tireAcc = 0; const fx = Math.sin(V.h), fz = Math.cos(V.h), rx = Math.cos(V.h), rz = -Math.sin(V.h), L = D.car.len * .32;
      for (const sd of [-1, 1]) if (R() < tireBlood / 30) stain(V.x - fx * L + rx * .75 * sd, V.z - fz * L + rz * .75 * sd, .28, 2.2, V.h, false); } }
  if (!SP.length) { if (sGeo.instanceCount) sGeo.instanceCount = 0; return; }
  // splats
  let m = 0;
  /* Runde 397: ground height cached per particle (again only after 1 m of flight), dead particles compacted in one pass instead of a splice each */
  const gh = s => { if (s.gy === undefined || Math.abs(s.x - s.gx) + Math.abs(s.z - s.gz) > 1) { s.gx = s.x; s.gz = s.z; s.gy = X.terrainH(s.x, s.z); } return s.gy; };
  const dropStain = LOAD > 2 ? .04 : .12; let w = 0;
  for (let i = 0; i < SP.length; i++) { const s = SP[i]; s.life += dt;
    if (s.mist) { s.s += s.grow * dt; s.vy *= .9; s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt; }
    else if (s.piece) { if (!s.rest) { s.vy -= 20 * dt; s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt; const gy = gh(s) + s.s * .45;
        if (s.y < gy) { s.y = gy; if (s.stain && Math.abs(s.vy) > 3) { stain(s.x, s.z, rr(.3, .7), rr(1, 1.8), Math.atan2(s.vx, s.vz), false); s.stain = R() < .4; }
          s.vy = -s.vy * .28; s.vx *= .5; s.vz *= .5; if (Math.abs(s.vy) < .6 && s.vx * s.vx + s.vz * s.vz < .3) s.rest = true; } } } // lying pieces cost nothing but their draw
    else { s.vy -= 20 * dt; s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt;
      if (s.y < gh(s) + .02) { if (R() < dropStain) stain(s.x, s.z, rr(.14, .4), rr(1, 2.2), Math.atan2(s.vx, s.vz), false); continue; } }
    if (s.life > s.max) continue; SP[w++] = s; }
  SP.length = w;
  for (const s of SP) { sPos.setXYZ(m, s.x, s.y, s.z); sCol.setXYZ(m, s.r, s.g, s.b); sSA.setXY(m, s.s, s.mist ? Math.max(0, 1 - s.life / s.max) * .9 : s.piece ? Math.min(1, (s.max - s.life) / 2) : 1); m++; }
  sGeo.instanceCount = m; sPos.needsUpdate = sCol.needsUpdate = sSA.needsUpdate = true;
  sU.uDim.value = 1 - .55 * (X.night || 0);
}
requestAnimationFrame(loop);

// ------------------------------------------------------------------ settings
const tG = document.getElementById('tGore'), tA = document.getElementById('tGoreAuto'), bC = document.getElementById('bGoreClear');
function ui() { if (tG) tG.checked = G.on; if (tA) { tA.checked = G.hunt; tA.disabled = !G.on; } }
if (tG) tG.addEventListener('change', () => { G.on = tG.checked; if (!G.on) hunted = null; try { localStorage.setItem('hx.gore', G.on); } catch (e) { } ui(); });
if (tA) tA.addEventListener('change', () => { G.hunt = tA.checked; hunted = null; try { localStorage.setItem('hx.goreAuto', G.hunt); } catch (e) { } });
if (bC) bC.addEventListener('click', () => { SP.length = 0; dMesh.count = 0; dI = 0; tireBlood = 0; });
{ const saveO = () => { try { localStorage.setItem('hx.goreOpt', JSON.stringify({ spur: G.spur, eins: G.eins })); } catch (e) { } };
  const sl = (id, k, fmt) => { const r = document.getElementById(id), l = document.getElementById(id + 'L'); if (!r) return; r.value = G[k]; const show = () => { l.textContent = fmt(+r.value); }; show();
    r.addEventListener('input', () => { G[k] = +r.value; show(); saveO(); }); };
  sl('rGoreSpur', 'spur', v => v + ' s'); sl('rGoreEins', 'eins', v => v === 0 ? 'nie' : v === 1 ? 'dem 1.' : 'dem ' + v + '.'); }
ui();
G.burst = burst; G.aheadHint = aheadHint; G.testScene = (x, z) => { for (let i = 0; i < 30 && !SC; i++) maybeScene(x, z); curSc = SC; burst({ x, y: X.terrainH(x, z), z, var: 0 }, 6, 0, 12); curSc = null; return SC; }; /* console test of the scene */ G.stats = () => ({ pieces: SP.filter(s => s.piece).length, splats: SP.length, stains: dMesh.count, hits: G.count || 0 });
window.HXGORE = G;
})();
