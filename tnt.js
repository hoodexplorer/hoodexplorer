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
  const B = window.HXBOOM; if (B) { B.explode(c.x, c.y - c.dy, c.z, 1.7); B.knockNear(c.x, c.z, R, 1.2); }
  if (window.HXFIRE && HXFIRE.blast) HXFIRE.blast(c.x, c.y, c.z, c.dy > .5 ? 3.2 : 2.4);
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
T.R = R;
window.HXTNT = T;
})();
