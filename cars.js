/* HoodExplorer – parked cars, boats and planes, drawn with instancing: one InstancedMesh per type (models: fahrzeuge.js), position, heading
   and colour per car. Only cars around the player are shown (nearest first, capped), so old phones keep up. */
const CAR_TYPES = 13, CAR_MAX = 700, CAR_TOTAL = 900, CAR_RADIUS = 230;
// typical German car colours, roughly by frequency (index 12 = taxi ivory)
const CAR_COLOURS = (window.HX_WELT === 'cyber' ? ['#2a2f3d', '#aab4c8', '#5f6a86', '#e8ecf6', '#27407e', '#1f8fa8', '#c23a56', '#2f7a68', '#c79a5a', '#6a3f8e', '#e0a82a', '#d8622a', '#f0d060'] : ['#202226', '#a9adb2', '#6e7278', '#e9e9e6', '#1f3357', '#2f5f9e', '#a3262a', '#2f4f3a', '#b9a27c', '#5a3a2a', '#e0b02a', '#d8682a', '#efe3bc']).map(c => self.HXPAL ? HXPAL.hex(c) : c).map(c => new THREE.Color(c));

const carMat = window.HXFZ.material; // Runde 678: geparkte und fahrende Fahrzeuge teilen sich Formen, Textur und Material (fahrzeuge.js)
const carMeshes = [];
function initCars(scene) {
  window.HXFZ.geparkt().forEach(geo => {
    const m = new THREE.InstancedMesh(geo, carMat, CAR_MAX);
    m.geometry.setAttribute('iCol', new THREE.InstancedBufferAttribute(new Float32Array(CAR_MAX * 3), 3));
    m.geometry.setAttribute('iVar', new THREE.InstancedBufferAttribute(new Float32Array(CAR_MAX), 1));
    m.count = 0; m.frustumCulled = false; scene.add(m); carMeshes.push(m);
  });
}
// cars of all loaded tiles: key -> Float32Array stride 6 (x, z, heading, type, colour, seed)
let dedupeVer = -1;
const carTiles = new Map(); let carDirty = true, carAt = { x: 1e9, z: 1e9 }, carVer = 0; // carVer: parked cars changed (app.js: cars as solid objects to jump on)
/* Runde 287 (Nutzer: fewer parked cars overall, switchable and adjustable): Settings -> Fahren 'Geparkte Autos' 0-1 (saved as hx.parkd,
   default 0.5). Each parked car (types 0-7; not boats, aircraft, the own car) keeps its place by a fixed number from its position: below the
   share it stands, above it is hidden as -2-type (back when the share is raised; knocked cars stay -1). */
const PARKD = { v: .5 }; try { const v = localStorage.getItem('hx.parkd'); if (v !== null && !isNaN(+v)) PARKD.v = Math.max(0, Math.min(1, +v)); } catch (e) { }
function parkKeep(x, z) { const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453; return s - Math.floor(s) < PARKD.v; }
function parkFilter(key, a) { if (key === 'drv') return; for (let i = 0; i < a.length; i += 6) { const v = a[i + 3]; let t; if (v >= 0 && v < 8) t = v; else if (v <= -2 && v > -10) t = -2 - v; else continue; a[i + 3] = parkKeep(a[i], a[i + 1]) ? t : -2 - t; } }
function setParkDensity(v) { PARKD.v = Math.max(0, Math.min(1, v)); try { localStorage.setItem('hx.parkd', String(PARKD.v)); } catch (e) { } for (const [k, a] of carTiles) parkFilter(k, a); carDirty = true; carVer++; }
const PARKY = new Map(), parkKey = (x, z) => Math.round(Math.fround(x) * 4) + '/' + Math.round(Math.fround(z) * 4), parkH = (x, z) => PARKY.size ? PARKY.get(parkKey(x, z)) : undefined; /* Runde 723: heights of cars left on bridges */
function setCarTile(key, arr) { if (arr && arr.length) { parkFilter(key, arr); carTiles.set(key, arr); } else carTiles.delete(key); carDirty = true; carVer++; }
function dropCarTiles(prefix) { for (const k of [...carTiles.keys()]) if (k.startsWith(prefix)) { carTiles.delete(k); carDirty = true; carVer++; } }
const fract7 = v => v - Math.floor(v);
/* Runde 712: abgestellte Motorräder und Fahrzeuge aus dem Baukasten. Die Kachel kennt nur Autotypen; etwa jedes achtzehnte geparkte Auto ist ein Motorrad
   (fest nach dem Ort), und was der Spieler abstellt, steht mit seinem Modell da (Feld 5 = 100 + Nummer). Gezeichnet werden sie mit den Formen des Verkehrs (traffic.js) */
