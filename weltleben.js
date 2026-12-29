/* HoodExplorer – Bewegung in den Fantasiewelten (Runde 696): Planwagen, Kutschen, Reiter und Steppenläufer im Western, Ochsenkarren und
   Reiter im Mittelalter, fliegende Autos und ein leuchtender Fisch über der Cyberpunk-Stadt. Alles aus dem Baukasten (ein Material);
   je Art ein InstancedMesh, dazu höchstens 14 Fahrende im Umkreis von 170 m. Rechenaufwand je Bild: eine Matrix je Fahrzeug. */
(() => {
  const B = window.HXBK, X = window.HXTR, W = window.HX_WELT; if (!B || !X) return;
  const U1 = [[.002, .002], [.998, .002], [.998, .998], [.002, .998]], PHONE = matchMedia('(pointer:coarse)').matches, N = PHONE ? 9 : 14, R = 170, L = [], ART = []; let bereit = false, seed = Date.now() % 99991 + 1;
  const z = () => (seed = (seed * 16807) % 2147483647) / 2147483647, pick = a => a[(z() * a.length) | 0];
  function art(name, n, f, o) { const k = new B.K(); f(k); if (!k.nv) return; const m = new THREE.InstancedMesh(k.netz(), B.mat, n); m.count = 0; m.frustumCulled = false; X.scene.add(m); ART.push(Object.assign({ name, n, m }, o)); }
  function bau() { bereit = true; const Q = B.LEBEN; if (!Q) return;
    if (W === 'west') { const { pferd, reiter, rind, wagen, FELL } = Q;
      art('plan', 3, k => { wagen(k, 'plan', true); for (const e of [-1, 1]) pferd(k, e * .6, 4.3, 0, FELL[e > 0 ? 0 : 3], false, true); reiter(k, 0, 2.0, 0, '#8a5a36', '#5b3a24', 'hut', { bart: '#6a5a4a' }); }, { v: 1.5 });
      art('kutsche', 3, k => { wagen(k, 'kutsche', true); for (const e of [-1, 1]) for (const q of [3.7, 6.3]) pferd(k, e * .6, q, 0, FELL[q > 4 ? 1 : 5], false, true); k.push(0, .32, 1.35, 0); reiter(k, 0, 0, 0, '#3f5a52', '#2a1c14'); k.pop(); }, { v: 2.6 });
      art('herde', 2, k => { for (const [x, z, f, h] of [[-.9, 0, '#8a5638', .75], [.8, 1.3, '#c9a57c', .85], [-.3, 3.6, '#5a4032', .7]]) rind(k, x, z, (x + .2) * .12, f, true, h); pferd(k, .2, -3.6, 0, FELL[2], true, true); reiter(k, .2, -3.6, 0, '#4a6a94', '#c8a468', 'hut', { hose: '#7a5a3c' }); }, { v: 1.1 });
      ['#b5432f', '#4f6f8f', '#e0d4bc'].forEach((c, i) => art('reiter' + i, 3, k => { pferd(k, 0, 0, 0, FELL[[0, 4, 1][i]], true, true); reiter(k, 0, 0, 0, c, ['#d8c49a', '#5b3a24', '#2a2420'][i], 'hut', { hose: ['#3f4a5c', '#6a4a30', '#2e2e34'][i], bart: i === 2 ? '#3a2a1a' : undefined }); }, { v: 2.4 }));
      art('busch', 6, k => { k.push(0, .55, 0, 0); for (let i = 0; i < 3; i++) { k.farbe(['#c49a5a', '#a87c42', '#d8b070'][i]); const a = i * 1.047; k.poly([[Math.cos(a) * -.55, -.55, Math.sin(a) * -.55], [Math.cos(a) * .55, -.55, Math.sin(a) * .55], [Math.cos(a) * .55, .55, Math.sin(a) * .55], [Math.cos(a) * -.55, .55, Math.sin(a) * -.55]], U1, 'ballen'); } k.farbe('#b88a4c'); k.poly([[-.5, 0, .5], [.5, 0, .5], [.5, 0, -.5], [-.5, 0, -.5]], U1, 'ballen'); k.pop(); }, { v: 2.8, roll: true }); }
    else if (W === 'mittel') { const { pferd, reiter, karren, ochse, FELL } = Q;
      art('karren', 4, k => { karren(k); ochse(k, 0, 3.0); }, { v: .9 }); art('ross', 3, k => { karren(k, 1); pferd(k, 0, 3.1, 0, FELL[0], false, true); }, { v: 1.3 }); art('haendler', 3, k => { karren(k, 2); pferd(k, 0, 3.1, 0, FELL[2], false, true); }, { v: 1.3 });
      art('ritter0', 2, k => { pferd(k, 0, 0, 0, FELL[3], true, true, '#a8242f'); reiter(k, 0, 0, 0, '#a8242f', '#e8b83a', 'helm', { hose: '#9aa2ac', lanze: '#a8242f', umhang: '#8a1c28' }); }, { v: 2.0 });
      art('ritter1', 2, k => { pferd(k, 0, 0, 0, FELL[4], true, true, '#2f5a94'); reiter(k, 0, 0, 0, '#2f5a94', '#f0e6cc', 'helm', { hose: '#9aa2ac', lanze: '#e8b83a', umhang: '#24467a' }); }, { v: 2.0 });
      art('bote', 3, k => { pferd(k, 0, 0, 0, FELL[0], true, true); reiter(k, 0, 0, 0, '#4f7a3a', '#3a5a2a', 'feder', { hose: '#6a5638', umhang: '#365428' }); }, { v: 2.6 }); art('pilger', 3, k => { pferd(k, 0, 0, 0, FELL[1], true, true); reiter(k, 0, 0, 0, '#6a4a34', '#5a3e2c', 'kapuze', { hose: '#4a3626', umhang: '#5a3e2c' }); }, { v: 1.6 }); }
    else { [['#c8ccdc', 'keil', 1], ['#a83f5a', 'keil', 0], ['#3f7a9a', 'keil', 2], ['#ffc23a', 'taxi', 5], ['#e8ecf8', 'polizei', 1], ['#5a4a9a', 'bus', 4]].forEach(([c, f, n], i) => art('auto' + i, i > 3 ? 2 : 4, k => Q.auto(k, c, Q.NEON[n], f), { v: f === 'bus' ? 9 : 13 + i * 2, luft: true }));
      art('drohne', 4, k => Q.drohne(k, Q.NEON[1]), { v: 5, luft: true, tief: true }); art('koi', 1, k => Q.koi(k), { v: 3, fisch: true }); } }
  /* Straßen im Umkreis, neu gesammelt nach 40 m Weg oder wenn Kacheln dazukamen */
  let NAH = [], nx = 1e9, nz = 0, nt = 0;
  function nahe(px, pz) { if (Math.hypot(px - nx, pz - nz) < 40 && nt === X.tiles.size && NAH.length) return; nx = px; nz = pz; nt = X.tiles.size; NAH = [];
    for (const t of X.tiles.values()) for (const r of t.roads || []) { if (r.k !== 'm' || r.t || r.p.length < 4 || r.w < 4) continue; const p = r.p; for (let i = 0; i < p.length; i += 2) if (Math.abs(p[i] - px) < R && Math.abs(p[i + 1] - pz) < R) { NAH.push(r); break; } } }
  function neu(px, pz) { const a = pick(ART); if (a.fisch) { if (L.some(q => q.a === a)) return; const w = z() * 6.28; L.push({ a, w, x: px, z: pz, y: X.terrainH(px, pz) + 62, h: 0 }); return; }
    if (L.reduce((n, q) => n + (q.a === a ? 1 : 0), 0) >= a.n) return; nahe(px, pz); if (!NAH.length) return;
    for (let tr = 0; tr < 30; tr++) { const r = pick(NAH); const i = 1 + ((z() * (r.p.length / 2 - 1)) | 0), x = r.p[i * 2 - 2], q = r.p[i * 2 - 1], d = Math.hypot(x - px, q - pz); if (d < 45 || d > R) continue;
      const o = { a, r, i, dir: z() < .5 ? 1 : -1, u: 0, x, z: q, y: 0, h: 0, sw: z() * 6, hoch: a.tief ? 5.5 + z() * 3 : a.luft ? 13 + z() * 34 : 0, erst: 1 }; if (o.dir < 0) o.i--; L.push(o); return; } }
  function weiter(o) { // Straßen, die am Ende der jetzigen beginnen und nicht zurückführen: [Straße, Richtung, Punkt]
    const out = []; for (const t of X.tiles.values()) for (const r of t.roads || []) { if (r === o.r || r.k !== 'm' || r.t || r.w < 4 || r.p.length < 4) continue; const p = r.p, n = p.length;
      for (const e of [0, 1]) { const ax = p[e ? n - 2 : 0], az = p[e ? n - 1 : 1]; if (Math.abs(ax - o.mx) > .6 || Math.abs(az - o.mz) > .6) continue; const w = Math.atan2(p[e ? n - 4 : 2] - ax, p[e ? n - 3 : 3] - az) - o.hm; if (Math.abs(Math.atan2(Math.sin(w), Math.cos(w))) < 1.9) out.push([r, e ? -1 : 1, e ? n / 2 - 1 : 0]); } } return out; }
  function schritt(o, dt, P) { const a = o.a;
    if (a.fisch) { o.w += dt * .045; const tx = P.x + Math.cos(o.w) * 75, tz = P.z + Math.sin(o.w) * 75; o.h = Math.atan2(tx - o.x, tz - o.z); const d = Math.hypot(tx - o.x, tz - o.z), s = Math.min(d, dt * Math.max(5, d * .3)); if (d > .1) { o.x += (tx - o.x) / d * s; o.z += (tz - o.z) / d * s; } o.yy = o.y + Math.sin(o.w * 9) * 3; return true; }
    let s = a.v * dt; const p = o.r.p; // o.i: letzter Punkt, Ziel o.i + dir
    if (o.halt > 0) { o.halt -= dt; return true; }
    if (!a.luft && !a.roll) { // nicht durch die Figur und nicht durch den Vordermann
      for (const q of L) { if (q === o || q.a.luft) continue; const dx = q.x - o.x, dz = q.z - o.z, d2 = dx * dx + dz * dz; if (d2 < 100 && Math.sin(o.h) * dx + Math.cos(o.h) * dz > 1 && Math.abs(Math.cos(o.h) * dx - Math.sin(o.h) * dz) < 1.6) return (o.st = (o.st || 0) + dt) < 25; }
      const dx = P.x - o.x, dz = P.z - o.z; if (dx * dx + dz * dz < 81 && Math.sin(o.h) * dx + Math.cos(o.h) * dz > 0) return true; o.st = 0; }
    while (s > 0) { const j = o.i + o.dir; if (j < 0 || j >= p.length / 2) { if (o.erst) return false; const c = weiter(o); if (!c.length) return false; const n = pick(c); o.r = n[0]; o.dir = n[1]; o.i = n[2]; return true; }
      const ax = o.erst ? p[o.i * 2] : o.mx, az = o.erst ? p[o.i * 2 + 1] : o.mz, bx = p[j * 2], bz = p[j * 2 + 1], d = Math.hypot(bx - ax, bz - az); if (d > .01) o.hm = Math.atan2(bx - ax, bz - az); const t = Math.min(d, s); o.erst = 0; o.mx = ax + (d ? (bx - ax) / d * t : 0); o.mz = az + (d ? (bz - az) / d * t : 0); s -= t; if (t >= d - .001) o.i = j; else break; }
    let dh = o.hm - o.h; dh = Math.atan2(Math.sin(dh), Math.cos(dh)); o.h = o.neu ? o.h + dh * Math.min(1, dt * (a.luft ? 2.2 : 2.6)) : o.hm; o.neu = 1; const q = a.luft ? 1.5 : Math.min(1.9, o.r.w / 4); o.x = o.mx - Math.cos(o.h) * q; o.z = o.mz + Math.sin(o.h) * q;
    if (a.luft) { const g = X.terrainH(o.x, o.z) + o.hoch; o.y = o.y ? o.y + (g - o.y) * Math.min(1, dt) : g; o.yy = o.y + Math.sin(o.sw += dt) * .5; } else if (!o.y || (o.ty = (o.ty || 0) + dt) > .12) { o.ty = 0; const y = X.terrainH(o.x, o.z, o.y ? o.y + 2 : undefined), v = X.terrainH(o.x + Math.sin(o.h) * 2, o.z + Math.cos(o.h) * 2, y + 2); o.yz = y; o.nz = Math.atan2(v - y, 2); if (!o.y) { o.y = y; o.ng = o.nz; } }
    if (!a.luft) { o.y += (o.yz - o.y) * Math.min(1, dt * 6); o.ng = (o.ng || 0) + (o.nz - (o.ng || 0)) * Math.min(1, dt * 4); o.yy = o.y; if (a.roll) { o.ro = (o.ro || 0) + a.v * dt / .35; o.yy += .15 + Math.abs(Math.sin(o.ro * .5)) * .5; } }
    return Math.hypot(o.x - P.x, o.z - P.z) < R + 40; }
  const M = new THREE.Matrix4(), Qt = new THREE.Quaternion(), E = new THREE.Euler(0, 0, 0, 'YXZ'), V = new THREE.Vector3(), S1 = new THREE.Vector3(1, 1, 1); let last = 0, naechst = 0;
  function bild(now) { requestAnimationFrame(bild); const dt = Math.min(.1, (now - last) / 1000); last = now; if (!B.CELLS || !X.tiles.size || !window.HXD || !HXD.worldReady) return; if (!bereit) bau(); if (!ART.length) return; const P = X.P;
    if (now > naechst) { naechst = now + 250; if (L.length < N) neu(P.x, P.z); }
    for (let i = L.length - 1; i >= 0; i--) if (!schritt(L[i], dt, P)) L.splice(i, 1);
    for (const a of ART) { let n = 0; for (const o of L) if (o.a === a) { Qt.setFromEuler(E.set(a.roll ? o.ro : -(o.ng || 0), o.h, 0)); M.compose(V.set(o.x, o.yy, o.z), Qt, S1); a.m.setMatrixAt(n++, M); } if (n || a.m.count) { a.m.count = n; a.m.visible = n > 0; a.m.instanceMatrix.needsUpdate = true; } } }
  requestAnimationFrame(bild); window.HXWL = { L, ART };
})();
