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
  const RM = {}, rgbm = h => RM[h] || (RM[h] = rgb(h)), UQ = [[.5, .5], [.5, .5], [.5, .5], [.5, .5]];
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
    uAtSz.value.set(W, H); mat.map = t; mat.needsUpdate = true; B.CELLS = Z; if (B.onReady && bereit()) B.onReady(); };
  const mat = B.mat = new THREE.MeshLambertMaterial({ alphaTest: .5, side: THREE.DoubleSide }); mat.extensions = { derivatives: true };
  { const c = document.createElement('canvas'); c.width = c.height = 2; mat.map = new THREE.CanvasTexture(c); }

  // ------------------------------------------------------------------ Geometrie-Sammler mit Lage-Stapel
  const WEISS = [255, 255, 255];
  /* Sammelpuffer: ein Satz für alle Bauten (wächst bei Bedarf), netz() schneidet ab. Drehteile (aSpin) stehen selten – nur dann trägt das Netz das Attribut */
  const V = { max: 0, i: new Uint32Array(0) };
  function platzFuer(n, ni) { if (n > V.max) { const m = Math.max(n, V.max * 2, 16384), A = { p: [Float32Array, 3], b: [Float32Array, 3], s: [Float32Array, 4], n: [Int8Array, 4], uv: [Uint16Array, 2], c: [Uint16Array, 4], g: [Uint8Array, 4], a: [Uint8Array, 4] }; for (const k in A) { const q = new A[k][0](m * A[k][1]); if (V[k]) q.set(V[k]); V[k] = q; } V.max = m; }
    if (ni > V.i.length) { const q = new Uint32Array(Math.max(ni, V.i.length * 2, 32768)); q.set(V.i); V.i = q; } }
  const bereit = () => !!B.CELLS && (window.HX_WELT !== 'cyber' || !!window.HXNM); B.bereit = bereit; /* Runde 701: the cyber world also waits for its models */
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
    /* Runde 698: runder Körper entlang einer Linie. S: [x, y, z, halbe Breite, halbe Höhe, Farbe] je Ring; Lichtverlauf über gemittelte Normalen, Ecken geteilt */
    schlauch(S, n = 8, zu0 = true, zu1 = true, glow = 0) { const m = S.length, G = [], N = [], F = [];
      for (let i = 0; i < m; i++) { const s = S[i]; let a = i, b = i; while (a > 0 && Math.hypot(S[a][0] - s[0], S[a][1] - s[1], S[a][2] - s[2]) < .02) a--; if (a === i && i > 0) a = i - 1; while (b < m - 1 && Math.hypot(S[b][0] - s[0], S[b][1] - s[1], S[b][2] - s[2]) < .02) b++; if (b === i && i < m - 1) b = i + 1;
        let tx = S[b][0] - S[a][0], ty = S[b][1] - S[a][1], tz = S[b][2] - S[a][2]; const l = Math.hypot(tx, ty, tz) || 1; tx /= l; ty /= l; tz /= l; const q = Math.abs(tx) > .8, d = q ? tz : tx; let ax = (q ? 0 : 1) - tx * d, ay = -ty * d, az = (q ? 1 : 0) - tz * d; const la = Math.hypot(ax, ay, az) || 1; ax /= la; ay /= la; az /= la;
        const ux = ty * az - tz * ay, uy = tz * ax - tx * az, uz = tx * ay - ty * ax, g = [], o = [], f = [];
        for (let j = 0; j < n; j++) { const w = j / n * 6.2832 + (n % 2 ? 0 : Math.PI / n), c = Math.cos(w), e = Math.sin(w), B = s[3] * e, H = s[4] * c, nb = e / s[3], nh = c / s[4], ln = Math.hypot(nb, nh) || 1; g.push([s[0] + ax * B + ux * H, s[1] + ay * B + uy * H, s[2] + az * B + uz * H]); o.push([(ax * nb + ux * nh) / ln, (ay * nb + uy * nh) / ln, (az * nb + uz * nh) / ln]); f.push(typeof s[5] === 'function' ? s[5](j) : s[5]); }
        G.push(g); N.push(o); F.push(f); }
      this.gitter(G, N, F, true, glow, zu0, zu1); }
    /* Stoff: Punktgitter mit weichem Verlauf; mitte = Punkt auf der Innenseite */
    tuch(G, F, mitte) { const m = G.length, n = G[0].length, N = G.map((l, i) => l.map((p, j) => { const a = G[Math.min(m - 1, i + 1)][j], b = G[Math.max(0, i - 1)][j], c = l[Math.min(n - 1, j + 1)], d = l[Math.max(0, j - 1)], u = [a[0] - b[0], a[1] - b[1], a[2] - b[2]], v = [c[0] - d[0], c[1] - d[1], c[2] - d[2]]; let x = u[1] * v[2] - u[2] * v[1], y = u[2] * v[0] - u[0] * v[2], z = u[0] * v[1] - u[1] * v[0]; const q = (x * (p[0] - mitte[0]) + y * (p[1] - mitte[1]) + z * (p[2] - mitte[2]) < 0 ? -1 : 1) / (Math.hypot(x, y, z) || 1); return [x * q, y * q, z * q]; })); this.gitter(G, N, F, false, 0); }
    gitter(G, N, F, rund, glow, zu0, zu1) { const m = G.length, n = G[0].length, v0 = this.nv, C = B.CELLS.c, r = this.T[this.T.length - 1][3], cr = Math.cos(r), sr = Math.sin(r), sp = this.spin, bc = this.bc; platzFuer(v0 + m * n, this.ni + (m * n + 2 * n) * 6); if (!C.fest) this.poly([[0, 0, 0], [0, 0, 0], [0, 0, 0]], UQ, 'c'); if (sp[3]) this.dr = true; const v1 = this.nv, q = C.fest;
      for (let i = 0; i < m; i++) for (let j = 0; j < n; j++) { const v = v1 + i * n + j, v3 = v * 3, v4 = v * 4, g = G[i][j], o = N[i][j], W = this.P(g[0], g[1], g[2]), t = rgbm(F[i][j]), f = glow ? 1 : (.74 + .26 * Math.max(0, Math.min(1, (W[1] - this.y0) / this.aoH))) * (.9 + .1 * o[1]);
        V.p[v3] = W[0]; V.p[v3 + 1] = W[1]; V.p[v3 + 2] = W[2]; V.n[v4] = (o[0] * cr + o[2] * sr) * 127; V.n[v4 + 1] = o[1] * 127; V.n[v4 + 2] = (o[2] * cr - o[0] * sr) * 127; V.uv[v * 2] = V.uv[v * 2 + 1] = 128;
        for (let k = 0; k < 4; k++) { V.c[v4 + k] = q[k]; V.a[v4 + k] = q[4 + k]; V.s[v4 + k] = sp[k]; } for (let k = 0; k < 3; k++) { V.g[v4 + k] = t[k] * (k === 2 ? f + (1 - f) * .3 : f); V.b[v3 + k] = bc[k]; } V.g[v4 + 3] = glow * 255; }
      this.nv = v1 + m * n; const I = (a, b, c) => { if (a === b || b === c || a === c) return; /* Umlauf nach außen: das Material zeigt beide Seiten und wählt danach das Licht */ const p = a * 3, u = b * 3, w = c * 3, x1 = V.p[u] - V.p[p], y1 = V.p[u + 1] - V.p[p + 1], z1 = V.p[u + 2] - V.p[p + 2], x2 = V.p[w] - V.p[p], y2 = V.p[w + 1] - V.p[p + 1], z2 = V.p[w + 2] - V.p[p + 2], nx = y1 * z2 - z1 * y2, ny = z1 * x2 - x1 * z2, nz = x1 * y2 - y1 * x2, s = [a, b, c].reduce((h, e) => h + nx * V.n[e * 4] + ny * V.n[e * 4 + 1] + nz * V.n[e * 4 + 2], 0); if (Math.abs(nx) + Math.abs(ny) + Math.abs(nz) < 1e-9) return; V.i[this.ni++] = a; V.i[this.ni++] = s < 0 ? c : b; V.i[this.ni++] = s < 0 ? b : c; };
      for (let i = 0; i + 1 < m; i++) for (let j = 0; j < (rund ? n : n - 1); j++) { const a = v1 + i * n + j, b = v1 + i * n + (j + 1) % n; I(a, b, b + n); I(a, b + n, a + n); }
      if (rund) for (const [z, i] of [[zu0, 0], [zu1, m - 1]]) if (z) for (let j = 1; j + 1 < n; j++) I(v1 + i * n, v1 + i * n + j, v1 + i * n + j + 1); }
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
    /* Runde 701: Modell aus Blender (neomodelle.js) – mit eigenen Normalen und eingebackener Schattierung; H, Z, N = Haupt-, Zweit- und Leuchtfarbe; je(t) vor jedem beweglichen Teil */
    fein(fn) { if (!this.fl) return fn(this); this.fl.push({ T: this.T[this.T.length - 1].slice(), bc: this.bc, y0: this.y0, fn }); } // Feinheit: nur im Umkreis der Figur gebaut (neohoch.js)
    modell(name, x, y, z, ry = 0, s = 1, H, Z, N, je) { const D = window.HXNM, Q = D && D.m && D.m[name]; if (!Q) return; if (!Q.p) { const b = t => Uint8Array.from(atob(t), c => c.charCodeAt(0)).buffer, d = b(Q.d), n = Q.n; Q.p = new Int16Array(d, 0, n * 3); Q.o = new Int8Array(d, n * 6, n * 3); Q.f = new Uint8Array(d, n * 9, n); Q.a = new Uint8Array(d, n * 10, n); Q.x = new Uint16Array(b(Q.i)); Q.d = Q.i = null; }
      if (!B.CELLS.c.fest) this.poly([[0, 0, 0], [0, 0, 0], [0, 0, 0]], UQ, 'c'); const F = D.pal.slice(); if (H) F[0] = rgb(H); if (Z) F[1] = rgb(Z); if (N) F[2] = rgb(N); this.push(x, y, z, ry); const r = this.T[this.T.length - 1][3], cr = Math.cos(r), sr = Math.sin(r), q = B.CELLS.c.fest, bc = this.bc, k = Q.s / 100 * s, n = Q.n, M = this.mk && this.mk.length >= n ? this.mk : (this.mk = new Int32Array(Math.max(n, 8192))); let von = 0;
      for (let t = 0; t < 3; t++) { const m = Q.t[t] * 3; if (!m) continue; if (je) je(t); const sp = this.spin; if (sp[3]) this.dr = true; M.fill(-1, 0, n); platzFuer(this.nv + Math.min(n, m), this.ni + m);
        for (let i = von; i < von + m; i++) { const u = Q.x[i]; let v = M[u]; if (v < 0) { v = M[u] = this.nv++; const v3 = v * 3, v4 = v * 4, W = this.P(Q.p[u * 3] * k, Q.p[u * 3 + 1] * k, Q.p[u * 3 + 2] * k), nx = Q.o[u * 3], nz = Q.o[u * 3 + 2], c = F[Q.f[u]], g = D.glut[Q.f[u]], f = g ? 1 : Q.a[u] / 255; for (let j = 0; j < 3; j++) { V.p[v3 + j] = W[j]; V.b[v3 + j] = bc[j]; V.g[v4 + j] = c[j] * (j === 2 ? f + (1 - f) * .3 : f); } V.g[v4 + 3] = g * 255; V.n[v4] = nx * cr + nz * sr; V.n[v4 + 1] = Q.o[u * 3 + 1]; V.n[v4 + 2] = nz * cr - nx * sr; V.uv[v * 2] = V.uv[v * 2 + 1] = 128; for (let j = 0; j < 4; j++) { V.c[v4 + j] = q[j]; V.a[v4 + j] = q[4 + j]; V.s[v4 + j] = sp[j]; } } V.i[this.ni++] = v; }
        von += m; } if (je) this.dreh(); this.pop(); }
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
        if (aSpin.w > 799.0) transformed.y += sin(uTime * .5 + aSpin.x) * .6; // Runde 702: hovering
        else if (aSpin.w > 699.0) { vec3 q = transformed - aSpin.xyz; float a = aSpin.w > 749.0 ? sin(uTime * .35 + aSpin.x) * 1.1 : uTime * .25, c = cos(a), s = sin(a); transformed = aSpin.xyz + vec3(q.x * c + q.z * s, q.y, q.z * c - q.x * s); } // turning about the upright axis
        else if (aSpin.w > 599.0) { vec3 q = transformed - aSpin.xyz; float r = aSpin.w - 600.0, a = sin(uTime * 1.1 + aSpin.x) * .24, c = cos(a), s = sin(a); vec3 n = vec3(cos(r), 0.0, -sin(r)); transformed = aSpin.xyz + q * c + cross(n, q) * s + n * dot(n, q) * (1.0 - c); } // pump jacks nod
        else if (aSpin.w > 499.0) { vec3 q = transformed - aSpin.xyz; float a = sin(uTime * 2.1 + aSpin.x + aSpin.z + (aSpin.w - 500.0)) * .3, c = cos(a), s = sin(a); transformed = aSpin.xyz + vec3(q.x * c + q.z * s, q.y, q.z * c - q.x * s); } // flags, tails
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
          float hxF = smoothstep(${window.HX_WELT === 'cyber' ? '1.5, 3.4' : '2.2, 4.2'}, hxT); texelColor.rgb = mix(hxS.rgb, vAvg.rgb, hxF); texelColor.a = mix(max(hxS.a, .75), max(vAvg.a, .75), hxF);${window.HX_WELT === 'cyber' ? ` /* Runde 697: far towers keep whole groups of lit windows (4 x 2.7 m) until those get too small */ if (min(hxZ.x, hxZ.y) > 63.0) { vec2 hxC = floor(vUv * vec2(4.0, 3.0)) + floor(fract(vBld.xy * .137) * 97.0); float hxG = fract(sin(dot(hxC, vec2(12.9898, 78.233))) * 43758.5453), hxW = smoothstep(8.0, 4.5, hxT) * hxF; vec3 hxK = hxG > .975 ? vec3(.3, .62, .8) : hxG > .955 ? vec3(.85, .78, .62) : vec3(.95, .66, .3); if (hxG > .84) { texelColor.rgb = mix(texelColor.rgb, hxK, hxW * .6); texelColor.a = mix(texelColor.a, .86, hxW); } else { texelColor.rgb *= mix(1.0, .72 + hxG * .4, hxW); } }` : ''} }
        vec2 hxD = fwidth(vUv); float hxDuenn = min(1.0, 1.0 / max(hxD.x, hxD.y)); // a neon strip thinner than one screen pixel glows only as much as it covers
        if (vAvg.a < .998 && texelColor.a > .6) { hxLeucht = clamp((1.0 - texelColor.a) * 4.0, 0.0, 1.0); texelColor.a = 1.0; }
        texelColor.rgb *= mix(vTint.rgb, vec3(1.0), hxLeucht);
        texelColor = mapTexelToLinear(texelColor); diffuseColor *= texelColor; diffuseColor.rgb *= mix(1.0, .3 + .7 * hxDuenn, vTint.a);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * (vTint.a * hxDuenn * (.35 + uNight * .8) + hxLeucht * (.12 + uNight * ${window.HX_WELT === 'cyber' ? '.72' : '1.15'}));`);
  };
  mat.onBeforeCompile = sh => B.prep(sh, X.bldU); mat.customProgramCacheKey = () => 'hxbaukasten4';

  /* Ein Bausatz: { KIT: Set der Modellnamen, item(k, it), sign(it) } – welten.js ruft build je Kachel */
  const seedOf = B.seedOf = it => (Math.abs(Math.round(it.x * 7.31) * 73856093 ^ Math.round(it.z * 3.17) * 19349663) % 2147483646) + 1;
  B.rnd = s => () => (s = (s * 16807) % 2147483647) / 2147483647; B.pick = (r, a) => a[Math.floor(r() * a.length)];
  B.setze = S => { window.HXMB = { KIT: S.KIT, sign: S.sign, mat, uNight, get ready() { return bereit(); }, get onReady() { return B.onReady; }, set onReady(f) { B.onReady = f; },
    feinbau(L) { const k = new K(); for (const q of L) { k.T = [q.T]; k.farbe(); k.spin = [0, 0, 0, 0]; k.bc = q.bc; k.y0 = q.y0; k.aoH = 3; k.sh = null; q.fn(k); } return k.nv ? k.netz() : null; }, build(list, fern) { if (!B.CELLS) return null; const k = new K(); if (fern) k.fl = []; for (const it of list) if (S.KIT.has(it.v)) { k.T = [[it.x, it.y, it.z, it.ry]]; k.farbe(); k.spin = [0, 0, 0, 0]; k.bc = [0, 0, 0]; k.y0 = it.y; k.aoH = 3; k.sh = null; S.item(k, it, seedOf(it)); } const g = k.nv ? k.netz() : null; if (g) g.fein = k.fl; return g; } }; };
  // ---- Tiere und Reiter (Runde 698): runde Körper mit weichem Lichtverlauf aus wenigen Ringen (Füße auf 0, Kopf +z); lauf: die Beine schwingen im Shader
  const FELL = ['#8a5230', '#5f3820', '#c08a52', '#4a352a', '#ded4c0', '#a8683c'];
  const mix = (a, b, t) => { const p = rgb(a), q = rgb(b); return '#' + p.map((v, i) => Math.round(v + (q[i] - v) * t).toString(16).padStart(2, '0')).join(''); };
  const schwing = (k, x, h, z) => { const W = k.P(x, h, z), r = k.T[k.T.length - 1][3] + Math.PI / 2; k.spin = [W[0], W[1], W[2], 300 + ((r % 6.2832) + 6.2832) % 6.2832]; }; // Bein schwingt um (x, h, z)
  const bein = (k, x, P, fell, fuss, huf, lauf) => { if (lauf) schwing(k, x, P[0][0], P[0][1]); const n = P.length, S = P.map((p, i) => [x, p[0], p[1], p[2], p[3], i > n - 3 ? huf : i > n - 6 ? fuss : fell]); k.schlauch(S, 6, false, false); if (lauf) k.dreh(); };
  const VORN = [[1.16, .5, .1, .18], [.9, .5, .085, .115], [.56, .52, .056, .066], [.33, .5, .04, .048], [.17, .51, .05, .058], [.1, .54, .045, .05], [.1, .55, .058, .066], [0, .57, .07, .085]];
  const HINT = [[1.24, -.54, .13, .25], [.98, -.57, .11, .18], [.74, -.68, .07, .1], [.55, -.8, .055, .072], [.32, -.77, .042, .052], [.16, -.75, .05, .058], [.1, -.72, .045, .05], [.1, -.71, .058, .066], [0, -.69, .07, .085]];
  /* Pferd: Stockmaß 1,6 m, Kopf ein Drittel davon, Rumpf so lang wie hoch; decke = Farbe der Rossdecke (Ritter) */
  function pferd(k, x, z, ry, fell, sattel, lauf, decke) {
    k.push(x, 0, z, ry); const ah = k.aoH; k.aoH = .9; const hell = fell === '#ded4c0', dk = hell ? '#8a7c68' : fell === FELL[2] ? '#efe2c4' : '#241812', maul = hell ? '#a89a88' : mix(fell, '#1c120c', .6), fuss = hell ? '#b8ac98' : fell === FELL[0] || fell === FELL[5] ? '#efe6d6' : mix(fell, '#1c120c', .45), huf = '#2a1e18', rk = mix(fell, '#ffffff', .08);
    const R = [[-.9, 1.32, .09, .13], [-.82, 1.31, .22, .26], [-.6, 1.29, .31, .34], [-.25, 1.23, .295, .335], [.1, 1.2, .305, .355], [.42, 1.22, .28, .385], [.64, 1.26, .245, .32], [.78, 1.28, .17, .24], [.86, 1.3, .07, .11]];
    k.schlauch(R.map(q => [0, q[1], q[0], q[2], q[3], q[0] < -.3 ? rk : fell]), 10);
    k.schlauch([[0, 1.27, .42, .23, .36, fell], [0, 1.58, .67, .15, .25, fell], [0, 1.88, .87, .105, .175, fell], [0, 2.1, .99, .09, .13, fell]], 8, false, false);
    k.schlauch([[0, 2.21, .93, .05, .05, fell], [0, 2.12, 1.02, .108, .145, fell], [0, 1.99, 1.13, .1, .125, fell], [0, 1.83, 1.25, .072, .084, fell], [0, 1.72, 1.34, .076, .08, maul], [0, 1.65, 1.39, .05, .05, maul]], 8);
    k.schlauch([[0, 1.62, .42, .03, .05, dk], [0, 1.82, .57, .045, .11, dk], [0, 2.05, .74, .045, .11, dk], [0, 2.24, .92, .045, .09, dk], [0, 2.18, 1.1, .035, .05, dk]], 5); // Mähne mit Schopf
    k.schlauch([[0, 1.5, -.84, .04, .05, dk], [0, 1.44, -.98, .065, .07, dk], [0, 1.14, -1.08, .09, .095, dk], [0, .78, -1.09, .075, .08, dk], [0, .55, -1.05, .015, .02, dk]], 6);
    k.farbe(fell); for (const s of [-1, 1]) { k.schlauch([[s * .062, 2.16, .95, .035, .03, fell], [s * .068, 2.25, .97, .03, .028, fell], [s * .066, 2.35, .99, .006, .006, dk]], 4); k.farbe('#140c08'); k.poly([[s * .101, 2.07, 1.07], [s * .099, 2.07, 1.12], [s * .096, 2.12, 1.12], [s * .1, 2.12, 1.07]], UQ, 'c'); k.farbe(fell); }
    if (!hell && (fell === FELL[0] || fell === FELL[5])) k.schlauch([[0, 2.17, 1.12, .03, .03, '#efe6d6'], [0, 2.0, 1.23, .045, .03, '#efe6d6'], [0, 1.8, 1.33, .03, .025, '#efe6d6']], 5); // Blesse
    for (const s of [-1, 1]) { bein(k, s * .17, VORN, fell, fuss, huf, lauf); bein(k, s * .19, HINT, fell, fuss, huf, lauf); }
    if (decke) { const d2 = mix(decke, '#000000', .25), saum = '#e8c860'; for (const s of [-1, 1]) for (const [z0, z1] of [[-.98, -.14], [.16, .86]]) { const G = [], F = []; for (const [y, q, c] of [[1.66, .1, decke], [1.42, .33, decke], [1.0, .39, decke], [.7, .43, d2], [.62, .44, saum]]) { const l = [], f = []; for (let i = 0; i < 5; i++) { const t = i / 4; const e = i === 0 && z0 < -.5 || i === 4 && z0 > 0, h = z0 > 0 ? i / 4 : 1 - i / 4; l.push([s * (q - (e ? .17 : h > .6 ? .03 : 0) * Math.min(1, q / .3) + (y < 1.2 && i % 2 ? .035 : 0)), y - (y > 1.5 && z0 > 0 ? .04 : 0) + (y < .9 ? (h * h - .5) * .16 : 0), z0 + (z1 - z0) * t]); f.push(c); } G.push(l); F.push(f); } k.tuch(G, F, [0, 1.1, 0]); }
      k.schlauch([[0, 1.34, .5, .24, .36, decke], [0, 1.62, .7, .175, .265, decke], [0, 1.9, .89, .13, .2, decke], [0, 2.1, 1.0, .115, .155, decke]], 8, false, false); }
    if (sattel) { k.schlauch([[0, 1.36, -.36, .325, .23, '#a8382c'], [0, 1.36, .24, .32, .235, '#a8382c']], 8, false, false); k.schlauch([[0, 1.62, -.34, .14, .1, '#4a2a18'], [0, 1.66, -.3, .19, .13, '#6b4226'], [0, 1.58, -.05, .2, .11, '#6b4226'], [0, 1.6, .17, .15, .12, '#6b4226'], [0, 1.68, .24, .05, .09, '#4a2a18']], 8); }
    k.aoH = ah; k.farbe(); k.pop(); }
  /* Rind (Ochse, Longhorn): schwerer Rumpf, tiefer Kopf, geschwungene Hörner */
  function rind(k, x, z, ry, fell, lauf, horn = .5) { k.push(x, 0, z, ry); const ah = k.aoH; k.aoH = .8; const mu = '#efe2cc', du = mix(fell, '#1c120c', .35), hn = '#f2e8d2';
    k.schlauch([[0, 1.1, -1.02, .1, .16, fell], [0, 1.06, -.94, .27, .3, fell], [0, 1.02, -.6, .35, .4, fell], [0, .97, -.05, .4, .43, fell], [0, 1.0, .4, .36, .46, fell], [0, 1.05, .7, .29, .4, fell], [0, 1.08, .9, .16, .24, fell]], 10);
    k.schlauch([[0, 1.14, .66, .23, .32, fell], [0, 1.2, .96, .165, .23, fell], [0, 1.24, 1.1, .13, .17, fell]], 8, false, false); // Hals
    k.schlauch([[0, 1.42, .98, .08, .06, du], [0, 1.36, 1.1, .15, .13, fell], [0, 1.2, 1.26, .13, .125, fell], [0, 1.03, 1.42, .105, .1, fell], [0, .97, 1.48, .115, .095, mu], [0, .92, 1.54, .07, .06, mu]], 8);
    for (const s of [-1, 1]) { k.schlauch([[s * .1, 1.42, 1.06, .04, .04, hn], [s * (.14 + horn * .5), 1.44, 1.08, .038, .038, hn], [s * (.18 + horn * .92), 1.54, 1.12, .026, .026, hn], [s * (.2 + horn), 1.68, 1.12, .006, .006, '#5a4a3a']], 5); k.schlauch([[s * .13, 1.33, 1.06, .03, .05, du], [s * .27, 1.29, 1.05, .025, .06, du], [s * .34, 1.25, 1.05, .008, .015, du]], 5); k.farbe('#140c08'); k.poly([[s * .143, 1.25, 1.2], [s * .138, 1.25, 1.25], [s * .134, 1.3, 1.25], [s * .14, 1.3, 1.2]], UQ, 'c');
      bein(k, s * .22, VORN.map(p => [p[0] * .78, p[1] + .04, p[2] * 1.2, p[3] * 1.05]), fell, du, '#2c1e16', lauf); bein(k, s * .23, HINT.map(p => [p[0] * .78, p[1] - .02, p[2] * 1.15, p[3]]), fell, du, '#2c1e16', lauf); }
    k.schlauch([[0, 1.32, -.98, .025, .03, du], [0, 1.1, -1.08, .022, .025, du], [0, .7, -1.08, .022, .022, du], [0, .6, -1.08, .055, .06, '#2a1a12'], [0, .44, -1.07, .012, .012, '#2a1a12']], 5); k.aoH = ah; k.farbe(); k.pop(); }
  /* Reiter oder Kutscher; art: hut · helm · kapuze · feder; o: { umhang, lanze, bart } */
  function reiter(k, x, z, ry, jacke, hut, art = 'hut', o = {}) { k.push(x, 0, z, ry); const ah = k.aoH; k.aoH = .1; const hose = o.hose || '#3f4a5c', haut = '#d8a27a', st = '#2c1c12', haar = o.bart || '#4a3020', jd = mix(jacke, '#000000', .18), S = (P, n, a, b) => k.schlauch(P, n, a, b);
    for (const s of [-1, 1]) { S([[s * .1, 1.8, -.08, .1, .12, hose], [s * .26, 1.74, .12, .1, .115, hose], [s * .37, 1.56, .32, .085, .095, hose], [s * .39, 1.34, .27, .075, .085, hose], [s * .39, 1.33, .27, .085, .095, st], [s * .39, 1.0, .18, .062, .072, st], [s * .39, .9, .2, .062, .08, st], [s * .39, .87, .38, .05, .05, st]], 6);
      S([[s * .2, 2.3, -.02, .07, .08, jacke], [s * .29, 2.22, -.02, .08, .085, jacke], [s * .35, 2.02, .08, .068, .07, jd], [s * .24, 1.93, .33, .055, .055, jd], [s * .22, 1.92, .36, .05, .05, haut], [s * .15, 1.92, .44, .03, .03, haut]], 6); }
    S([[0, 1.66, -.05, .18, .15, jd], [0, 1.84, -.04, .175, .135, o.helm || jacke], [0, 2.04, -.02, .2, .145, jacke], [0, 2.24, -.02, .225, .135, jacke], [0, 2.36, -.02, .14, .1, jacke], [0, 2.41, -.01, .065, .065, haut], [0, 2.46, 0, .06, .06, haut]], 8);
    S([[0, 2.44, .03, .06, .07, haut], [0, 2.5, .03, .098, .115, haut], [0, 2.61, .02, .118, .132, haut], [0, 2.71, .01, .112, .125, haut], [0, 2.78, 0, .05, .06, haar]], 8); S([[0, 2.45, -.07, .07, .05, haar], [0, 2.56, -.06, .125, .1, haar], [0, 2.7, -.04, .125, .115, haar]], 7); if (o.bart) S([[0, 2.42, .12, .05, .04, o.bart], [0, 2.49, .1, .095, .065, o.bart], [0, 2.54, .1, .1, .05, o.bart]], 6);
    k.farbe('#1a1210'); if (art !== 'helm') for (const s of [-1, 1]) k.poly([[s * .035, 2.6, .154], [s * .075, 2.6, .143], [s * .075, 2.64, .143], [s * .035, 2.64, .154]], UQ, 'c');
    const hd = hut && mix(hut, '#000000', .3);
    if (art === 'hut') S([[0, 2.71, 0, .25, .3, hd], [0, 2.73, 0, .29, .35, hut], [0, 2.745, 0, .27, .33, hut], [0, 2.75, 0, .145, .175, '#2a1a12'], [0, 2.79, 0, .143, .17, '#2a1a12'], [0, 2.8, 0, .14, .165, hut], [0, 2.92, 0, .115, .14, hut], [0, 2.95, 0, .08, .11, hut], [0, 2.92, 0, .02, .09, hd]], 9, true, false);
    else if (art === 'helm') { S([[0, 2.42, .02, .13, .14, '#8f98a4'], [0, 2.56, .02, .15, .17, '#b9c2cc'], [0, 2.69, .02, .148, .165, '#c9d2dc'], [0, 2.79, .01, .11, .13, '#c9d2dc'], [0, 2.84, 0, .03, .04, '#e6ecf2']], 8); k.farbe('#1c1f26'); k.poly([[-.1, 2.62, .186], [.1, 2.62, .186], [.1, 2.655, .186], [-.1, 2.655, .186]], UQ, 'c'); S([[0, 2.8, .08, .03, .04, hut], [0, 2.95, .02, .05, .08, hut], [0, 2.93, -.16, .05, .08, hut], [0, 2.74, -.3, .045, .06, hut], [0, 2.56, -.36, .015, .02, hd]], 6); }
    else if (art === 'kapuze') S([[0, 2.32, -.03, .25, .2, hd], [0, 2.42, -.03, .17, .16, hut], [0, 2.58, -.05, .16, .15, hut], [0, 2.74, -.03, .145, .16, hut], [0, 2.84, -.05, .08, .11, hut], [0, 2.86, -.16, .02, .03, hd]], 8);
    else { S([[0, 2.69, 0, .16, .21, hd], [0, 2.72, 0, .17, .23, hut], [0, 2.77, -.02, .14, .17, hut], [0, 2.84, -.03, .09, .12, hut], [0, 2.85, -.03, .02, .03, hut]], 8); S([[.14, 2.76, .06, .012, .03, '#f4ecd8'], [.17, 2.9, -.1, .014, .055, '#f4ecd8'], [.17, 2.98, -.3, .008, .02, '#f4ecd8']], 4); }
    if (o.umhang) { const u2 = mix(o.umhang, '#000000', .3), G = [[.2, 2.34, -.13], [.29, 2.1, -.24], [.36, 1.82, -.42], [.42, 1.5, -.72]], Fk = [o.umhang, o.umhang, o.umhang, u2]; k.tuch(G.map(([b, y, q], i) => [-1, -.5, 0, .5, 1].map(t => [t * b, y, q + Math.abs(t) * .1 - (i > 1 && Math.abs(t) === .5 ? .05 : 0)])), Fk.map(c => [c, u2, c, u2, c]), [0, 1.9, .6]); }
    if (o.lanze) { S([[.42, 1.2, .3, .035, .035, '#6e4b2b'], [.42, 4.7, .3, .03, .03, '#6e4b2b']], 5, true, false); S([[.42, 4.7, .3, .06, .06, '#8f98a4'], [.42, 5.0, .3, .004, .004, '#e6ecf2']], 5); k.tuch([4.62, 4.4, 4.18].map((y, i) => [0, 1, 2, 3].map(j => [.42 + (j % 2) * .06, y + (i - 1) * j * .035, .3 - j * .3])), [0, 1, 2].map(() => [o.lanze, o.lanze, o.lanze, mix(o.lanze, '#000000', .2)]), [2, 4.4, 0]); }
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
