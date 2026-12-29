/* HoodExplorer – Baukasten der Fantasiewelten (Mittelalter, Western, Cyberpunk); in der Welt „Heute“ wird er nicht geladen.
   Alle Gebäude einer Kachel werden aus wenigen Flächen zu EINEM Netz mit EINEM Material zusammengesetzt; die Details sind Pixel-Texturen
   aus einem kleinen Atlas. Den Atlas malt der Browser beim Start selbst (Western, Cyberpunk) oder er liegt als Bild vor (Mittelalter).
   Lage: x rechts, y oben, Vorderseite +z. Je Fläche: Zelle des Atlas (aCell), Mittelfarbe für die Ferne (aAvg), Tönung und Leuchten (aTint),
   Bewegung im Shader (aSpin), Kreis des Gebäudes für den freien Blick auf die Figur (aBld).
   aSpin.w: 500+ schwingt um die Hochachse (Fahne, Schweif) · 10+ry Windrad · 100+ry Mühlrad · 200+Phase Rauch · 300+ry schwingendes Bein · 400+ry Wagenrad.
   Texel mit Deckung .75 leuchten nachts von selbst (Fenster, Neon). */
(() => {
  const X = window.HXTR; if (!X || !window.THREE || (window.HX_WELT || 'heute') === 'heute') return;
  const uNight = { value: 0 }, uTime = { value: 0 }, uAtSz = { value: new THREE.Vector2(512, 512) }, B = { CELLS: null, uNight, uTime, onReady: null };
  const rgb = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

  // ------------------------------------------------------------------ Atlas-Maler
  const pick = (r, a) => a[Math.floor(r() * a.length)];
  class Maler { // eine Zelle: Pixelbild, unten = v 0
    constructor(w, h, seed) { this.w = w; this.h = h; this.d = new Uint8ClampedArray(w * h * 4); this.s = seed || 7; }
    z() { return (this.s = (this.s * 16807) % 2147483647) / 2147483647; }
    p(x, y, c, a) { x |= 0; y |= 0; if (x < 0 || y < 0 || x >= this.w || y >= this.h) return this; const i = (y * this.w + x) * 4, k = typeof c === 'string' ? rgb(c) : c; this.d[i] = k[0]; this.d[i + 1] = k[1]; this.d[i + 2] = k[2]; this.d[i + 3] = a === undefined ? 255 : a; return this; }
    r(x, y, w, h, c, a) { const k = typeof c === 'string' ? rgb(c) : c; for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) this.p(i, j, k, a); return this; }
    l(x, y, w, h, c) { return this.r(x, y, w, h, c, 191); } // leuchtet
    all(c) { return this.r(0, 0, this.w, this.h, c); }
    dreh(cx, cy, r, c, a) { for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) if (i * i + j * j <= r * r + r * .6) this.p(cx + i, cy + j, c, a); return this; }
    linie(x0, y0, x1, y1, c, a) { const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1); for (let i = 0; i <= n; i++) this.p(Math.round(x0 + (x1 - x0) * i / n), Math.round(y0 + (y1 - y0) * i / n), c, a); return this; }
    korn(k) { for (let i = 0; i < this.d.length; i += 4) if (this.d[i + 3] === 255) { const f = 1 + (this.z() - .5) * k; this.d[i] *= f; this.d[i + 1] *= f; this.d[i + 2] *= f; } return this; }
  }
  B.male = (W, H, defs, bild, alt) => { // defs: { name: [w, h, m => …] }; bild + alt: vorhandener Atlas oben, seine Zellen
    const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'), Z = {}; let x = 0, y = 0, rh = 0;
    if (bild) { g.drawImage(bild, 0, 0); const f = bild.height / H; for (const k in alt) { const a = alt[k].slice(); a[1] = 1 - f + a[1] * f; a[3] *= f; Z[k] = a; } y = bild.height; }
    let sd = 11; for (const n of Object.keys(defs).sort((a, b) => defs[b][1] - defs[a][1])) { const [w, h, fn] = defs[n], m = new Maler(w, h, sd += 97); fn(m);
      if (x + w > W) { x = 0; y += rh; rh = 0; } rh = Math.max(rh, h); if (y + h > H) { console.warn('Baukasten: Atlas voll bei ' + n); break; }
      const im = g.createImageData(w, h); im.data.set(m.d); g.putImageData(im, x, y); let r = 0, gg = 0, b = 0, a = 0, q = 0; for (let i = 0; i < m.d.length; i += 4) if (m.d[i + 3]) { r += m.d[i]; gg += m.d[i + 1]; b += m.d[i + 2]; a += m.d[i + 3]; q++; }
      const voll = q === w * h; q = (q || 1) * 255; if (!voll) r = -q; /* Sticker mit Löchern: nie die Mittelfarbe */ Z[n] = [x / W, 1 - (y + h) / H, w / W, h / H, w, h, r / q, gg / q, b / q, a / q]; x += w; }
    const t = new THREE.CanvasTexture(c); t.magFilter = t.minFilter = THREE.LinearFilter; t.generateMipmaps = false; t.repeat.set(1 / 256, 1 / 256);
    uAtSz.value.set(W, H); mat.map = t; mat.needsUpdate = true; B.CELLS = Z; if (B.onReady) B.onReady(); };
  const mat = B.mat = new THREE.MeshLambertMaterial({ alphaTest: .5, side: THREE.DoubleSide }); mat.extensions = { derivatives: true };
  { const c = document.createElement('canvas'); c.width = c.height = 2; mat.map = new THREE.CanvasTexture(c); }

  // ------------------------------------------------------------------ Geometrie-Sammler mit Lage-Stapel
  const WEISS = [255, 255, 255];
  /* Sammelpuffer: ein Satz für alle Bauten (wächst bei Bedarf), netz() schneidet ab. Drehteile (aSpin) stehen selten – nur dann trägt das Netz das Attribut */
  const V = { max: 0, i: new Uint32Array(0) };
  function platzFuer(n, ni) { if (n > V.max) { const m = Math.max(n, V.max * 2, 16384), A = { p: [Float32Array, 3], b: [Float32Array, 3], s: [Float32Array, 4], n: [Int8Array, 4], uv: [Uint16Array, 2], c: [Uint16Array, 4], g: [Uint8Array, 4], a: [Uint8Array, 4] }; for (const k in A) { const q = new A[k][0](m * A[k][1]); if (V[k]) q.set(V[k]); V[k] = q; } V.max = m; }
    if (ni > V.i.length) { const q = new Uint32Array(Math.max(ni, V.i.length * 2, 32768)); q.set(V.i); V.i = q; } }
  class K {
    constructor() { this.nv = 0; this.ni = 0; this.dr = false; this.bc = [0, 0, 0]; this.spin = [0, 0, 0, 0]; this.T = [[0, 0, 0, 0]]; this.ton = WEISS; this.y0 = 0; this.aoH = 3; this.sh = null; }
    push(x, y, z, r) { const [px, py, pz, pr] = this.T[this.T.length - 1], c = Math.cos(pr), s = Math.sin(pr); this.T.push([px + x * c + z * s, py + y, pz - x * s + z * c, pr + (r || 0)]); }
    pop() { this.T.pop(); }
    P(x, y, z) { const [px, py, pz, pr] = this.T[this.T.length - 1], c = Math.cos(pr), s = Math.sin(pr), h = this.sh; let X = px + x * c + z * s, Z = pz - x * s + z * c; const Y = py + y; if (h) { X += h[0] * (Y - this.y0); Z += h[1] * (Y - this.y0); } return [X, Y, Z]; } // sh: das Haus lehnt sich etwas (Meter je Höhenmeter)
    farbe(h) { this.ton = h ? rgb(h) : WEISS; return this; } // Tönung der nächsten Flächen (leuchtende Texel behalten ihre Farbe)
    poly(pts, uvs, cell, glow) { // ebenes Vieleck als Dreiecksfächer
      if (cell === 'c_n') { cell = 'c'; glow = 1; } // Leuchtfarbe: die Tönung selbst glüht
      const C = B.CELLS[cell] || B.CELLS.c_putz || B.CELLS.c, W = pts.map(p => this.P(p[0], p[1], p[2])), v0 = this.nv, [A, D, E] = W;
      let nx = (D[1] - A[1]) * (E[2] - A[2]) - (D[2] - A[2]) * (E[1] - A[1]), ny = (D[2] - A[2]) * (E[0] - A[0]) - (D[0] - A[0]) * (E[2] - A[2]), nz = (D[0] - A[0]) * (E[1] - A[1]) - (D[1] - A[1]) * (E[0] - A[0]); const nl = 127 / (Math.hypot(nx, ny, nz) || 1);
      const m = W.length; platzFuer(v0 + m, this.ni + m * 3); const q = C.fest || (C.fest = [...[0, 1, 2, 3].map(k => Math.round(C[k] * 65535)), ...[6, 7, 8].map(k => Math.round((C[k] === undefined ? .5 : Math.max(0, C[k])) * 255)), C[6] < 0 ? 0 : Math.round((C[9] === undefined ? 1 : Math.max(.02, C[9])) * 255)]), t = this.ton, sp = this.spin, bc = this.bc; if (sp[3]) this.dr = true;
      /* Runde 697: soft shading for free in the corner colours - walls get darker and cooler towards the ground, sloping roofs towards the eaves */
      const steil = Math.abs(ny) * nl < 40, flach = Math.abs(ny) * nl > 121, ao = !glow && !flach; let lo = 0, sp1 = 0; if (ao && !steil) { lo = 1e9; let hi = -1e9; for (const q1 of W) { lo = Math.min(lo, q1[1]); hi = Math.max(hi, q1[1]); } sp1 = hi - lo; }
      for (let k = 0; k < m; k++) { const v = v0 + k, v3 = v * 3, v4 = v * 4; V.p[v3] = W[k][0]; V.p[v3 + 1] = W[k][1]; V.p[v3 + 2] = W[k][2]; V.n[v4] = nx * nl; V.n[v4 + 1] = ny * nl; V.n[v4 + 2] = nz * nl; V.uv[v * 2] = Math.max(0, uvs[k][0] * 256 + .5); V.uv[v * 2 + 1] = Math.max(0, uvs[k][1] * 256 + .5);
        V.c[v4] = q[0]; V.c[v4 + 1] = q[1]; V.c[v4 + 2] = q[2]; V.c[v4 + 3] = q[3]; V.a[v4] = q[4]; V.a[v4 + 1] = q[5]; V.a[v4 + 2] = q[6]; V.a[v4 + 3] = q[7]; let f = 1; if (ao) { f = .7 + .3 * Math.max(0, Math.min(1, (W[k][1] - this.y0) / this.aoH)); if (sp1 > .4) f *= .8 + .2 * (W[k][1] - lo) / sp1; } V.g[v4] = t[0] * f; V.g[v4 + 1] = t[1] * f; V.g[v4 + 2] = t[2] * (f + (1 - f) * .3); V.g[v4 + 3] = (glow || 0) * 255;
        V.s[v4] = sp[0]; V.s[v4 + 1] = sp[1]; V.s[v4 + 2] = sp[2]; V.s[v4 + 3] = sp[3]; V.b[v3] = bc[0]; V.b[v3 + 1] = bc[1]; V.b[v3 + 2] = bc[2]; }
      this.nv = v0 + m; for (let i = 1; i + 1 < m; i++) { V.i[this.ni++] = v0; V.i[this.ni++] = v0 + i; V.i[this.ni++] = v0 + i + 1; }
    }
    wall(a, b, y0, h, cell, rep, u0) { // senkrechtes Viereck a=(x,z) → b; rep = [Meter je Kachel] → Wiederholung; u0 Versatz in Kacheln
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]), s = u0 || 0, u = rep ? L / rep[0] : .998, v = rep ? h / rep[1] : .998, o = rep ? 0 : .002;
      this.poly([[a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], y0 + h, b[1]], [a[0], y0 + h, a[1]]], [[o + s, o], [u + s, o], [u + s, v], [o + s, v]], cell);
    }
    box(w, d, h, x, y, z, cell, rep, top = true) {
      const a = [x - w / 2, z + d / 2], b = [x + w / 2, z + d / 2], c = [x + w / 2, z - d / 2], e = [x - w / 2, z - d / 2];
      for (const [p, q] of [[a, b], [b, c], [c, e], [e, a]]) this.wall(p, q, y, h, cell, rep);
      if (top) this.poly([[a[0], y + h, a[1]], [b[0], y + h, b[1]], [c[0], y + h, c[1]], [e[0], y + h, e[1]]], [[0, 0], [w / (rep ? rep[0] : w), 0], [w / (rep ? rep[0] : w), d / (rep ? rep[1] : d)], [0, d / (rep ? rep[1] : d)]], cell);
    }
    prism(r, h, x, y, z, n, cell, rep = [3.2, 3.2], r1 = r) {
      for (let i = 0; i < n; i++) { const a0 = i / n * 6.2832, a1 = (i + 1) / n * 6.2832, s = 2 * Math.PI * r / n / rep[0];
        this.poly([[x + Math.cos(a0) * r, y, z + Math.sin(a0) * r], [x + Math.cos(a1) * r, y, z + Math.sin(a1) * r], [x + Math.cos(a1) * r1, y + h, z + Math.sin(a1) * r1], [x + Math.cos(a0) * r1, y + h, z + Math.sin(a0) * r1]],
          [[i * s, 0], [(i + 1) * s, 0], [(i + 1) * s, h / rep[1]], [i * s, h / rep[1]]], cell); }
    }
    cone(r, h, x, y, z, n, cell, rot = 0) {
      const sl = Math.hypot(r, h), wb = 2 * r * Math.sin(Math.PI / n) / 1.6;
      for (let i = 0; i < n; i++) { const a0 = rot + i / n * 6.2832, a1 = rot + (i + 1) / n * 6.2832;
        this.poly([[x + Math.cos(a0) * r, y, z + Math.sin(a0) * r], [x + Math.cos(a1) * r, y, z + Math.sin(a1) * r], [x, y + h, z]], [[0, 0], [wb, 0], [wb / 2, sl / 1.6]], cell); }
    }
    platte(x0, z0, x1, z1, y, cell, rep) { this.poly([[x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0]], [[0, 0], [(x1 - x0) / rep, 0], [(x1 - x0) / rep, (z1 - z0) / rep], [0, (z1 - z0) / rep]], cell); }
    sticker(name, x, y, z, rot = 0, w, h, out = .04, glow = 0) { // Bild auf der Wand, Blick +z (lokal), Mitte unten bei (x, y, z)
      const C = B.CELLS[name]; if (!C) return; w = w || C[4] / 20; h = h || C[5] / 20;
      this.push(x, y, z, rot); this.poly([[-w / 2, 0, out], [w / 2, 0, out], [w / 2, h, out], [-w / 2, h, out]], [[.002, .002], [.998, .002], [.998, .998], [.002, .998]], name, glow); this.pop();
    }
    sprite(name, x, y, z, k = 1, rot = 0, glow = 0) { // Kreuz aus zwei Bildern
      const C = B.CELLS[name]; if (!C) return; const w = C[4] / 20 * k, h = C[5] / 20 * k;
      for (const a of [rot, rot + Math.PI / 2]) { const c = Math.cos(a) * w / 2, s = Math.sin(a) * w / 2;
        this.poly([[x - c, y, z - s], [x + c, y, z + s], [x + c, y + h, z + s], [x - c, y + h, z - s]], [[.002, .002], [.998, .002], [.998, .998], [.002, .998]], name, glow); }
    }
    /* Körper aus Ringen: je Ring [y, z der einen Kante, y, z der anderen, Breite dort, Breite hier]; Deckel an den Enden */
    loft(R, x0 = 0, cell = 'c', d0 = true, d1 = true) {
      const E = R.map(q => [[x0 - q[4] / 2, q[0], q[1]], [x0 + q[4] / 2, q[0], q[1]], [x0 + q[5] / 2, q[2], q[3]], [x0 - q[5] / 2, q[2], q[3]]]), U = [[.05, .05], [.95, .05], [.95, .95], [.05, .95]];
      for (let i = 1; i < E.length; i++) for (let j = 0; j < 4; j++) { const n = (j + 1) % 4; this.poly([E[i - 1][j], E[i - 1][n], E[i][n], E[i][j]], U, cell); }
      if (d0) this.poly(E[0], U, cell); if (d1) this.poly(E[E.length - 1], U, cell); }
    /* echte Körper statt gekreuzter Bilder: Fass, Kiste, Heuhaufen */
    fass(x, y, z, s = 1) { const r = .36 * s, h = 1.0 * s; for (const [y0, r0, r1] of [[0, .82, 1], [.5, 1, .82]]) for (let i = 0; i < 6; i++) { const a = i / 6 * 6.2832, b = (i + 1) / 6 * 6.2832; this.poly([[x + Math.cos(a) * r * r0, y + y0 * h, z + Math.sin(a) * r * r0], [x + Math.cos(b) * r * r0, y + y0 * h, z + Math.sin(b) * r * r0], [x + Math.cos(b) * r * r1, y + (y0 + .5) * h, z + Math.sin(b) * r * r1], [x + Math.cos(a) * r * r1, y + (y0 + .5) * h, z + Math.sin(a) * r * r1]], [[.02, y0 + .01], [.98, y0 + .01], [.98, y0 + .49], [.02, y0 + .49]], 'fassw'); }
      this.poly([0, 1, 2, 3, 4, 5].map(i => [x + Math.cos(i / 6 * 6.2832) * r * .8, y + h, z + Math.sin(i / 6 * 6.2832) * r * .8]), [0, 1, 2, 3, 4, 5].map(i => [.3 + .1 * (i % 3), .75]), 'fassw'); }
    kiste(x, y, z, s = 1, rot = 0) { this.push(x, y, z, rot); const a = .45 * s, C = [[-a, a], [a, a], [a, -a], [-a, -a]]; for (let i = 0; i < 4; i++) this.wall(C[i], C[(i + 1) % 4], 0, a * 1.8, 'kistew'); this.poly([[-a, a * 1.8, a], [a, a * 1.8, a], [a, a * 1.8, -a], [-a, a * 1.8, -a]], [[.02, .02], [.98, .02], [.98, .98], [.02, .98]], 'kistew'); this.pop(); }
    haufen(x, y, z, r = 1, h = 1, cell = 'heuw') { for (let i = 0; i < 7; i++) { const a = i / 7 * 6.2832, b = (i + 1) / 7 * 6.2832, k0 = 1 + (i % 3) * .08, k1 = 1 + ((i + 1) % 7 % 3) * .08, P = (w, q, yy) => [x + Math.cos(w) * r * q, y + yy, z + Math.sin(w) * r * q]; this.poly([P(a, k0, 0), P(b, k1, 0), P(b, .62 * k1, h * .72), P(a, .62 * k0, h * .72)], [[i * .3, 0], [i * .3 + .3, 0], [i * .3 + .26, .5], [i * .3 + .04, .5]], cell); this.poly([P(a, .62 * k0, h * .72), P(b, .62 * k1, h * .72), P(0, 0, h)], [[i * .3, .5], [i * .3 + .3, .5], [i * .3 + .15, .8]], cell); } }
    dreh(x, y, z, code) { if (code === undefined) { this.spin = [0, 0, 0, 0]; return; } const W = this.P(x, y, z), ry = this.T[this.T.length - 1][3]; this.spin = [W[0], W[1], W[2], code + ((ry % 6.2832) + 6.2832) % 6.2832]; }
    rauch(x, y, z, n = 3, k = .55, glow = 0) { // aufsteigende Wölkchen, immer zur Kamera gedreht (Shader)
      const W = this.P(x, y, z), T = this.T, s = this.spin, b = this.bc; this.T = [[0, 0, 0, 0]]; this.bc = [0, 0, 0]; const ph = Math.abs(W[0] * 7.3 + W[2] * 3.1) % 6.2;
      for (let i = 0; i < n; i++) { this.spin = [W[0], W[1], W[2], 200 + (ph + i * 6.283 / n) % 6.283]; this.poly([[W[0] - k, W[1] - k, W[2]], [W[0] + k, W[1] - k, W[2]], [W[0] + k, W[1] + k, W[2]], [W[0] - k, W[1] + k, W[2]]], [[.002, .002], [.998, .002], [.998, .998], [.002, .998]], 'rauch', glow); }
      this.T = T; this.spin = s; this.bc = b; }
    netz() { // 48 Byte je Ecke, vier Ecken je Viereck; uv in 1/256 (mat.map.repeat)
      const g = new THREE.BufferGeometry(), n = this.nv, A = (name, a, k, norm) => g.setAttribute(name, new THREE.BufferAttribute(a.slice(0, n * k), k, norm));
      A('position', V.p, 3); A('normal', V.n, 4, true); A('uv', V.uv, 2); A('aCell', V.c, 4, true); A('aTint', V.g, 4, true); A('aAvg', V.a, 4, true); if (this.dr) A('aSpin', V.s, 4); A('aBld', V.b, 3);
      g.setIndex(new THREE.BufferAttribute(n > 65535 ? V.i.slice(0, this.ni) : Uint16Array.from(V.i.subarray(0, this.ni)), 1)); g.computeBoundingSphere(); g.boundingSphere.radius += 12; return g; }
  }
  B.K = K;

  // ------------------------------------------------------------------ Material: Atlas-Zelle, Wiederholung, Nachtglühen, Bewegung
  /* Runde 167: a building that really stands between the figure and the camera dissolves as a whole into a pixel pattern; big estates (aBld.z -1)
     only get a small dithered hole along the line of sight */
  B.prep = (sh, U) => {
    sh.uniforms.uNight = uNight; sh.uniforms.uTime = uTime; sh.uniforms.uAtSz = uAtSz; sh.uniforms.uPlayer = U.uPlayer; sh.uniforms.uToCam = U.uToCam; sh.uniforms.uCamDist = U.uCamDist;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 aCell, aSpin, aAvg, aTint; attribute vec3 aBld; uniform float uTime; varying vec4 vCell, vAvg, vTint; varying vec3 vBld, vWp; varying float vRauch;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvCell = aCell; vTint = aTint; vBld = aBld; vAvg = aAvg;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWp = (modelMatrix * vec4(transformed, 1.0)).xyz;')
      .replace('#include <begin_vertex>', `vec3 transformed = vec3(position); vRauch = 0.0;
        if (aSpin.w > 499.0) { vec3 q = transformed - aSpin.xyz; float a = sin(uTime * 2.1 + aSpin.x + aSpin.z + (aSpin.w - 500.0)) * .3, c = cos(a), s = sin(a); transformed = aSpin.xyz + vec3(q.x * c + q.z * s, q.y, q.z * c - q.x * s); } // flags, tails
        else if (aSpin.w > 5.0) { vec3 q = transformed - aSpin.xyz; float w = aSpin.w;
          if (w > 199.0 && w < 210.0) { float t = fract(uTime * .11 + (w - 200.0) / 6.2832); vec3 rt = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]), up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
            transformed = aSpin.xyz + (rt * q.x + up * q.y) * (.6 + t * 1.7) + vec3(t * t * 3.5, t * 6.5, t * 1.2); vRauch = max(t, .01); }
          else { float ry = w > 399.0 ? w - 400.0 : w > 299.0 ? w - 300.0 : w > 50.0 ? w - 100.0 : w - 10.0, a = w > 399.0 ? uTime * 2.6 : w > 299.0 ? sin(uTime * 7.0 + aSpin.x * 9.0 + aSpin.z * 5.0) * .42 : uTime * (w > 50.0 ? -.7 : .45);
            vec3 n = vec3(sin(ry), 0.0, cos(ry)); float c = cos(a), s = sin(a); transformed = aSpin.xyz + q * c + cross(n, q) * s + n * dot(n, q) * (1.0 - c); } }`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec4 vCell, vAvg, vTint; uniform float uNight; varying vec3 vBld, vWp; varying float vRauch; uniform vec2 uAtSz; float hxLeucht = 0.0;\nuniform vec3 uPlayer; uniform vec3 uToCam; uniform float uCamDist;\nfloat hxB2(vec2 a){a=floor(a);return fract(a.x*0.5+a.y*a.y*0.75);} float hxBayer(vec2 a){return hxB2(0.5*a)*0.25+hxB2(a);}')
      .replace('void main() {', `void main() {
        if (vRauch > 0.0 && hxBayer(gl_FragCoord.xy) < .25 + vRauch * .75) discard;
        if (vBld.z != 0.0 && uCamDist > 0.5) { float hl = max(length(uToCam.xz), 1e-4); vec2 tc = uToCam.xz / hl; float ch = uCamDist * hl;
          if (vBld.z > 0.0) { vec2 c = vBld.xy - uPlayer.xz; float s = dot(c, tc), d = abs(c.x * tc.y - c.y * tc.x);
            if (s > 0.0 && s - vBld.z < min(ch, vBld.z + 16.0) && d < vBld.z * 0.8 && hxBayer(gl_FragCoord.xy) < 0.72) discard; }
          else { vec3 rel = vWp - uPlayer - vec3(0.0, 1.0, 0.0); float s = dot(rel, uToCam);
            if (s > 0.3 && s < uCamDist && dot(rel.xz, uToCam.xz) > 0.4) { float dl = length(rel - uToCam * s); if (dl < 4.5 && hxBayer(gl_FragCoord.xy) < 0.85 * (1.0 - smoothstep(2.5, 4.5, dl))) discard; } } }`)
      .replace('#include <map_pars_fragment>', '#include <map_pars_fragment>\nvec4 hxTex(vec2 u, vec2 z, vec2 w){ vec2 p = fract(u) * z - .5, i = floor(p), f = clamp((p - i - .5) / min(w, vec2(1.0)) + .5, 0.0, 1.0); return texture2D(map, vCell.xy + clamp(i + f + .5, vec2(.5), z - .5) / uAtSz); }')
      .replace('#include <map_fragment>', `vec2 hxZ = vCell.zw * uAtSz, hxTp = max(fwidth(vUv) * hxZ, vec2(1e-4)); float hxT = max(sqrt(hxTp.x * hxTp.y), max(hxTp.x, hxTp.y) * .6); // texels per screen pixel
        vec4 texelColor;
        if (vAvg.a < 0.01) texelColor = hxTex(vUv, hxZ, vec2(1e-4)); // pictures with holes keep hard pixels
        else if (hxT < .7) texelColor = hxTex(vUv, hxZ, hxTp); // near: crisp pixels, only their edges are blended over one screen pixel
        else { // far: the area of the screen pixel in four quarters, then more and more the mean colour - nothing sparkles
          vec2 hxQ = hxTp * .25 / hxZ, hxH = hxTp * .5;
          vec4 hxS = (hxTex(vUv + hxQ, hxZ, hxH) + hxTex(vUv - hxQ, hxZ, hxH) + hxTex(vUv + vec2(hxQ.x, -hxQ.y), hxZ, hxH) + hxTex(vUv + vec2(-hxQ.x, hxQ.y), hxZ, hxH)) * .25;
          float hxF = smoothstep(${window.HX_WELT === 'cyber' ? '1.5, 3.4' : '2.2, 4.2'}, hxT); texelColor.rgb = mix(hxS.rgb, vAvg.rgb, hxF); texelColor.a = mix(max(hxS.a, .75), max(vAvg.a, .75), hxF);${window.HX_WELT === 'cyber' ? ` /* Runde 697: far towers keep whole groups of lit windows (4 x 2.7 m) until those get too small */ if (min(hxZ.x, hxZ.y) > 63.0) { vec2 hxC = floor(vUv * vec2(4.0, 3.0)) + floor(fract(vBld.xy * .137) * 97.0); float hxG = fract(sin(dot(hxC, vec2(12.9898, 78.233))) * 43758.5453), hxW = smoothstep(8.0, 4.5, hxT) * hxF; vec3 hxK = hxG > .975 ? vec3(.3, .62, .8) : hxG > .955 ? vec3(.78, .34, .62) : vec3(.95, .66, .3); if (hxG > .84) { texelColor.rgb = mix(texelColor.rgb, hxK, hxW * .6); texelColor.a = mix(texelColor.a, .86, hxW); } else { texelColor.rgb *= mix(1.0, .72 + hxG * .4, hxW); } }` : ''} }
        vec2 hxD = fwidth(vUv); float hxDuenn = min(1.0, 1.0 / max(hxD.x, hxD.y)); // a neon strip thinner than one screen pixel glows only as much as it covers
        if (vAvg.a < .998 && texelColor.a > .6) { hxLeucht = clamp((1.0 - texelColor.a) * 4.0, 0.0, 1.0); texelColor.a = 1.0; }
        texelColor.rgb *= mix(vTint.rgb, vec3(1.0), hxLeucht);
        texelColor = mapTexelToLinear(texelColor); diffuseColor *= texelColor; diffuseColor.rgb *= mix(1.0, .3 + .7 * hxDuenn, vTint.a);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * (vTint.a * hxDuenn * (.35 + uNight * .8) + hxLeucht * (.12 + uNight * ${window.HX_WELT === 'cyber' ? '.72' : '1.15'}));`);
  };
  mat.onBeforeCompile = sh => B.prep(sh, X.bldU); mat.customProgramCacheKey = () => 'hxbaukasten3';

  /* Ein Bausatz: { KIT: Set der Modellnamen, item(k, it), sign(it) } – welten.js ruft build je Kachel */
  const seedOf = B.seedOf = it => (Math.abs(Math.round(it.x * 7.31) * 73856093 ^ Math.round(it.z * 3.17) * 19349663) % 2147483646) + 1;
  B.rnd = s => () => (s = (s * 16807) % 2147483647) / 2147483647; B.pick = (r, a) => a[Math.floor(r() * a.length)];
  B.setze = S => { window.HXMB = { KIT: S.KIT, sign: S.sign, mat, uNight, get ready() { return !!B.CELLS; }, get onReady() { return B.onReady; }, set onReady(f) { B.onReady = f; },
    build(list) { if (!B.CELLS) return null; const k = new K(); for (const it of list) if (S.KIT.has(it.v)) { k.T = [[it.x, it.y, it.z, it.ry]]; k.farbe(); k.spin = [0, 0, 0, 0]; k.bc = [0, 0, 0]; k.y0 = it.y; k.aoH = 3; k.sh = null; S.item(k, it, seedOf(it)); } return k.nv ? k.netz() : null; } }; };
  // ---- Tiere und Reiter aus Kästen (Füße auf 0, Kopf +z); lauf: die Beine schwingen im Shader
  const FELL = ['#8a5230', '#5f3820', '#c08a52', '#4a352a', '#ded4c0', '#a8683c'];
  const schwing = (k, x, h, z) => { const W = k.P(x, h, z), r = k.T[k.T.length - 1][3] + Math.PI / 2; k.spin = [W[0], W[1], W[2], 300 + ((r % 6.2832) + 6.2832) % 6.2832]; }; // Bein schwingt um (x, h, z)
  const bein = (k, x, z, h, d, fell, huf, lauf, hi) => { k.farbe(fell); if (lauf) schwing(k, x, h, z); const o = hi ? -.1 : 0; k.loft([[h, z - d, h, z + d, d * 1.5, d * 1.5], [h * .5, z - d * .42 + o, h * .5, z + d * .42 + o, d * .8, d * .8], [.14, z - d * .4, .14, z + d * .4, d * .72, d * .72]], x, 'c', false, false); k.farbe(huf); k.loft([[.15, z - d * .45, .15, z + d * .5, d * .8, d * .8], [0, z - d * .5, 0, z + d * .72, d * 1.02, d * 1.02]], x, 'c', false, false); if (lauf) k.dreh(); };
  /* Pferd: Rumpf, Hals und Kopf aus wenigen Ringen; decke = Farbe der Rossdecke (Ritter) */
  function pferd(k, x, z, ry, fell, sattel, lauf, decke) {
    k.push(x, 0, z, ry); const ah = k.aoH; k.aoH = 1.4; const hell = fell === '#ded4c0', dk = hell ? '#8a7c68' : '#241812'; k.farbe(fell);
    k.loft([[1.14, -.92, 1.52, -.88, .3, .26], [.98, -.62, 1.7, -.6, .58, .46], [1.0, -.05, 1.58, -.05, .6, .46], [.93, .52, 1.68, .48, .56, .4], [1.12, .84, 1.56, .8, .34, .3]]); // Kruppe, Rücken, Brust
    k.loft([[1.22, .7, 1.7, .42, .36, .26], [1.86, 1.04, 2.2, .82, .2, .14]], 0, 'c', false, false); k.loft([[1.82, .98, 2.28, .84, .2, .18], [1.74, 1.24, 2.14, 1.22, .23, .2], [1.54, 1.56, 1.74, 1.62, .15, .14]]); // Hals, Kopf
    k.farbe(dk); k.loft([[1.62, .44, 1.84, .34, .08, .06], [2.12, .86, 2.38, .74, .08, .06]], 0, 'c', false, true); k.loft([[1.32, -.88, 1.52, -.88, .1, .1], [.98, -1.1, 1.06, -1.2, .17, .15], [.56, -1.04, .56, -1.16, .07, .07]], 0, 'c', false, false); // Mähne, Schweif
    k.farbe(fell); for (const s of [-1, 1]) k.poly([[s * .02, 2.24, .86], [s * .11, 2.22, .9], [s * .07, 2.44, .9]], [[.1, .1], [.9, .1], [.5, .9]], 'c');
    if (!hell && (fell === FELL[0] || fell === FELL[5])) { k.farbe('#efe6d6'); k.poly([[-.04, 2.17, 1.21], [.04, 2.17, 1.21], [.03, 1.76, 1.63], [-.03, 1.76, 1.63]], [[.1, .1], [.9, .1], [.9, .9], [.1, .9]], 'c'); } // Blesse
    for (const [a, b, hi] of [[-.19, .56, 0], [.19, .56, 0], [-.19, -.66, 1], [.19, -.66, 1]]) bein(k, a, b, 1.16, .16, fell, dk, lauf, hi);
    if (decke) { k.farbe(decke); for (const s of [-1, 1]) for (const [z0, z1] of [[-.95, -.12], [.18, .84]]) k.poly([[s * .34, .62, z0], [s * .34, .62, z1], [s * .25, 1.72, z1 * .95], [s * .25, 1.72, z0 * .95]], [[.1, .1], [.9, .1], [.9, .9], [.1, .9]], 'c'); k.poly([[-.25, 1.72, -.9], [.25, 1.72, -.9], [.25, 1.72, -.1], [-.25, 1.72, -.1]], [[.1, .1], [.9, .1], [.9, .9], [.1, .9]], 'c'); k.loft([[1.2, .78, 1.76, .44, .4, .3], [1.86, 1.08, 2.24, .82, .25, .19]], 0, 'c', false, false); }
    if (sattel) { k.farbe('#a8382c'); k.box(.62, .74, .06, 0, 1.6, -.06, 'c'); k.farbe('#5f3820'); k.loft([[1.6, -.34, 1.88, -.34, .5, .3], [1.6, -.2, 1.72, -.2, .54, .36], [1.6, .16, 1.72, .16, .5, .32], [1.6, .28, 1.9, .26, .4, .12]]); }
    k.aoH = ah; k.farbe(); k.pop(); }
  /* Rind (Ochse, Longhorn): schwerer Rumpf, tiefer Kopf, Hörner */
  function rind(k, x, z, ry, fell, lauf, horn = .5) { k.push(x, 0, z, ry); const ah = k.aoH; k.aoH = 1.2; k.farbe(fell); k.loft([[.9, -1.0, 1.36, -.98, .4, .34], [.7, -.62, 1.48, -.62, .74, .5], [.62, .05, 1.42, .05, .78, .52], [.62, .62, 1.56, .55, .66, .44], [.86, .95, 1.4, .92, .4, .34]]); k.loft([[.98, .86, 1.46, .82, .32, .34], [.92, 1.2, 1.38, 1.22, .32, .34], [.76, 1.5, .98, 1.56, .22, .22]]); k.farbe('#efe2cc'); k.loft([[.76, 1.5, .96, 1.58, .24, .24], [.76, 1.56, .92, 1.62, .2, .2]]);
    for (const s of [-1, 1]) k.loft([[1.32, 1.06, 1.42, 1.06, .16, .16], [1.34, 1.08, 1.42, 1.08, .16, .16]], s * .24, 'c'); for (const s of [-1, 1]) { k.poly([[s * .14, 1.3, 1.1], [s * .14, 1.42, 1.1], [s * (.2 + horn), 1.6, 1.16]], [[.1, .1], [.1, .9], [.9, .5]], 'c'); k.poly([[s * .14, 1.36, 1.04], [s * .14, 1.36, 1.16], [s * (.2 + horn), 1.6, 1.16]], [[.1, .1], [.1, .9], [.9, .5]], 'c'); }
    k.farbe('#3a261a'); k.loft([[1.2, -.98, 1.34, -.98, .07, .07], [.6, -1.08, .6, -1.14, .09, .09]], 0, 'c', false, false); for (const [a, b, hi] of [[-.24, .55, 0], [.24, .55, 0], [-.24, -.7, 1], [.24, -.7, 1]]) bein(k, a, b, .84, .17, fell, '#2c1e16', lauf, hi); k.aoH = ah; k.farbe(); k.pop(); }
  /* Reiter oder Kutscher; art: hut · helm · kapuze · feder; o: { umhang, lanze, bart } */
  function reiter(k, x, z, ry, jacke, hut, art = 'hut', o = {}) { k.push(x, 0, z, ry); const ah = k.aoH; k.aoH = .1; const hose = o.hose || '#3f4a5c', U = [[.1, .1], [.9, .1], [.9, .9], [.1, .9]];
    for (const s of [-1, 1]) { k.farbe(hose); k.loft([[1.7, -.16, 1.94, -.12, .2, .2], [1.42, .3, 1.62, .36, .17, .17]], s * .32, 'c', false, true); k.loft([[1.5, .16, 1.5, .36, .17, .17], [1.02, .12, 1.02, .28, .15, .15]], s * .38, 'c', false, false); k.farbe('#2c1c12'); k.loft([[1.03, .1, 1.03, .3, .17, .17], [.84, .1, .84, .44, .16, .16]], s * .38, 'c', false, true); k.farbe(jacke); k.loft([[2.18, -.06, 2.38, -.06, .15, .15], [1.93, .4, 2.04, .44, .12, .12]], s * .3, 'c', false, false); }
    k.farbe(jacke); k.loft([[1.74, -.2, 1.74, .12, .38, .38], [2.2, -.2, 2.2, .15, .5, .5], [2.44, -.12, 2.44, .08, .3, .3]], 0, 'c', false, true); k.farbe('#d8a27a'); for (const s of [-1, 1]) k.box(.1, .1, .1, s * .3, 1.93, .44, 'c'); k.box(.27, .28, .3, 0, 2.46, .02, 'c'); k.farbe(o.bart || '#4a3020'); k.box(.29, .14, .26, 0, 2.5, -.1, 'c', null, false); if (o.bart) k.box(.24, .06, .13, 0, 2.44, .17, 'c');
    k.farbe('#1a1210'); k.poly([[-.1, 2.6, .165], [.1, 2.6, .165], [.1, 2.65, .165], [-.1, 2.65, .165]], U, 'c');
    if (art === 'hut') { k.farbe(hut); k.box(.4, .84, .05, 0, 2.72, 0, 'c'); for (const s of [-1, 1]) k.poly([[s * .19, 2.74, -.36], [s * .19, 2.74, .36], [s * .38, 2.86, .22], [s * .38, 2.86, -.24]], U, 'c'); k.farbe('#2a1a12'); k.box(.33, .37, .07, 0, 2.76, 0, 'c', null, false); k.farbe(hut); k.loft([[2.82, -.19, 2.82, .19, .33, .33], [3.02, -.17, 3.0, .13, .24, .2]], 0, 'c', false, true); }
    else if (art === 'helm') { k.farbe('#b9c2cc'); k.loft([[2.5, -.19, 2.5, .2, .34, .34], [2.72, -.2, 2.72, .2, .36, .36], [2.9, -.1, 2.9, .1, .18, .18]], 0, 'c', false, true); k.farbe('#1c1f26'); k.poly([[-.13, 2.62, .21], [.13, 2.62, .21], [.13, 2.67, .21], [-.13, 2.67, .21]], U, 'c'); k.farbe(hut); k.loft([[2.86, .1, 3.1, .12, .08, .08], [2.9, -.18, 3.16, -.2, .1, .1], [2.6, -.42, 2.7, -.5, .06, .06]]); }
    else if (art === 'kapuze') { k.farbe(hut); k.loft([[2.36, -.24, 2.36, .16, .5, .5], [2.56, -.22, 2.5, .1, .36, .36], [2.82, -.2, 2.78, .16, .32, .34], [2.94, -.24, 2.9, -.02, .1, .16]], 0, 'c', false, true); }
    else { k.farbe(hut); k.loft([[2.72, -.24, 2.72, .24, .46, .46], [2.84, -.22, 2.8, .2, .4, .4]], 0, 'c', true, true); k.farbe('#f4ecd8'); k.poly([[.18, 2.8, .1], [.18, 2.92, .06], [.24, 3.12, -.34], [.24, 2.98, -.38]], U, 'c'); }
    if (o.umhang) { k.farbe(o.umhang); k.poly([[-.24, 2.4, -.17], [.24, 2.4, -.17], [.36, 1.9, -.38], [-.36, 1.9, -.38]], U, 'c'); k.poly([[-.36, 1.9, -.38], [.36, 1.9, -.38], [.46, 1.5, -.82], [-.46, 1.5, -.82]], U, 'c'); }
    if (o.lanze) { k.farbe('#6e4b2b'); k.box(.07, .07, 3.6, .52, 1.2, .34, 'c', null, false); k.farbe('#c9d0d6'); k.cone(.09, .3, .52, 4.8, .34, 4, 'c'); k.farbe(o.lanze); k.poly([[.52, 4.7, .3], [.52, 4.2, .3], [.52, 4.32, -.62], [.52, 4.58, -.62]], U, 'c'); }
    k.aoH = ah; k.farbe(); k.pop(); }
  Object.assign(B, { FELL, pferd, reiter, rind });
  const TAU = Math.PI * 2, HZ = '#8a6238', HZ2 = '#6e4b2b';
  B.TEILE = { fassw: [12, 24, m => { m.all('#9a6335'); for (const x of [3, 7, 11]) m.r(x, 0, 1, 24, '#6f4420'); m.r(0, 0, 1, 24, '#bb8049'); m.r(4, 0, 1, 24, '#ab713c'); for (const y of [3, 11, 19]) { m.r(0, y, 12, 2, '#5b5a5c'); m.r(0, y, 12, 1, '#8a8a8e'); } }],
    kistew: [20, 20, m => { m.all('#b98a50'); for (let y = 4; y < 20; y += 4) m.r(0, y, 20, 1, '#8a6233'); for (let i = 0; i < 10; i++) m.r(m.z() * 18, m.z() * 20, 3, 1, '#c89a60'); m.linie(1, 17, 17, 1, '#8b6233'); m.linie(2, 18, 18, 2, '#d3a66a'); m.linie(1, 18, 17, 2, '#d3a66a'); m.r(0, 0, 20, 2, '#d9b078'); m.r(0, 18, 20, 2, '#7c5528'); m.r(0, 0, 2, 20, '#cfa268'); m.r(18, 0, 2, 20, '#8b6233'); }],
    heuw: [32, 32, m => { m.all('#cfa243'); for (let i = 0; i < 230; i++) m.r(m.z() * 31, m.z() * 32, 1, 2 + m.z() * 3, pick(() => m.z(), ['#e6c25c', '#b58a30', '#efd37c', '#a37a28'])); }],
    fahne: [24, 14, m => { m.all('#ffffff'); m.r(0, 9, 24, 5, '#d8d2c6'); m.r(16, 0, 3, 14, '#efe9de'); }], rad: [32, 32, m => { for (let a = 0; a < 96; a++) { const c = Math.cos(a / 96 * TAU), s = Math.sin(a / 96 * TAU); for (const r of [13, 14, 15]) m.p(16 + c * r, 16 + s * r, r === 15 ? '#2c211a' : '#8a5a30'); } for (let a = 0; a < 8; a++) m.linie(16, 16, 16 + Math.cos(a / 8 * TAU) * 13, 16 + Math.sin(a / 8 * TAU) * 13, '#a87440'); m.dreh(16, 16, 3, '#5f3d20'); }],
    feuer: [20, 24, m => { for (let i = 0; i < 90; i++) { const t = m.z(), x = 10 + (m.z() - .5) * 14 * (1 - t); m.r(x, 20 - t * 19, 2, 3, t < .35 ? '#fff0a8' : t < .7 ? '#ffb030' : '#e8571e', 191); } m.r(1, 20, 18, 3, '#4a2c18'); m.r(3, 22, 14, 2, '#6d4526'); }],
    waesche: [64, 26, m => { m.r(0, 1, 64, 1, '#5f4a33'); for (const [x, w, h, c] of [[4, 12, 18, '#f0ece0'], [19, 9, 14, '#b5432f'], [31, 14, 20, '#e8dcb8'], [48, 11, 16, '#4a6d94']]) { m.r(x, 2, w, h, c); m.r(x + w - 2, 2, 2, h, '#c9c2b2'); } }] };
  B.RAUCH = [24, 24, m => { for (const [x, y, r, c] of [[12, 13, 9, '#b9b4ac'], [9, 11, 7, '#d2cdc4'], [14, 9, 6, '#e6e2da'], [10, 8, 4, '#f4f1ea']]) m.dreh(x, y, r, c); }];
  (function tick(t) { uNight.value = X.night || 0; uTime.value = ((t || 0) / 1000) % 3600; requestAnimationFrame(tick); })();
  window.HXBK = B;
})();
