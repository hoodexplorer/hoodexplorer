/* HoodExplorer – Zombies (Runde 348/349, Nutzer: "eine Option, die Zombies aktiviert, viele Zombies, die man zusätzlich überfahren kann";
   "sie sollen nicht grün sein"). Einstellungen → Gore → Zombies (aus als Standard) und ihre Anzahl. Zombies sind Pixel-Sprites aus
   figursprite.js: dieselben Körper und Kleidung wie die Passanten (auch Berufe), aber ausgeblichen und verschmutzt, fahle graue Haut,
   dunkle Augen, Blut, mal ein zerrissener Ärmel; zwei Haltungen (Arme vorgestreckt / zusammengesackt mit hängendem Kopf).
   Sie stehen überall um die Spielfigur (nicht in Häusern, nicht im Wasser), schlurfen ziellos herum und wanken auf die Spielfigur
   bzw. das gefahrene Auto zu, sobald es nah ist. Ein Auto, das einen Zombie schnell genug trifft, lässt ihn zerplatzen (Fetzen in
   seinen Farben, Blut - auch ohne die Gore-Option Passanten, die Option Zombies ist die Zustimmung); langsam schiebt es ihn nur beiseite.
   Ein Zähler zeigt, wie viele überfahren wurden. Kosten: ein Draw Call, Bewegung O(n) pro Bild; Atlas beim ersten Einschalten. */
