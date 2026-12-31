/* HoodExplorer – echter Nahverkehr (Runde 89). Busse, Straßenbahnen, S-Bahnen, Regional- und Fernzüge nach Fahrplan und Echtzeit
   aus Transitous (MOTIS, offene DELFI-Daten, frei und ohne Schlüssel; nicht-kommerziell und sparsam nutzen):
     GET https://api.transitous.org/api/v5/map/trips?min=lat,lon&max=lat,lon&startTime=ISO&endTime=ISO&zoom=16
   liefert jede Fahrt als Abschnitte von Halt zu Halt (Linie, Abfahrt, Ankunft, Echtzeit ja/nein, Streckenverlauf als Polyline).
   - Abfrage in einem eigenen kleinen Worker (Netz + Entpacken der Polylines), das Spiel rechnet nur Positionen.
   - Ausschnitt um die Spielfigur, in Fahrtrichtung vorausgeschoben; neue Abfrage erst, wenn das abgedeckte Gebiet fast verlassen
     ist oder die Daten 75 s alt sind, nie öfter als alle 25 s; eine laufende Abfrage wird verworfen, wenn sie veraltet ist.
   - Ab 80 km/h nur noch Bahnen (Busse sieht man von der Autobahn kaum), Ausschnitt größer.
   - Zwischen den Abfragen: Position aus der Uhrzeit (Abfahrt -> Ankunft entlang des Streckenverlaufs, sanft anfahren und bremsen),
     Halt zwischen zwei Abschnitten = steht an der Haltestelle. Wagen eines Zuges folgen einzeln dem Gleis.
   - Bahnen werden aufs nächste OSM-Gleis gezogen; in Tunneln (U-Bahn, S-Bahn-Stammstrecken) und fern jedes Gleises nicht gezeigt.
   - Solange echte Busse da sind, setzt der simulierte Verkehr keine Linienbusse ein.
   Schalter im Profil: Nahverkehr an/aus, Quelle echt/simuliert, Busse, Bahnen, Züge (Runde 91). */
