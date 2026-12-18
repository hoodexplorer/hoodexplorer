/* schranken.js - Runde 567 (Nutzer: Bahnuebergaenge; "Vergesst bei den Schranken auch die blinkenden Lichter nicht"): the moving parts of
   level crossings. The worker builds post, St Andrew's cross, lamp box and barrier drive into the tile; here live the red lamps and the booms.
   Data per tile (worker, Float32Array, records of 8): [0, id, x, y, z] the crossing, [1, id, x, y, z, fx, fz] a lamp facing (fx, fz),
   [2, id, x, y, z, ux, uz, L] a boom: pivot, the way it lies when closed, length.
   A crossing is busy while a train or tram of the game (OEPNV.items, simulated or timetable) comes nearer within 400 m, or is within
   30 m of it (on the crossing). Then the lamps blink red
   (one second: 0.55 s on) and after 3 s the booms come down (6 s); 4 s after the last car has gone the lamps go out and the booms rise.
   Lamps glow by day too (unlit material, they are signal lights), and stand dark red when off.
   The bell rings where the crossing has barriers or a mapped bell (see bell() below).
   Cars of the road traffic stop before a busy crossing (traffic.js reads HXBUE.stops).
   Interface: window.HXBUE = { add(scene, key, data), drop(prefix), tick(dt, items), stops } */
