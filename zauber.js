/* Runde 617 (Nutzer, with two Diablo II pictures of the Frost Nova: "eine Waffe, die ein Zauber ist, der im Umkreis alle Zombies tötet, und einen
   weiteren, der noch stärker ist und zusätzlich alles im betroffenen Kreis anzündet").
   Three staffs, entries in waffen.js (ZAUBER: radius, zeit = how long the ring runs out, pause between two casts):
   - frost: a ring of frost runs outwards from the figure; every zombie it touches freezes blue and shatters into ice a moment later.
   - gift: a green ring; every zombie it touches bursts at once, exactly as if shot (Nutzer: "einfach wie beim Erschießen").
   - feuer: a wider ring of fire; every zombie it touches burns to ash, and houses, trees, parked cars, market stalls and the ground catch fire
     where the ring passes (feuer.js zuendeRing - from there the normal fire spreads, the fire brigade comes).
   Passers-by are not hurt, they run away. The spell takes everything in the circle, also behind a house: no line of sight.
   Look: one mesh per cast - a disc that lies on the terrain (heights read once at the cast) plus a low upright band at the front, both coloured
   in the shader in blocks of 0.14 m from a five-step palette, no lights (another light would rebuild every shader = a hitch).
   Cost: nothing while nothing is cast. */
(() => {
'use strict';
const X = window.HXTR, W = window.HXWAFFEN; if (!X || !W || !W.ZAUBER || !window.THREE) return;
const PHONE = matchMedia('(pointer:coarse)').matches, R = Math.random, rr = (a, b) => a + (b - a) * R();
const NA = 64, NR = 12, Z = { ringe: [], opfer: [], bereit: {}, pose0: -9 };

// ------------------------------------------------------------------ the ring
const MAT = () => new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8,
  uniforms: { uR: { value: 0 }, uMax: { value: 10 }, uW: { value: 2 }, uT: { value: 0 }, uFeuer: { value: 0 }, uA: { value: 1 }, uRest: { value: 0 }, uH: { value: 1 } },
  vertexShader: `attribute vec4 aQ; varying vec4 vQ; void main() { vQ = aQ; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`, /* aQ: x, z from the middle (disc) or arc length, height (band); radius; 1 = band */
  fragmentShader: `uniform float uR, uMax, uW, uT, uFeuer, uA, uRest, uH; varying vec4 vQ;
    float hs(vec2 p) { p = mod(p, 289.0); return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    float ns(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(hs(i), hs(i + vec2(1, 0)), f.x), mix(hs(i + vec2(0, 1)), hs(i + vec2(1, 1)), f.x), f.y); }
    vec3 pal(float k) { k = floor(clamp(k, 0.0, .999) * 5.0);
      if (uFeuer > 1.5) return k < 1.0 ? vec3(.10, .33, .10) : k < 2.0 ? vec3(.22, .58, .14) : k < 3.0 ? vec3(.45, .82, .18) : k < 4.0 ? vec3(.74, .97, .32) : vec3(.95, 1., .72);
      if (uFeuer > .5) return k < 1.0 ? vec3(.62, .15, .11) : k < 2.0 ? vec3(.88, .32, .12) : k < 3.0 ? vec3(.96, .56, .16) : k < 4.0 ? vec3(1., .82, .25) : vec3(1., .96, .7);
      return k < 1.0 ? vec3(.16, .34, .80) : k < 2.0 ? vec3(.27, .55, .95) : k < 3.0 ? vec3(.48, .78, 1.) : k < 4.0 ? vec3(.75, .93, 1.) : vec3(1.); }
    void main() { vec2 q = (floor(vQ.xy / .14) + .5) * .14; float k, a;
      if (vQ.w > .5) { /* the band: tongues, bright at the foot */
        float h = q.y / uH, n = ns(vec2(q.x * 1.6, q.y * 1.4 - uT * (uFeuer > 1.5 ? 2.0 : uFeuer > .5 ? 7.0 : 3.0))) * .65 + ns(vec2(q.x * 4.0, q.y * 3.0 - uT * 9.0)) * .35; k = n * 1.25 - h * .85 + .12; if (k < .1) discard; a = min(1.0, .45 + k); }
      else { float d = length(q), n = ns(q * 1.3 + uT * .8) * .6 + ns(q * 3.7 - uT * 1.5) * .4, b = (d - (uR - uW)) / uW; k = -1.0; a = 0.0;
        if (b > 0.0 && b < 1.0) { k = b * b * 1.05 + (n - .5) * .55; a = k * 1.5; }
        if (uFeuer > .5) { float b2 = (d - (uR - uW * 2.6)) / (uW * .7); if (b2 > 0.0 && b2 < 1.0) { float k2 = b2 * .75 + (n - .5) * .6; if (k2 > k) { k = k2; a = k * 1.3; } } }
        if (k < .1) { /* what the ring leaves behind: rime, or scorched ground with embers */
          if (d > uR || uRest <= 0.0) discard; float edge = 1.0 - smoothstep(uMax * .8, uMax, d + n); float s = uRest * edge; if (n < 1.02 - s * (uFeuer > .5 ? .56 : .66)) discard;
          if (uFeuer > 1.5) { float g = hs(floor(q / .28) + floor(uT * 4.0)); gl_FragColor = g > .975 ? vec4(.86, 1., .45, uA * s) : vec4(n > .72 ? vec3(.30, .62, .12) : vec3(.18, .42, .09), .55 * s); return; }
          if (uFeuer > .5) { float g = hs(q * 7.0 + floor(uT * 3.0)); gl_FragColor = g > .985 ? vec4(1., .5, .12, uA) : vec4(.07, .05, .045, .52 * s); } else gl_FragColor = vec4(.80, .92, 1., .5 * s); return; } }
      gl_FragColor = vec4(pal(k), clamp(a, 0.0, 1.0) * uA); }` });
