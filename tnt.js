/* Runde 378 (Nutzer: "TNT soll man ablegen können ... mehrere ablegen, dann den Zünder wählen und draufdrücken, dann explodieren die alle.
   Dadurch sollen Häuser weggesprengt werden können, auf Autos gelegt die Autos, Zombies und Leute in der Nähe auch").
   Research (GTA sticky bombs): place several charges, they stick to what they touch (walls, cars), one remote sets them all off.
   - place(): a charge goes in front of the player - onto a parked car's roof if one is there, onto a house wall if one is right ahead,
     otherwise on the ground. Uses up one TNT (HXWAFFEN supply).
   - fire(): the detonator - every charge goes off, a short beep, then one after another 0.12 s apart (a chain, not one bang).
   - a blast (radius R): the car explosion's sprites and sound (HXBOOM), parked cars flung away and burning, houses whose wall is within
     R blown open (HXFIRE.blast, same ruin as a gas explosion) and farther ones set alight, zombies and passers-by close by burst,
     farther passers-by run away. Cost: one charge is a sprite and a tiny blinking light; the blast reuses the existing systems. */
(function () {
'use strict';
const R = 6.5, MAX = 24;
const T = { list: [] };
let tex = null, beepT = 0;
const X = () => window.HXTR;
function texture() { if (tex) return tex; const W = window.HXWAFFEN, c = document.createElement('canvas'); c.width = 16; c.height = 16; const g = c.getContext('2d'); if (W && W.draw.tnt) W.draw.tnt(g);
  tex = new THREE.CanvasTexture(c); tex.magFilter = tex.minFilter = THREE.NearestFilter; tex.generateMipmaps = false; return tex; }
function say(t, ms) { if (window.HXWAFFEN && HXWAFFEN.toast) HXWAFFEN.toast(t, ms); }
T.place = () => { const x = X(); if (!x || !x.P) return; const P = x.P, W = window.HXWAFFEN;
  if (T.list.length >= MAX) { say('Höchstens ' + MAX + ' Ladungen gleichzeitig – erst zünden.', 1800); return; }
  if (W && !W.take('tnt')) return;
  const fx = Math.sin(P.yaw), fz = Math.cos(P.yaw); let px = P.x + fx * .9, pz = P.z + fz * .9, py = x.terrainH(px, pz) + .2, on = 'Boden', car = null;
  const B = window.HXBOOM, c = B && B.carAt(P.x + fx * 1.6, P.z + fz * 1.6, 2.6);
  if (c) { car = c; px = c.x; pz = c.z; py = x.terrainH(px, pz) + 1.55; on = 'Auto'; }
  else if (window.HXFIRE && HXFIRE.wallAt) for (let d = .4; d <= 2; d += .2) { const qx = P.x + fx * d, qz = P.z + fz * d; if (HXFIRE.wallAt(qx, x.terrainH(qx, qz) + 1, qz)) { px = P.x + fx * (d - .25); pz = P.z + fz * (d - .25); py = x.terrainH(px, pz) + 1; on = 'Wand'; break; } }
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture(), alphaTest: .5 })); s.scale.set(.55, .55, 1); s.position.set(px, py, pz); x.scene.add(s);
  const l = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0xff2a1a, depthTest: false, transparent: true })); l.scale.set(.12, .12, 1); l.position.set(px, py + .32, pz); l.renderOrder = 9; x.scene.add(l);
  T.list.push({ x: px, y: py, z: pz, s, l, car, dy: py - x.terrainH(px, pz), t: Math.random() });
  sndClick(); say('TNT gelegt (' + on + ') · ' + T.list.length + (T.list.length === 1 ? ' Ladung' : ' Ladungen') + ' – Zünder wählen und drücken.', 2200); };
T.fire = () => { if (!T.list.length) { say('Keine Ladung gelegt – erst TNT ablegen.', 1600); return; } const now = performance.now(); if (now - beepT < 600) return; beepT = now;
  sndBeep(); const L = T.list.splice(0); L.sort((a, b) => Math.hypot(a.x - X().P.x, a.z - X().P.z) - Math.hypot(b.x - X().P.x, b.z - X().P.z));
  L.forEach((c, k) => setTimeout(() => blast(c), 260 + k * 120)); };
function blast(c) { const x = X(); x.scene.remove(c.s); x.scene.remove(c.l); c.s.material.dispose(); c.l.material.dispose();
  const B = window.HXBOOM; if (B) { B.explode(c.x, c.y - c.dy, c.z, 1.7, true); B.knockNear(c.x, c.z, R, 1.2); } sndBoom(c);
  if (window.HXFIRE && HXFIRE.blast) HXFIRE.blast(c.x, c.y, c.z, c.dy > .5 ? 3.2 : 2.4);
  if (window.HXMARKT && HXMARKT.blast) HXMARKT.blast(c.x, c.z, 6); /* Runde 383: market stalls fly apart */
  const Z = window.HXZOMBIES; if (Z && Z.list) for (const zb of Z.list.slice()) { const dx = zb.x - c.x, dz = zb.z - c.z, d = Math.hypot(dx, dz); if (d < R * 1.5) Z.shot(zb, dx / (d || 1) * 14, dz / (d || 1) * 14); }
  const PS = window.HXPASS, GR = window.HXGORE; if (PS && PS.list) for (let i = PS.list.length - 1; i >= 0; i--) { const p = PS.list[i]; const dx = p.x - c.x, dz = p.z - c.z, d = Math.hypot(dx, dz);
    if (d < R * 1.3 && !p.unit && GR && GR.burst) { GR.burst(p, dx / (d || 1) * 15, dz / (d || 1) * 15, 17); PS.list.splice(i, 1); }
    else if (d < 50 && !p.unit) { p.h = Math.atan2(dx, dz); p.v = 3.6; p.wait = 0; p.sx = p.x; p.sz = p.z; p.stop = 40; } } }