(() => {
  'use strict';
  const X = window.HXTR; if (!X || !window.THREE || !window.HXFS) return;
  const PHONE = matchMedia('(pointer:coarse)').matches, NMAX = PHONE ? 80 : 160;
  const Z = { on: false, n: PHONE ? 40 : 70, list: [], built: false, next: 0, count: 0 };
  try { Z.on = localStorage.getItem('hx.zombies') === 'true'; const n = +localStorage.getItem('hx.zombieN'); if (n) Z.n = Math.min(NMAX, n); } catch (e) { }
  const rr = (a, b) => a + (b - a) * Math.random(), NV = PHONE ? 6 : 10;
  function build() {
    Z.built = true; const FS = window.HXFS; if (!FS) return; const sd = (Date.now() % 99991) + 7, L = [];
    for (let v = 0; v < NV; v++) { const b = FS.passant(sd + v * 53), art = v % 2 ? 'zombie' : 'zombie2'; L.push({ r: b.r, kl: FS.zombie(b.kl, v + 1, 'gruen'), art, stand: art }); }
    Z.sprite = FS.crowd(L, NMAX, X.scene); Z.cols = Z.sprite.cols; }

  const free = (x, z) => !X.buildingAt(x, z) && !X.waterAt(x, z) && !(X.inPool && X.inPool(x, z));
  function spawn(px, pz, near) {
    for (let tr = 0; tr < 12; tr++) {
      const a = Math.random() * 6.283, d = near ? rr(25, 70) : rr(40, 150), x = px + Math.sin(a) * d, z = pz + Math.cos(a) * d;
      if (!free(x, z)) continue; const y = X.terrainH(x, z); if (!isFinite(y)) continue;
      Z.list.push({ x, z, y, h: Math.random() * 6.283, v: rr(.35, .7), chase: rr(.9, 1.6), var: (Math.random() * NV) | 0, step: Math.random() * 4, turn: rr(2, 6), hy: 0, hx: x, hz: z, wob: Math.random() * 6 });
      return true; }
    return false;
  }
  function advance(p, dt, tx, tz) {
    if (p.stun && p.stun > performance.now()) return; /* Runde 573: held by a sword lunge or a hit */
    const dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz); let sp = p.v;
    if (d < 45 && d > 1.3) { let dh = Math.atan2(dx, dz) - p.h; dh = Math.atan2(Math.sin(dh), Math.cos(dh)); p.h += dh * Math.min(1, dt * 2.5); sp = p.chase; } /* smells the player: shambles towards it */
    else if (d <= 1.3) sp = 0;
    else if ((p.turn -= dt) < 0) { p.turn = rr(2, 7); p.h += rr(-1.2, 1.2); }
    p.wob += dt * 2.2; const hh = p.h + Math.sin(p.wob) * .25; /* a staggering line */
    const nx = p.x + Math.sin(hh) * sp * dt, nz = p.z + Math.cos(hh) * sp * dt;
    if (sp > 0 && !free(nx, nz)) { p.h += rr(1.5, 3); p.turn = rr(1, 3); return; }
    p.step += Math.hypot(nx - p.x, nz - p.z) / .32; p.x = nx; p.z = nz;
    if (!p.hy || Math.abs(nx - p.hx) + Math.abs(nz - p.hz) > 1) { p.hx = nx; p.hz = nz; p.y = X.terrainH(nx, nz, p.y + 1); p.hy = 1; }
  }

  /* the counter: a small badge under the coins, only while the option is on */
  const badge = document.createElement('div'); badge.id = 'zombieZaehler';
  badge.style.cssText = 'position:fixed;left:10px;top:76px;z-index:5;padding:3px 9px;border-radius:12px;background:rgba(20,28,18,.82);color:#b9d98a;font:600 12px/1.4 sans-serif;pointer-events:none;display:none';
  document.body.appendChild(badge);
  const showCount = () => { badge.style.display = 'none'; }; /* Runde 411: the counter is the small pill of statistik.js now */
  /* Runde 367 (Nutzer: "die Zombies abschießen können, die dann zerplatzen"): a hit from the rifle bursts the zombie like a car does */
  Z.shot = (p, vx, vz) => { const i = Z.list.indexOf(p); if (i < 0) return; Z.list.splice(i, 1); Z.count++; showCount(); window.HXSTAT && HXSTAT.add('zombies'); if (p.tod) return window.HXZAUBER.zerfall(p); /* Runde 617: ice or ash instead of gore */
    if (window.HXGORE && HXGORE.burst) HXGORE.burst({ x: p.x, y: p.y, z: p.z, var: 0, cols: Z.cols[p.var], blut: .55 }, vx, vz, 9); };

  function hits() {
    const D = X.DRV, V = X.DV; if (!D.on || !D.car || !Z.list.length) return;
    const sp = Math.hypot(V.vx, V.vz), fx = Math.sin(V.h), fz = Math.cos(V.h), rx = Math.cos(V.h), rz = -Math.sin(V.h), L = D.car.len / 2 + .6, W = 1.3;
    for (let i = Z.list.length - 1; i >= 0; i--) { const p = Z.list[i], dx = p.x - V.x, dz = p.z - V.z; if (dx * dx + dz * dz > 400 || Math.abs(p.y - V.y) > 2) continue;
      const al = dx * fx + dz * fz, la = dx * rx + dz * rz; if (Math.abs(al) >= L || Math.abs(la) >= W) continue;
      if (sp >= 2.5) { Z.list.splice(i, 1); Z.count++; showCount(); window.HXSTAT && HXSTAT.add('zombies');
        if (window.HXGORE && HXGORE.burst) HXGORE.burst({ x: p.x, y: p.y, z: p.z, var: 0, cols: Z.cols[p.var], blut: .55 }, V.vx, V.vz, sp);
        continue; }
      if (sp > .3) { const na = (al >= 0 ? 1 : -1) * (L + .15); p.x = V.x + fx * na + rx * la; p.z = V.z + fz * na + rz * la; p.hy = 0; } } /* slow: pushed ahead */
  }

  function draw() { if (Z.sprite) Z.sprite.draw(Z.list, X.camera.position, 1.9); }
  let last = performance.now();
  function loop(now) {
    requestAnimationFrame(loop); const dt = Math.min(.1, (now - last) / 1000); last = now;
    const P = X.P; if (!Z.on || !P.placed || X.ISO !== null || X.PRUEF !== null) { if (Z.list.length) { Z.list = []; if (Z.built) draw(); } return; }
    if (!Z.built) { if (!X.tiles.size) return; build(); }
    const D = X.DRV, tx = D.on ? X.DV.x : P.x, tz = D.on ? X.DV.z : P.z;
    Z.list = Z.list.filter(p => Math.hypot(p.x - tx, p.z - tz) < 200);
    if (Z.list.length < Z.n && now > Z.next) { spawn(tx, tz, Z.list.length < Z.n * .3); Z.next = now + (Z.list.length < Z.n * .5 ? 15 : 80); }
    for (const p of Z.list) advance(p, dt, tx, tz);
    hits(); draw();
  }
  requestAnimationFrame(loop);

  const el = document.getElementById('tZombies'), rn = document.getElementById('rZombieN'), rl = document.getElementById('rZombieNL');
  if (el) { el.checked = Z.on; el.addEventListener('change', () => { Z.on = el.checked; try { localStorage.setItem('hx.zombies', Z.on); } catch (e) { } showCount(); }); }
  if (rn) { rn.max = NMAX; rn.value = Z.n; rl.textContent = Z.n; rn.addEventListener('input', () => { Z.n = +rn.value; rl.textContent = Z.n; try { localStorage.setItem('hx.zombieN', Z.n); } catch (e) { } }); }
  showCount();
  window.HXZOMBIES = Z;
})();