/* one geometry: disc NR x NA, then the band (2 rows); positions relative to the cast point (float precision far from the origin) */
function geom() { const n = (NR + 1) * (NA + 1), N = n + 2 * (NA + 1), g = new THREE.BufferGeometry(), idx = [];
  const row = (o, w) => { for (let a = 0; a < NA; a++) { const i = o + a, j = i + w; idx.push(i, j, i + 1, i + 1, j, j + 1); } };
  for (let r = 0; r < NR; r++) row(r * (NA + 1), NA + 1); row(n, NA + 1);
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3).setUsage(THREE.DynamicDrawUsage)); g.setAttribute('aQ', new THREE.BufferAttribute(new Float32Array(N * 4), 4).setUsage(THREE.DynamicDrawUsage)); g.setIndex(idx); return g; }
const pool = [];
function ring(S, x, y, z) { let m = pool.find(q => !q.visible); if (!m) { if (pool.length >= 5) { Z.ringe.sort((a, b) => a.t < b.t ? 1 : -1); m = Z.ringe.shift().m; } else { m = new THREE.Mesh(geom(), MAT()); m.frustumCulled = false; m.renderOrder = 4; X.scene.add(m); pool.push(m); } }
  const P = m.geometry.attributes.position.array, Q = m.geometry.attributes.aQ.array, H = new Float32Array((NR + 1) * (NA + 1)); let o = 0;
  for (let r = 0; r <= NR; r++) { const d = S.radius * r / NR; for (let a = 0; a <= NA; a++, o++) { const w = a / NA * 6.28319, dx = Math.sin(w) * d, dz = Math.cos(w) * d;
      let h = a === NA ? H[o - NA] : r === 0 && a ? H[0] : X.terrainH(x + dx, z + dz, y + 1.5) - y; if (!isFinite(h)) h = 0; H[o] = h; P[o * 3] = dx; P[o * 3 + 1] = h + .1; P[o * 3 + 2] = dz; Q[o * 4] = dx; Q[o * 4 + 1] = dz; Q[o * 4 + 2] = d; Q[o * 4 + 3] = 0; } }
  m.geometry.attributes.position.needsUpdate = m.geometry.attributes.aQ.needsUpdate = true; m.position.set(x, y, z); m.updateMatrixWorld(); m.visible = true; m.geometry.setDrawRange(0, Infinity);
  const U = m.material.uniforms; U.uMax.value = S.radius; U.uW.value = S.breite; U.uFeuer.value = S.gift ? 2 : S.feuer ? 1 : 0; U.uH.value = S.hoehe; U.uA.value = 1; U.uRest.value = 0; return { m, H }; }
function band(r, rad) { const P = r.m.geometry.attributes.position, A = P.array, Q = r.m.geometry.attributes.aQ, B = Q.array, n = (NR + 1) * (NA + 1), f = Math.min(NR - .001, rad / r.S.radius * NR), i = f | 0, k = f - i;
  for (let a = 0; a <= NA; a++) { const w = a / NA * 6.28319, h = r.H[i * (NA + 1) + a] * (1 - k) + r.H[(i + 1) * (NA + 1) + a] * k, s = Math.sin(w), c = Math.cos(w);
    for (let t = 0; t < 2; t++) { const v = n + t * (NA + 1) + a, d = rad + t * .35; A[v * 3] = s * d; A[v * 3 + 1] = h + t * r.S.hoehe; A[v * 3 + 2] = c * d; B[v * 4] = w * r.S.radius; B[v * 4 + 1] = t * r.S.hoehe; B[v * 4 + 2] = rad; B[v * 4 + 3] = 1; } }
  P.needsUpdate = Q.needsUpdate = true; }