(() => {
const X = window.HXTR, D = window.HXD;
const O = { on: true, trips: new Map(), items: [], box: null, inFlight: 0, last: 0, live: false, reqId: 0, railVer: -1, rail: new Map(),
  stats: { req: 0, kb: 0, err: 0, segs: 0, shown: 0, hidden: 0, ms: 0, msN: 0, msAvg: 0, modes: {} } };
/* Runde 91: settings - Nahverkehr an/aus, Quelle (echt = Transitous | sim = nur simuliert, kein Netz), Busse / Bahnen / Züge einzeln.
   Busse: BUS, COACH; Bahnen: TRAM, SUBWAY (U-/Stadtbahn), SUBURBAN (S-Bahn); Züge: Regional- und Fernverkehr.
   URL: ?oepnv=0 aus, ?oepnv=sim nur simuliert, ?oepnv=echt */
O.src = 'echt'; O.bus = true; O.bahn = true; O.zug = true;
try { const j = JSON.parse(localStorage.getItem('hx.oepnv2') || 'null'); if (j) Object.assign(O, { on: j.on !== false, src: j.src === 'sim' ? 'sim' : 'echt', bus: j.bus !== false, bahn: j.bahn !== false, zug: j.zug !== false });
  else if (localStorage.getItem('hx.oepnv') === 'false') O.on = false; } catch (e) {}
if (/^(west|mittel|cyber)$/.test(window.HX_WELT)) O.on = false; // Runde 93: no buses and trains in these worlds
{ const m = /[?&]oepnv=(\w+)/.exec(location.search); if (m) { if (m[1] === '0') O.on = false; else { O.on = true; if (m[1] === 'sim' || m[1] === 'echt') O.src = m[1]; } } }
const CAT = mode => /BUS|COACH/.test(mode) ? 'bus' : /TRAM|SUBWAY|SUBURBAN/.test(mode) ? 'bahn' : 'zug';
const want = mode => O.on && O[CAT(mode)];
const API = 'https://api.transitous.org/api/v5/map/trips';

// worker: fetch + JSON + polyline decoding off the main thread
const wsrc = `onmessage = async e => { const { url, id } = e.data;
  const dec = s => { let i = 0, la = 0, lo = 0; const o = []; while (i < s.length) { for (let k = 0; k < 2; k++) { let sh = 0, r = 0, b; do { b = s.charCodeAt(i++) - 63; r |= (b & 31) << sh; sh += 5; } while (b >= 32); const v = r & 1 ? ~(r >> 1) : r >> 1; if (k) lo += v; else la += v; } o.push(la / 1e5, lo / 1e5); } return o; };
  try { const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status); const t = await r.text(), d = JSON.parse(t);
    const out = d.map(s => ({ id: s.trips[0].tripId, name: s.trips[0].displayName || s.trips[0].routeShortName || '', mode: s.mode, dep: Date.parse(s.departure), arr: Date.parse(s.arrival), rt: !!s.realTime, pts: dec(s.polyline || '') }));
    postMessage({ id, out, bytes: t.length }); } catch (err) { postMessage({ id, err: String(err) }); } };`;
let W = null;
function worker() { if (!W) { // Runde 120: the ?ausfall= test switch reaches this worker too
    const aus = window.HX_AUSFALL ? 'self.HX_AUSFALL_Q = ' + JSON.stringify(new URLSearchParams(location.search).get('ausfall')) + '; importScripts(' + JSON.stringify(new URL('ausfall.js', location.href).href) + ');' : '';
    W = new Worker(URL.createObjectURL(new Blob([aus + wsrc], { type: 'text/javascript' }))); W.onmessage = onData; } return W; }

// train make-up per mode: [variant id, length, reversed]
const CARS = {
  TRAM: [['tramEnd', 11], ['tramMid', 9], ['tramEnd', 11, 1]], SUBURBAN: [['sEnd', 16], ['sMid', 16], ['sEnd', 16, 1]],
  REGIONAL_RAIL: [['reEnd', 17], ['reEnd', 17, 1]], REGIONAL_FAST_RAIL: [['reEnd', 17], ['reMid', 17], ['reEnd', 17, 1]],
  LONG_DISTANCE: [['feEnd', 21], ['feMid', 25], ['feMid', 25], ['feMid', 25], ['feEnd', 21, 1]], HIGHSPEED_RAIL: [['feEnd', 21], ['feMid', 25], ['feMid', 25], ['feMid', 25], ['feEnd', 21, 1]],
  NIGHT_RAIL: [['feEnd', 21], ['feMid', 25], ['feMid', 25], ['feEnd', 21, 1]], RAIL: [['reEnd', 17], ['reEnd', 17, 1]],
  SUBWAY: [['uEnd', 13], ['uMid', 13], ['uEnd', 13, 1]], // U-Bahn and Stadtbahn: only where they run above ground (tunnels hidden)
  BUS: [['stadtbus', 12]], COACH: [['reisebus', 12]]
};
const RAILM = /RAIL|TRAM|SUBURBAN|SUBWAY/;
let IDX = null;
function idx() { if (!IDX) { IDX = {}; for (const k in CARS) for (const [id] of CARS[k]) IDX[id] = window.HXFZ.index(id); IDX.gelenkbus = window.HXFZ.index('gelenkbus'); } return IDX; }

function request(px, pz, vx, vz) {
  const sp = Math.hypot(vx, vz), fast = sp > 22, half = fast ? 1800 : 1100, look = Math.min(900, sp * 30);
  const cx = px + (sp > 1 ? vx / sp * look : 0), cz = pz + (sp > 1 ? vz / sp * look : 0);
  const ll0 = D.toLatLon(cx - half, cz + half), ll1 = D.toLatLon(cx + half, cz - half); // south-west / north-east (z grows to the south)
  const t0 = new Date(Date.now() - 60000), t1 = new Date(Date.now() + 180000);
  const url = API + '?min=' + Math.min(ll0[0], ll1[0]).toFixed(5) + ',' + Math.min(ll0[1], ll1[1]).toFixed(5) + '&max=' + Math.max(ll0[0], ll1[0]).toFixed(5) + ',' + Math.max(ll0[1], ll1[1]).toFixed(5) +
    '&startTime=' + t0.toISOString().replace(/\.\d+Z$/, 'Z') + '&endTime=' + t1.toISOString().replace(/\.\d+Z$/, 'Z') + '&zoom=16';
  O.box = { cx, cz, half, fast, t: Date.now() }; O.inFlight = ++O.reqId; O.last = Date.now(); O.stats.req++;
  worker().postMessage({ url, id: O.reqId });
}
function onData(e) {
  const m = e.data; if (m.id === O.inFlight) O.inFlight = 0;
  if (m.err) { O.stats.err++; return; }
  O.stats.kb += m.bytes / 1024; const fast = O.box && O.box.fast;
  for (const s of m.out) {
    if (!CARS[s.mode] || s.pts.length < 4 || !(s.arr > s.dep - 1)) continue; if (fast && !RAILM.test(s.mode)) continue;
    let tr = O.trips.get(s.id); if (!tr) O.trips.set(s.id, tr = { mode: s.mode, name: s.name, segs: [], path: null, k: (s.name.charCodeAt(0) || 0) + s.name.length });
    if (tr.segs.some(q => q.dep === s.dep)) { const q = tr.segs.find(q => q.dep === s.dep); q.arr = s.arr; continue; } // newer times (realtime) win
    const P = []; for (let i = 0; i < s.pts.length; i += 2) { const p = D.toLocal(s.pts[i], s.pts[i + 1]); P.push(p.x, p.z); }
    tr.segs.push({ dep: s.dep, arr: s.arr, P }); tr.path = null; O.stats.segs++; O.stats.modes[s.mode] = (O.stats.modes[s.mode] || 0) + 1;
  }
  O.live = O.trips.size > 0;
}
// one path per trip: all its segments in order; stops are where segments meet
/* Runde 89 (Hamburg Hbf: the timetable lines of ICE and S-Bahn lay 20-60 m beside the OSM tracks, partly over the city tunnel):
   every point of a rail line is pulled onto the nearest track within 35 m; on a tunnel track or with no track near it, nothing is drawn */
function snap(x, z) {
  let best = null, bd = 35; const ix = Math.floor(x / 16), iz = Math.floor(z / 16);
  for (let u = -2; u <= 2; u++) for (let v = -2; v <= 2; v++) for (const g of O.rail.get((ix + u) * 100003 + iz + v) || []) {
    const ex = g[2] - g[0], ez = g[3] - g[1], L2 = ex * ex + ez * ez || 1, q = Math.max(0, Math.min(1, ((x - g[0]) * ex + (z - g[1]) * ez) / L2)), px = g[0] + ex * q, pz = g[1] + ez * q, d = Math.hypot(px - x, pz - z);
    if (d < bd) { bd = d; best = [px, pz, g[4]]; } }
  return best;
}
function path(tr) {
  tr.segs.sort((a, b) => a.dep - b.dep); const x = [], z = [], f = [], st = [], rail = RAILM.test(tr.mode);
  /* Runde 549 (RB71 Bielefeld - Herford mitgefahren: the train jumped 6.4 km in 10 s): the segments of one trip come from different
     requests, and their times do not always agree - one with the delay, the next without (Brake - Herford 16:52-16:58 after Hbf - Brake
     16:53-16:57). Sorted by time, the later stretch came first and the path ran Brake - Herford - back - Hbf - Brake. The order is now
     the one of the line itself (each stretch starts where the one before ended), and a stretch may not start before the one before has
     arrived (its times move back by the difference, its length kept) */
  { const S = tr.segs, used = new Set(), out = [], first = g => [g.P[0], g.P[1]], last = g => [g.P[g.P.length - 2], g.P[g.P.length - 1]], near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 60;
    while (out.length < S.length) { let g = S.find(q => !used.has(q) && !S.some(o => o !== q && !used.has(o) && near(last(o), first(q)))) || S.find(q => !used.has(q));
      while (g) { used.add(g); out.push(g); const e = last(g); g = S.find(q => !used.has(q) && near(first(q), e)); } }
    tr.segs = out; }
  let tPrev = -Infinity;
  for (const g of tr.segs) { const P = g.P; let i0 = null; const sh = Math.max(0, tPrev - g.dep), dep = g.dep + sh, arr = g.arr + sh; tPrev = arr;
    for (let i = 0; i < P.length; i += 2) { let px = P[i], pz = P[i + 1], hide = 0;
      if (rail) { const sn = snap(px, pz); if (!sn) hide = 1; else { px = sn[0]; pz = sn[1]; hide = sn[2]; } }
      const n = x.length; if (n && Math.hypot(px - x[n - 1], pz - z[n - 1]) < .05) { if (i0 === null) i0 = n - 1; continue; }
      x.push(px); z.push(pz); f.push(hide); if (i0 === null) i0 = x.length - 1; }
    st.push({ i0: i0 === null ? x.length - 1 : i0, i1: x.length - 1, dep, arr }); }
  const cum = [0]; for (let i = 1; i < x.length; i++) cum.push(cum[i - 1] + Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1]));
  for (const q of st) { q.s0 = cum[Math.max(0, q.i0)] || 0; q.s1 = cum[Math.max(0, q.i1)] || 0; }
  tr.path = { x, z, f, cum, st, L: cum[cum.length - 1] || 0, ver: O.railVer };
}
function at(p, s) { // point and direction on the path at length s (straight on beyond the ends)
  const c = p.cum, n = c.length; if (n < 2) return [p.x[0], p.z[0], 0, 1];
  let i; if (s <= 0) i = 1; else if (s >= c[n - 1]) i = n - 1; else { let lo = 1, hi = n - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (c[m] < s) lo = m + 1; else hi = m; } i = lo; }
  const sl = c[i] - c[i - 1] || 1, f = (s - c[i - 1]) / sl, dx = (p.x[i] - p.x[i - 1]) / sl, dz = (p.z[i] - p.z[i - 1]) / sl;
  return [p.x[i - 1] + (p.x[i] - p.x[i - 1]) * f, p.z[i - 1] + (p.z[i] - p.z[i - 1]) * f, dx, dz, p.f ? (p.f[i - 1] || p.f[i]) : 0];
}
/* Runde 686: on a street with several lanes the timetable line runs somewhere on the carriageway, the bus stood across two lanes. quer: how far its place (1.7 m right of the
   line) must move to the middle of the right lane; asked every 8 m of the line, once per street graph, in between straight */