(function () {
  const T = {}, CR = new Map(); /* per tile key: { grp, lamps: InstancedMesh, booms: InstancedMesh, ids } ; per crossing (key|id): state */
  const lampGeo = new THREE.CircleGeometry(.11, 10), lampMat = new THREE.MeshBasicMaterial({ color: '#ffffff', side: THREE.DoubleSide, toneMapped: false });
  const boomGeo = (() => { /* a striped bar from 0 to 1 along +x (scaled to the length), 0.1 m thick */
    const P = [], C = [], n = 8, red = [.75, .16, .12], whi = [.93, .93, .91];
    for (let k = 0; k < n; k++) { const a = k / n, b = (k + 1) / n, c = k % 2 ? whi : red, t = .05;
      const v = [[a, -t, -t], [b, -t, -t], [b, t, -t], [a, t, -t], [a, -t, t], [b, -t, t], [b, t, t], [a, t, t]];
      for (const f of [[0, 1, 2, 3], [5, 4, 7, 6], [3, 2, 6, 7], [4, 5, 1, 0], [1, 5, 6, 2], [4, 0, 3, 7]]) for (const i of [0, 1, 2, 0, 2, 3]) { P.push(...v[f[i]]); C.push(...c); } }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3)); g.computeVertexNormals(); return g; })();
  const boomMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const ON = new THREE.Color('#ff2a12'), OFF = new THREE.Color('#4a1410'), _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YZX'), _p = new THREE.Vector3(), _s = new THREE.Vector3();
  const OPEN = 1.45; /* the raised boom: about 83 degrees */

  function drop(prefix) { for (const k of Object.keys(T)) if (k.startsWith(prefix)) { const t = T[k]; t.grp.parent && t.grp.parent.remove(t.grp); for (const id of t.ids) CR.delete(id); delete T[k]; } }
  function add(scene, key, d) { const k = key + ':bue'; drop(k); if (!d || !d.length) return;
    const lamps = [], booms = [], ids = new Set();
    for (let i = 0; i + 7 < d.length; i += 8) { const id = k + '|' + d[i + 1]; ids.add(id); let c = CR.get(id); if (!c) CR.set(id, c = { x: 0, z: 0, busy: 0, quiet: 99, a: OPEN, t: 0, lamps: [], booms: [] });
      if (d[i] === 0) { c.x = d[i + 2]; c.z = d[i + 4]; c.bell = (d[i + 5] & 8) ? 2 : d[i + 6] > 0 ? 1 : 0; }
      else if (d[i] === 1) { c.lamps.push(lamps.length); lamps.push([d[i + 2], d[i + 3], d[i + 4], d[i + 5], d[i + 6]]); }
      else if (d[i] === 2) { c.booms.push(booms.length); booms.push([d[i + 2], d[i + 3], d[i + 4], d[i + 5], d[i + 6], d[i + 7]]); } }
    const grp = new THREE.Group(), t = { grp, ids, lamps: null, booms: null, L: lamps, B: booms };
    if (lamps.length) { const im = new THREE.InstancedMesh(lampGeo, lampMat, lamps.length); im.frustumCulled = false;
      lamps.forEach((l, j) => { _q.setFromEuler(_e.set(0, Math.atan2(l[3], l[4]), 0)); im.setMatrixAt(j, _m.compose(_p.set(l[0], l[1], l[2]), _q, _s.set(1, 1, 1))); im.setColorAt(j, OFF); });
      grp.add(im); t.lamps = im; }
    if (booms.length) { const im = new THREE.InstancedMesh(boomGeo, boomMat, booms.length); im.frustumCulled = false; grp.add(im); t.booms = im; }
    for (const id of ids) { const c = CR.get(id); c.tile = t; let m = 0; for (const j of c.booms) m = Math.max(m, Math.hypot(booms[j][0] - c.x, booms[j][2] - c.z)); for (const j of c.lamps) m = Math.max(m, Math.hypot(lamps[j][0] - c.x, lamps[j][2] - c.z)); c.sd = Math.max(4, m - 1.5); }
    scene.add(grp); T[k] = t; for (const id of ids) pose(CR.get(id)); }
  function pose(c) { const t = c.tile; if (!t || !t.booms) return;
    for (const j of c.booms) { const b = t.B[j]; /* rotate the +x bar to the closing direction (ux, uz), then lift it by angle a about the horizontal axis across it */
      _e.set(0, Math.atan2(-b[4], b[3]), c.a); _q.setFromEuler(_e); t.booms.setMatrixAt(j, _m.compose(_p.set(b[0], b[1], b[2]), _q, _s.set(b[5], 1, 1))); }
    t.booms.instanceMatrix.needsUpdate = true; }
  const stops = []; /* busy crossings for the road traffic: [x, z, distance of the stop line from the middle] */
  function tick(dt, items) { stops.length = 0; if (!CR.size) return; const tr = (items || []).filter(o => o.rl); const now = performance.now() / 1000;
    for (const c of CR.values()) { let near = false; const D = new Map(); for (const o of tr) { if (Math.abs(o.x - c.x) > 400 || Math.abs(o.z - c.z) > 400) continue; const d = Math.hypot(o.x - c.x, o.z - c.z); if (d < 30) near = true; const k = o.key || o; if (!D.has(k) || d < D.get(k)) D.set(k, d); }
      if (!near && c.prev) for (const [k, d] of D) { const p = c.prev.get(k); if (d < 400 && p !== undefined && d < p - .005) { near = true; break; } } c.prev = D; /* a train coming nearer, or on the crossing */
      if (near) { c.busy += dt; c.quiet = 0; } else { c.quiet += dt; if (c.quiet > 4) c.busy = 0; }
      if (c.busy > 0) stops.push([c.x, c.z, c.sd]);
      const on = c.busy > 0, want = c.busy > 3 ? 0 : OPEN, a0 = c.a; c.a = want < c.a ? Math.max(want, c.a - dt * OPEN / 6) : Math.min(want, c.a + dt * OPEN / 6); if (c.a !== a0) pose(c);
      const t = c.tile; if (!t || !t.lamps) continue; const lit = on && (now % 1) < .55; if (lit !== c.lit) { c.lit = lit; for (const j of c.lamps) t.lamps.setColorAt(j, lit ? ON : OFF); t.lamps.instanceColor.needsUpdate = true; } } }
  /* Runde 569 (Nutzer: "Glockenton noch einbauen"): the bell (Laeutewerk) - an electronic bell strikes about twice a second. It rings while
     the booms come down on a crossing with barriers, and the whole time the lamps are on where OSM maps a bell (crossing:bell). One bell is
     heard: the nearest ringing crossing, up to 140 m, softer with distance (area "Bahnuebergang" in the sound settings) */
  let AC = null, nextT = 0;
  function strike(t, vol) { const out = window.HXSND ? HXSND.node(AC, 'bahn') : AC.destination, g = AC.createGain(), f = AC.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 4200;
    g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(vol, t + .004); g.gain.exponentialRampToValueAtTime(.0005, t + .42); g.connect(f); f.connect(out);
    for (const [m, a] of [[1, 1], [2.02, .45], [2.76, .35], [5.4, .12]]) { const o = AC.createOscillator(), og = AC.createGain(); o.type = 'sine'; o.frequency.value = 1180 * m; og.gain.value = a; o.connect(og); og.connect(g); o.start(t); o.stop(t + .45); } }
  function bell(dt) { const X = window.HXTR, P = X ? (X.DRV && X.DRV.on ? X.DV : X.P) : null; if (!P) return; let bd = 141;
    for (const c of CR.values()) if (c.busy > 0 && (c.bell === 2 || c.bell === 1 && c.a > .02)) { const d = Math.hypot(c.x - P.x, c.z - P.z); if (d < bd) bd = d; }
    if (bd > 140) return; if (!AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return; } } if (AC.state !== 'running') { AC.resume(); return; }
    const now = AC.currentTime; if (nextT < now - .5) nextT = now + .02; const vol = .16 * Math.min(1, 12 / (bd + 4)) * (1 - bd / 140);
    while (nextT < now + .1) { strike(nextT, vol); nextT += .46; } }
  window.HXBUE = { add, drop, tick: (dt, items) => { tick(dt, items); if (CR.size) bell(dt); }, stops };
})();