/* called when a staff is taken in the hand: the ring's shader is built then (an invisible ring for two frames), not at the first cast */
Z.vorbereiten = () => { if (pool.length || !X.P.placed) return; const r = ring({ radius: 1, breite: 1, hoehe: 1 }, X.P.x, X.P.y, X.P.z); r.m.material.uniforms.uA.value = 0; requestAnimationFrame(() => requestAnimationFrame(() => { if (!Z.ringe.some(q => q.m === r.m)) r.m.visible = false; })); };

// ------------------------------------------------------------------ casting
const zAlle = () => { const a = [], q = window.HXZOMBIES, o = window.HXAUSBRUCH; if (q && q.on) for (const p of q.list) a.push([p, q]); if (o && o.on) for (const p of o.list) a.push([p, o]); return a; };
Z.rest = id => Math.max(0, ((Z.bereit[id] || 0) - performance.now()) / 1000);
Z.wirke = id => { const S = W.ZAUBER[id], P = X.P; if (!S || !P || !P.placed || Z.rest(id) > 0 || !W.take(id)) return false;
  Z.bereit[id] = performance.now() + S.pause * 1000; Z.pose0 = performance.now(); window.HXSTAT && HXSTAT.add('zauber'); klang(S);
  Z.warte = { S, t: .16 }; wach(); return true; }; /* the arm goes up first, then the ring leaves */
function los(S) { const P = X.P, x = P.x, y = P.y, z = P.z, r = ring(S, x, y, z); r.S = S; r.x = x; r.y = y; r.z = z; r.t = 0; r.r0 = 0; r.n = 0; Z.ringe.push(r); flucht(x, z, S.radius + 14); }
function flucht(x, z, r) { const PS = window.HXPASS; if (PS && PS.list) for (const p of PS.list) { if (p.unit) continue; const dx = p.x - x, dz = p.z - z; if (dx * dx + dz * dz > r * r) continue; p.h = Math.atan2(dx, dz); p.v = 3.6; p.wait = 0; p.sx = p.x; p.sz = p.z; p.stop = 35; } }
const teil = o => window.HXFIRE && HXFIRE.teil && HXFIRE.teil(o);
/* a killed zombie: the owner (zombies.js, ausbruch.js) takes it off its list and counts it; instead of the gore burst it asks here for the pieces */
Z.zerfall = p => { const n = Math.max(3, Math.min(11, Math.round((PHONE ? 130 : 260) / Math.max(1, Z.menge || 1)))), eis = p.tod === 'eis';
  for (let i = 0; i < n; i++) { const a = R() * 6.283, s = rr(1, 4.5), c = eis ? (R() < .4 ? [.95, 1, 1] : R() < .5 ? [.55, .8, 1] : [.3, .55, .95]) : (R() < .3 ? [.3, .27, .25] : [.09, .08, .08]);
    teil({ k: 'db', x: p.x + rr(-.2, .2), y: p.y + rr(.3, 1.7), z: p.z + rr(-.2, .2), vx: Math.cos(a) * s, vy: rr(1, 5.5), vz: Math.sin(a) * s, s: rr(.09, .26), life: 0, max: rr(1.6, 3.2), r: c[0], g: c[1], b: c[2], rot: R() * 6.28, spin: rr(-9, 9), rest: false }); }
  if (!eis) for (let i = 0; i < 2; i++) teil({ k: 'fb', x: p.x, y: p.y + rr(.5, 1.4), z: p.z, vx: rr(-1, 1), vy: rr(1, 2.5), vz: rr(-1, 1), s: rr(.6, 1), grow: 1.4, life: 0, max: rr(.3, .6), rot: 0, spin: 0, v: i });
  knirsch(eis); };
function treffen(r, r1) { const jetzt = performance.now(); let n = 0;
  for (const [p, own] of zAlle()) { if (p.tod || p.platzt) continue; const d = Math.hypot(p.x - r.x, p.z - r.z); if (d > r1 || Math.abs(p.y - r.y) > 8) continue;
    if (r.S.gift) { p.platzt = [(p.x - r.x) / (d || 1) * 9, (p.z - r.z) / (d || 1) * 9]; p.stun = jetzt + 9e3; p.todT = jetzt; Z.opfer.push([p, own]); n++; continue; }
    p.tod = r.S.feuer ? 'asche' : 'eis'; p.stun = jetzt + 9e3; p.todT = jetzt + (r.S.feuer ? rr(180, 420) : rr(420, 800)); if (r.S.feuer) p.brand = 9; Z.opfer.push([p, own]); n++; }
  return n; }