function quer(p, s) { const G = window.TR && TR.on && TR.G; if (!G || !G.hp) return 0; if (p.qg !== G) { p.qg = G; p.qv = new Map(); }
  if (!G.mg) { G.mg = new Map(); for (let a = 0; a < G.adj.length; a++) for (let k = 0, l = G.adj[a]; k < l.length; k += 3) { const b = l[k]; if (trNL(G, a, b) < 2) continue; const n = Math.max(1, Math.ceil(l[k + 1] / 12)); let v = null; for (let i = 0; i <= n; i++) { const c = Math.floor((G.xs[a] + (G.xs[b] - G.xs[a]) * i / n) / 16) * 100003 + Math.floor((G.zs[a] + (G.zs[b] - G.zs[a]) * i / n) / 16); if (c === v) continue; v = c; let g = G.mg.get(c); if (!g) G.mg.set(c, g = []); g.push(a, b); } } }
  const f = j => { let v = p.qv.get(j); if (v !== undefined) return v; v = 0; const q = at(p, j * 8), i0 = Math.floor(q[0] / 16), k0 = Math.floor(q[1] / 16); let bd = 1e9; for (let i = -1; i <= 1; i++) for (let k = -1; k <= 1; k++) { const g = G.mg.get((i0 + i) * 100003 + k0 + k); if (g) for (let m = 0; m < g.length; m += 2) { const a = g[m], b = g[m + 1], ex = G.xs[b] - G.xs[a], ez = G.zs[b] - G.zs[a], L = Math.hypot(ex, ez) || 1, rx = q[0] - G.xs[a], rz = q[1] - G.zs[a], al = (rx * ex + rz * ez) / L; if (al < -1 || al > L + 1 || (ex * q[2] + ez * q[3]) / L < .9) continue;
      const lat = (ex * rz - ez * rx) / L, d = Math.abs(lat); if (d > 9 || d >= bd) continue; bd = d; v = Math.max(-5, Math.min(9, trLage(G, a, b, 0) - lat - 1.7)); } } p.qv.set(j, v); return v; };
  const j = Math.floor(s / 8), u = s / 8 - j; return f(j) * (1 - u) + f(j + 1) * u; }
