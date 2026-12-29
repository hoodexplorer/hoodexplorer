/* HoodExplorer – Baukasten der Fantasiewelten (Mittelalter, Western, Cyberpunk); in der Welt „Heute“ wird er nicht geladen.
   Alle Gebäude einer Kachel werden aus wenigen Flächen zu EINEM Netz mit EINEM Material zusammengesetzt; die Details sind Pixel-Texturen
   aus einem kleinen Atlas. Den Atlas malt der Browser beim Start selbst (Western, Cyberpunk) oder er liegt als Bild vor (Mittelalter).
   Lage: x rechts, y oben, Vorderseite +z. Je Fläche: Zelle des Atlas (aCell), Mittelfarbe für die Ferne (aAvg), Tönung und Leuchten (aTint),
   Bewegung im Shader (aSpin), Kreis des Gebäudes für den freien Blick auf die Figur (aBld).
   aSpin.w: 10+ry Windrad · 100+ry Mühlrad · 200+Phase Rauch · 300+ry schwingendes Bein · 400+ry Wagenrad.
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
    constructor() { this.nv = 0; this.ni = 0; this.dr = false; this.bc = [0, 0, 0]; this.spin = [0, 0, 0, 0]; this.T = [[0, 0, 0, 0]]; this.ton = WEISS; }
    push(x, y, z, r) { const [px, py, pz, pr] = this.T[this.T.length - 1], c = Math.cos(pr), s = Math.sin(pr); this.T.push([px + x * c + z * s, py + y, pz - x * s + z * c, pr + (r || 0)]); }
    pop() { this.T.pop(); }
    P(x, y, z) { const [px, py, pz, pr] = this.T[this.T.length - 1], c = Math.cos(pr), s = Math.sin(pr); return [px + x * c + z * s, py + y, pz - x * s + z * c]; }
    farbe(h) { this.ton = h ? rgb(h) : WEISS; return this; } // Tönung der nächsten Flächen (leuchtende Texel behalten ihre Farbe)
    poly(pts, uvs, cell, glow) { // ebenes Vieleck als Dreiecksfächer
      if (cell === 'c_n') { cell = 'c'; glow = 1; } // Leuchtfarbe: die Tönung selbst glüht
      const C = B.CELLS[cell] || B.CELLS.c_putz || B.CELLS.c, W = pts.map(p => this.P(p[0], p[1], p[2])), v0 = this.nv, [A, D, E] = W;
      let nx = (D[1] - A[1]) * (E[2] - A[2]) - (D[2] - A[2]) * (E[1] - A[1]), ny = (D[2] - A[2]) * (E[0] - A[0]) - (D[0] - A[0]) * (E[2] - A[2]), nz = (D[0] - A[0]) * (E[1] - A[1]) - (D[1] - A[1]) * (E[0] - A[0]); const nl = 127 / (Math.hypot(nx, ny, nz) || 1);
      const m = W.length; platzFuer(v0 + m, this.ni + m * 3); const q = C.fest || (C.fest = [...[0, 1, 2, 3].map(k => Math.round(C[k] * 65535)), ...[6, 7, 8].map(k => Math.round((C[k] === undefined ? .5 : Math.max(0, C[k])) * 255)), C[6] < 0 ? 0 : Math.round((C[9] === undefined ? 1 : Math.max(.02, C[9])) * 255)]), t = this.ton, sp = this.spin, bc = this.bc; if (sp[3]) this.dr = true;
      for (let k = 0; k < m; k++) { const v = v0 + k, v3 = v * 3, v4 = v * 4; V.p[v3] = W[k][0]; V.p[v3 + 1] = W[k][1]; V.p[v3 + 2] = W[k][2]; V.n[v4] = nx * nl; V.n[v4 + 1] = ny * nl; V.n[v4 + 2] = nz * nl; V.uv[v * 2] = Math.max(0, uvs[k][0] * 256 + .5); V.uv[v * 2 + 1] = Math.max(0, uvs[k][1] * 256 + .5);
        V.c[v4] = q[0]; V.c[v4 + 1] = q[1]; V.c[v4 + 2] = q[2]; V.c[v4 + 3] = q[3]; V.a[v4] = q[4]; V.a[v4 + 1] = q[5]; V.a[v4 + 2] = q[6]; V.a[v4 + 3] = q[7]; V.g[v4] = t[0]; V.g[v4 + 1] = t[1]; V.g[v4 + 2] = t[2]; V.g[v4 + 3] = (glow || 0) * 255;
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
        if (aSpin.w > 5.0) { vec3 q = transformed - aSpin.xyz; float w = aSpin.w;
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
          float hxF = smoothstep(${window.HX_WELT === 'cyber' ? '1.5, 3.4' : '2.2, 4.2'}, hxT); texelColor.rgb = mix(hxS.rgb, vAvg.rgb, hxF); texelColor.a = mix(max(hxS.a, .75), max(vAvg.a, .75), hxF); }
        vec2 hxD = fwidth(vUv); float hxDuenn = min(1.0, 1.0 / max(hxD.x, hxD.y)); // a neon strip thinner than one screen pixel glows only as much as it covers
        if (vAvg.a < .998 && texelColor.a > .6) { hxLeucht = clamp((1.0 - texelColor.a) * 4.0, 0.0, 1.0); texelColor.a = 1.0; }
        texelColor.rgb *= mix(vTint.rgb, vec3(1.0), hxLeucht);
        texelColor = mapTexelToLinear(texelColor); diffuseColor *= texelColor; diffuseColor.rgb *= mix(1.0, .3 + .7 * hxDuenn, vTint.a);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * (vTint.a * hxDuenn * (.35 + uNight * .8) + hxLeucht * (.12 + uNight * ${window.HX_WELT === 'cyber' ? '.72' : '1.15'}));`);
  };
  mat.onBeforeCompile = sh => B.prep(sh, X.bldU); mat.customProgramCacheKey = () => 'hxbaukasten2';

  /* Ein Bausatz: { KIT: Set der Modellnamen, item(k, it), sign(it) } – welten.js ruft build je Kachel */
  const seedOf = B.seedOf = it => (Math.abs(Math.round(it.x * 7.31) * 73856093 ^ Math.round(it.z * 3.17) * 19349663) % 2147483646) + 1;
  B.rnd = s => () => (s = (s * 16807) % 2147483647) / 2147483647; B.pick = (r, a) => a[Math.floor(r() * a.length)];
  B.setze = S => { window.HXMB = { KIT: S.KIT, sign: S.sign, mat, uNight, get ready() { return !!B.CELLS; }, get onReady() { return B.onReady; }, set onReady(f) { B.onReady = f; },
    build(list) { if (!B.CELLS) return null; const k = new K(); for (const it of list) if (S.KIT.has(it.v)) { k.T = [[it.x, it.y, it.z, it.ry]]; k.farbe(); k.spin = [0, 0, 0, 0]; k.bc = [0, 0, 0]; S.item(k, it, seedOf(it)); } return k.nv ? k.netz() : null; } }; };
  // ---- Tiere und Reiter aus Kästen (Füße auf 0, Kopf +z); lauf: die Beine schwingen im Shader
  const FELL = ['#8a5230', '#5f3820', '#c08a52', '#3a2a22', '#d8cdb8', '#a8683c'];
  function pferd(k, x, z, ry, fell, sattel, lauf) { // steht mit den Füßen auf 0, Kopf +z
    k.push(x, 0, z, ry); k.farbe(fell); k.box(.62, 1.7, .72, 0, 1.0, 0, 'c'); k.poly([[-.2, 1.5, .7], [.2, 1.5, .7], [.17, 2.25, 1.3], [-.17, 2.25, 1.3]], [[0, 0], [1, 0], [1, 1], [0, 1]], 'c'); k.push(0, 1.45, .75, 0); k.box(.36, .5, .95, 0, 0, .12, 'c'); k.pop(); k.box(.32, .8, .36, 0, 2.15, 1.25, 'c'); k.farbe('#2a1c14'); k.box(.12, .55, .75, 0, 1.75, .62, 'c'); k.box(.14, .14, .8, 0, .85, -.92, 'c'); for (const s of [-1, 1]) k.box(.1, .1, .18, s * .1, 2.5, 1.0, 'c');
    let i = 0; for (const [a, b] of [[-.2, .65], [.2, .65], [-.2, -.65], [.2, -.65]]) { k.farbe(fell); if (lauf) { k.push(0, 0, 0, Math.PI / 2); k.dreh(-b, 1.1, a, 300); k.pop(); k.spin[0] += (i++ % 3 ? .0 : .35); const sp = k.spin.slice(); sp[0] = k.P(a, 1.1, b)[0]; sp[2] = k.P(a, 1.1, b)[2]; k.spin = sp; } k.box(.2, .24, 1.05, a, 0, b, 'c', null, false); k.farbe('#2a1c14'); k.box(.22, .26, .2, a, 0, b, 'c', null, false); k.dreh(); }
    if (sattel) { k.farbe('#6a3a20'); k.box(.72, .7, .14, 0, 1.7, -.05, 'c'); k.farbe('#b5432f'); k.box(.7, .9, .05, 0, 1.68, -.05, 'c'); } k.farbe(); k.pop(); }
  function reiter(k, x, z, ry, jacke, hut) { k.push(x, 0, z, ry); k.farbe('#3f4a5c'); for (const s of [-1, 1]) k.box(.2, .34, .8, s * .42, 1.15, .1, 'c'); k.farbe(jacke); k.box(.52, .34, .68, 0, 1.85, -.05, 'c'); for (const s of [-1, 1]) k.box(.15, .5, .16, s * .32, 2.05, .2, 'c'); k.farbe('#d8a27a'); k.box(.3, .3, .3, 0, 2.55, 0, 'c'); k.farbe(hut); k.box(.66, .66, .07, 0, 2.8, 0, 'c'); k.box(.34, .34, .24, 0, 2.86, 0, 'c'); k.farbe(); k.pop(); }
  Object.assign(B, { FELL, pferd, reiter });
  const TAU = Math.PI * 2, HZ = '#8a6238', HZ2 = '#6e4b2b';
  B.TEILE = { rad: [32, 32, m => { for (let a = 0; a < 96; a++) { const c = Math.cos(a / 96 * TAU), s = Math.sin(a / 96 * TAU); for (const r of [13, 14, 15]) m.p(16 + c * r, 16 + s * r, r === 15 ? '#2c211a' : '#8a5a30'); } for (let a = 0; a < 8; a++) m.linie(16, 16, 16 + Math.cos(a / 8 * TAU) * 13, 16 + Math.sin(a / 8 * TAU) * 13, '#a87440'); m.dreh(16, 16, 3, '#5f3d20'); }],
    feuer: [20, 24, m => { for (let i = 0; i < 90; i++) { const t = m.z(), x = 10 + (m.z() - .5) * 14 * (1 - t); m.r(x, 20 - t * 19, 2, 3, t < .35 ? '#fff0a8' : t < .7 ? '#ffb030' : '#e8571e', 191); } m.r(1, 20, 18, 3, '#4a2c18'); m.r(3, 22, 14, 2, '#6d4526'); }],
    waesche: [64, 26, m => { m.r(0, 1, 64, 1, '#5f4a33'); for (const [x, w, h, c] of [[4, 12, 18, '#f0ece0'], [19, 9, 14, '#b5432f'], [31, 14, 20, '#e8dcb8'], [48, 11, 16, '#4a6d94']]) { m.r(x, 2, w, h, c); m.r(x + w - 2, 2, 2, h, '#c9c2b2'); } }] };
  B.RAUCH = [24, 24, m => { for (const [x, y, r, c] of [[12, 13, 9, '#b9b4ac'], [9, 11, 7, '#d2cdc4'], [14, 9, 6, '#e6e2da'], [10, 8, 4, '#f4f1ea']]) m.dreh(x, y, r, c); }];
  (function tick(t) { uNight.value = X.night || 0; uTime.value = ((t || 0) / 1000) % 3600; requestAnimationFrame(tick); })();
  window.HXBK = B;
})();
