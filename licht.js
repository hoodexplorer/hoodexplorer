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
})();