const atQ = (p, s) => { const q = at(p, s), e = quer(p, s); if (e) { q[0] -= q[3] * e; q[1] += q[2] * e; } return q; };
/* Runde 685: the line has sharp bends, the bus beside it jumped up to 2.6 m at each - its place and direction are taken over 8 m of the line */
function atB(p, s) { const q = at(p, s), a = at(p, s - 4), b = at(p, s + 4), dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz); q[0] = (a[0] + 2 * q[0] + b[0]) / 4; q[1] = (a[1] + 2 * q[1] + b[1]) / 4; if (l > .3) { q[2] = dx / l; q[3] = dz / l; } const e = 1.7 * (1 - Math.min(1, l / 6)) - quer(p, s); q[0] += q[3] * e; q[1] -= q[2] * e; /* turning round: across the middle, not from one side to the other at once */ return q; }
const ease = f => f * f * (3 - 2 * f);
function headS(p, t) { // front of the vehicle along the path at time t, or null when not under way here
  const st = p.st; if (!st.length) return null;
  if (t < st[0].dep - 40000 || t > st[st.length - 1].arr + 25000) return null;
  if (t <= st[0].dep) return st[0].s0;
  for (let i = 0; i < st.length; i++) { const q = st[i];
    if (t <= q.arr) { const f = q.arr > q.dep ? Math.max(0, Math.min(1, (t - q.dep) / (q.arr - q.dep))) : 1; return q.s0 + (q.s1 - q.s0) * ease(f); }
    if (i + 1 < st.length && t < st[i + 1].dep) return q.s1; }               // waiting at the stop
  return st[st.length - 1].s1;
}
/* Runde 685 (Nutzer: Haltestellen mit Ein- und Aussteigen, Ampeln): buses and trams stand 9 s at every stop, buses also wait at red lights and
   behind cars; then they catch up with their timetable. The place shown = timetable minus a delay that is worked off by driving faster */
O.hold = new Map();
function hold(id, tr, p, s, now, dt) { let H = O.hold.get(id); const st = p.st;
  if (H && H.p === p && Math.abs(s - H.s) > 320) { const q = at(p, H.s), P = X.P; if (Math.hypot(q[0] - P.x, q[1] - P.z) < 350 && s > H.s) s = H.s + 320; } /* far behind its timetable: near the player it hurries, it does not jump */
  if (!H || H.p !== p || Math.abs(s - H.s) > 320.5) { /* new timetable data bring a new way, its metres count from another point: the same place is searched on it, or the bus jumped */
    let s9 = s, d9 = 100; if (H && H.p !== p) { const a = at(H.p, H.s); for (let u = Math.max(0, s - 320); u <= Math.min(p.L, s + 60); u += 3) { const b = at(p, u), d = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 + (b[2] * a[2] + b[3] * a[3] < 0 ? 200 : 0); if (d < d9) { d9 = d; s9 = u; } }
      if (d9 < 100) for (let u = Math.max(0, s9 - 3), m = u + 6; u <= m; u += .25) { const b = at(p, Math.min(p.L, u)), d = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2; if (d < d9) { d9 = d; s9 = Math.min(p.L, u); } } }
    const i = st.findIndex(q => q.s1 > s9 + 1); O.hold.set(id, H = { p, s: s9, v: H && d9 < 100 ? H.v : 0, i: i < 0 ? st.length : i, bis: H && d9 < 100 && H.bis && i >= 0 && Math.abs(st[i].s1 - s9) < 25 ? H.bis : 0, neu: d9 >= 100 }); }
  H.now = now; const L = CARS[tr.mode].reduce((a, c) => a + c[1], 0); let ziel = s;
  if (H.i < st.length) { let e = st[H.i].s1; if (H.k !== H.i && window.HXLEBEN) { const q = at(p, e); H.k = H.i; H.hs = HXLEBEN.schild(q[0], q[1], q[2], q[3], CAT(tr.mode) !== 'bus'); } if (H.hs) e = Math.max(0, Math.min(p.L, e + H.hs[0] + (CAT(tr.mode) === 'bus' ? 2 : L / 2))); if (H.s >= e - .4) { if (!H.bis) { H.bis = now + 9000; const q = (CAT(tr.mode) === 'bus' ? atQ : at)(p, e - L / 2), r = CAT(tr.mode) === 'bus' ? 1.7 : 0; if (window.HXLEBEN) HXLEBEN.ankunft(q[0] - q[3] * r, q[1] + q[2] * r, q[2], q[3], L); } if (now < H.bis) ziel = Math.min(ziel, e); else { H.i++; H.bis = 0; } } else ziel = Math.min(Math.max(ziel, H.hs && s > st[H.i].s1 - 1 ? e : 0), e); }
  if (CAT(tr.mode) === 'bus' && window.HXLEBEN && s - H.s < 250) { const q = atQ(p, H.s), bx = q[0] - q[3] * 1.7, bz = q[1] + q[2] * 1.7; let f = HXLEBEN.frei(bx, bz, q[2], q[3], 0, H.v);
    /* along its own way, not straight ahead: behind a bend it drove into the queue */ const W = [1, 5, 9, 14, 20, 27].map(k => [k, ...atB(p, Math.min(p.L, H.s + k))]);
    let fq = 99; const seh = (x, z, h, l) => { const X0 = x - bx, Z0 = z - bz; if (X0 * X0 + Z0 * Z0 > 1300) return; const sh = Math.sin(h), ch = Math.cos(h); for (const w of W) { const rx = x - w[1] + w[4] * 1.7, rz = z - w[2] - w[3] * 1.7, al = rx * w[3] + rz * w[4]; if (Math.abs(al) > l / 2 + 2.5 || Math.abs(rx * w[4] - rz * w[3]) > 1.9 || w[0] + al + l / 2 < .6 /* its front behind the own one: that one waits */) continue; const g = sh * w[3] + ch * w[4]; if (g < -.85) continue; if (g < .3) fq = Math.min(fq, w[0] + al - l / 2); else f = Math.min(f, w[0] + al - l / 2); break; } };
    if (window.TR && TR.on) for (const c of TR.cars) if (!c.halt) seh(c.x, c.z, c.h, c.len); for (const o of O.items) if (!o.rl && o.key !== id) seh(o.x, o.z, o.h, o.len);
    if (X.DRV && X.DRV.on && window.HXSTOSS && HXSTOSS.art !== 'durch') seh(X.DV.x, X.DV.z, X.DV.h, X.DRV.car.len); /* Runde 717: the player's car too */
    /* one standing across its way at the junction: waits for it, but only 5 s */ if (fq > 12) H.q = 0; else if (H.v < .4) H.q = (H.q || 0) + dt; if (!(H.q > 5)) f = Math.min(f, fq);
    ziel = Math.min(ziel, H.s + Math.max(0, f - 2.5)); }
  const rest = Math.max(0, ziel - H.s), soll = Math.min(rest * 1.1, Math.max(H.soll || 0, CAT(tr.mode) === 'bus' ? 13 : 16) * (s - H.s > 25 ? 1.3 : 1)); H.v += Math.max(-7 * dt, Math.min(1.8 * dt, soll - H.v)); H.s = Math.min(Math.max(ziel, H.s), H.s + H.v * dt); if (rest < .05) H.v = 0; return H.s; }