function schritt(r, dt) { const S = r.S, U = r.m.material.uniforms; r.t += dt; const k = Math.min(1, r.t / S.zeit), rad = S.radius * (1 - (1 - k) * (1 - k) * .65 - (1 - k) * .35), aus = Math.max(0, r.t - S.zeit);
  U.uT.value = r.t; U.uR.value = rad + aus * 1.5; U.uA.value = Math.max(0, 1 - aus / .35);
  if (aus < .35) band(r, Math.max(.3, rad)); else if (!r.bandAus) { r.bandAus = 1; r.m.geometry.setDrawRange(0, NR * NA * 6); }
  U.uRest.value = Math.min(1, r.t * 2) * (r.t > S.rest - 2 ? Math.max(0, (S.rest - r.t) / 2) : 1); if (aus > .35) U.uA.value = 1, U.uR.value = S.radius + 99;
  if (S.feuer && aus < .35) brennen(r, rad);
  if (rad > r.r0) { treffen(r, rad); r.r0 = k >= 1 ? 1e9 : rad;
    for (let i = 0; i < (PHONE ? 3 : 7); i++) { const a = R() * 6.283, x = r.x + Math.sin(a) * rad, z = r.z + Math.cos(a) * rad, y = r.y + r.H[Math.min(NR, Math.round(rad / S.radius * NR)) * (NA + 1) + Math.min(NA, a / 6.28319 * NA | 0)] + rr(.2, S.hoehe);
      teil({ k: S.gift ? 'gi' : S.feuer ? 'sp' : 'fr', x, y, z, vx: Math.sin(a) * rr(1, 5), vy: rr(.8, 3.2), vz: Math.cos(a) * rr(1, 5), s: rr(.07, .14), life: 0, max: rr(.5, 1.2) }); } }
  if (r.t > S.rest) { r.m.visible = false; return false; } return true; }
function sterben() { const jetzt = performance.now(), L = Z.opfer; Z.menge = L.length; for (let i = L.length - 1, f = 0; i >= 0 && f < 12; i--) { const [p, own] = L[i]; if (p.todT > jetzt) continue; L.splice(i, 1); if (p.platzt) { own.shot(p, p.platzt[0], p.platzt[1]); f += 4; } else { own.shot(p, 0, 0); f++; } } } /* at most 12 a frame, 3 of the full bursts */
/* fire where the ring passes: houses, trees, cars, stalls, and pools of fire spread evenly over the circle (golden angle) */
function brennen(r, r1) { const F = window.HXFIRE, S = r.S; if (!F || !F.zuendeRing) return; F.zuendeRing(r.x, r.z, r1);
  const N = PHONE ? 9 : 16; while (r.n < N) { const d = S.radius * Math.sqrt((r.n + .8) / N) * .95; if (d > r1) break; const a = r.n * 2.39996 + r.x, x = r.x + Math.sin(a) * d, z = r.z + Math.cos(a) * d; r.n++;
    if (X.buildingAt(x, z) || X.waterAt(x, z) || (X.inPool && X.inPool(x, z))) continue; F.pools.push({ x, z, y: X.terrainH(x, z), r: rr(1, 2), t: 0, max: rr(7, 13), seed: R() * 100 }); }
  const B = window.HXBOOM; if (B && B.zuendeRing) r.autos = (r.autos || 0) + B.zuendeRing(r.x, r.z, r1, Math.min(1, (PHONE ? 3 : 6) - (r.autos || 0)));
  if (window.HXMARKT && HXMARKT.blast && r1 > 3) HXMARKT.blast(r.x, r.z, r1 - 2); }

// ------------------------------------------------------------------ the arm with the staff: up, held while the ring runs, down again. Returns where the staff points
Z.pose = ud => { const s = (performance.now() - Z.pose0) / 1000; if (s < 0 || s > .85) return null; const w = s < .14 ? s / .14 : s > .55 ? Math.max(0, 1 - (s - .55) / .3) : 1, e = w * w * (3 - 2 * w), L = (o, v) => o + (v - o) * e;
  ud.upper[0].rotation.x = L(ud.upper[0].rotation.x, -2.75); ud.upper[0].rotation.z = L(ud.upper[0].rotation.z, .12); ud.fore[0].rotation.x = L(ud.fore[0].rotation.x, -.2);
  ud.upper[1].rotation.x = L(ud.upper[1].rotation.x, -.5); ud.upper[1].rotation.z = L(ud.upper[1].rotation.z, -.9); ud.chest.rotation.x = L(ud.chest.rotation.x, -.14);
  return { yaw: 0, up: 1.6 + 5 * e }; };

