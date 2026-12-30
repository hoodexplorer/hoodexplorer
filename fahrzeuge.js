/* HoodExplorer – Fahrzeuge (Runde 88, Runde 678 neu). Formen und Textur kommen fertig aus Blender (fahrzeugmodelle.js, eigene Entwürfe):
   ein durchgehender Rumpf je Fahrzeug, alles Weitere (Scheiben, Türen, Lampen, Aufdrucke) liegt als Pixeltextur darauf. Alle Fahrzeuge teilen
   sich EINE Textur und EIN Material und werden mit Instancing gezeichnet: ein Draw-Call je Variante, die gerade unterwegs ist.
   Die Textur trägt je Bildpunkt eine Art (Alphakanal): 0 fest, 1 Lack (Helligkeit, 128 = Lackfarbe), 2 Blaulicht, 3 Warnleuchte,
   6 Scheinwerfer, 7 Rücklicht, 8 Innenlicht, 9 oberes Zuglicht, 10 leuchtet nachts in eigener Farbe, 11 Glas (auf 8 und 11 liegen die Glanzstreifen).
   Schnittstelle: window.HXFZ = { build, geparkt, material, artic, tick, index } */
(() => {
'use strict';
/* Runde 698: die Cyberwelt bringt eigene Fahrzeuge mit (cybermodelle.js); gleiche Namen ersetzen das Fahrzeug von heute, ihr Bild liegt unter dem anderen in derselben Textur */
const CY = window.HXFZC, D = window.HXFZM, HG = D.h + (CY ? CY.h : 0), PACKS = [[D, 0]].concat(CY ? [[CY, D.h]] : []);
const ALIAS = CY ? { hochdach: 'schraeg', spoiler: 'super', cabrio: 'sport', mafia: 'limousine', kleinbus: 'firma2', pritsche: 'firma0', pflege: 'firma2', pizza: 'firma1', pLieferwagen: 'transporter', polBulli: 'polSuv', gwExpedition: 'suv', gwSafari: 'suv', gwJeep: 'suv', gwVerdeck: 'suv', gwKlassik: 'suv', gwZelt: 'suv', gwPickup: 'suv', gwFoerster: 'suv', firma3: 'firma0', firma4: 'firma1', firma5: 'firma2', firma6: 'firma1', firma7: 'firma2', firma8: 'firma0' } : {};
const bytes = s => { const b = atob(s), a = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a; };
/* ---------------- Textur ---------------- */
const bogen = (PACKS, HG) => { const px = new Uint8Array(D.w * HG * 4);
  for (const [Q, y] of PACKS) { const R = bytes(Q.bild), P = Q.pal; let o = y * D.w * 4; for (let i = 0; i < R.length; i += 2) { const k = R[i + 1] * 4, e = o + (R[i] + 1) * 4; for (; o < e; o += 4) { px[o] = P[k]; px[o + 1] = P[k + 1]; px[o + 2] = P[k + 2]; px[o + 3] = P[k + 3]; } } }
  const t = new THREE.DataTexture(px, D.w, HG, THREE.RGBAFormat); t.magFilter = t.minFilter = THREE.NearestFilter; t.generateMipmaps = false; t.needsUpdate = true; return t; };
/* Runde 683: genauer Rand der Scheiben als Abstandsfeld (in Bildpunkten, 0..30 = -1,5..+1,5). Linear gelesen ergibt es glatte Schrägen, wo die Pixeltextur Treppen hätte */
const randbogen = (PACKS, HG) => { const px = new Uint8Array(D.w * HG); for (const [Q, y] of PACKS) { const R = bytes(Q.rand); let o = y * D.w; for (let i = 0; i < R.length; i += 2) { const e = o + R[i] + 1; if (R[i + 1]) px.fill(R[i + 1] * 8, o, e); o = e; } }
  const t = new THREE.DataTexture(px, D.w, HG, THREE.LuminanceFormat); t.unpackAlignment = 1; t.magFilter = t.minFilter = THREE.LinearFilter; t.generateMipmaps = false; t.needsUpdate = true; return t; };

/* ein Material für alle: je Fahrzeug iCol (Lack, r < 0 = keiner), iVar = Blinkphase (0..1) + 2 Blaulicht an + 4 Blinker links + 8 rechts
   + 16 Bremse + 32/64 Zuganfang/Zugende (Runde 616), -1 = geparkt (Lampen aus); uNight 0..1 schaltet die Lampen ein (Runde 95) */
const U = { uTime: { value: 0 }, uNight: { value: 0 } };
/* geb (Runde 712): Farbe, Schatten und Art liegen je Ecke in aF statt in der Textur */
const macheMaterial = (tex, rand, HG, geb) => { const material = new THREE.MeshLambertMaterial(geb ? {} : { map: tex }); material.extensions = { derivatives: true }; material.customProgramCacheKey = () => geb ? 'fzE' : 'fz';
material.onBeforeCompile = sh => {
  if (geb) { sh.vertexShader = sh.vertexShader.replace('#include <begin_vertex>', 'vF = aF;\n#include <begin_vertex>').replace('#include <common>', '#include <common>\nattribute vec4 aF; varying vec4 vF;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec4 vF;').replace('#include <map_pars_fragment>', '').replace('#include <map_fragment>', 'float vK = floor(vF.a * 255.0 + 0.5); vec3 hxC = vF.rgb; if (vK == 1.0) hxC *= vLack.r < 0.0 ? vec3(0.95) : vLack; else if (vK > 10.5) { float t = fract(vGl * 3.0), w = fwidth(vGl) * 2.0 + 0.0005; hxC = mix(hxC, vec3(0.78, 0.93, 0.98), 0.75 * (smoothstep(0.30 - w, 0.30 + w, t) - smoothstep(0.42 - w, 0.42 + w, t) + smoothstep(0.52 - w, 0.52 + w, t) - smoothstep(0.57 - w, 0.57 + w, t))); } diffuseColor.rgb = hxC;')
      /* Licht in klaren Stufen statt weicher Verläufe: gezeichnet wie die Autos mit ihren ebenen Flächen */
      .replace('#include <envmap_fragment>', '#include <envmap_fragment>\n{ const vec3 lw = vec3(0.3, 0.59, 0.11); float a = dot(outgoingLight, lw) / max(dot(diffuseColor.rgb, lw), 0.004), e = log2(max(a, 0.001)) * 1.7, f = fract(e), w = min(fwidth(e), 0.5); outgoingLight *= exp2((floor(e) + smoothstep(1.0 - w - 0.02, 1.0, f) + 0.6 - e) / 1.7); }'); }
  sh.uniforms.uTime = U.uTime; sh.uniforms.uRand = { value: rand }; sh.uniforms.uNight = U.uNight;
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 iCol; attribute float iVar; varying vec3 vLack; varying float vVar; varying float vLX; varying float vGl;')
    /* schräge Glanzstreifen aus der Lage im Fahrzeug selbst: sie sitzen fest auf dem Glas (Runde 109, 683) und sind glatt (Runde 679) */
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLX = position.x; vLack = iCol; vVar = iVar; vGl = (position.x * 0.8 - position.z * 0.8 + position.y * 1.6) * 0.42;');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uTime; uniform float uNight; varying vec3 vLack; varying float vVar; varying float vLX; varying float vGl;')
    .replace('#include <map_pars_fragment>', '#include <map_pars_fragment>\nuniform sampler2D uRand; float hxRd(vec2 p) { return texture2D(uRand, p).r * 3.1875 - 1.5; }\nvec3 hxTex(vec2 p) { vec4 t = texture2D(map, p); float k = t.a * 255.0; if (k < 0.5 || k > 1.5) return t.rgb; float q = t.r * 255.0 / 128.0; vec3 l = vLack.r < 0.0 ? vec3(0.66) : vLack; return q < 1.0 ? l * q : mix(l, vec3(1.0), q - 1.0); }')
    /* in der Ferne deckt ein Bildpunkt mehrere Texturpunkte ab: Mittelwert über seine Fläche (2x2 bis 4x4 Proben), sonst flimmern Kanten und Streifen */
    .replace('#include <map_fragment>', `float vK = floor(texture2D(map, vUv).a * 255.0 + 0.5); vec2 hxDx = dFdx(vUv), hxDy = dFdy(vUv); float hxF = max(length(hxDx * vec2(${D.w}.0, ${HG}.0)), length(hxDy * vec2(${D.w}.0, ${HG}.0))); vec3 hxC;
      if (hxF < 0.6) hxC = hxTex(vUv); else { float n = hxF < 1.5 ? 2.0 : hxF < 3.0 ? 3.0 : 4.0; hxC = vec3(0.0);
        for (int i = 0; i < 16; i++) { float a = float(i); if (a >= n * n) break; vec2 o = (vec2(mod(a, n), floor(a / n)) + 0.5) / n - 0.5; hxC += hxTex(vUv + hxDx * o.x + hxDy * o.y); } hxC /= n * n; }
      float hxGl = 1.0; if (hxF < 1.5) { float d = hxRd(vUv), w = max(hxF * 0.5, 0.02); if (abs(d) < 0.75 + w) { vec2 e = 0.5 / vec2(${D.w}.0, ${HG}.0); // nah am Scheibenrand: Farbe von der richtigen Seite des genauen Rands
        vec2 g = vec2(hxRd(vUv + vec2(e.x, 0.0)) - hxRd(vUv - vec2(e.x, 0.0)), hxRd(vUv + vec2(0.0, e.y)) - hxRd(vUv - vec2(0.0, e.y))); g *= 2.0 * e / max(length(g), 0.001);
        vec2 pi = vUv + g * max(0.0, 0.75 - d), pa = vUv - g * max(0.0, 0.75 + d); if (texture2D(map, pa).a * 255.0 > 7.5) pa = vUv - g * max(0.0, 0.45 + d); /* schmaler Pfosten: nicht bis in die nächste Scheibe */ float c = smoothstep(-w, w, d); hxC = mix(hxTex(pa), hxTex(pi), c); vK = floor(texture2D(map, c > 0.02 ? pi : pa).a * 255.0 + 0.5); if (c > 0.02) hxGl = c; } }
      if (vK > 10.5 || (vK > 7.5 && vK < 8.5)) { float w = fwidth(vGl) * 0.6 + 0.0005, t = fract(vGl) , st = smoothstep(0.1 - w, 0.1 + w, t) - smoothstep(0.17 - w, 0.17 + w, t) + smoothstep(0.23 - w, 0.23 + w, t) - smoothstep(0.26 - w, 0.26 + w, t); // in der Ferne laufen die Streifen in einen gleichmäßigen Ton aus
        hxC = mix(hxC, vec3(0.78, 0.93, 0.98), 0.75 * hxGl * mix(clamp(st, 0.0, 1.0), 0.1, smoothstep(0.03, 0.09, w))); }
      diffuseColor.rgb = hxC;`)
    .replace('#include <dithering_fragment>', `#include <dithering_fragment>
      if (vK > 1.5 && (vVar > -0.5 || vK > 7.5)) { float hxB = floor(vVar), hxSir = mod(floor(hxB / 2.0), 2.0), hxL = mod(floor(hxB / 4.0), 2.0), hxR = mod(floor(hxB / 8.0), 2.0), hxBrk = mod(floor(hxB / 16.0), 2.0), hxZ = floor(hxB / 32.0);
      if (vK > 10.5) {} else if (vK > 9.5) gl_FragColor.rgb = mix(gl_FragColor.rgb, hxC, uNight);
      else if (vK > 7.5 && vK < 8.5) gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(1.0, 0.85, 0.56) * (0.35 + 0.9 * hxC.g), uNight * 0.8); // windows of buses and trains lit from inside
      else if (vK < 3.5) { if (hxSir > 0.5) { float on = step(0.5, fract(uTime * 2.4 + fract(vVar) + step(0.0, vLX) * 0.5)); // blue lights flash left/right in turn
        gl_FragColor.rgb = mix(gl_FragColor.rgb, vK < 2.5 ? vec3(0.62, 0.8, 1.0) : vec3(1.0, 0.86, 0.45), on);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, vK < 2.5 ? vec3(0.35, 0.55, 1.0) : vec3(1.0, 0.7, 0.3), uNight * (1.0 - on) * 0.45); } } // at night the dark half still glows a little
      else if (hxZ > 0.5 && (vK < 6.5 || vK > 8.5)) gl_FragColor.rgb = hxZ < 1.5 ? vec3(1.0, 0.97, 0.84) : vK < 6.5 ? vec3(1.0, 0.1, 0.06) * max(uNight, 0.8) : vec3(0.3, 0.32, 0.36); // Runde 616: first car of a train lit by day too, last car (turned round) red
      else if (vK > 8.5) gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(1.0, 0.97, 0.84), uNight);
      else { bool hxHead = vK < 6.5; float lit = hxHead ? uNight : max(uNight * 0.75, hxBrk); // head and tail lights: lit at night, tail lights bright when braking; indicators blink amber on their side
        gl_FragColor.rgb = mix(gl_FragColor.rgb, hxHead ? vec3(1.0, 0.97, 0.84) : vec3(1.0, 0.1, 0.06), lit);
        if ((vLX > 0.0 ? hxL : hxR) > 0.5) gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(1.0, 0.62, 0.1), step(0.5, fract(uTime * 1.5))); } }`);
}; return material; };
const material = macheMaterial(bogen(PACKS, HG), randbogen(PACKS, HG), HG);

/* ---------------- Formen: Vielecke -> Geometrie ----------------
   je Teil: [Vielecke, Ecken, Drehpunkt, Lampenpunkte]. Lampenpunkte sind Ecken ohne Fläche (aK = Art) - Verkehr und eigenes Auto lesen daraus,
   wo Scheinwerfer, Rücklichter und Blaulichter sitzen. */
const AB = {}, EE = [];
function form(id) { if (AB[id]) return AB[id]; const z = window.HXFZ2 && HXFZ2.teile[id]; if (z) return AB[id] = gebacken(z); const ci = ALIAS[id] || id, pi = CY && CY.teile[ci] ? 1 : 0, [D, y0] = PACKS[pi], mi = pi ? ci : id;
  if (!EE[pi]) { const u16 = (s, T) => new T(bytes(s).buffer), E = EE[pi] = { p: u16(D.ecken, Int16Array), t: u16(D.uv, Uint16Array), f: bytes(D.flaechen), o: {} }; let f = 0, e = 0; for (const k in D.teile) { E.o[k] = [f, e]; for (const t of D.teile[k]) { f += t[0]; e += t[1]; } } }
  const E = EE[pi]; let [f, e] = E.o[mi]; return AB[id] = D.teile[mi].map(([nf, ne, hub, mk]) => { const n = ne + mk.length, P = new Float32Array(n * 3), N = new Float32Array(n * 3), T = new Float32Array(n * 2), K = new Float32Array(n), I = [];
    for (let i = 0; i < ne; i++) { const a = e + i; P[i * 3] = E.p[a * 3] / 1000; P[i * 3 + 1] = E.p[a * 3 + 1] / 1000; P[i * 3 + 2] = E.p[a * 3 + 2] / 1000; T[i * 2] = E.t[a * 2] / 32 / D.w; T[i * 2 + 1] = (E.t[a * 2 + 1] / 32 + y0) / HG; }
    for (let q = 0, o = 0; q < nf; q++) { const c = E.f[f + q]; let x = 0, y = 0, z = 0; for (let i = 0; i < c; i++) { const a = (o + i) * 3, b = (o + (i + 1) % c) * 3; x += (P[a + 1] - P[b + 1]) * (P[a + 2] + P[b + 2]); y += (P[a + 2] - P[b + 2]) * (P[a] + P[b]); z += (P[a] - P[b]) * (P[a + 1] + P[b + 1]); }
      const l = Math.hypot(x, y, z) || 1; for (let i = 0; i < c; i++) { const a = (o + i) * 3; N[a] = x / l; N[a + 1] = y / l; N[a + 2] = z / l; if (i > 1) I.push(o, o + i - 1, o + i); } o += c; }
    mk.forEach((m, i) => { const a = ne + i; P[a * 3] = m[1]; P[a * 3 + 1] = m[2]; P[a * 3 + 2] = m[3]; N[a * 3 + 1] = 1; K[a] = m[0]; });
    f += nf; e += ne; return { hub, P, N, T, K, I }; }); }
function geo(teile) { const g = new THREE.BufferGeometry(), sum = k => teile.reduce((s, t) => s + t[k].length, 0), P = new Float32Array(sum('P')), N = new Float32Array(sum('N')), T = new Float32Array(sum('T')), K = new Float32Array(sum('K')), I = new Uint16Array(sum('I')); let v = 0, i = 0;
  for (const t of teile) { P.set(t.P, v * 3); N.set(t.N, v * 3); T.set(t.T, v * 2); K.set(t.K, v); for (const q of t.I) I[i++] = q + v; v += t.K.length; }
  g.setAttribute('position', new THREE.BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.BufferAttribute(N, 3)); g.setAttribute('uv', new THREE.BufferAttribute(T, 2)); g.setAttribute('aK', new THREE.BufferAttribute(K, 1)); if (teile[0].C) { const C = new Uint8Array(v * 4); let o = 0; for (const t of teile) { C.set(t.C, o); o += t.C.length; } g.setAttribute('aF', new THREE.BufferAttribute(C, 4, true)); } g.setIndex(new THREE.BufferAttribute(I, 1));
  g.computeBoundingBox(); g.computeBoundingSphere(); return g; }

/* ---------------- Varianten ----------------
   w: Häufigkeit im Verkehr (0 = nie), cls: car (Autofarben), sport (bunte Farben), null (feste Farben), road 1: nur Hauptstraßen und schneller,
   em: Blaulichtfahrzeug, mil/deko/heli/rail: nicht im Verkehr bzw. eigene Regeln */
const V8 = [];
const L = (o, l) => { for (const [id, name, w, x] of l) V8.push(Object.assign({ id, name, w, cls: null, road: 0 }, o, x)); };
L({ cls: 'car' }, [['kombi', 'Kombi', 14], ['schraeg', 'Kompakt', 18], ['limousine', 'Limousine', 10], ['suv', 'SUV', 9], ['hochdach', 'Hochdachkombi', 3]]);
L({ cls: 'sport' }, [['sport', 'Sportcoupé', 1.6], ['spoiler', 'Sportcoupé mit Spoiler', .6], ['cabrio', 'Cabrio', .8], ['super', 'Supersportwagen', .3]]);
L({}, [['mafia', 'Lange Limousine', .12], ['taxi', 'Taxi', 2.5], ['transporter', 'Transporter', 4, { cls: 'car' }], ['kleinbus', 'Kleinbus', .3], ['pritsche', 'Pritsche mit Dachleiter', .6], ['pflege', 'Pflegedienst', .7], ['pizza', 'Pizzadienst', .4],
  ['gwExpedition', 'Expedition (kurz)', .45], ['gwSafari', 'Safari (kurz)', .35], ['gwJeep', 'Geländewagen offen', .35], ['gwVerdeck', 'Geländewagen mit Verdeck', .3], ['gwKlassik', 'Klassik (lang)', .45], ['gwZelt', 'Dachzelt (lang)', .25], ['gwPickup', 'Pickup', .4], ['gwFoerster', 'Förster', .2],
  ['gwFeuerwehr', 'Feuerwehr (lang)', .06, { em: true }]]);
L({}, ['Elektro', 'Sanitär', 'Malerei', 'Dachdecker', 'Gartenbau', 'Tischlerei', 'Bäckerei', 'Paketdienst', 'Hausmeister'].map((n, i) => ['firma' + i, n, .55]));
L({ road: 1 }, [['umzug', 'Koffer-Lkw', .7], ['kuehl', 'Kühl-Lkw', .5], ['getraenke', 'Planen-Lkw', .5], ['sattel', 'Sattelzug', .8], ['haenger', 'Hängerzug', .5], ['tank', 'Tankwagen', .25], ['mixer', 'Betonmischer', .3], ['kipper', 'Kipper', .35], ['muell', 'Müllwagen', .45],
  ['stadtbus', 'Stadtbus 12 m', 3, { bus: true }], ['gelenkbus', 'Gelenkbus 18 m', 1.2, { bus: true }], ['reisebus', 'Reisebus', .3]]);
L({ em: true }, [['polKombi', 'Streifenwagen', .7], ['polSuv', 'Polizei-SUV', .25], ['polBulli', 'Polizei-Transporter', .35], ['nef', 'Notarzt', .18], ['rtw', 'Rettungswagen', .45], ['ktw', 'Krankentransport', .25], ['fwSuv', 'Kommandowagen', .08], ['elw', 'Einsatzleitwagen', .08],
  ['hlf', 'Löschfahrzeug', .2, { road: 1 }], ['tlf', 'Tanklöschfahrzeug', .08, { road: 1 }], ['dlk', 'Drehleiter', .06, { road: 1 }]]);
L({ road: 1, mil: true }, [['milWolf', 'Bundeswehr-Geländewagen', 0], ['milLkw', 'Militär-Lkw', 0], ['milBoxer', 'Radpanzer 8x8', 0], ['milPanzer', 'Kampfpanzer', 0]]); // Runde 107: never in traffic
L({ road: 1, deko: true }, [['sperre', 'Absperrgitter', 0]]); // Runde 396
L({ road: 1, heli: true }, [['heliPol', 'Polizeihubschrauber', 0], ['heliMil', 'Transporthubschrauber', 0], ['heliSchwer', 'Schwerer Transporthubschrauber', 0]]); // Runde 392: only for scenes
/* Schienenwagen einzeln (Runde 89): ein Zug ist eine Reihe Wagen, jeder folgt dem Gleis. Vorne = +z; der letzte Wagen ist der erste, umgedreht */
L({ road: 1, rail: true }, [['tramEnd', 'Straßenbahn Kopf', 0], ['tramMid', 'Straßenbahn Mitte', 0], ['sEnd', 'S-Bahn Kopf', 0], ['sMid', 'S-Bahn Mitte', 0], ['reEnd', 'Regionalzug Kopf', 0], ['reMid', 'Regionalzug Mitte', 0], ['uEnd', 'U-Bahn/Stadtbahn Kopf', 0], ['uMid', 'U-Bahn/Stadtbahn Mitte', 0], ['feEnd', 'Fernzug Triebkopf', 0], ['feMid', 'Fernzug Wagen', 0]]);
/* Runde 140: Gelenke (p Teil, par hängt an, z Gelenk, d Abstand zur Achse, max Knickwinkel, half = Faltenbalg) */
const GELENK = { gelenkbus: [{ p: 1, par: 0, z: -1.05, d: 4.3, max: .75 }, { p: 2, par: 0, z: -1.05, half: 1 }], sattel: [{ p: 1, par: 0, z: -1.5, d: 10, max: 1.45 }], haenger: [{ p: 1, par: 0, z: -3.8, d: 2.05, max: 1.1 }, { p: 2, par: 1, z: -5.85, d: 4.85, max: 1 }] };
/* Runde 392: Rotoren drehen sich um ihre Nabe; lamp = Suchscheinwerfer, door = Abseiltür bzw. Heckrampe */
const HELI = { heliPol: { achse: ['y', 'x'], dir: [1, 1] }, heliMil: { achse: ['y', 'x'], dir: [1, 1], door: { x: 1.25, y: .75, z: .9 } }, heliSchwer: { achse: ['y', 'y'], dir: [1, -1], door: { x: 0, y: .7, z: -7.9, rampe: true } } };
let built = false;
function build() { // beim ersten Aufruf: Geometrie für jede Variante
  if (built) return V8; built = true;
  for (const v of V8) { const F = form(v.id), G = GELENK[v.id], H = HELI[v.id]; v.geo = geo(G || H ? [F[0]] : F);
    if (G) { v.full = geo(F); v.parts = G.map(j => Object.assign({ geo: geo([F[j.p]]) }, j)); }
    if (H) { v.full = geo(F.map((t, i) => { if (!i) return t; const P = t.P.slice(); for (let k = 0; k < P.length; k += 3) { P[k] += t.hub[0]; P[k + 1] += t.hub[1]; P[k + 2] += t.hub[2]; } return Object.assign({}, t, { P }); }));
      v.door = H.door; const l = D.teile[v.id][0][3].filter(m => m[0] === 6); v.lamp = { x: (l[0][1] + l[1][1]) / 2, y: (l[0][2] + l[1][2]) / 2, z: Math.max(l[0][3], l[1][3]) };
      v.rot = F.slice(1).map((t, i) => ({ geo: geo([t]), p: i + 1, x: t.hub[0], y: t.hub[1], z: t.hub[2], axis: H.achse[i], dir: H.dir[i] })); }
    const bb = (v.full || v.geo).boundingBox; v.len = bb.max.z - bb.min.z; v.tris = (v.full || v.geo).index.count / 3; }
  return V8;
}
/* geparkte Autos, Boote und Flugzeuge (cars.js), Reihenfolge = Typ-Nummer aus der Kachel */
const geparkt = () => ['pKlein', 'schraeg', 'limousine', 'kombi', 'suv', 'transporter', 'taxi', 'pLieferwagen', 'bMotorboot', 'bSegelboot', 'bBarkasse', 'lVerkehrsflugzeug', 'lKleinflugzeug'].map(id => geo(form(id)));
/* Runde 140: articulated vehicles (semi-trailer, drawbar trailer, articulated bus). Each trailer part hangs at a joint of its parent
   part and is pulled behind it like a real trailer: its axle point keeps its distance d to the joint and only moves towards it
   (tractrix) - in curves the trailer cuts inside, reversing folds it. Works for every caller (traffic, timetable buses, own vehicle):
   st = state per vehicle (kept by the caller), m0 = world matrix of the front part, hAt(x, z, yHint) = ground height,
   each(k, matrix) for every part. Cost: a few vector operations per part and frame; ground height only every 80 cm. */
const _am = [], _av = new THREE.Vector3(), _ae = new THREE.Euler(), _aq = new THREE.Quaternion(), _ap = new THREE.Vector3(), _as = new THREE.Vector3(1, 1, 1), _at = new THREE.Matrix4();
const wrapA = a => Math.atan2(Math.sin(a), Math.cos(a));
function artic(v, st, m0, hAt, each) {
  if (!v.parts) return; if (!st.aq) { st.aq = []; st.ay = []; st.as = []; } // own keys: the caller's state object may carry other fields (oepnv cache: y)
  const M = [m0], H = [Math.atan2(m0.elements[8], m0.elements[10])];
  for (let k = 0; k < v.parts.length; k++) { const pt = v.parts[k], pm = M[pt.par], hp = H[pt.par];
    _av.set(0, 0, pt.z).applyMatrix4(pm); const px = _av.x, py = _av.y, pz = _av.z; let h, pitch = 0;
    if (pt.half) { const hb = H[k]; h = hp + wrapA((hb !== undefined ? hb : hp) - hp) / 2; } // bellows: half way between the two sections
    else { let q = st.aq[k];
      if (!q || Math.hypot(q[0] - px, q[1] - pz) > pt.d * 1.6) { q = st.aq[k] = [px - Math.sin(hp) * pt.d, pz - Math.cos(hp) * pt.d]; st.as[k] = null; } // new or jumped: straight behind
      const dx = q[0] - px, dz = q[1] - pz, L = Math.hypot(dx, dz) || 1; q[0] = px + dx / L * pt.d; q[1] = pz + dz / L * pt.d;
      h = Math.atan2(px - q[0], pz - q[1]); const rel = wrapA(h - hp);
      if (Math.abs(rel) > pt.max) { h = hp + Math.sign(rel) * pt.max; q[0] = px - Math.sin(h) * pt.d; q[1] = pz - Math.cos(h) * pt.d; } // folded as far as it goes
      const sp = st.as[k]; if (!sp || Math.abs(sp[0] - q[0]) + Math.abs(sp[1] - q[1]) > .8) { st.as[k] = [q[0], q[1]]; st.ay[k] = hAt ? hAt(q[0], q[1], py + 1) : py; }
      pitch = -Math.atan2(py - st.ay[k], pt.d); if (!(Math.abs(pitch) < .5)) pitch = 0; }
    H[k + 1] = h; // parts are numbered 1.. in the joints list; H[0] is the front
    const m = _am[k] || (_am[k] = new THREE.Matrix4());
    _ae.set(pitch, h, 0, 'YXZ'); _aq.setFromEuler(_ae); _ap.set(px, py, pz); m.compose(_ap, _aq, _as); m.multiply(_at.makeTranslation(0, 0, -pt.z));
    M[k + 1] = m; each(k, m); }
}
/* Runde 712: Motorräder und Innenräume (zweiradmodelle.js) kommen nach dem Start dazu, Farbe je Ecke statt Textur. Teile eines Motorrads: 0 Maschine,
   1 Lenker mit Vorderrad, 2 Fahrer mit Armen. Im Verkehr ein Stück mit Fahrer, abgestellt (…P) ohne; auge = Höhe und Lage der Augen */
const MOTOS = [['mNaked', 'Landstraßen-Motorrad', 1.1, [1.44, -.46]], ['mSport', 'Supersportler', .7, [1.34, -.38]], ['mChopper', 'Chopper', .5, [1.42, -.66]], ['mReise', 'Reise-Enduro', .9, [1.56, -.56]], ['mRoller', 'Motorroller', 1.2, [1.42, -.46]], ['mPolizei', 'Polizeimotorrad', .12, [1.56, -.56], { em: true, cls: null }]];
let mat2 = null;
/* die feine Fassung holt erst, wer aufsteigt (zweirad_<id>.js); bis dahin fährt die sparsame */
const FEIN = {}, holt = {}; const VERF = (/[?].*$/.exec((document.currentScript || {}).src || '') || [''])[0];
function fein(id, dann) { if (FEIN[id] || holt[id] || !window.HXFZ2 || !HXFZ2.teile[id]) return; holt[id] = 1; const s = document.createElement('script'); s.src = 'zweirad_' + id.toLowerCase() + '.js' + VERF; s.async = true;
  s.onload = () => { const z = HXFZ2.fein[id]; if (z) { FEIN[id] = gebacken(z); delete HXFZ2.fein[id]; dann(); } }; s.onerror = () => { s.remove(); holt[id] = 0; }; document.head.append(s); }
/* gepackte Zahlen: je Spalte die Abstände zum Vorgänger, bei 2 Byte erst alle unteren, dann alle oberen (so packt gzip sie gut); Spalten 0 = Dreiecke, gezählt ab der höchsten bisherigen Ecke */
function aus(s, b, sp) { const R = bytes(s), n = R.length / b, w = i => { const v = b === 2 ? R[i] | R[n + i] << 8 : R[i]; return v >> 1 ^ -(v & 1); }; const A = b === 1 ? new Uint8Array(n) : sp ? new Int16Array(n) : new Uint16Array(n);
  if (!sp) { let h = 0; for (let i = 0; i < n; i++) { const v = b === 2 ? R[i] | R[n + i] << 8 : R[i]; A[i] = h - v; if (!v) h++; } return A; }
  for (let c = 0, i = 0, m = n / sp; c < sp; c++) { let v = 0; for (let k = 0; k < m; k++, i++) A[k * sp + c] = v += w(i); } return A; }
/* gebackene Form: Ecken, Normalen und Bildpunkte fertig aus Blender; Teile: 0 Maschine, 1 Lenker, 2 Fahrer; m = Lampenpunkte */
function gebacken(z) { const p = aus(z.p, 2, 3), nn = new Int8Array(aus(z.n, 1, 3).buffer), f = aus(z.f, 1, 4), ix = aus(z.i, 2, 0); let o = 0;
  return z.t.map(([nr, n, hub]) => { const mk = z.m.filter(m => (m[0] === 6 ? 1 : 0) === nr), neu = new Map(), I = []; for (let i = o; i < o + n; i++) { let k = neu.get(ix[i]); if (k === undefined) neu.set(ix[i], k = neu.size); I.push(k); } o += n; const c = neu.size + mk.length, P = new Float32Array(c * 3), N = new Float32Array(c * 3), T = new Float32Array(c * 2), K = new Float32Array(c), C = new Uint8Array(c * 4);
    for (const [a, k] of neu) { for (let j = 0; j < 3; j++) { P[k * 3 + j] = p[a * 3 + j] / 32767 * z.s; N[k * 3 + j] = nn[a * 3 + j] / 127; } for (let j = 0; j < 4; j++) C[k * 4 + j] = f[a * 4 + j]; }
    mk.forEach((m, i) => { const a = neu.size + i; P[a * 3] = m[1]; P[a * 3 + 1] = m[3]; P[a * 3 + 2] = m[2]; N[a * 3 + 1] = 1; K[a] = m[0]; }); return { hub, P, N, T, K, C, I }; }); }
function zweirad() { const Q = window.HXFZ2; if (!Q || mat2) return; mat2 = macheMaterial(null, null, 0, true); build();
  const alt = /^(west|mittel)$/.test(window.HX_WELT || ''), neu = (o, g) => { o.geo = g; o.mat = mat2; const b = g.boundingBox; o.len = b.max.z - b.min.z; o.tris = g.index.count / 3; V8.push(o); return V8.length - 1; }; zweirad.p = [];
  const lampen = F => { const L = Object.assign({}, F[1], { P: new Float32Array(0), N: new Float32Array(0), T: new Float32Array(0), K: new Float32Array(0), I: [] }), mk = []; F[1].K.forEach((k, i) => { if (k) mk.push(i); });
    L.P = Float32Array.from(mk.flatMap(i => [F[1].P[i * 3], F[1].P[i * 3 + 1], F[1].P[i * 3 + 2]])); L.N = new Float32Array(mk.length * 3); L.T = new Float32Array(mk.length * 2); L.C = new Uint8Array(mk.length * 4); L.K = Float32Array.from(mk.map(i => F[1].K[i])); return L; };
  for (const [id, name, w, auge, x] of MOTOS) { const F = form(id), G = () => FEIN[id] || F;
    const i = neu(Object.assign({ id, name, w: alt ? 0 : w, cls: 'sport', road: 0, moto: 1, auge, eigen: () => { const g = G(); return geo([g[0], g[2], lampen(g)]); }, lenker: () => geo([G()[1]]), hub: F[1].hub }, x), geo(F)); const p = neu(Object.assign({ id: id + 'P', name, w: 0, cls: 'sport', road: 0, deko: true, stand: i }, x), geo([F[0], F[1]])); V8[i].park = p; if (!V8[i].em) zweirad.p.push(p); } }
window.HXFZ = { zweirad, fein, aus, motosP: () => zweirad.p || [], teil: (id, k) => geo([form(id)[k]]), form: id => geo(form(id)), build, geparkt, material, artic, tick(t, night) { U.uTime.value = t; if (night !== undefined) U.uNight.value = night; }, index: id => V8.findIndex(v => v.id === id) };
})();