const haelt = mode => /BUS|COACH|TRAM/.test(mode);
function railRebuild() { // tracks of the loaded tiles in a 16 m grid: [x0, z0, x1, z1, 0 surface | 1 tunnel]
  O.rail.clear(); O.railVer = X.TILEVER;
  for (const t of X.tiles.values()) for (const r of t.roads || []) { const tun = r.k === 't' && r.rail; if (r.k !== 'r' && !tun) continue; const p = r.p;
    for (let i = 0; i + 3 < p.length; i += 2) { const g = [p[i], p[i + 1], p[i + 2], p[i + 3], tun ? 1 : 0], n = Math.max(1, Math.ceil(Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]) / 8)), ks = new Set();
      for (let k = 0; k <= n; k++) ks.add(Math.floor((p[i] + (p[i + 2] - p[i]) * k / n) / 16) * 100003 + Math.floor((p[i + 1] + (p[i + 3] - p[i + 1]) * k / n) / 16));
      for (const k of ks) { let l = O.rail.get(k); if (!l) O.rail.set(k, l = []); l.push(g); } } }
}
/* ---- simulated trams, U-/S-Bahnen and trains on the OSM tracks (source "nur simuliert", Runde 91) ----
   A train starts on a track 150-450 m from the player, runs along connected tracks (straight on at junctions) and is removed at the
   end of its line or 900 m away. Trams on tram tracks, U-Bahn on U-/Stadtbahn tracks, S-Bahn / regional / long-distance trains on
   main lines (no sidings, no bridges, no tunnels). */
