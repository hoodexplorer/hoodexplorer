/* licht.js - Runde 555 (Nutzer: Positionslichter an Windraedern, Masten, hohen Schornsteinen; "blinken teilweise synchron und teilweise
   asynchron"; "Muesste man nicht alles, was im Spiel leuchtet, zusammenfassen? ... modular"): the shared parts of lights that blink or glow at
   night - one night rule (the same as the lighthouses, Runde 244: 'sincity' full, 'morgen' half, else the mood's lamp value / 1.2), one clock
   (real UTC seconds: the AVV starts the blink sequence of every wind farm on the full UTC second, so farms in step really blink together)
   and the blink patterns. The carriers stay where they are (vehicles, lighthouse beams, window glow); new static lights use the point layer
   below: per light x, y, z, kind, phase offset in seconds.
   kinds: 0 steady red obstruction light, 1 "Feuer W, rot" (1 s on, 0.5 off, 1 s on, 1.5 off), 2 hazard flash (a quarter second each second) */
(function () {
  const uni = { uLit: { value: 0 }, uT: { value: 0 }, uPx: { value: 1 } };
  const MUSTER = 'float hxMuster(float k, float t){ float a = mod(t, 4.0); return k < .5 ? 1.0 : k < 1.5 ? ((a < 1.0 || (a >= 1.5 && a < 2.5)) ? 1.0 : 0.0) : (fract(t) < .25 ? 1.0 : 0.0); }';
  const mat = new THREE.ShaderMaterial({ uniforms: uni, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: 'attribute vec2 aK; uniform float uT, uLit, uPx; varying float vA; ' + MUSTER + ' void main(){ vA = hxMuster(aK.x, uT + aK.y) * uLit;'
      + ' gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_PointSize = vA > .01 ? (aK.x < .5 ? 11.0 : 15.0) * max(uPx, 1.0) : 0.0; /* Runde 561: seen from far (phone, Px 2) */ }',
    fragmentShader: 'varying float vA; void main(){ float d = length(gl_PointCoord - .5) * 2.0; if (d > 1.0 || vA < .01) discard; float c = smoothstep(.5, .1, d), h = (1.0 - d) * .45;'
      + ' gl_FragColor = vec4(vec3(1.0, .08, .04) * (c * 1.7 + h) * vA + vec3(1.0, .45, .4) * c * c * .35 * vA, 1.0); }' });
  window.HXLICHT = {
    MUSTER, uni,
    nacht: 0, /* 0 day .. 1 night, for any light that should only glow in the dark */
    stimmung(moodId, lamp) { const n = moodId === 'sincity' ? 1 : moodId === 'morgen' ? .45 : Math.max(0, Math.min(1, (lamp || 0) / 1.2)); this.nacht = n; uni.uLit.value = n; },
    takt(px) { uni.uT.value = (Date.now() / 1000) % 3600; uni.uPx.value = px || 1; },
    an(kind, phase) { const t = (Date.now() / 1000) % 3600 + (phase || 0), a = t % 4; return kind < .5 ? 1 : kind < 1.5 ? ((a < 1 || (a >= 1.5 && a < 2.5)) ? 1 : 0) : (t % 1 < .25 ? 1 : 0); },
    punkte(b) { const n = b.length / 5, pos = new Float32Array(n * 3), kk = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) { pos[i * 3] = b[i * 5]; pos[i * 3 + 1] = b[i * 5 + 1]; pos[i * 3 + 2] = b[i * 5 + 2]; kk[i * 2] = b[i * 5 + 3]; kk[i * 2 + 1] = b[i * 5 + 4]; }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aK', new THREE.BufferAttribute(kk, 2));
      const p = new THREE.Points(g, mat); p.frustumCulled = false; p.renderOrder = 3; return p; }
  };
  /* Runde 684: the lights of the far land (worker fernLicht). Beyond 3.5 km everything is drawn at a squeezed distance (same place in the picture,
     the order stays), so the camera's range of 5 km holds 13 km of land */
  const WEIT = window.HXWEIT = 'vec3 hxWeit(vec3 p) { vec3 d = p - cameraPosition; float r = length(d); return r > 3500.0 && projectionMatrix[2][3] < -.5 ? cameraPosition + d * ((3500.0 + (r - 3500.0) * .1) / r) : p; }\n';
  const fu = { uLit: uni.uLit, uT: uni.uT, uPx: uni.uPx, uKlar: { value: 1 } }, FS = 'varying vec4 vC; void main(){ if (vC.a < .02) discard; gl_FragColor = vec4(vC.rgb * vC.a, 1.0); }';
  const base = { uniforms: fu, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fragmentShader: FS };
  const stadt = new THREE.ShaderMaterial(Object.assign({}, base, { vertexShader: WEIT + MUSTER + 'attribute float aK; uniform float uLit, uT, uKlar; varying vec4 vC; void main(){ float k = floor(aK), f = fract(aK), r = distance(position, cameraPosition);'
    + ' vec3 c = k < .5 ? vec3(1.0, .44 + f * .22, .06 + f * .12) : k < 1.5 ? vec3(1.0, .78, .42) : k < 2.5 ? vec3(.8, .88, .8) : k < 4.5 ? vec3(1.0, .1, .05) : vec3(1.0, .56 + f * .2, .16 + f * .16); bool hoch = k > 2.9;'
    + ' float a = (.35 + .75 * fract(f * 7.31 + k * .37)) * (.92 + .08 * sin(uT * (1.0 + f * 3.0) + f * 40.0)); if (hoch) a = k > 4.5 ? .5 : k > 3.5 ? 1.2 * hxMuster(1.0, uT + f * 4.0) : 1.0; vC = vec4(c, a * uLit * uKlar * smoothstep(450.0, 1000.0, r) * mix(1.0, .5, smoothstep(2000.0, 11000.0, r)) * step(smoothstep(2500.0, 12000.0, r) * .7, fract(f * 23.1 + k * .61) + (hoch ? 1.0 : 0.0)));' /* far away many lamps fall into one pixel: fewer, so towns stay points and do not become a white band */
    + ' gl_Position = projectionMatrix * viewMatrix * vec4(hxWeit(position), 1.0); gl_PointSize = hoch ? (r < 6000.0 && k < 4.5 ? 2.0 : 1.0) : r < 2600.0 && fract(f * 13.7) > .72 ? 2.0 : 1.0; }' }));
  const autos = new THREE.ShaderMaterial(Object.assign({}, base, { vertexShader: WEIT + 'attribute vec3 aD; attribute vec4 aS; uniform float uLit, uT, uKlar; varying vec4 vC; void main(){ float u = mod(uT * aS.w - aS.x, aS.z); if (aS.x < 0.0) u = mod(uT * aS.w - aS.x, aS.z); vec3 p = position + aD * (u / aS.y); float r = distance(p, cameraPosition);'
    + ' bool zu = dot(aD.xz, cameraPosition.xz - p.xz) > 0.0; vC = vec4(zu ? vec3(1.0, .95, .82) : vec3(1.0, .12, .06), u > aS.y ? 0.0 : (zu ? 1.1 : .7) * uLit * uKlar * smoothstep(450.0, 1000.0, r) * mix(1.0, .55, smoothstep(2000.0, 11000.0, r)));'
    + ' gl_Position = projectionMatrix * viewMatrix * vec4(hxWeit(p), 1.0); gl_PointSize = zu && r < 2600.0 ? 2.0 : 1.0; }' }));
  /* Runde 684 (Nutzer: striking buildings matter for the far view, by day too): every landmark is a few upright strips facing the camera (one
     instance each), at least one picture pixel wide; rotors turn in the shader. Hidden where the real model of a loaded tile stands */
  const mu = { uRes: { value: new THREE.Vector2(200, 400) }, uRot: { value: 0 }, uKlar: fu.uKlar, uLight: { value: null }, uHaze: { value: null } };
  const marke = new THREE.ShaderMaterial({ uniforms: mu, side: THREE.DoubleSide, vertexShader: WEIT + `attribute vec4 aP, aA, aC; attribute float aH; uniform vec2 uRes; uniform float uRot, uKlar; varying vec3 vC; varying float vH;
    void main() { vec3 a = aP.xyz + vec3(0., aA.x, 0.), b = aP.xyz + vec3(0., aA.y, 0.); if (aP.w > .5) { float an = aC.w + uRot * 60. / aA.y; b = a + aA.y * (vec3(-.343, 0., -.939) * sin(an) + vec3(0., cos(an), 0.)); }
      float r = distance(aP.xyz, cameraPosition); vec4 A = projectionMatrix * viewMatrix * vec4(hxWeit(a), 1.), B = projectionMatrix * viewMatrix * vec4(hxWeit(b), 1.);
      if (aH > .5 || A.w < 1. || B.w < 1. || r > 14500.) { gl_Position = vec4(2., 2., 2., 1.); return; } vec2 d = (B.xy / B.w - A.xy / A.w) * uRes; d = length(d) > .001 ? normalize(d) : vec2(0., 1.);
      float px = max(mix(aA.z, aA.w, position.y) * projectionMatrix[1][1] * uRes.y * .25 / r, aP.w > .5 ? .42 : .55); vec4 C = mix(A, B, position.y); C.xy += vec2(-d.y, d.x) * position.x * px / (uRes * .5) * C.w; gl_Position = C; vC = aC.rgb;
      vH = 1. - uKlar * mix(1., .34, smoothstep(600., 12000., r)); }`,
    fragmentShader: 'uniform vec3 uLight, uHaze; varying vec3 vC; varying float vH; void main() { gl_FragColor = vec4(mix(vC * uLight, uHaze, vH), 1.); }' });
  const STREIF = new THREE.BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0]), 3);
  function marken(mm, y) { const P = [], A = [], C = [], W = [], K = new THREE.Color(); const s = (x, yy, z, rot, y0, y1, w0, w1, c, an) => { P.push(x, yy, z, rot); A.push(y0, y1, w0, w1); K.set(c); C.push(K.r, K.g, K.b, an || 0); W.push(x, z); };
    for (let i = 0; i < mm.length; i += 7) { const x = mm[i], z = mm[i + 2], b = y(x, z, mm[i + 1], 0) - 4, art = mm[i + 3], a = mm[i + 4], h = mm[i + 5] + 4, r = mm[i + 6], S = (...q) => s(x, b, z, 0, ...q);
      if (art === 2) { S(0, h, 4.4, 2.6, '#e4e7e5'); for (let k = 0; k < 3; k++) s(x, b, z, 1, h, a / 2, a * .04, a * .012, '#eceeec', r * 6.283 + k * 2.0944); S(h - 2, h + 3, 6, 6, '#e4e7e5'); }
      else if (art === 21) { const w = Math.max(7, h * .13); S(0, h * .6, w, w, r < .4 ? '#a5684f' : r < .75 ? '#b8a88e' : '#d3cbbb'); S(h * .58, h, w * 1.05, 0, r < .5 ? '#4f6b60' : '#4a4f58'); S(0, h * .34, w * 3.4, w * 3.4, '#8d6a58'); }
      else if (art === 20) { const w = 18 + r * 14; S(0, h, w, w, ['#b9bcc0', '#a7adb5', '#c9c2b4', '#8f9aa6'][r * 4 | 0]); S(h, h + 4, w * .4, w * .4, '#7d828a'); }
      else if (a === 8) { const w = h * .72; S(0, h * .7, w, w * .56, '#bcbab3'); S(h * .7, h, w * .56, w * .62, '#c8c6bf'); }
      else if (a === 4) { S(0, h * .8, 9, 6, '#b7a493'); S(h * .8, h * .9, 6, 6, '#b8483a'); S(h * .9, h, 6, 5.6, '#dcd8d0'); }
      else if (a === 2) { S(0, h, 5, 1.6, '#8c9196'); }
      else if (h > 110) { S(0, h * .62, 11, 7, '#b4b5b3'); S(h * .6, h * .67, 24, 27, '#8f959b'); S(h * .67, h * .8, 6, 4, '#c4c5c3'); S(h * .8, h, 2.6, 1.4, '#c24a3a'); }
      else { S(0, h * .85, 7, 6, '#aaa59b'); S(h * .8, h, 8, 3, '#77726a'); } }
    const g = new THREE.InstancedBufferGeometry(); g.setAttribute('position', STREIF); g.setIndex([0, 1, 2, 0, 2, 3]); for (const [n, d, q] of [['aP', P, 4], ['aA', A, 4], ['aC', C, 4], ['aH', new Float32Array(P.length / 4), 1]]) g.setAttribute(n, new THREE.InstancedBufferAttribute(d instanceof Float32Array ? d : new Float32Array(d), q));
    g.instanceCount = P.length / 4; const m = new THREE.Mesh(g, marke); m.frustumCulled = false; m.renderOrder = -1; m.visible = false; m.userData.w = W; m.userData.n = mm.length / 7; return m; }
  let inB = null; const verdeckt = () => { const m = F && F.mk; if (!m || !inB) return; const w = m.userData.w, a = m.geometry.getAttribute('aH'); let neu = false; for (let i = 0; i < a.count; i++) { const v = inB(w[i * 2], w[i * 2 + 1]) ? 1 : 0; if (a.array[i] !== v) { a.array[i] = v; neu = true; } } if (neu) a.needsUpdate = true; };
  let F = null, frage = 0;
  const weg = scene => { if (F) for (const m of F.m) { scene.remove(m); m.geometry.dispose(); } F = null; };
  window.HXFERNLI = { nah(f) { inB = f; verdeckt(); }, info: () => F && { mk: F.mk.userData.n, nacht: F.nacht, l: F.n, c: F.c, ms: F.ms },
    /* every frame: shown at night in the perspective view; asked for when missing or when the player is 1.5 km away from its middle */
    tick(scene, worker, org, px, pz, bereit, persp, klar, rot, cv) { const nacht = uni.uLit.value > .04 && klar > .05; fu.uKlar.value = klar; if (F && F.org !== org) weg(scene); if (F) { for (const m of F.m) m.visible = nacht && persp; F.m[0].visible = F.mk.visible = persp && klar > .05; mu.uRot.value = rot * .8; mu.uRes.value.set(cv.width, cv.height); }
      const now = performance.now(); if (!persp || klar < .05 || !bereit || !worker || now < frage && nacht === this.gef || F && (F.nacht || !nacht) && Math.hypot(px - F.x, pz - F.z) < 1500) return; frage = now + 20000; this.gef = nacht; this.org = org; worker.postMessage({ type: 'fernlicht', nacht }); },
    bau(scene, m, farH, farMat) { mu.uLight.value = farMat.uniforms.uLight.value; mu.uHaze.value = farMat.uniforms.uHaze.value; const t0 = performance.now(); weg(scene); const mk = (pos, A, mat) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); for (const k in A) g.setAttribute(k, A[k]); const p = new THREE.Points(g, mat); p.frustumCulled = false; p.renderOrder = 2; p.visible = false; scene.add(p); return p; };
      const y = (x, z, h, d) => { const f = farH(x, z); return f === null ? h : f + d; }; const n = m.l.length / 4, P = new Float32Array(n * 3), K = new Float32Array(n); for (let i = 0; i < n; i++) { const x = m.l[i * 4], z = m.l[i * 4 + 2]; P[i * 3] = x; P[i * 3 + 1] = m.l[i * 4 + 3] >= 3.5 ? m.l[i * 4 + 1] : y(x, z, m.l[i * 4 + 1], 4); P[i * 3 + 2] = z; K[i] = m.l[i * 4 + 3]; }
      const c = m.c.length / 10, Q = new Float32Array(c * 3), V = new Float32Array(c * 3), S = new Float32Array(c * 4); for (let i = 0; i < c; i++) { const o = i * 10, a = m.c, ya = y(a[o], a[o + 2], a[o + 1], 2), yb = y(a[o] + a[o + 3], a[o + 2] + a[o + 5], a[o + 1] + a[o + 4], 2); Q.set([a[o], ya, a[o + 2]], i * 3); V.set([a[o + 3], yb - ya, a[o + 5]], i * 3); S.set([a[o + 6], a[o + 7], a[o + 8], a[o + 9]], i * 4); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(m.lp, 3)); g.setAttribute('color', new THREE.BufferAttribute(m.lc, 3)); const land = new THREE.Mesh(g, farMat); land.frustumCulled = false; land.renderOrder = -3; land.visible = false; scene.add(land);
      const mk1 = marken(m.mm, y); scene.add(mk1); F = { mk: mk1, nacht: m.nacht, x: m.cx, z: m.cz, org: this.org, n, c, m: [land, mk(P, { aK: new THREE.BufferAttribute(K, 1) }, stadt), mk(Q, { aD: new THREE.BufferAttribute(V, 3), aS: new THREE.BufferAttribute(S, 4) }, autos), mk1] }; F.m.forEach(q => q.visible = false); verdeckt(); F.ms = Math.round(performance.now() - t0); } };
})();
