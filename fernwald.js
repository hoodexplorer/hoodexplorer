/* Runde 711: the woods and towns go on where the loaded tiles end. The colour picture of the far land (worker farPaint, 18 m per pixel, ~9 km)
   already knows woods and built-up areas; once the place is loaded, every such pixel gets a tree crown or a plain small house as one point
   (one draw call, no download). Built in slices of 1.5 ms. Hidden where a real block stands (mask of 128 m cells), at tiles still being built
   and in the isometric view. The houses only hint at the town, they do not stand at their true places. */
(() => {
  const S = 18, G = 112, NM = 72, GN = 86, MAX = 110000;
  const maske = new THREE.DataTexture(new Uint8Array(NM * NM), NM, NM, THREE.LuminanceFormat); maske.magFilter = maske.minFilter = THREE.NearestFilter; maske.generateMipmaps = false;
  const U = { uMaske: { value: maske }, uBox: { value: new THREE.Vector2() }, uPxM: spriteUniforms.uPxM, uPlayer: spriteUniforms.uPlayer, uLight: spriteUniforms.uLight, uFogColor: spriteUniforms.uFogColor, uFogDensity: spriteUniforms.uFogDensity, uPend: { value: null }, uPendN: { value: 0 }, uNebel: { value: 0 } };
  const mat = new THREE.ShaderMaterial({ uniforms: U, vertexShader: HXWEIT + `attribute vec4 aK; uniform sampler2D uMaske; uniform vec2 uBox; uniform float uPxM, uPendN; uniform vec3 uPlayer; uniform vec4 uPend[16];
    varying vec3 vA, vB; varying float vArt, vD, vPx, vF, vOrt;
    void main() { float sh = aK.w * 2.0; float h = aK.z, r = distance(position.xz, uPlayer.xz); bool weg = r > 3200.0 + h * 750.0;
      if (!weg) { vec2 m = (floor(position.xz / 128.0) - uBox + .5) / ${NM}.0; if (m.x > 0.0 && m.y > 0.0 && m.x < 1.0 && m.y < 1.0 && texture2D(uMaske, m).r > .5) weg = true; }
      if (!weg) for (int i = 0; i < 16; i++) { if (float(i) >= uPendN) break; vec4 q = uPend[i]; if (position.x > q.x && position.x < q.z && position.z > q.y && position.z < q.w) { weg = true; break; } }
      if (weg) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 1.0; return; }
      float gr = aK.y * 255.0, f = fract(h * 7.31), g = fract(h * 23.7); vArt = floor(aK.x * 255.0 + .5); vF = f; vOrt = vArt > 1.5 || gr < 15.5 ? 1.0 : 0.0; /* towns as pale as the last real houses, woods as strong as the hills */
      vec3 p = position; vec4 mv = viewMatrix * vec4(p, 1.0); vD = distance(position.xz, uPlayer.xz); vPx = gr / max(1.0, -mv.z * uPxM);
      gl_Position = projectionMatrix * viewMatrix * vec4(hxWeit(p), 1.0); gl_PointSize = max(1.0, floor(vPx + .5));
      if (vArt < 1.5) { vec3 t = vec3(.9 + f * .2, .92 + g * .16, .88 + fract(h * 13.0) * .18); vA = (vArt < .5 ? mix(vec3(.40, .56, .27), vec3(.31, .45, .23), g) : vec3(.23, .36, .22)) * t * sh; vB = vA * vec3(.55, .60, .66); }
      else { vA = f < .36 ? vec3(.62, .34, .25) : f < .62 ? vec3(.46, .26, .20) : vec3(.36, .37, .40); vB = g < .45 ? vec3(.92, .89, .82) : g < .7 ? vec3(.84, .76, .62) : g < .85 ? vec3(.66, .38, .29) : vec3(.74, .76, .77); if (vArt > 2.5) { vA = vec3(.62, .64, .66); vB = f < .5 ? vec3(.80, .81, .80) : vec3(.56, .61, .66); } vA *= sh; vB *= sh; } }`,
    fragmentShader: `uniform float uNebel, uFogDensity; uniform vec3 uLight, uFogColor; varying vec3 vA, vB; varying float vArt, vD, vPx, vF, vOrt;
    void main() { vec2 q = gl_PointCoord; vec3 c;
      if (vArt < 1.5) { float x = abs(q.x - .5) * 2.0; if (vPx > 2.5) { if (vArt < .5) { vec2 d = vec2(q.x - .5, (q.y - .46) * .95); if (dot(d, d) > .235 && !(q.y > .8 && x < .2)) discard; } else if (x > .12 + q.y * .72) discard; }
        c = mix(vA, vB, clamp((q.y - .25) * 1.15 + (q.x - .5) * .5, 0.0, 1.0)); }
      else { if (vPx > 2.5 && q.y < (vArt > 2.5 ? .5 : .3)) discard; c = q.y < .62 ? vA : vB; if (vPx > 5.0 && q.y > .62 && abs(q.x - .5) > .44) discard; if (vPx > 6.0 && q.y > .72 && q.y < .86 && fract(q.x * 3.0 + .1) < .38) c *= .55; }
      gl_FragColor = vec4(mix(c * uLight * .9, uFogColor, mix(mix(.25 + .45 * smoothstep(250.0, 4500.0, vD), .22 + .20 * smoothstep(200.0, 1600.0, vD), vOrt), 1.0 - exp(-uFogDensity * uFogDensity * vD * vD), uNebel)), 1.0); }` });
  let bild = null, job = null, da = null, laenge = 0;
  const hash = (a, b) => { let h = Math.imul(a, 374761393) + Math.imul(b, 668265263) | 0; h = Math.imul(h ^ h >>> 13, 1274126177); return ((h ^ h >>> 16) >>> 0) / 4294967296; };
  const nah = (d, i, r, g, b) => Math.abs(d[i] - r) + Math.abs(d[i + 1] - g) + Math.abs(d[i + 2] - b) < 14;
  const frei = scene => { if (da) { scene.remove(da); da.geometry.dispose(); da = null; } };
  function neu(farH) { const m = bild, gx = Math.floor(m.x0 / G), gz = Math.floor(m.z0 / G); job = { m, j: 0, n: 0, gx, gz, H: new Float32Array(GN * GN).fill(NaN), h: 0, farH, luecke: 0, ms: 0, P: new Float32Array(MAX * 3), K: new Uint8Array(MAX * 4) }; }
  function schritt(scene) { const J = job, m = J.m, d = m.data, N = m.N, t0 = performance.now();
    while (J.h < GN) { for (let i = 0; i < GN; i++) { const h = J.farH((J.gx + i) * G, (J.gz + J.h) * G); J.H[J.h * GN + i] = h === null ? NaN : h; } J.h++; if (performance.now() - t0 > 1.5) { J.ms += performance.now() - t0; return; } }
    const mx = m.x0 + m.size / 2, mz = m.z0 + m.size / 2, i0 = Math.round(m.x0 / S), k0 = Math.round(m.z0 / S);
    while (J.j < N) { const j = J.j++; for (let i = 0; i < N && J.n < MAX; i++) { const o = (j * N + i) * 4, wald = nah(d, o, 79, 110, 58), ort = !wald && nah(d, o, 173, 164, 143), halle = !wald && !ort && nah(d, o, 162, 159, 151); if (!wald && !ort && !halle) continue;
        const a = i0 + i, b = k0 + j, h = hash(a, b), h2 = hash(b + 911, a - 77), ax = m.x0 + (i + .5) * S - mx, az = m.z0 + (j + .5) * S - mz, r = Math.max(Math.abs(ax), Math.abs(az)), weit = r > 2000;
        if (weit && (a & 1 || b & 1)) continue; let art, gr; /* far out every fourth pixel, larger */
        if (wald) { art = hash(a >> 3, b >> 3) * .7 + h2 * .5 > .62 ? 1 : 0; gr = 17 + h * 9; if (weit) gr *= 1.7; } else if (ort) { if (h2 > .44) { if (h2 < .66) continue; art = 0; gr = 11 + h * 4; } else { art = 2; gr = 13 + h * 7; if (weit) gr *= 1.5; } } else { if (h2 > .2) continue; art = 3; gr = 26 + h * 22; }
        const x = m.x0 + (i + .1 + h * .8) * S, z = m.z0 + (j + .1 + h2 * .8) * S, u = x / G - J.gx, v = z / G - J.gz, iu = u | 0, iv = v | 0, fu = u - iu, fv = v - iv, q = iv * GN + iu, H = J.H, y = fu + fv <= 1 ? H[q] + (H[q + 1] - H[q]) * fu + (H[q + GN] - H[q]) * fv : H[q + GN + 1] + (H[q + GN] - H[q + GN + 1]) * (1 - fu) + (H[q + 1] - H[q + GN + 1]) * (1 - fv);
        if (y !== y) { J.luecke++; continue; } const n = J.n++; J.P[n * 3] = x; J.P[n * 3 + 1] = y - 4.4 + (art > 1 ? Math.min(gr * .5, (art > 2 ? 13 : 12) - gr * (art > 2 ? 0 : .2)) : Math.min(gr * .47, 19 + h * 6 - gr * .5)); /* wide crowns far out sink in: tops stay at real heights, masts and turbines behind them stay visible */ J.P[n * 3 + 2] = z; J.K[n * 4] = art; J.K[n * 4 + 1] = gr; J.K[n * 4 + 2] = hash(a * 3 + 1, b * 5 + 2) * 255;
        { const e = fu + fv <= 1, sx = e ? H[q + 1] - H[q] : H[q + GN + 1] - H[q + GN], sz = e ? H[q + GN] - H[q] : H[q + GN + 1] - H[q + 1], l = Math.hypot(sx, G, sz) * .9925; J.K[n * 4 + 3] = Math.max(.55, Math.min(1.3, 1 + ((sx * .55 + G * .7 + sz * .45) / l - .7053) * 2.6)) * 127; } /* the shade of the slope, as on the far ground */ }
      if (performance.now() - t0 > 1.5) { J.ms += performance.now() - t0; return; } }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(J.P.slice(0, J.n * 3), 3)); g.setAttribute('aK', new THREE.BufferAttribute(J.K.slice(0, J.n * 4), 4, true));
    frei(scene); da = new THREE.Points(g, mat); da.frustumCulled = false; da.matrixAutoUpdate = false; da.visible = false; da.userData = { n: J.n, luecke: J.luecke, m }; scene.add(da); J.ms += performance.now() - t0; laenge = J.ms; job = null; }
  window.HXFERNW = { info: () => ({ n: da && da.userData.n, luecke: da && da.userData.luecke, ms: +laenge.toFixed(1), da: !!da && da.visible }), mesh: () => da,
    farben(m) { bild = m; job = null; }, /* a new colour picture: built when the place is loaded */
    nah(inB, px, pz, far) { const ox = Math.floor(px / 128) - NM / 2, oz = Math.floor(pz / 128) - NM / 2, D = maske.image.data; for (let j = 0; j < NM; j++) for (let i = 0; i < NM; i++) D[j * NM + i] = inB((ox + i + .5) * 128, (oz + j + .5) * 128) ? 255 : 0; U.uBox.value.set(ox, oz); maske.needsUpdate = true;
      if (da && da.userData.luecke && da.userData.far !== far) { da.userData.far = far; if (!job && bild) this.nochmal = true; } },
    tick(scene, farH, farMat, bereit, persp, klar) { U.uNebel.value = farMat.uniforms.uNebel.value = 1 - klar; if (!U.uPend.value) U.uPend = mat.uniforms.uPend = farMat.uniforms.uPend, mat.uniforms.uPendN = farMat.uniforms.uPendN;
      if (da && bild !== da.userData.m && bild && Math.hypot(bild.x0 - da.userData.m.x0, bild.z0 - da.userData.m.z0) > 6000) frei(scene); if (da) da.visible = persp && klar > .05;
      if (!bereit || !persp || !bild) return; if (job) schritt(scene); else if (!da || da.userData.m !== bild || this.nochmal) { this.nochmal = false; neu(farH); } },
    weg(scene) { frei(scene); bild = job = null; } };
})();