const SIM = { lines: [], ends: new Map(), ver: -1, list: [], seq: 0 };
function simLines() {
  SIM.ver = X.TILEVER; SIM.lines = []; SIM.ends.clear(); const seen = new Set();
  for (const t of X.tiles.values()) for (const r of t.roads || []) { const tun = r.k === 't' && r.rail === 1; if (!tun && (r.k !== 'r' || !r.rk || r.rk === 4)) continue; const p = r.p; /* Runde 630: simulated trains run on through railway tunnels */ if (p.length < 4) continue;
    const id = p[0].toFixed(1) + ',' + p[1].toFixed(1) + ',' + p[p.length - 2].toFixed(1); if (seen.has(id)) continue; seen.add(id);
    const L = { p, rk: tun ? 3 : r.rk, tun, i: SIM.lines.length }; SIM.lines.push(L);
    for (const e of [0, 1]) { const x = e ? p[p.length - 2] : p[0], z = e ? p[p.length - 1] : p[1], k = Math.round(x / 3) * 100003 + Math.round(z / 3); let a = SIM.ends.get(k); if (!a) SIM.ends.set(k, a = []); a.push([L, e]); } }
}
function simNext(x, z, dx, dz, rk, used) { // the line that goes on straightest from (x, z) in direction (dx, dz)
  let best = null, bc = .6;
  for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) for (const [L, e] of SIM.ends.get((Math.round(x / 3) + u) * 100003 + Math.round(z / 3) + v) || []) {
    if (used.has(L.i) || (L.rk === 1) !== (rk === 1)) continue; const p = L.p, n = p.length;
    const sx = e ? p[n - 2] : p[0], sz = e ? p[n - 1] : p[1]; if (Math.hypot(sx - x, sz - z) > 3) continue;
    const nx = e ? p[n - 4] - p[n - 2] : p[2] - p[0], nz = e ? p[n - 3] - p[n - 1] : p[3] - p[1], c = (nx * dx + nz * dz) / (Math.hypot(nx, nz) * Math.hypot(dx, dz) || 1);
    if (c > bc) { bc = c; best = [L, e]; } }
  return best;
}
function simPath(L0, fwd) { // chained points: up to 250 m behind the start line, up to 2.5 km ahead
  const used = new Set([L0.i]), arr = []; const p = L0.p; for (let i = 0; i < p.length; i += 2) arr.push([p[i], p[i + 1], 0]); if (!fwd) arr.reverse(); let anyT = false;
  const grow = (list, ahead, limit) => { let len = 0; for (let i = 1; i < list.length; i++) len += Math.hypot(list[i][0] - list[i - 1][0], list[i][1] - list[i - 1][1]);
    for (let g = 0; g < 40 && len < limit; g++) { const a = ahead ? list[list.length - 1] : list[0], b = ahead ? list[list.length - 2] : list[1]; if (!b) break;
      const nx = simNext(a[0], a[1], a[0] - b[0], a[1] - b[1], L0.rk, used); if (!nx) break; const [L, e] = nx; used.add(L.i);
      const q = []; for (let i = 0; i < L.p.length; i += 2) q.push([L.p[i], L.p[i + 1], L.tun ? 1 : 0]); if (L.tun) anyT = true; if (e) q.reverse(); q.shift();
      for (const pt of q) { const ref = ahead ? list[list.length - 1] : list[0]; len += Math.hypot(pt[0] - ref[0], pt[1] - ref[1]); if (ahead) list.push(pt); else list.unshift(pt); } } };
  grow(arr, true, 2500); const n0 = arr.length; grow(arr, false, 250); const back = arr.length - n0;
  const x = arr.map(q => q[0]), z = arr.map(q => q[1]), cum = [0]; for (let i = 1; i < x.length; i++) cum.push(cum[i - 1] + Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1]));
  return { x, z, cum, f: anyT ? arr.map(q => q[2]) : null, L: cum[cum.length - 1], s0: cum[back] };
}
function simUpdate(px, pz, dt) {
  if (SIM.ver !== X.TILEVER && (!SIM.at || Date.now() - SIM.at > 3000)) { SIM.at = Date.now(); simLines(); }
  SIM.list = SIM.list.filter(t => t.s < t.p.L - 20 && Math.hypot(t.hx - px, t.hz - pz) < 900 && O[t.cat]);
  const cap = { bahn: 7, zug: 3 }, cnt = { bahn: 0, zug: 0 }; for (const t of SIM.list) cnt[t.cat]++;
  for (let tries = 0; tries < 12; tries++) { if (!SIM.lines.length) break;
    const L = SIM.lines[(Math.random() * SIM.lines.length) | 0], cat = L.rk === 3 ? (O.bahn && (!O.zug || Math.random() < .45) ? 'bahn' : 'zug') : 'bahn';
    if (L.tun || !O[cat] || cnt[cat] >= cap[cat]) continue; const d = Math.hypot(L.p[0] - px, L.p[1] - pz); if (d < 150 || d > 450) continue;
    const p = simPath(L, Math.random() < .5); if (p.L - p.s0 < 300) continue;
    const mode = L.rk === 1 ? 'TRAM' : L.rk === 2 ? 'SUBWAY' : cat === 'bahn' ? 'SUBURBAN' : Math.random() < .7 ? 'REGIONAL_RAIL' : 'HIGHSPEED_RAIL';
    const v = { TRAM: 8.5, SUBWAY: 12, SUBURBAN: 16, REGIONAL_RAIL: 22, HIGHSPEED_RAIL: 30 }[mode];
    SIM.list.push({ id: 'sim' + (++SIM.seq), p, s: p.s0, v, mode, cat, hx: L.p[0], hz: L.p[1] }); cnt[cat]++; break; }
  for (const t of SIM.list) { t.s += t.v * dt; const h = at(t.p, t.s); t.hx = h[0]; t.hz = h[1]; }
}
const OCC = []; // bus bodies placed this frame: [x, z, dx, dz] every 2 m
function place(items, key, p, s, mode, kseed, now) { // the cars of one vehicle along path p, front at s
  const I = idx(), cars = CARS[mode], rail = RAILM.test(mode); let off = 0, hidden = 0;
  /* Runde 94 (phone test Jahnplatz: two buses of different lines at the same stop stood inside each other): a bus whose body would
     overlap a bus already placed this frame in the same direction queues behind it (12 m steps, at most 72 m back) */
  const H9 = O.hold.get(key); /* Runde 685: only where it appears - on the way it sees the bus ahead itself (hold); the 12 m steps were jumps */
  if (!rail && !(H9 && !H9.neu)) for (let t = 0; t < 6; t++) { let hit = false; const tot = cars.reduce((a, c) => a + c[1], 0) + (cars[0][0] === 'stadtbus' && kseed % 3 === 0 ? 6 : 0);
    for (let u = 0; u <= tot; u += 4) { const q = atQ(p, s - u), x = q[0] - q[3] * 1.7, z = q[1] + q[2] * 1.7;
      if (OCC.some(o => Math.hypot(o[0] - x, o[1] - z) < 3.2 && o[2] * q[2] + o[3] * q[3] > .3)) { hit = true; break; } }
    if (!hit) break; s -= 12; } if (H9 && H9.neu) { H9.neu = false; H9.s = s; }
  if (!rail) { const tot = cars.reduce((a, c) => a + c[1], 0) + 6; for (let u = 0; u <= tot; u += 2) { const q = atQ(p, s - u); OCC.push([q[0] - q[3] * 1.7, q[1] + q[2] * 1.7, q[2], q[3]]); } }
  for (let k = 0; k < cars.length; k++) { let [vid, len, rev] = cars[k]; if (vid === 'stadtbus' && kseed % 3 === 0) { vid = 'gelenkbus'; len = 18; }
    const sc = s - off - len / 2, q = rail ? at(p, sc) : atB(p, sc); off += len + (rail ? .6 : 0);
    if (rail && p.f && (sc < 0 || sc > p.L)) { const sn = snap(q[0], q[1]); if (!sn || sn[2]) q[4] = 1; else { q[0] = sn[0]; q[1] = sn[1]; } } // cars still in the terminus behind the line's start: onto the nearest track
    if (!rail) { const r9 = 1.7 - (window.HXLEBEN ? HXLEBEN.schwenk(q[0] - q[3] * 1.7, q[1] + q[2] * 1.7, q[2], q[3]) : 0); q[0] -= q[3] * r9; q[1] += q[2] * r9; } // buses keep right like the simulated cars (the timetable line runs on the street's centre)
    if (rail && q[4] === 1) { const sn = snap(q[0], q[1]); if (sn && !sn[2] && Math.hypot(sn[0] - q[0], sn[1] - q[1]) < 1.5) q[4] = 0; } /* Runde 630: the stretch between the last point outside and the first in the tunnel is still outside up to the portal */
    if (rail && q[4] && !(X.railTube && X.railTube(q[0], q[1]))) { hidden++; continue; } // tunnel or no track here
    const ck = key + ':' + k; let c = O.cache.get(ck); if (!c) O.cache.set(ck, c = { y: undefined, hx: 1e9, hz: 1e9 });
    if (Math.abs(q[0] - c.hx) + Math.abs(q[1] - c.hz) > 1) { c.hx = q[0]; c.hz = q[1]; { const yr = c.y === undefined ? undefined : c.y + 1; c.y = rail ? (q[4] ? null : X.railY(q[0], q[1], Math.atan2(q[2], q[3]), c.y)) ?? X.terrainH(q[0], q[1], yr) : (X.laneY(q[0], q[1], Math.atan2(q[2], q[3]), c.y) ?? X.terrainH(q[0], q[1], yr)); } /* Runde 652: a bus in a tunnel drives on the tunnel's floor */ } c.used = now;
    items.push({ type: I[vid], x: q[0], y: c.y, z: q[1], h: Math.atan2(q[2], q[3]) + (rev ? Math.PI : 0), st: c, key, k, len, rl: rail ? 1 : 0, zl: !rail ? 0 : k === 0 ? 1 : rev && k === cars.length - 1 ? 2 : 0 }); /* zl: 1 head, 2 end of the train (lamps, Runde 616) */ } // st: state of an articulated bus (Runde 140)
  return hidden;
}
function update(px, pz, vx, vz, dt) {
  if (!O.on || !X.P.placed) { O.items = []; O.live = false; SIM.list = []; return; }
  const t0 = performance.now(), now = Date.now(), sp = Math.hypot(vx, vz), items = []; let hidden = 0; OCC.length = 0;
  if (O.railVer !== X.TILEVER && now - (O.railAt || 0) > 3000) { O.railAt = now; railRebuild(); } // tiles changed: new tracks (at most every 3 s)
  if (O.src === 'sim') { O.live = false; O.trips.clear(); simUpdate(px, pz, Math.min(dt || .016, .1));
    for (const t of SIM.list) hidden += place(items, t.id, t.p, t.s, t.mode, t.id.length, now); }
  else { SIM.list = [];
    // when to ask again: the area is nearly used up, the data is old, or we became fast (rail only) / slow again; nothing wanted: no request
    const b = O.box, out = !b || Math.abs(px - b.cx) > b.half * .55 || Math.abs(pz - b.cz) > b.half * .55;
    if ((O.bus || O.bahn || O.zug) && !O.inFlight && now - O.last > 25000 && (out || now - b.t > 75000 || (sp > 22) !== b.fast)) request(px, pz, vx, vz);
    if (O.inFlight && now - O.last > 20000) O.inFlight = 0; // lost answer
    let liveBus = false, np = 0; /* Runde 486: new tracks - at most 3 ways a frame (all trips at once: 15-20 ms) */
    for (const [id, tr] of O.trips) {
      if (!tr.segs.length || now > tr.segs.reduce((m, q) => Math.max(m, q.arr), 0) + 120000) { O.trips.delete(id); continue; }
      if (!want(tr.mode) && id !== O.riding) continue; if (CAT(tr.mode) === 'bus') liveBus = true;
      if (!tr.path || (RAILM.test(tr.mode) && tr.path.ver !== O.railVer)) { if (np++ < 3) path(tr); else if (!tr.path) continue; } const p = tr.path; let s = headS(p, now); if (s === null) { O.hold.delete(id); continue; }
      const h = at(p, s); if (Math.hypot(h[0] - px, h[1] - pz) > 600) { O.hold.delete(id); continue; } if (haelt(tr.mode)) s = hold(id, tr, p, s, now, Math.min(dt || .016, .1));
      hidden += place(items, id, p, s, tr.mode, tr.k, now); }
    O.live = liveBus;
  }
  if (O.cache.size > 4000) for (const [k, c] of O.cache) if (now - (c.used || 0) > 60000) O.cache.delete(k);
  O.items = items; O.stats.shown = items.length; O.stats.hidden = hidden;
  O.stats.ms += performance.now() - t0; if (++O.stats.msN >= 60) { O.stats.msAvg = O.stats.ms / O.stats.msN; O.stats.ms = 0; O.stats.msN = 0; }
}
O.cache = new Map();
// simulated city buses (traffic.js) only when buses are wanted and no real ones run here
O.simBuses = () => O.on && O.bus && (O.src === 'sim' || !O.live);
// profile controls
(() => { const $ = id => document.getElementById(id), save = () => { try { localStorage.setItem('hx.oepnv2', JSON.stringify({ on: O.on, src: O.src, bus: O.bus, bahn: O.bahn, zug: O.zug })); } catch (x) {} },
    sync = () => { if ($('oepnvOpts')) $('oepnvOpts').classList.toggle('off', !O.on); };
  if ($('tOepnv')) { $('tOepnv').checked = O.on; $('tOepnv').addEventListener('change', e => { O.on = e.target.checked; sync(); save(); }); }
  if ($('tSrcReal')) { $('tSrcReal').checked = O.src === 'echt'; $('tSrcSim').checked = O.src === 'sim'; for (const id of ['tSrcReal', 'tSrcSim']) $(id).addEventListener('change', e => { if (e.target.checked) { O.src = e.target.value; O.box = null; O.last = 0; save(); } }); }
  for (const [id, k] of [['tBus', 'bus'], ['tBahn', 'bahn'], ['tZug', 'zug']]) if ($(id)) { $(id).checked = O[k]; $(id).addEventListener('change', e => { O[k] = e.target.checked; save(); }); }
  sync(); })();
