/* HoodExplorer – Ego-Sicht (Runde 712): Blick aus den Augen der Figur, zu Fuß, am Steuer, auf dem Motorrad und vorn in Bus und Bahn.
   Die Welt bleibt im Pixelbild. Cockpit, Lenker und der Gegenstand in der Hand liegen als eigene, feinere Ebene darüber (#ego, gut 1 Bildpunkt je CSS-Pixel,
   geglättet). Billig ist das, weil: Licht und Schatten sind in Blender in eine Textur gebacken (keine Lampen, ein Zeichenaufruf je Teil), was vom Auge weg zeigt,
   ist gar nicht erst in der Datei, jede Form kommt erst, wenn sie gebraucht wird, und die Ebene wird nur neu gezeichnet, wenn sich darin etwas bewegt.
   Gegen Übelkeit: ruhiger Kopf (kein Wippen), weites Bildfeld, die Straße neigt sich in Kurven nur halb so stark wie das Motorrad.
   Schnittstelle: window.HXEGO, gerufen aus app.js */
(() => {
'use strict';
const T = THREE, E = window.HXEGO = { on: false, kopf: 0, ruhe: 0, bereit: false, bilder: 0 }, VER = (u => u ? new URL(u.src).search : '')([...document.scripts].find(o => /\/ego\.js/.test(o.src)));
const q = new T.Quaternion(), q2 = new T.Quaternion(), e = new T.Euler(), v = new T.Vector3(), eins = new T.Vector3(1, 1, 1), PI = Math.PI;
const VAN = /^(transporter|kleinbus|pritsche|pflege|pLieferwagen|firma\d|polBulli|rtw|ktw|elw)$/;
let R = null, cv = null, sc, cam, sicht = '', alt = '', S = null, breite = 0;
/* ---------------- Formen: je Datei eine, erst bei Bedarf ---------------- */
const M = {}, warte = {};
function hol(n) { if (M[n]) return M[n]; if (!warte[n]) { warte[n] = 1; const s = document.createElement('script'); s.src = 'cockpit_' + n + '.js' + VER; s.async = true; s.onerror = () => { s.remove(); setTimeout(() => { warte[n] = 0; }, 4000); }; document.head.append(s); } return null; }
E.da = (n, d) => { const i = new Image(); i.onload = () => { if (!R) init(); const t = new T.Texture(i); t.flipY = false; t.generateMipmaps = true; t.minFilter = T.LinearMipmapLinearFilter; t.anisotropy = 4; t.needsUpdate = true;
    const A = HXFZ.aus, p = new T.BufferAttribute(A(d.p, 2, 3), 3, true), nn = new T.BufferAttribute(new Int8Array(A(d.n, 1, 3).buffer), 3, true), u = new T.BufferAttribute(new Uint16Array(A(d.u, 2, 2).buffer), 2, true), k = new T.BufferAttribute(A(d.k, 1, 2), 2, false), ix = new T.BufferAttribute(A(d.i, 2, 0), 1);
    const g = new T.Group(), m = material(t); let o = 0; g.teile = {};
    for (const [nr, z, hub] of d.t) { const G = new T.BufferGeometry(); G.setAttribute('position', p); G.setAttribute('normal', nn); G.setAttribute('uv', u); G.setAttribute('art', k); G.setIndex(ix); G.setDrawRange(o, z); o += z; const w = new T.Mesh(G, m), dr = new T.Group(); w.frustumCulled = false; for (let i = o - z; i < o; i++) if (k.array[ix.array[i] * 2] === 5) { w.renderOrder = 1; break; } w.scale.setScalar(d.s); w.position.set(-hub[0], -hub[1], -hub[2]); dr.position.set(...hub); dr.add(w); g.add(dr); g.teile[nr] = dr; }
    spiegelglas(g, d, p, k, ix); g.m = m; M[n] = g; alt = ''; }; i.src = d.b; };
/* Runde 714: echte Rückspiegel. Das Spiegelglas ist in dieser Ebene ein Loch (es löscht, was dahinter liegt), und an derselben Stelle liegt unten im Pixelbild ein kleines Bild nach hinten.
   Beide Ebenen haben dieselbe Kamera, darum passt es ohne Umkopieren. Ein Bild für alle Spiegel zusammen, nur jedes dritte Mal neu und nur, wenn ein Spiegel im Blick ist */
const LOCH = new T.ShaderMaterial({ vertexShader: 'attribute vec4 eck; varying vec4 e; void main() { e = eck; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }', fragmentShader: 'precision mediump float; varying vec4 e; void main() { vec2 q = abs(e.xy) - e.zw + 0.016; if (length(max(q, 0.0)) > 0.016 && e.z / e.w != 1.0) discard; gl_FragColor = vec4(0.0); }', blending: T.NoBlending, transparent: true, side: T.DoubleSide });
const SB = 168, SH = 56; let srt = null, smat = null, scam = null, ssc = null, sn = 0;
function spiegelglas(g, d, p, k, ix) { let o = 0; g.sp = []; const A = p.array, f = d.s / 32767, V = i => [A[i * 3] * f, A[i * 3 + 1] * f, A[i * 3 + 2] * f];
  for (const [nr, z, hub] of d.t) { const L = []; for (let i = o; i < o + z; i += 3) { const a = ix.array[i]; if (k.array[a * 2] !== 4 || Math.abs(k.array[a * 2 + 1] / 255 - .6) > .02) continue; const t = [0, 1, 2].map(j => V(ix.array[i + j])), m = [0, 1, 2].map(c => (t[0][c] + t[1][c] + t[2][c]) / 3); ix.array[i + 1] = ix.array[i + 2] = a; /* das aufgemalte Glas entfällt */ let l = L.find(l => Math.hypot(l.m[0] - m[0], l.m[1] - m[1], l.m[2] - m[2]) < .17); if (!l) L.push(l = { m, t: [] }); l.t.push(...t); } o += z;
    for (const l of L) { const lo = [9, 9], hi = [-9, -9]; for (const q of l.t) for (const [c, w] of [[0, -q[0]], [1, q[1]]]) { lo[c] = Math.min(lo[c], w); hi[c] = Math.max(hi[c], w); } const w = hi[0] - lo[0], h = hi[1] - lo[1], mx = (lo[0] + hi[0]) / 2, B = Math.max(.24, Math.min(1, w / h / 3)), H = Math.min(1, 3 * B * h / w), xm = .5 + (Math.abs(mx) < .2 ? 0 : Math.sign(mx) * Math.min(.5 - B / 2, .24)), po = [], uv = [], wp = [], wu = [], c = [0, 1, 2].map(j => l.t.reduce((a, q) => a + q[j], 0) / l.t.length), ek = [], rund = w / h < 1.05 && w / h > .95, K = 1 + .010 / w, KH = 1 + .010 / h; // das Bild unten reicht 5 mm unter den Rahmen: die groben Bildpunkte lassen sonst einen hellen Saum
      for (const q of l.t) { po.push(q[0] - hub[0], q[1] - hub[1], q[2] - hub[2]); const a = ((-q[0] - lo[0]) / w - .5) * B, b = ((q[1] - lo[1]) / h - .5) * H; uv.push(xm + a, .5 + b); wp.push(...[0, 1, 2].map(j => c[j] + (q[j] - c[j]) * (j === 1 ? KH : K) - hub[j])); wu.push(xm + a * K, .5 + b * KH); ek.push((-q[0] - lo[0]) - w / 2, (q[1] - lo[1]) - h / 2, rund ? 1 : w / 2, rund ? 1 : h / 2); }
      const G = new T.BufferGeometry(); G.setAttribute('position', new T.Float32BufferAttribute(po, 3)); G.setAttribute('uv', new T.Float32BufferAttribute(uv, 2)); G.setAttribute('eck', new T.Float32BufferAttribute(ek, 4)); G.computeBoundingSphere(); const e = new T.Mesh(G, LOCH); e.renderOrder = .5; g.teile[nr].add(e); const W = new T.BufferGeometry(); W.setAttribute('position', new T.Float32BufferAttribute(wp, 3)); W.setAttribute('uv', new T.Float32BufferAttribute(wu, 2)); W.setAttribute('eck', new T.Float32BufferAttribute(ek.map((x, i) => i % 4 === 0 ? x * K : i % 4 === 1 ? x * KH : x), 4)); e.userData.w = W; g.sp.push(e); } } }
const fr = new T.Frustum(), pm = new T.Matrix4(), ks = new T.Sphere();
E.spiegel = (rend, szene, weg, ton) => { if (!E.on || sicht !== 'auto' || !S || !cam || cv.style.display === 'none') return; const g = M[S.r]; if (!g || !g.sp.length || !g.parent) return;
  cam.updateMatrixWorld(); fr.setFromProjectionMatrix(pm.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)); const L = g.sp.filter(e => { ks.copy(e.geometry.boundingSphere).applyMatrix4(e.matrixWorld); return fr.intersectsSphere(ks); }); E.sz = L.length; if (!L.length) return;
  if (!srt) { srt = new T.WebGLRenderTarget(SB, SH, { minFilter: T.LinearFilter, magFilter: T.LinearFilter, stencilBuffer: false }); scam = new T.PerspectiveCamera(30, SB / SH, .6, 170); ssc = new T.Scene(); ssc.autoUpdate = false;
    smat = new T.ShaderMaterial({ uniforms: { b: { value: srt.texture }, t: { value: new T.Vector3(1, 1, 1) }, s: { value: 1 } }, depthTest: false, depthWrite: false, side: T.DoubleSide, vertexShader: 'attribute vec4 eck; varying vec4 e; varying vec2 u; void main() { u = uv; e = eck; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'precision mediump float; uniform sampler2D b; uniform vec3 t; uniform float s; varying vec2 u; varying vec4 e; void main() { if (e.z / e.w != 1.0 ? length(max(abs(e.xy) - e.zw + 0.015, 0.0)) > 0.019 : length(e.xy) > 0.048) discard; vec3 c = texture2D(b, vec2(1.0 - u.x, u.y)).rgb * t; gl_FragColor = vec4(mix(vec3(dot(c, vec3(0.299, 0.587, 0.114))), c, s) * 0.94, 1.0); }' }); }
  if (sn++ % 3 === 0) { scam.position.copy(E.auge); scam.quaternion.copy(E.lage); scam.updateMatrixWorld(); const vis = weg.map(o => o.visible), au = szene.autoUpdate, sm = rend.shadowMap.autoUpdate; weg.forEach(o => { o.visible = false; }); szene.autoUpdate = false; rend.shadowMap.autoUpdate = false; rend.setRenderTarget(srt); rend.render(szene, scam); rend.setRenderTarget(null); szene.autoUpdate = au; rend.shadowMap.autoUpdate = sm; weg.forEach((o, i) => { o.visible = vis[i]; }); }
  smat.uniforms.t.value.set(ton[1], ton[2], ton[3]); smat.uniforms.s.value = ton[0]; const ac = rend.autoClear; rend.autoClear = false;
  for (const e of L) { let m = e.userData.b; if (!m) { m = e.userData.b = new T.Mesh(e.userData.w, smat); m.matrixAutoUpdate = false; m.frustumCulled = false; } m.matrixWorld.copy(e.matrixWorld); ssc.children = [m]; rend.render(ssc, cam); } rend.autoClear = ac; };
/* ein Material für alles: gebackenes Bild x Farbe des Himmels, dazu ein Hauch Sonne aus der Fahrtrichtung und ein billiger Glanz (gespiegelter Himmel als Verlauf, kein Umgebungsbild) */
const U = { uLicht: { value: new T.Vector3(1, 1, 1) }, uSonne: { value: new T.Vector3(0, 1, 0) }, uSF: { value: new T.Vector3() }, uHimmel: { value: new T.Vector3() }, uNacht: { value: 0 }, uLack: { value: new T.Vector3(1, 1, 1) }, uHaut: { value: new T.Vector3(1, 1, 1) }, uStoff: { value: new T.Vector3(1, 1, 1) }, uSat: { value: 1 }, uTon: { value: new T.Vector3(1, 1, 1) } };
const material = t => new T.ShaderMaterial({ uniforms: Object.assign({ bild: { value: t } }, U),
  vertexShader: 'attribute vec2 art; varying vec2 vU; varying vec3 vN, vP; varying vec2 vA; void main() { vU = uv; vA = vec2(art.x, art.y / 255.0); vec4 w = modelMatrix * vec4(position, 1.0); vP = w.xyz; vN = mat3(modelMatrix) * normal; gl_Position = projectionMatrix * viewMatrix * w; }',
  fragmentShader: `precision mediump float; uniform sampler2D bild; uniform vec3 uLicht, uSonne, uSF, uHimmel, uLack, uHaut, uStoff, uTon; uniform float uNacht, uSat; varying vec2 vU; varying vec3 vN, vP; varying vec2 vA;
  void main() { vec3 b = texture2D(bild, vU).rgb, n = normalize(vN), a = normalize(vP); float k = floor(vA.x + 0.5); if (k == 5.0) b = vA.y > 0.52 ? vec3(1.0) : vec3(0.36, 0.46, 0.52); else if (k == 1.0) b *= uLack; else if (k == 2.0) b *= uHaut * 1.2; else if (k == 3.0) b *= uStoff * 1.2;
    vec3 c = b * (k == 4.0 && abs(vA.y - 0.6) > 0.02 ? mix(uLicht, vec3(0.92), uNacht) : uLicht); c += b * uSF * max(dot(n, uSonne), 0.0);
    vec3 r = reflect(a, n); float f = vA.y * (0.16 + 0.6 * pow(1.0 - max(dot(-a, n), 0.0), 3.0)); float h = smoothstep(-0.06, 0.10, r.y); vec3 g = mix(vec3(0.16), mix(vec3(0.95), uHimmel, clamp(r.y * 1.6, 0.0, 1.0)), h) * mix(1.0, 0.3, uNacht);
    c += (g - c * 0.5) * f; c += uSF * vA.y * 1.6 * pow(max(dot(r, uSonne), 0.0), 24.0);
    c *= uTon; float l = dot(c, vec3(0.299, 0.587, 0.114)); gl_FragColor = vec4(mix(vec3(l), c, uSat), k == 5.0 ? (vA.y > 0.52 ? 0.34 : 0.26) : 1.0); }`, transparent: true });
function init() { cv = document.createElement('canvas'); cv.id = 'ego'; cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:none;pointer-events:none'; const w = document.getElementById('view'); w.after(cv);
  R = new T.WebGLRenderer({ canvas: cv, alpha: true, antialias: true, stencil: false, powerPreference: 'high-performance' }); R.setClearColor(0, 0); sc = new T.Scene(); sc.autoUpdate = true; cam = new T.PerspectiveCamera(80, 1, .03, 6); cam.rotation.order = 'YXZ'; groesse(); addEventListener('resize', groesse); }
function groesse() { const h = cv.parentElement, w = h.clientWidth || innerWidth, H = h.clientHeight || innerHeight, k = Math.min(1.4, devicePixelRatio || 1, Math.sqrt(1.1e6 / (w * H))); R.setPixelRatio(1); R.setSize(Math.round(w * k), Math.round(H * k), false); cam.aspect = w / H; alt = ''; }
const zeig = an => { if (cv && (cv.style.display !== 'none') !== an) { cv.style.display = an ? 'block' : 'none'; alt = ''; } };
const farbe = (o, c) => { const f = new T.Color(c); o.set(f.r, f.g, f.b); };
/* ---------------- welches Cockpit, und wo das Auge des Fahrers im Fahrzeug sitzt ---------------- */
function platz(V, box) { const b = box, L = b.max.z - b.min.z, h = b.max.y;
  if (V && V.moto) return { r: 'k_' + V.id.slice(1).toLowerCase(), moto: 1, x: 0, y: V.auge[0], z: V.auge[1], p: -.22, w: .77 };
  if (V && V.rail) return { r: 'bahn', x: 0, y: 2.2, z: b.max.z - 1.5, p: -.14 };
  if (V && VAN.test(V.id)) return { r: 'pkw', x: .42, y: Math.min(1.72, h - .42), z: b.max.z - 1.62, p: -.13, w: .42 };
  if (L > 6.4 || h > 2.6) return { r: 'lkw', x: .5, y: V && V.bus ? 2 : Math.min(2.35, h - .7), z: b.max.z - 1.25, p: -.17, w: .77 };
  if (V && V.cls === 'sport') return { r: 'sport', x: .36, y: h - .24, z: b.min.z + L * .53, p: -.12, w: .42 };
  return { r: 'pkw', x: .37, y: h - .33, z: b.min.z + L * .56, p: -.13, w: .42 }; }
function linse(c, fov, near) { const f = c.aspect < 1 ? fov : Math.max(50, fov - 18); if (Math.abs(c.fov - f) < .01 && c.near === near) return; c.fov = f; c.near = near; c.updateProjectionMatrix(); }
/* Runde 715: das Cockpit bringt seine Außenspiegel mit; die des Außenmodells (ganz außen, neben der Windschutzscheibe) fallen solange weg, sonst stehen zwei hintereinander */
function aussen(geo, ohne) { if (!geo || !geo.index) return; const u = geo.userData; if (!ohne) { if (u.ganz) { geo.setIndex(u.ganz); u.ganz = null; } return; } if (u.ganz || S.moto) return; const p = geo.attributes.position, ix = geo.index, X = geo.boundingBox.max.x - .21, o = [];
  for (let i = 0; i < ix.count; i += 3) { const t = [ix.getX(i), ix.getX(i + 1), ix.getX(i + 2)]; if (!t.every(k => Math.abs(p.getX(k)) > X && p.getY(k) > S.y - .5 && p.getY(k) < S.y + .6 && p.getZ(k) > S.z + .3 && p.getZ(k) < S.z + 1.6)) o.push(...t); }
  u.ganz = ix; geo.setIndex(new T.BufferAttribute(Uint16Array.from(o), 1)); }
E.an = (an, c) => { if (!an && E.S) aussen(E.S.geo, false); if (an === E.on) return; E.on = an; E.kopf = 0; if (an) { E.nocut = window.HXNOCUT; window.HXNOCUT = true; } else { window.HXNOCUT = E.nocut || undefined; sicht = ''; zeig(false); c.fov = 46; c.near = .5; c.updateProjectionMatrix(); } };
E.weg = () => zeig(false);
E.dreh = dx => { E.kopf = Math.max(-1.9, Math.min(1.9, E.kopf - dx)); E.ruhe = 1.6; };
/* Runde 723 (Nutzer: nothing but blue): looking up ends where the horizon still shows at the lower edge */
const heb = (c, look, ab, p) => look > 0 ? look * (c.fov * PI / 360 - .05 - p) : look * ab;
E.fuss = (c, P, look, dt, auge) => { sicht = 'fuss'; linse(c, 74, .2); c.position.set(P.x, auge, P.z); c.rotation.set(heb(c, look, 1.15, 0), P.yaw + PI, 0, 'YXZ'); E.yaw = P.yaw; return P.yaw; };
const kopfZurueck = (dt, v) => { if ((E.ruhe -= dt) < 0 && v > 1.5) { E.kopf *= Math.exp(-dt * 4); if (Math.abs(E.kopf) < .004) E.kopf = 0; } };
/* am Steuer: Mt = Lage des Fahrzeugs in der Welt */
E.auto = (c, DV, car, V, geo, Mt, col, look, dt) => { S = E.S && E.S.geo === geo ? E.S : (E.S = Object.assign(platz(V, geo.boundingBox || (geo.computeBoundingBox(), geo.boundingBox)), { geo })); if (!geo.userData.ganz) aussen(geo, true); const sp = Math.hypot(DV.vx, DV.vz); sicht = 'auto'; linse(c, S.moto ? 82 : 80, S.r === 'pkw' || S.r === 'sport' ? .8 : .3); kopfZurueck(dt, sp);
  /* Runde 714: der Kopf ist gefedert. Kanten im Gelände und hastige Wechsel der Schräglage kommen gedämpft an; Steigungen folgt er ohne Nachlauf (Höhe und Steiggeschwindigkeit werden mitgeführt), nach einem Sprung (Teleport, Wagenwechsel) sitzt er sofort */
  q.setFromRotationMatrix(Mt); e.setFromQuaternion(q, 'YXZ'); const f = E.f, Y = Mt.elements[13], X = Mt.elements[12], Z = Mt.elements[14]; let F = f;
  if (!F || F.geo !== geo || Math.hypot(X - F.X, Z - F.Z) > 4 || Math.abs(Y - F.y) > 1.2) F = E.f = { geo, y: Y, vy: 0, nick: e.x, roll: e.z }; else { const w = Math.min(.5, dt * 11); F.y += F.vy * dt; let r = Y - F.y; F.y += r * Math.min(1, 1.5 * w); F.vy += r * w * w / Math.max(dt, .004); r = Y - F.y; if (Math.abs(r) > .3) F.y = Y - Math.sign(r) * .3; F.nick += (e.x - F.nick) * Math.min(1, dt * 9); F.roll += (e.z - F.roll) * Math.min(1, dt * (S.moto ? 4 : 7)); }
  F.X = X; F.Z = Z; e.x = F.nick; e.z = F.roll; q.setFromEuler(e); v.set(S.x, S.y, S.z).applyQuaternion(q); c.position.set(X + v.x, F.y + v.y, Z + v.z); E.neig = 0; (E.M = E.M || new T.Matrix4()).compose(E.ort = (E.ort || new T.Vector3()).set(X, F.y, Z), q, eins); (E.lage = E.lage || new T.Quaternion()).copy(q); (E.auge = E.auge || new T.Vector3()).copy(c.position);
  if (S.moto) { E.neig = F.roll * .45; e.z = F.roll * .3; q.setFromEuler(e); }
  if (DV.shake > .02) c.position.y += (Math.random() - .5) * DV.shake * .05;
  E.pitch = S.p + heb(c, look, .9, S.p); e.set(E.pitch, PI + E.kopf, 0, 'YXZ'); c.quaternion.copy(q).multiply(q2.setFromEuler(e)); E.col = V && V.id === 'mPolizei' ? [.96, .97, 1] : col;
  E.lenk = (E.lenk || 0) + (DV.steer - (E.lenk || 0)) * Math.min(1, dt * 9); E.sp = sp; E.U = Math.min(1, .12 + (sp * 3.6 % 38) / 38 * .5 + sp / 70); e.setFromQuaternion(q, 'YXZ'); return E.yaw = e.y; };
/* mitfahren: vorn im ersten Wagen */
E.mit = (c, ps, y, len, look, dt) => { y = E.my = E.my === undefined || Math.abs(E.my - y) > 1.5 ? y : E.my + (y - E.my) * Math.min(1, dt * 8); const bahn = ps.cat !== 'bus', h = Math.atan2(ps.dx, ps.dz), d = len / 2 - 1.3, x = bahn ? 0 : .5; S = bahn ? { r: 'bahn' } : { r: 'lkw', w: .77 }; E.neig = 0; E.lenk = 0; E.sp = ps.v || 0; E.U = Math.min(.8, .15 + E.sp / 30); E.col = [.8, .8, .8]; sicht = 'auto'; linse(c, 78, .3); kopfZurueck(dt, ps.v || 0);
  c.position.set(ps.x + ps.dx * d + ps.dz * x, y + (bahn ? 2.35 : 2), ps.z + ps.dz * d - ps.dx * x); E.pitch = (bahn ? -.14 : -.17) + heb(c, look, .9, bahn ? -.14 : -.17); q.setFromEuler(e.set(0, h, 0)); c.quaternion.copy(q).multiply(q2.setFromEuler(e.set(E.pitch, PI + E.kopf, 0, 'YXZ'))); return E.yaw = h; };
/* ---------------- zeichnen, nur wenn sich etwas geändert hat ---------------- */
const rund = (x, n) => Math.round(x * n);
E.nach = (c, hemi, sun, nacht, H, P, def, zeit, ton) => { if (!E.on || !sicht) return zeig(false); const fuss = sicht === 'fuss', id = fuss ? H.id : '';
  const n = fuss ? !id || id === 'nichts' ? '' : 'd_' + id : S.r, g = n && hol(n); if (!g) return zeig(false);
  zeig(true); const gier = E.yaw, sw = H.swing, sp = Math.abs(P.speed); let px = 0, py = 0, pz = 0, rx = 0, ry = 0, rz = 0; if (H.schuss && H.schuss !== E.sch) { E.sch = H.schuss; E.stoss = 1; }
  if (fuss) { E.stoss = (E.stoss || 0) * .78; if (E.stoss < .02) E.stoss = 0; const b = Math.min(1, sp / 5), w = E.dreht = (E.dreht || 0) * .8 + Math.max(-.06, Math.min(.06, Math.atan2(Math.sin(gier - (E.g0 || gier)), Math.cos(gier - (E.g0 || gier))))) * .5; E.g0 = gier; // der Gegenstand schwingt leicht mit dem Gang und zieht beim Drehen nach
    px = Math.sin(P.phase) * .007 * b + w * .25; py = -Math.abs(Math.cos(P.phase)) * .009 * b; pz = -.05 * E.stoss; rx = .10 * E.stoss;
    if (sw) { E.sw = 1; ry = sw.yaw * .75; rx = (sw.up - .45) * .8; px += -Math.sin(sw.yaw) * -.10 - .06; pz += .06; } }
  const s = sun.position, t = sun.target.position; v.set(s.x - t.x, s.y - t.y, s.z - t.z).normalize().applyAxisAngle(cam.up, -gier); const N = Math.min(1, nacht), sonne = sun.intensity * Math.max(0, v.y + .1);
  const k = [n, rund(c.fov, 9), rund(c.aspect, 200), fuss ? 0 : rund(E.kopf, 700), fuss ? 0 : rund(E.pitch, 700), fuss ? 0 : rund(E.lenk, 90), fuss ? 0 : rund(E.sp, 3), rund(px, 1500), rund(py, 1500), rund(pz, 900), rund(rx, 400), rund(ry, 400), rund(v.x, 14), rund(v.z, 14), rund(sonne, 20), rund(N, 40), rund(hemi.intensity, 30), hemi.color.getHex(), ton.join(), id && H.leucht].join(); if (k === alt) return; alt = k; E.bilder++;
  U.uSonne.value.copy(v); const hc = hemi.color, hell = .30 + .62 * hemi.intensity * (1 - N * .35); U.uLicht.value.set(hell * (.55 + .45 * hc.r), hell * (.55 + .45 * hc.g), hell * (.55 + .45 * hc.b)); const sf = sonne * (fuss || S.moto ? .34 : .20); U.uSF.value.set(sun.color.r * sf, sun.color.g * sf, sun.color.b * sf); U.uHimmel.value.set(.35 + .5 * hc.r, .42 + .5 * hc.g, .5 + .5 * hc.b); U.uNacht.value = N; U.uSat.value = ton[0]; U.uTon.value.set(ton[1], ton[2], ton[3]);
  if (def !== E.def) { E.def = def; farbe(U.uHaut.value, def && def.haut || '#d8a27a'); farbe(U.uStoff.value, def && def.oben || '#3f5a8a'); } if (!fuss) U.uLack.value.set(...E.col);
  for (const m in M) if (M[m].parent && m !== n) sc.remove(M[m]); if (!g.parent) sc.add(g); const D = g.teile;
  if (fuss) { g.position.set(px, py, pz); g.rotation.set(rx, ry, rz, 'YXZ'); cam.rotation.set(0, PI, 0); }
  else { g.position.set(0, 0, 0); g.rotation.set(0, 0, 0); cam.rotation.set(E.pitch, PI + E.kopf, 0); if (S.moto) g.rotation.z = E.neig;
    if (D[1]) { if (S.moto) D[1].rotation.y = E.lenk * .3 * Math.max(.12, 1 - E.sp / 9); else D[1].quaternion.setFromAxisAngle(v.set(0, Math.sin(S.w), -Math.cos(S.w)), E.lenk * .95); }
    const f = x => (132 - Math.min(1.02, x) * 264) * PI / 180, kk = S.moto ? S.r === 'k_chopper' ? .95 : .72 : S.r === 'lkw' ? .34 : S.r === 'bahn' ? .38 : .22, ax = q2; const dreh = (o, w) => o && o.quaternion.setFromAxisAngle(v.set(0, Math.sin(kk), -Math.cos(kk)), w); dreh(D[2], f(E.sp * 3.6 / 160)); dreh(D[3], f(E.U));
    if (S.moto && D[2] && D[1]) { if (D[2].parent !== D[1]) { D[2].position.sub(D[1].position); D[1].add(D[2]); } } }
  if (cam.fov !== c.fov) { cam.fov = c.fov; } cam.updateProjectionMatrix(); R.render(sc, cam); };
/* Motorräder für Verkehr und Straßenrand kommen erst, wenn die Welt steht: der Start wartet nicht darauf */
(async () => { for (let i = 0; i < 90 && !(window.HXD && HXD.worldReady); i++) await new Promise(w => setTimeout(w, 700)); if (window.HXFZ2) return;
  const s = document.createElement('script'); s.src = 'zweiradmodelle.js' + VER; s.async = true; s.onload = async () => { await HXFZ.zweirad(); window.HXCARNEU && HXCARNEU(); E.bereit = true; }; document.head.append(s); })();
})();