// ------------------------------------------------------------------ sound: frost = a glassy shimmer over a cold hiss; fire = a deep whoosh; then cracking ice / hissing ash
let AC = null, NB = null, letzt = 0;
function ac() { try { AC = AC || new (window.AudioContext || window.webkitAudioContext)(); if (AC.state === 'suspended') AC.resume(); } catch (e) { } return AC; }
const out = c => window.HXSND ? HXSND.node(AC, c) : AC.destination, frei = (c, d) => !window.HXSND || !HXSND.voice || HXSND.voice(c, d);
function rausch(t, typ, f0, f1, dur, vol, cat, q, an) { if (!frei(cat, dur)) return; if (!NB || NB.sampleRate !== AC.sampleRate) { NB = AC.createBuffer(1, AC.sampleRate * 2, AC.sampleRate); const d = NB.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = R() * 2 - 1; }
  const n = AC.createBufferSource(), f = AC.createBiquadFilter(), g = AC.createGain(); n.buffer = NB; n.loop = true; f.type = typ; f.Q.value = q || .7; f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(f1, t + dur);
  g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + (an || .01)); g.gain.exponentialRampToValueAtTime(.0001, t + dur); n.connect(f).connect(g).connect(out(cat)); n.start(t, R()); n.stop(t + dur + .02); }
function ton(t, f0, f1, dur, vol, cat, typ) { const o = AC.createOscillator(), g = AC.createGain(); o.type = typ || 'sine'; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur); g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + .015); g.gain.exponentialRampToValueAtTime(.0001, t + dur); o.connect(g).connect(out(cat)); o.start(t); o.stop(t + dur + .02); }
function klang(S) { if (!ac()) return; const t = AC.currentTime + .1;
  if (S.feuer) { rausch(t, 'bandpass', 160, 900, .5, .9, 'explosion', .8, .12); rausch(t + .1, 'lowpass', 900, 90, 1.7, .9, 'explosion', .7, .1); ton(t + .06, 92, 30, .9, .8, 'explosion'); return; }
  if (S.gift) { rausch(t, 'lowpass', 300, 1100, .8, .5, 'effekte', 3, .15); ton(t, 70, 150, .55, .4, 'effekte'); for (let i = 0; i < 9; i++) { const f = rr(180, 420); ton(t + rr(.05, .95), f, f * 2.2, .08, .13, 'effekte'); } return; }
  rausch(t, 'bandpass', 900, 2600, .75, .28, 'effekte', 1.1, .1); ton(t, 150, 60, .3, .35, 'effekte'); [660, 990, 1320, 1760].forEach((f, i) => ton(t + i * .045, f * 1.02, f * .97, .7 - i * .08, .07, 'effekte', 'triangle')); }
function knirsch(eis) { const j = performance.now(); if (j - letzt < 55 || !AC || AC.state !== 'running') return; letzt = j; const t = AC.currentTime + .005; if (eis) { rausch(t, 'bandpass', rr(2200, 3200), 1300, .09, .3, 'effekte', 2.5); ton(t, rr(1500, 2300), 900, .07, .07, 'effekte', 'triangle'); } else rausch(t, 'bandpass', 1500, 350, .22, .22, 'effekte', .8); }

// ------------------------------------------------------------------ per frame, only while a spell runs
let laeuft = false, last = 0;
function wach() { if (laeuft) return; laeuft = true; last = performance.now(); requestAnimationFrame(loop); }
function loop(now) { const dt = Math.min(.05, Math.max(0, now - last) / 1000); last = now;
  if (Z.warte && (Z.warte.t -= dt) <= 0) { const S = Z.warte.S; Z.warte = null; try { los(S); } catch (e) { console.warn('zauber', e); } }
  for (let i = Z.ringe.length - 1; i >= 0; i--) { let an = false; try { an = schritt(Z.ringe[i], dt); } catch (e) { console.warn('zauber', e); Z.ringe[i].m.visible = false; } if (!an) Z.ringe.splice(i, 1); }
  sterben(); if (Z.warte || Z.ringe.length || Z.opfer.length) requestAnimationFrame(loop); else laeuft = false; }
window.HXZAUBER = Z;
})();