O.sim = SIM;
/* Runde 534 (Nutzer: in die Fahrzeuge ein- und aussteigen): where a vehicle is now - the middle of its first car, its direction, speed (m/s)
   and whether it runs in a tunnel. Works for hidden cars too (tunnel), so a ride goes on under the ground. null: the trip is over / gone */
function resolve(key) { // path, head position now and in 0.5 s, mode, name, seed of a vehicle
  const now = Date.now(), sim = SIM.list.find(t => t.id === key);
  if (sim) return { p: sim.p, s: sim.s, s2: sim.s + sim.v * .5, mode: sim.mode, name: '', kseed: sim.id.length };
  const tr = O.trips.get(key); if (!tr || !tr.segs.length) return null;
  if (!tr.path || (RAILM.test(tr.mode) && tr.path.ver !== O.railVer)) path(tr); /* new data dropped the path: build it now, the ride goes on */
  const p = tr.path; let s = headS(p, now); if (s === null) return null; let s2 = headS(p, now + 500); if (s2 === null) s2 = s; { const H = O.hold.get(key); if (H && H.p === p && now - H.now < 1500) { s = H.s; s2 = s + H.v * .5; } } /* Runde 685 */
  return { p, s, s2, mode: tr.mode, name: tr.name, kseed: tr.k }; }