const PARKFZ = [], MP = () => window.HXFZ.motosP ? window.HXFZ.motosP() : [];
function parkFz(a, i) { if (a[i + 5] >= 100) return a[i + 5] - 100; const l = MP(); if (!l.length || a[i + 3] >= 7 || a[i + 3] < 0) return -1; const s = Math.sin(a[i] * 39.3468 + a[i + 1] * 11.135) * 24634.6345, h = s - Math.floor(s); return h < .055 ? l[Math.floor(h / .055 * l.length)] : -1; }
window.HXCARNEU = () => { carDirty = true; carVer++; };
const _e = new THREE.Euler(), _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1), _up = new THREE.Vector3(0, 1, 0);
// called every frame; only re-sorts when the player moved 40 m or tiles changed
function updateCarInstances(px, pz) {
  if (!carMeshes.length || (!carDirty && Math.hypot(px - carAt.x, pz - carAt.z) < 40)) return;
  carDirty = false; carAt = { x: px, z: pz };
  /* Runde 110 (phone test: two parked cars inside each other): no parked car may overlap another one, whatever placed it
     (kerbside rows of neighbouring tiles, parking lots, the car the player parked). The player's own parked cars win, then the
     order of the tiles; an overlapping one is removed (type -1, like a car the player got into). */
  if (carVer !== dedupeVer) { dedupeVer = carVer; const grid = new Map(), keys = [...carTiles.keys()].sort((p, q) => (q === 'drv') - (p === 'drv')); let gone = 0;
    for (const k of keys) { const a = carTiles.get(k);
      for (let i = 0; i < a.length; i += 6) { if (a[i + 3] < 0) continue; const x = a[i], z = a[i + 1], h = a[i + 2], gx = Math.floor(x / 8), gz = Math.floor(z / 8); let hit = false;
        for (let u = -1; u <= 1 && !hit; u++) for (let v = -1; v <= 1 && !hit; v++) for (const q of grid.get((gx + u) * 100003 + gz + v) || []) {
          const ex = x - q[0], ez = z - q[1], fx = Math.sin(q[2]), fz = Math.cos(q[2]), al = Math.abs(ex * fx + ez * fz), la = Math.abs(ex * fz - ez * fx);
          const fx2 = Math.sin(h), fz2 = Math.cos(h), al2 = Math.abs(ex * fx2 + ez * fz2), la2 = Math.abs(ex * fz2 - ez * fx2);
          if ((al < 4.3 && la < 1.75) || (al2 < 4.3 && la2 < 1.75)) { hit = true; break; } }
        if (hit) { a[i + 3] = -1; gone++; continue; }
        const kk = gx * 100003 + gz; let l = grid.get(kk); if (!l) grid.set(kk, l = []); l.push([x, z, h]); } }
    if (gone) { carVer++; dedupeVer = carVer; } }
  const near = [], R2 = CAR_RADIUS * CAR_RADIUS;
  for (const a of carTiles.values()) for (let i = 0; i < a.length; i += 6) { const d = (a[i] - px) ** 2 + (a[i + 1] - pz) ** 2; if (d < R2) near.push(d, a, i); }
  const order = []; for (let i = 0; i < near.length; i += 3) order.push(i); order.sort((p, q) => near[p] - near[q]);
  const cnt = new Array(CAR_TYPES).fill(0); PARKFZ.length = 0;
  let total = 0; if (window.HXSCHAT) HXSCHAT.los('park');
  for (const o of order) {
    if (++total > CAR_TOTAL) break; // nearest first: on old phones at most ~900 cars (~400 k vertices)
    const a = near[o + 1], i = near[o + 2], t = a[i + 3] | 0, m = carMeshes[t]; if (!m || cnt[t] >= CAR_MAX) continue;
    // on a slope the car follows the road: pitch from the terrain in front/behind, roll from left/right (phone test: cars stood level on steep streets)
    const x = a[i], z = a[i + 1], hd = a[i + 2], fx = Math.sin(hd), fz = Math.cos(hd), rx = Math.cos(hd), rz = -Math.sin(hd);
    const yP = parkH(x, z), hF = terrainH(x + fx * 1.9, z + fz * 1.9, yP), hB = terrainH(x - fx * 1.9, z - fz * 1.9, yP), hR = terrainH(x + rx * .85, z + rz * .85, yP), hL = terrainH(x - rx * .85, z - rz * .85, yP);
    const pz9 = t < 8 ? parkFz(a, i) : -1; if (pz9 >= 0) { const V = window.HXFZ.build()[pz9]; if (V) { const L = V.stand !== undefined ? .7 : Math.max(1.9, V.len * .42), vh = terrainH(x + fx * L, z + fz * L, yP), hh = terrainH(x - fx * L, z - fz * L, yP);
      _e.set(-Math.atan2(vh - hh, 2 * L), hd, V.stand !== undefined ? -.17 : 0, 'YXZ'); _q.setFromEuler(_e); _p.set(x, (vh + hh) / 2, z); PARKFZ.push({ v: pz9, m: new THREE.Matrix4().compose(_p, _q, _s), c: CAR_COLOURS[a[i + 4] | 0] || CAR_COLOURS[0], st: {}, k: V.cls === 'car' || V.cls === 'sport' }); } continue; }
    if (t >= 8) _e.set(0, hd, 0, 'YXZ'); /* boats and aircraft stay level */ else _e.set(-Math.atan2(hF - hB, 3.8), hd, Math.atan2(hR - hL, 1.7), 'YXZ'); _q.setFromEuler(_e);
    const sd = a[i + 5] % 1; _s.set(.94 + .12 * fract7(sd * 3.7), .95 + .1 * fract7(sd * 5.3), .93 + .14 * fract7(sd * 9.1)); // every car a little different in size
    _p.set(x, t >= 8 && t <= 10 && window.hxWaterSurf ? window.hxWaterSurf(x, z) : (hF + hB + hR + hL) / 4, z); /* Runde 460: boats on the drawn water (level raster), not 1.2 m below the land */ _m.compose(_p, _q, _s); m.setMatrixAt(cnt[t], _m); if (t < 8 && window.HXSCHAT) HXSCHAT.dazu('park', m.so || (m.so = { geo: m.geometry }), _m); _s.set(1, 1, 1); // boats float on the lowered water
    m.geometry.attributes.iVar.setX(cnt[t], -1);
    const c = CAR_COLOURS[a[i + 4] | 0] || CAR_COLOURS[0], col = m.geometry.attributes.iCol; col.setXYZ(cnt[t], c.r, c.g, c.b); cnt[t]++;
  }
  if (window.HXSCHAT) HXSCHAT.fertig('park');
  carMeshes.forEach((m, t) => { m.count = cnt[t]; m.instanceMatrix.needsUpdate = true; m.geometry.attributes.iCol.needsUpdate = true; m.geometry.attributes.iVar.needsUpdate = true; });
}