/* the charges blink */
function tick() { const x = X(); if (x && T.list.length) { const t = performance.now() / 1000;
    for (const c of T.list) { if (c.car && c.car.arr[c.car.i + 3] < 0) c.car = null;
      c.l.visible = ((t + c.t) % 1) < .18; } }
  requestAnimationFrame(tick); }
requestAnimationFrame(tick);
let AC = null; function ac() { try { AC = AC || new (window.AudioContext || window.webkitAudioContext)(); if (AC.state === 'suspended') AC.resume(); } catch (e) { } return AC; }
function out() { return window.HXSND ? HXSND.node(AC, 'effekte') : AC.destination; }
function tone(t, f, dur, vol, type) { const o = AC.createOscillator(), g = AC.createGain(); o.type = type || 'square'; o.frequency.value = f; g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.0005, t + dur); o.connect(g); g.connect(out()); o.start(t); o.stop(t + dur + .02); }
function sndClick() { if (!ac()) return; const t = AC.currentTime + .01; tone(t, 1800, .03, .12); tone(t + .05, 900, .05, .1, 'triangle'); }
function sndBeep() { if (!ac()) return; const t = AC.currentTime + .01; tone(t, 1480, .07, .14); tone(t + .1, 1480, .07, .14); tone(t + .2, 1980, .12, .16); }
/* Runde 380 (Nutzer: "Knall doller und dumpfer bei TNT"): a deep bang of its own instead of the brighter car explosion -
   a sub sweep 60 -> 22 Hz (1.6 s), a body thump 150 -> 40 Hz, a short muffled crack (low-passed at 1.8 kHz), a roar of noise low-passed
   600 -> 70 Hz over 3 s and a long brown-noise rumble; all through a soft clipper (loud and fat without hard clipping) and a limiter.
   Far away: later (343 m/s), quieter and darker. Several charges in a row: the first full, the others a little less, so a chain rolls */
let bus = null, booms = 0, boomT0 = 0;
function sndBoom(c) { if (!ac()) return; const P = X().P, d = Math.hypot(c.x - P.x, c.z - P.z); if (d > 400) return; const now = performance.now(); if (now - boomT0 > 2000) booms = 0; boomT0 = now; booms++;
  const sr = AC.sampleRate, t = AC.currentTime + .01 + Math.min(1, d / 343), near = Math.max(.05, 1 - d / 400), v = near * near * (booms === 1 ? 1 : .7), dark = 1 - near;
  if (!bus || bus.context !== AC) { const ws = AC.createWaveShaper(), cv = new Float32Array(2048); for (let i = 0; i < 2048; i++) { const x = i / 1023.5 - 1; cv[i] = Math.tanh(x * 3) / Math.tanh(3); } ws.curve = cv; ws.oversample = '2x';
    const lim = AC.createDynamicsCompressor(); lim.threshold.value = -6; lim.ratio.value = 12; lim.attack.value = .001; lim.release.value = .25; ws.connect(lim); lim.connect(window.HXSND ? HXSND.node(AC, 'explosion') : AC.destination); bus = ws; }
  const sine = (f0, f1, dur, g0) => { const o = AC.createOscillator(), g = AC.createGain(); o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur); g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(g0 * v, t + .006); g.gain.exponentialRampToValueAtTime(.0005, t + dur); o.connect(g); g.connect(bus); o.start(t); o.stop(t + dur + .05); };
  const noiseL = (dur, brown) => { const L = Math.floor(sr * dur), b = AC.createBuffer(1, L, sr), q = b.getChannelData(0); let y = 0; for (let i = 0; i < L; i++) { const w = Math.random() * 2 - 1; y = brown ? (y + .02 * w) / 1.02 : w; q[i] = brown ? y * 3.5 : w; } return b; };
  const nz = (dur, f0, f1, g0, at, brown) => { const s = AC.createBufferSource(), f = AC.createBiquadFilter(), g = AC.createGain(); s.buffer = noiseL(dur, brown); f.type = 'lowpass'; f.Q.value = .8; f.frequency.setValueAtTime(f0 * (1 - dark * .6), t); f.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(g0 * v, t + at); g.gain.exponentialRampToValueAtTime(.0005, t + dur); s.connect(f); f.connect(g); g.connect(bus); s.start(t); };
  sine(60 + Math.random() * 8, 22, 1.6, 1.5);   /* sub */
  sine(150, 40, .16, 1.3);                     /* thump */
  nz(.05, 1800, 900, .7 * near, .002);          /* muffled crack */
  nz(3, 600, 70, 1.4, .012);                   /* roar */
  nz(4.5, 160, 40, 1.1, .08, true);            /* rumble */ }
T.R = R;
window.HXTNT = T;
})();
