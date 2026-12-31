/* HoodExplorer – Passanten aus dem Figuren-Baukasten (Runde 114).
   Wie bei den Fahrzeugen: jede Passanten-Variante wird beim Start in wenige Posen „gebacken“ (eine Geometrie mit Vertexfarben
   je Pose: 4 Gehbilder), ein InstancedMesh je Variante und Bild. Passanten laufen auf Gehwegen (Rand der Straßen, Fußwege)
   rund um die Spielfigur, wechseln das Gehbild nach zurückgelegtem Weg (Pixel-Animation in Stufen) und drehen an Hindernissen
   und Wegenden um. Welt-abhängig: Western → Cowboys, Mittelalter → Händler und Ritter, Cyberpunk → Runner und Androiden.
   Kosten: Varianten × 4 Draw Calls (nur belegte), Bewegung O(n) pro Bild. Schalter: Stimmung → Passanten (hx.passanten). */
(() => {
  const X = window.HXTR, F = window.HXFIG; if (!X || !F) return;
  const PHONE = matchMedia('(pointer:coarse)').matches, MAXN = PHONE ? (/^(west|mittel)$/.test(window.HX_WELT) ? 32 : 26) : 45, NV = PHONE ? 8 : 12, FR = 4;
  const S = { on: true, list: [], meshes: [], built: false, t: 0, next: 0 };
  try { const v = localStorage.getItem('hx.passanten'); if (v === 'false') S.on = false; } catch (e) {}
  const W = window.HX_WELT || 'heute';
  const POOL = { heute: ['wanderer', 'postbotin', 'paketbote', 'detektiv', 'journalistin', 'foersterin', 'bauarbeiter', 'koechin', 'aerztin', 'taxifahrer', 'pizzabote', 'touristin', 'skaterin', 'gaertner', 'diva', 'agentin', 'partygast'],
    /* Runde 696: [definition for fromDef, further pieces of clothing] */
    west: [[{ oben: '#8a5a36', besatz: '#c4262a', hose: '#3a4a6a', stil: 'weste' }, { kopf: 'cowboy', kopfFarbe: '#8a5c38', schal: '#e8b83a', holster: '#3a2418', stiefel: true }], [{ oben: '#3a2a1a', besatz: '#e9dcc0', hose: '#5a4a38', stil: 'weste', bau: 'kraeftig' }, { kopf: 'cowboy', kopfFarbe: '#2a1f18', holster: '#2a1a10', bart: '#6a5a4a', stiefel: true }],
      [{ oben: '#b5506a', stil: 'kleid', bau: 'feminin', frisur: 'dutt', haar: '#5a3420' }, { lang2: true, schuerze: '#f0e8d8', kopf: 'bonnet', kopfFarbe: '#f0e4c8' }], [{ oben: '#4f7f8c', stil: 'kleid', bau: 'feminin', frisur: 'lang', haar: '#c08a42' }, { lang2: true, kopf: 'stroh', kopfFarbe: '#e0c078', korb: '#a8783c' }], [{ oben: '#a8303c', stil: 'kleid', bau: 'feminin', frisur: 'dutt', haar: '#2a1a14' }, { lang2: true, guertel: '#1a1216', schal: '#2a1a20', schirm: '#f4e8d0', schirmRand: '#a8303c' }],
      [{ oben: '#2a2a30', besatz: '#efe8da', hose: '#3a3a42', stil: 'mantel' }, { kopf: 'zylinder', kopfFarbe: '#1f1f24', bart: '#4a3a2a', krawatte: '#8a2a30' }], [{ oben: '#b58a4a', hose: '#4a5a78', stil: 'hemd', haar: '#c8c0b0' }, { latz: '#4a5a78', bart: '#d8d0c0', kopf: 'stroh', kopfFarbe: '#c8a058' }], [{ oben: '#5f7a4a', besatz: '#e0cfa8', hose: '#6a4a30', stil: 'weste' }, { kopf: 'cowboy', kopfFarbe: '#d8b478', holster: '#3a2418', stiefel: true }],
      [{ oben: '#e4d8c0', hose: '#3a4658', stil: 'hemd' }, { schuerze: '#a8683a', kopf: 'schirmmuetze', kopfFarbe: '#5a4a3a', bart: '#4a2f1c' }], [{ oben: '#6a4a30', hose: '#4a3a2a', stil: 'hemd', haar: '#1a1410' }, { poncho: '#a8482f', ponchoStreif: '#e8c878', kopf: 'cowboy', kopfFarbe: '#5a3a24', stiefel: true }], [{ oben: '#4a6a94', hose: '#c8b088', stil: 'hemd' }, { schal: '#c4262a', kopf: 'cowboy', kopfFarbe: '#e8dcc0', stiefel: true, holster: '#3a2418' }], [{ oben: '#3f4a3a', besatz: '#d8c8a0', hose: '#4a4038', stil: 'mantel', haar: '#3a2a1a' }, { kopf: 'cowboy', kopfFarbe: '#4a4038', schal: '#7a2a24', stiefel: true }]],
    mittel: [[{ oben: '#7a5a3c', hose: '#5a4a34', stil: 'hemd' }, { kopf: 'stroh', kopfFarbe: '#d8b45c', korb: '#9a7040', korbVoll: '#7fae3c' }], [{ oben: '#8e2f3a', stil: 'kleid', bau: 'feminin', frisur: 'zopf', haar: '#b07a3a' }, { lang2: true, schuerze: '#efe6d2', kopf: 'haube', kopfFarbe: '#f4eedd' }], [{ oben: '#3f6a4a', stil: 'kleid', bau: 'feminin', frisur: 'dutt', haar: '#5a3a24' }, { lang2: true, schuerze: '#d8c8a0', korb: '#a8783c' }], [{ oben: '#6a4a30', stil: 'kleid', frisur: 'glatze', haar: '#7a5a3a' }, { lang2: true, guertel: '#e8dcc0', bart: '#7a5a3a', kopf: 'kapuze', kopfFarbe: '#5a3e28', stab: 'stab' }],
      [{ oben: '#9aa0a8', hose: '#7a808a', stil: 'uniform', bau: 'kraeftig' }, { kopf: 'helm', kopfFarbe: '#b4bcc6', busch: '#c8303a', wappenrock: '#b5303a', wappen: '#f4ecd8', stiefel: true, stab: 'speer', schuhe: '#4a4e56' }], [{ oben: '#9aa0a8', hose: '#7a808a', stil: 'uniform', bau: 'kraeftig' }, { kopf: 'helm', kopfFarbe: '#a8b0ba', busch: '#e8b83a', wappenrock: '#2f5a94', wappen: '#e8b83a', umhang: '#24467a', stiefel: true, schuhe: '#4a4e56' }], [{ oben: '#5a2f6a', besatz: '#e8c860', hose: '#3a2a4a', stil: 'mantel' }, { lang2: true, kopf: 'barett', kopfFarbe: '#8a2f4a', bart: '#4a3424' }], [{ oben: '#c89a3a', stil: 'kleid', bau: 'feminin', frisur: 'lang', haar: '#d9b05a' }, { lang2: true, guertel: '#8e2f3a', umhang: '#8e2f3a' }],
      [{ oben: '#e4d8bc', hose: '#5a6a5a', stil: 'hemd', bau: 'kraeftig' }, { schuerze: '#7a4a2a', bart: '#3a2a1a' }], [{ oben: '#4f7a3a', hose: '#6a5a34', stil: 'weste', besatz: '#8a9a4a' }, { kopf: 'kapuze', kopfFarbe: '#3a5a2a', umhang: '#365428', stiefel: true }], [{ oben: '#b5653a', hose: '#4a4a3a', stil: 'hemd' }, { kopf: 'kapuze', kopfFarbe: '#7a3a2a', korb: '#9a7040', korbVoll: '#e0ac62' }], [{ oben: '#3f5a8a', stil: 'kleid', bau: 'feminin', frisur: 'lang', haar: '#5a3420' }, { lang2: true, kopf: 'haube', kopfFarbe: '#e8d8b4', guertel: '#e8b83a' }]],
    cyber: [[{ oben: '#1f2438', besatz: '#ff3fb4', hose: '#14161f', stil: 'jacke', haar: '#ff3fb4', frisur: 'iro' }, { oberteil: 'jacke', jacke: '#2a2440', oben: '#ff3fb4', streifen: '#ff3fb4', brille: '#38e1ff', stiefel: true, frisur: 'iro' }], [{ oben: '#2a2f4a', hose: '#1a1c28', stil: 'jacke', haar: '#38e1ff', frisur: 'buersten' }, { streifen: '#38e1ff', stiefel: true, maske: '#3a4060' }], [{ oben: '#c8ccdc', hose: '#8a90a8', stil: 'uniform', frisur: 'glatze', haut: '#d8e0ea', haar: '#d8e0ea' }, { streifen: '#38e1ff', kopf: 'visier', kopfFarbe: '#e4e8f2', glut: '#38e1ff', knie: '#38e1ff' }], [{ oben: '#3a1f4a', besatz: '#8a5bff', hose: '#1a1424', stil: 'mantel', haar: '#e8e8f0', bau: 'feminin', frisur: 'bob' }, { stiefel: true, schirm: '#ff5ac0', schirmRand: '#ffd0f0' }],
      [{ oben: '#ffd23f', hose: '#2a2e3a', stil: 'jacke', haar: '#1a1410' }, { oberteil: 'jacke', jacke: '#ffd23f', oben: '#2a2e3a', kopf: 'visier', kopfFarbe: '#ff7038', glut: '#ffe9a0', streifen: '#ffffff', rucksack: '#ff7038' }], [{ oben: '#1a1c24', besatz: '#e8ecf4', hose: '#1a1c24', stil: 'mantel', haar: '#3a3a40' }, { krawatte: '#38e1ff', brille: '#ff3fb4', schirm: '#38c8f0', schirmRand: '#d8f8ff' }], [{ oben: '#4dff9a', stil: 'kleid', kurz: true, bau: 'feminin', frisur: 'lang', haar: '#8a5bff' }, { stiefel: true, bein: '#2a2440' }], [{ oben: '#a83f5a', hose: '#3a3f58', stil: 'jacke', haar: '#4dff9a', frisur: 'iro' }, { oberteil: 'jacke', jacke: '#a83f5a', oben: '#e8ecf4', schal: '#4dff9a', frisur: 'iro' }],
      [{ oben: '#3a6a8a', hose: '#4a4e62', stil: 'jacke' }, { kopf: 'bauhelm', kopfFarbe: '#ffd23f', streifen: '#ffd23f' }], [{ oben: '#e8ecf4', hose: '#ff3fb4', stil: 'hemd', bau: 'feminin', frisur: 'zopf', haar: '#ff9ad8' }, { brille: '#1a1c24', hoerer: '#38e1ff' }], [{ oben: '#2f3a34', hose: '#22262c', stil: 'jacke', haar: '#1a1410' }, { kopf: 'kapuze', kopfFarbe: '#3f5a4a', maske: '#1c2420', streifen: '#4dff9a', umhang: '#2f4438', stiefel: true }], [{ oben: '#c84a30', stil: 'kleid', bau: 'feminin', frisur: 'dutt', haar: '#1a1410' }, { lang2: true, guertel: '#ffd23f', schirm: '#e8b83a', schirmRand: '#ff5a48' }]] }[W] || [];
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, pick = a => a[(rnd() * a.length) | 0];
  const tint = (hex, k) => { const c = new THREE.Color(hex); c.offsetHSL((rnd() - .5) * .12 * k, (rnd() - .5) * .3 * k, (rnd() - .5) * .25 * k); return '#' + c.getHexString(); };

  // ---- bake one pose of a figure into a single geometry with vertex colours (textured parts like back lettering are left out)
  function bake(group) {
    group.updateMatrixWorld(true); const P = [], N = [], C = [];
    group.traverse(m => { if (!m.isMesh || m.material.map) return; const g = (m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone()); g.applyMatrix4(m.matrixWorld);
      const p = g.attributes.position, n = g.attributes.normal, c = m.material.color; for (let i = 0; i < p.count; i++) { P.push(p.getX(i), p.getY(i), p.getZ(i)); N.push(n.getX(i), n.getY(i), n.getZ(i)); C.push(c.r, c.g, c.b); } g.dispose(); });
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); geo.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); geo.setAttribute('color', new THREE.Float32BufferAttribute(C, 3)); return geo;
  }
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true }); if (X.withLamp) X.withLamp(mat);
  /* Runde 349: in today's world the passers-by are pixel sprites from figursprite.js (new mix every run, some at work) */
  function buildSprites() {
    const FS = window.HXFS, L = [], sd = (Date.now() % 99991) + 1, NS = PHONE ? 10 : 16, A = { art: 'gehen', stand: 'stehen' };
    if (W === 'heute') for (let v = 0; v < NS; v++) L.push(Object.assign({}, A, FS.passant(sd + v * 31))); /* Runde 681: some stand with a phone, a hand on the hip or folded arms */
    else for (let v = 0; v < Math.max(POOL.length, NS - 4); v++) { /* Runde 350 (Nutzer: the other worlds too): their roles from the catalog in the new kit, colours varied past the first round */
      const [d0, plus] = POOL[v % POOL.length], d = Object.assign({ schuhe: '#3a2418', haut: '#d8a27a', haar: '#3a2a1a', hose: '#4a4038' }, d0);
      if (v >= POOL.length) { d.oben = tint(d.oben, 1); d.hose = tint(d.hose, .7); d.haar = pick(['#1a1410', '#3a2a1a', '#7a4a22', '#b07a3a', '#d9b05a', '#9a9a9a', d.haar]); d.haut = pick(['#f0c8a8', '#e2b08c', '#d8a27a', '#c98d66', '#8d5a3a', d.haut]); }
      const f = FS.fromDef(d); Object.assign(f.kl, plus); f.r.groesse += (rnd() - .5) * .14; f.r.fuelle += (rnd() - .5) * .5; L.push(Object.assign(f, A)); }
    S.nv = L.length; S.fig = {}; const r = FS.rng(sd + 977);
    if (W !== 'heute' && W !== 'cyber') { S.sprite = FS.crowd(L, MAXN + 40, X.scene); S.cols = S.sprite.cols; return; }
    S.fig.polizist = L.length; L.push(Object.assign(FS.beruf('Polizei', r, { weib: 0 }), A)); S.fig.polizistin = L.length; L.push(Object.assign(FS.beruf('Polizei', r, { weib: 1 }), A));
    S.fig.notaerztin = L.length; L.push(Object.assign(FS.beruf('Sanitäter', r, { weib: 1 }), A));
    S.fig.feuerwehr = L.length; L.push(Object.assign(FS.beruf('Feuerwehr', r, { weib: 0 }), A)); /* Runde 374: fire brigade (feuer.js) */
    { const m = (n, kl, id) => { const f = Object.assign(FS.beruf(n, r, { weib: 0 }), A); Object.assign(f.kl, kl); S.fig[id] = L.length; L.push(f); }; /* Runde 685: people at work (leben.js) */
      m('Bauarbeiter', { kopf: 'bauhelm' }, 'bau'); m('Bauarbeiter', { oberteil: 'uniform', oben: '#e8731c', hose: '#e8731c', streifen: '#dfe0d8', weste: undefined, kopf: 'kappe', kopfFarbe: '#e8731c' }, 'muell'); m('Handwerker', { oberteil: 'uniform', oben: '#2f4f86', hose: '#2a2e3a', latz: undefined, tasche: undefined, werkzeug: undefined, kopf: 'kappe', kopfFarbe: '#2f4f86' }, 'paket'); }
    S.sprite = FS.crowd(L, MAXN + 40, X.scene); S.cols = S.sprite.cols; }
  function build() {
    S.built = true; if (window.HXFS && (W === 'heute' || POOL.length)) return buildSprites(); if (!POOL.length) return;
    for (let v = 0; v < NV; v++) {
      const d = Object.assign({}, F.byId(POOL[v % POOL.length])); d.item = null; d.schrift = null;
      if (W === 'heute' || v >= POOL.length) { d.oben = tint(d.oben, 1); d.hose = tint(d.hose, .7); d.haar = pick(['#1a1410', '#3a2a1a', '#7a4a22', '#b07a3a', '#d9b05a', '#9a9a9a', d.haar]); d.haut = pick(['#f0c8a8', '#e2b08c', '#d8a27a', '#c98d66', '#8d5a3a', d.haut]); }
      mkVar(d);
    }
    S.nv = S.meshes.length; S.fig = {}; // Runde 171: police and emergency doctors for the gore scene (worlds with traffic)
    if (W === 'heute' || W === 'cyber') for (const id of ['polizist', 'polizistin', 'notaerztin', 'feuerwehr']) { const d0 = F.byId(id); if (!d0) continue; const d = Object.assign({}, d0); d.item = null; d.schrift = null; S.fig[id] = S.meshes.length; mkVar(d); }
  }
  function mkVar(d) {
    const g = new THREE.Group(), J = F.make(d, g), frames = [];
    for (let f = 0; f < FR; f++) { F.pose(J, { walk: .85, run: 0, phase: (f + .5) / FR * Math.PI * 2, air: 0, tuck: 0, crouch: 0 }); frames.push(bake(g)); }
    S.meshes.push(frames.map(geo => { const m = new THREE.InstancedMesh(geo, mat, MAXN); m.count = 0; m.visible = false; m.frustumCulled = false; X.scene.add(m); return m; }));
  }

  // ---- where people walk: sidewalks beside streets (both sides) and footways
  function spawn(px, pz) {
    if (window.HXLEBEN && rnd() < .4) { const o = HXLEBEN.start(px, pz); if (o) { const x = o.ax + o.dx * o.u - o.dz * o.side, z = o.az + o.dz * o.u + o.dx * o.side; if (Math.hypot(x - px, z - pz) > 30 && !X.buildingAt(x, z)) { S.list.push({ r: o.r, i: o.i, u: o.u, L: o.L, side: o.side, dir: o.dir, v: 1.25 + rnd() * .5, x, z, y: X.terrainH(x, z), h: 0, var: (rnd() * (S.nv || S.meshes.length)) | 0, step: rnd() * 4, wait: 0, willq: 1 }); return; } } }
    const tiles = [...X.tiles.values()]; if (!tiles.length) return;
    for (let tr = 0; tr < 30; tr++) {
      const t = pick(tiles), rs = t.roads; if (!rs || !rs.length) continue; const r = pick(rs); if (r.k === 'r' || r.k === 't' || r.a || r.p.length < 4) continue;
      const n = r.p.length / 2, i = 1 + ((rnd() * (n - 1)) | 0), ax = r.p[i * 2 - 2], az = r.p[i * 2 - 1], bx = r.p[i * 2], bz = r.p[i * 2 + 1], L = Math.hypot(bx - ax, bz - az); if (L < 2) continue;
      const u = rnd(), side = r.k === 'p' ? (rnd() - .5) * .8 : (rnd() < .5 ? -1 : 1) * (r.w / 2 + 1.6), dx = (bx - ax) / L, dz = (bz - az) / L;
      const x = ax + (bx - ax) * u - dz * side, z = az + (bz - az) * u + dx * side, d = Math.hypot(x - px, z - pz);
      if (d < 35 || d > 160 || X.buildingAt(x, z)) continue;
      S.list.push({ r, i, u: u * L, L, side, dir: rnd() < .5 ? 1 : -1, v: (r.k === 'p' ? 1.1 : 1.25) + rnd() * .5, x, z, y: X.terrainH(x, z), h: 0, var: (rnd() * (S.nv || S.meshes.length)) | 0, step: rnd() * 4, wait: 0 });
      return;
    }
  }
  function advance(p, dt) {
    if (p.lb) { p.lb(p, dt); return; } /* Runde 685: a little scene of its own (leben.js) */
    if (p.wait > 0) { p.wait -= dt; return; }
    if (p.free) { // Runde 170: a walker off the sidewalk net (gore ambush) - straight ahead, stops after p.stop metres
      const nx = p.x + Math.sin(p.h) * p.v * dt, nz = p.z + Math.cos(p.h) * p.v * dt; if (X.buildingAt(nx, nz)) { p.v = 0; p.wait = 1e9; return; }
      p.step += p.v * dt / .45; p.x = nx; p.z = nz; if (p.stop && Math.hypot(p.x - p.sx, p.z - p.sz) > p.stop) { p.v = 0; p.wait = 1e9; }
      if (!p.hy || Math.abs(nx - p.hx) + Math.abs(nz - p.hz) > 1) { p.hx = nx; p.hz = nz; p.y = X.terrainH(nx, nz, p.y + 1); p.hy = 1; } return; }
    const r = p.r; let s = p.u + p.dir * p.v * dt;
    while (s > p.L || s < 0) { // next segment of the line, or turn round at its end
      const ni = p.i + (s > p.L ? 1 : -1); if (ni < 1 || ni >= r.p.length / 2) { p.dir = -p.dir; s = Math.max(0, Math.min(p.L, s)); if (Math.random() < .3) p.wait = 1 + Math.random() * 3; break; }
      const over = s > p.L ? s - p.L : -s; p.i = ni; const L2 = Math.hypot(r.p[ni * 2] - r.p[ni * 2 - 2], r.p[ni * 2 + 1] - r.p[ni * 2 - 1]) || 1; p.L = L2; s = p.dir > 0 ? over : L2 - over; }
    const ax = r.p[p.i * 2 - 2], az = r.p[p.i * 2 - 1], bx = r.p[p.i * 2], bz = r.p[p.i * 2 + 1], L = p.L || 1, dx = (bx - ax) / L, dz = (bz - az) / L;
    const x = ax + dx * s - dz * p.side, z = az + dz * s + dx * p.side;
    if (X.buildingAt(x, z)) { p.dir = -p.dir; return; } // a house on the sidewalk line: turn round
    p.step += Math.hypot(x - p.x, z - p.z) / .45; p.u = s; p.x = x; p.z = z;
    if (window.HXLEBEN && r.k !== 'p' && !p.jog) HXLEBEN.quer(p, ax + dx * s, az + dz * s, dx, dz);
    const hh = Math.atan2(dx * p.dir, dz * p.dir); let dh = hh - p.h; dh = Math.atan2(Math.sin(dh), Math.cos(dh)); p.h += dh * Math.min(1, dt * 8);
    if (!p.hy || Math.abs(x - p.hx) + Math.abs(z - p.hz) > 1) { p.hx = x; p.hz = z; p.y = X.terrainH(x, z, p.y + 1); p.hy = 1; }
  }
  const M4 = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(), V3 = new THREE.Vector3(), ONE = new THREE.Vector3(1, 1, 1);
  function draw() {
    if (S.sprite) { for (const p of S.list) p.stand = p.wait > 0 || !p.v; let L = S.list;
      if (L.length > MAXN + 40) { /* Runde 685: the people of a market far away took the places of those nearby (Jahnplatz: 150 in the list, 85 drawn) - the nearest first */ const c = X.camera.position; for (const p of L) p.dk = (p.x - c.x) ** 2 + (p.z - c.z) ** 2; L = L.filter(p => p.dk < 4e4).sort((a, b) => a.dk - b.dk); }
      if (S.zu) { const A = [], B = []; for (const p of L) (p.xt ? B : A).push(p); S.zu.draw(B, X.camera.position, 1.9); L = A; } /* Runde 716: Leute mit eigenen Haltungen (stadtleben.js) */
      S.sprite.draw(L, X.camera.position, 1.9); return; } /* step: one per .45 m; a walk cycle of 6 frames is ~1.4 m */
    const cnt = S.meshes.map(() => new Array(FR).fill(0));
    for (const p of S.list) { const f = p.wait > 0 ? 0 : (p.step | 0) % FR, m = S.meshes[p.var][f]; Q.setFromEuler(E.set(0, p.h, 0)); M4.compose(V3.set(p.x, p.y, p.z), Q, ONE); m.setMatrixAt(cnt[p.var][f]++, M4); }
    S.meshes.forEach((fr, v) => fr.forEach((m, f) => { m.count = cnt[v][f]; m.visible = m.count > 0; m.instanceMatrix.needsUpdate = true; }));
  }
  /* Runde 350: standing people from the worker's spots (squares, shop fronts) as sprite figures, the nearest up to a cap, turned at random */
  const STAT = new Map();
  function statics(px, pz) { const inL = new Set(S.list), cap = (PHONE ? 12 : 22) + (W === 'heute' ? 0 : 6), near = [];
    for (const [key, a] of window.HX_STATIC) { if (!X.tiles.has(key)) continue; for (let i = 0; i < a.length; i += 2) { const d = Math.hypot(a[i] - px, a[i + 1] - pz); if (d < 120) near.push([d, key + ':' + i, a[i], a[i + 1]]); } }
    near.sort((u, v) => u[0] - v[0]); const want = new Set(near.slice(0, cap).map(n => n[1]));
    for (const [k, p] of STAT) if (!want.has(k) || !inL.has(p)) { const j = S.list.indexOf(p); if (j >= 0 && !want.has(k)) S.list.splice(j, 1); if (!want.has(k) || j < 0) STAT.delete(k); }
    for (const n of near.slice(0, cap)) if (!STAT.has(n[1])) { let h = 0; for (const c of n[1]) h = (h * 31 + c.charCodeAt(0)) | 0;
      const p = S.add({ x: n[2], z: n[3], h: (h & 1023) / 1023 * 6.283, v: 0, var: (Math.imul(h, 0x9E3779B1) >>> 9) % S.nv /* Runde 696: neighbours no longer look the same */, stat: true }); if (p) STAT.set(n[1], p); else STAT.set(n[1], { dead: 1 }); } }
  let last = performance.now();
  function loop(now) {
    const dt = Math.min(.1, (now - last) / 1000); last = now; requestAnimationFrame(loop);
    if (!S.built) { if (X.tiles.size) build(); return; }
    const P = X.P; if (!S.on || !P.placed || X.ISO !== null || X.PRUEF !== null) { if (S.list.length) { S.list = []; draw(); } return; }
    const px = P.x, pz = P.z; S.list = S.list.filter(p => p.unit || p.stat || (Math.hypot(p.x - px, p.z - pz) < 190 && !(p.free && (p.life = (p.life || 0) + dt) > 40)));
    if ((S.list.length < MAXN || S.list.reduce((n, p) => n + (p.stat ? 0 : 1), 0) < MAXN * .75) && now > S.next) { spawn(px, pz); S.next = now + 120; }
    if (S.sprite && window.HX_STATIC && now > (S.statT || 0)) { S.statT = now + 500; statics(px, pz); }
    for (const p of S.list) advance(p, dt);
    draw();
  }
  S.zusatz = l => S.zu = window.HXFS.crowd(l, 40, X.scene);
  requestAnimationFrame(loop);
  const el = document.getElementById('tPass');
  if (el) { el.checked = S.on; el.addEventListener('change', e => { S.on = e.target.checked; try { localStorage.setItem('hx.passanten', S.on); } catch (x) {} }); }
  /* Runde 170: a pedestrian placed by someone else (gore ambush): o = { x, z, h, v, stop } - v 0 = standing */
  S.add = o => { if (!S.on || !S.built || !(S.meshes.length || S.sprite) || X.buildingAt(o.x, o.z)) return null;
    const p = Object.assign({ r: null, free: true, gore: true, dir: 1, side: 0, u: 0, L: 1, step: rnd() * 4, wait: 0, var: (rnd() * (S.nv || S.meshes.length)) | 0, sx: o.x, sz: o.z, life: 0 }, o);
    p.y = X.terrainH(o.x, o.z); if (!p.v) p.wait = 1e9; S.list.push(p); return p; };
  window.HXPASS = S;
})();