/* Runde 536: every car of the ridden vehicle (also in a tunnel) and its line ahead and behind - drawn as a ghost under the ground */
O.cars = key => { const r = resolve(key); if (!r) return null; const I = idx(), rail = RAILM.test(r.mode), out = []; let off = 0;
  for (const c of CARS[r.mode] || []) { let [vid, len, rev] = c; if (vid === 'stadtbus' && r.kseed % 3 === 0) { vid = 'gelenkbus'; len = 18; }
    const q = (rail ? at : atB)(r.p, r.s - off - len / 2); off += len + (rail ? .6 : 0); if (!rail) { q[0] -= q[3] * 1.7; q[1] += q[2] * 1.7; }
    out.push({ type: I[vid], x: q[0], z: q[1], h: Math.atan2(q[2], q[3]) + (rev ? Math.PI : 0), len, tun: rail && !!q[4] }); }
  return out; };
O.track = (key, back, ahead, step) => { const r = resolve(key); if (!r) return null; const pts = [];
  for (let d = -back; d <= ahead; d += step) { const sc = r.s + d; if (sc < 0 || sc > r.p.L) continue; const q = at(r.p, sc); pts.push(q[0], q[1], q[4] ? 1 : 0); }
  return pts; };
O.pose = key => {
  const r = resolve(key); if (!r) return null; const { p, s, s2, mode, name } = r;
  const len = (CARS[mode] && CARS[mode][0][1]) || 12, rail = RAILM.test(mode), q = (rail ? at : atB)(p, s - len / 2);
  let x = q[0], z = q[1]; if (!rail) { x -= q[3] * 1.7; z += q[2] * 1.7; }
  return { x, z, dx: q[2], dz: q[3], tun: rail && !!q[4], v: Math.abs(s2 - s) * 2, mode, name, cat: CAT(mode), steht: !(O.hold.get(key) && O.hold.get(key).p === p && Date.now() - O.hold.get(key).now < 1500) || O.hold.get(key).bis > 0, end: p.L - s < 5 };
};
/* Runde 551 (Nutzer, RB nach Herford auf dem Handy: "Abschnitte, wo nichts geladen ist"): where the vehicle will be in secs[] seconds,
   along its line and by its timetable (stops included) - the tiles there are loaded ahead. Timetable trips only */
O.ahead = (key, secs) => { const r = resolve(key), tr = O.trips.get(key); if (!r || !tr || !tr.path) return null; const p = tr.path, now = Date.now(), out = [];
  for (const d of secs) { const s = headS(p, now + d * 1000); if (s === null) break; const q = at(p, s); out.push(Math.round(q[0]), Math.round(q[1])); } return out; };
O.riding = null; // key of the ridden vehicle (kept while riding: see update)
window.OEPNV = O; window.updateOepnv = update;
})();
