/* HoodExplorer – driving into the moving traffic (Runde 717).
   One box test per vehicle near the own car (at most 18 cars on a phone, plus buses and trams), nothing else: no physics engine.
   - brushing along costs hardly any speed, a light hit pushes the other car aside (it stands for a moment with its hazard lights on, then drives on),
     a hard one throws a car or van away like a parked one; lorries, buses and trams hardly move
   - the traffic makes room for a fast driver and does not drive out in front of one (platz)
   - never stuck: what is in the way for more than ~1.6 s lets the car through
   - the autopilot looks along its line: follows, passes on the free side, waits (auto)
   Setting "Fahrende Autos" (hx.stoss): ram | schieb | durch
   Setting "Autopilot bremst für niemanden" (hx.brech, Runde 721): it keeps to its line at full speed and rams everything out of the way */
(() => {
const X = window.HXTR, WAHL = ['ram', 'schieb', 'durch'], N = [0, 0, 0], LIN = new Map();
const S = window.HXSTOSS = { brech: false, art: 'ram', n: { streif: 0, schub: 0, flug: 0, geist: 0, hupe: 0 }, hupe: null, gasse: 0, schritt, platz, wagen, auto, seite, wartet, kasten };
try { const v = localStorage.getItem('hx.stoss'); if (WAHL.includes(v)) S.art = v; S.brech = localStorage.getItem('hx.brech') === '1'; } catch (e) { }
const voll = () => S.brech && !!X.DRV.auto, an = () => (S.art !== 'durch' || voll()) && X.DRV.on && X.DRV.car;
const breite = V => { if (V.brt) return V.brt; let b = 0; const p = V.geo.attributes.position; for (let i = 0; i < p.count; i++) if (p.getY(i) < 1) b = Math.max(b, Math.abs(p.getX(i))); return V.brt = Math.max(.7, Math.min(2.6, b * 2)); };
const schwer = (V, len) => V.rail || V.bus || len > 6.8;
/* two boxes on the ground: overlap in metres and the way out for the first one (N = x, z, depth), 0 = apart */
function kasten(ax, az, ah, al, ab, bx, bz, bh, bl, bb) { const sa = Math.sin(ah), ca = Math.cos(ah), sb = Math.sin(bh), cb = Math.cos(bh), dx = ax - bx, dz = az - bz, co = Math.abs(sa * sb + ca * cb), si = Math.abs(sa * cb - ca * sb); let m = 1e9;
  for (let k = 0; k < 4; k++) { const ex = k === 0 ? sa : k === 1 ? ca : k === 2 ? sb : cb, ez = k === 0 ? ca : k === 1 ? -sa : k === 2 ? cb : -sb, d = dx * ex + dz * ez,
      r = k === 0 ? al + bl * co + bb * si : k === 1 ? ab + bl * si + bb * co : k === 2 ? bl + al * co + ab * si : bb + al * si + ab * co, t = r - Math.abs(d); if (t <= 0) return 0; if (t < m) { m = t; const s = d < 0 ? -1 : 1; N[0] = ex * s; N[1] = ez * s; } }
  return N[2] = m; }
let funkT = 0;
function funken(x, z, y, vx, vz, n) { if (funkT > 0) return; funkT = .1; X.debris(x, y, z, vx * .5, vz * .5, null, n, true); }
/* one step of the own car against everything that drives */
function schritt(dt, thr) { funkT -= dt; if (S.gasse > 0) S.gasse -= dt; if (!an()) return; const D = X.DV, C = X.DRV.car, L = C.len / 2, B = C.moto ? .4 : .9;
  if (TR.on) for (const c of TR.cars) if (!c.dead) stoss(c, c, TR_V[c.type], c.v, D, L, B, dt, thr);
  if (window.OEPNV) for (const o of OEPNV.items) { const dx = o.x - D.x, dz = o.z - D.z; if (dx * dx + dz * dz > 900) continue; const id = o.key + '|' + o.k; let q = LIN.get(id); if (!q) { if (LIN.size > 40) LIN.clear(); LIN.set(id, q = { x: o.x, z: o.z, v: 0 }); }
    const v = Math.min(25, Math.hypot(o.x - q.x, o.z - q.z) / Math.max(dt, .004)); q.v += (v - q.v) * .2; q.x = o.x; q.z = o.z; stoss(o, q, TR_V[o.type], q.v, D, L, B, dt, thr); } }
function stoss(o, q, V, ov, D, L, B, dt, thr) { const dx = D.x - o.x, dz = D.z - o.z, R = L + o.len / 2 + 1; if (dx * dx + dz * dz > R * R || Math.abs(D.y - (o.y || 0)) > 2.2) { if (q.geist > 0) q.geist -= dt; if (q.klemm) q.klemm = 0; return; }
  const t = kasten(D.x, D.z, D.h, L, B, o.x, o.z, o.h, o.len / 2, breite(V) / 2); if (!t) { if (q.geist > 0) q.geist -= dt; else if (q.klemm > 0) q.klemm -= dt * .5; return; }
  if (q.geist > 0) { q.geist = Math.max(q.geist, .3); return; } /* let through until both are apart */
  const nx = N[0], nz = N[1], fx = Math.sin(o.h), fz = Math.cos(o.h), eig = q === o, ox = fx * ov + (q.ku || 0), oz = fz * ov + (q.kw || 0), s = Math.max(0, -((D.vx - ox) * nx + (D.vz - oz) * nz)), sp = Math.hypot(D.vx, D.vz);
  if (t > 1 && t > s * dt * 2.5 + .3) { q.geist = .3; S.n.geist++; return; } /* deep inside without having driven in: just appeared here (boarding, jump) */
  if (sp < 1.5 && (Math.abs(thr) > .3 || X.DRV.auto)) { q.klemm = (q.klemm || 0) + dt; if (q.klemm > .4) S.gasse = 2; if (q.klemm > 1.6) { q.klemm = 0; q.geist = 1.5; S.n.geist++; return; } }
  if (voll() && (s > 3 || !eig)) { /* everything flies; buses and trams (their places come from the timetable) let the car through after the blow */
    if (eig) { X.knockFz(o, Math.max(9, Math.min(26, s))); o.dead = 1; S.n.flug++; } else { q.geist = 1; if (!(q.ton > performance.now())) { q.ton = performance.now() + 900; X.crunch(Math.min(20, s + 4)); } funken(D.x - nx * L, D.z - nz * L, D.y, D.vx, D.vz, 12); }
    D.vx *= .94; D.vz *= .94; D.shake = Math.min(1, D.shake + .25); return; }
  const dick = !eig || schwer(V, o.len), m = (dick ? 6 : .35 + Math.max(0, o.len - 4.5) * .2) * (X.DRV.car.moto ? 2 : 1), mx = (D.x + o.x - nx * (L - o.len / 2)) / 2, mz = (D.z + o.z - nz * (L - o.len / 2)) / 2;
  if (s > 9 && eig && !dick && S.art === 'ram') { /* hard: it flies like a parked one */
    X.knockFz(o, Math.min(26, s)); o.dead = 1; S.n.flug++; const f = X.DRV.car.moto ? .6 : .78; D.vx *= f; D.vz *= f; D.shake = Math.min(1, D.shake + .3); return; }
  /* out of each other */
  let wir = eig ? m / (1 + m) : 1; const wx = -nx * t * (1 - wir), wz = -nz * t * (1 - wir); if (eig && !X.buildingAt(o.x + wx * 2 - nx * .9, o.z + wz * 2 - nz * .9)) { o.x += wx; o.z += wz; o.kx = (o.kx || 0) + wx; o.kz = (o.kz || 0) + wz; } else wir = 1;
  const px = D.x + nx * t * wir, pz = D.z + nz * t * wir; if (!X.carBlocked(px, pz, D.h)) { D.x = px; D.z = pz; }
  if (s <= .05) return; const j = 1.15 * s / (1 + 1 / m); D.vx += nx * j; D.vz += nz * j;
  const vorn = Math.abs(nx * Math.sin(D.h) + nz * Math.cos(D.h));
  if (dick && vorn > .7 && s > 3) { const rx = -Math.cos(D.h), rz = Math.sin(D.h), sd = (dx * rx + dz * rz) >= 0 ? 1 : -1; D.vx += rx * sd * s * .25; D.vz += rz * sd * s * .25; } /* off to the free side instead of sticking to its bumper */
  if (!X.DRV.auto && s > 2) D.yawRate += Math.max(-.5, Math.min(.5, (nx * Math.cos(D.h) - nz * Math.sin(D.h)) * s * .03));
  if (eig) { const p = Math.min(dick ? 1.5 : 12, j / m); if (s > 1.2) { o.ku = ox - nx * p; o.kw = oz - nz * p; const h = Math.hypot(o.ku, o.kw); if (h > 14) { o.ku *= 14 / h; o.kw *= 14 / h; } o.v = 0; o.still = Math.max(o.still || 0, dick ? .8 : Math.min(3.2, 1 + s * .2)); o.kdr = Math.max(-1.6, Math.min(1.6, (fx * nz - fz * nx) * s * .12)); } else o.still = Math.max(o.still || 0, .4); }
  if (s > 1.2) { D.shake = Math.min(1, D.shake + Math.min(.45, s / 22)); if (s > 2.5 && !(q.ton > performance.now())) { q.ton = performance.now() + 250; X.crunch(Math.min(20, s)); S.n.schub++; } funken(mx, mz, D.y, D.vx, D.vz, Math.min(14, 4 + (s | 0))); }
  else if (sp > 6) { if (funkT <= 0) S.n.streif++; funken(mx, mz, D.y, D.vx, D.vz, 4); D.shake = Math.min(1, D.shake + .03); } }
/* a pushed car slides, stands, and works its way back to its lane while it drives on. Returns the seconds it still stands */
function wagen(c, dt) { if (c.ku || c.kw) { const x = c.ku * dt, z = c.kw * dt, l = Math.hypot(c.ku, c.kw); if (l < .15 || X.buildingAt(c.x + x + c.ku / l * 1.6, c.z + z + c.kw / l * 1.6)) c.ku = c.kw = 0; else { c.x += x; c.z += z; c.kx = (c.kx || 0) + x; c.kz = (c.kz || 0) + z; c.h += (c.kdr || 0) * dt; const f = Math.exp(-dt * 3.2); c.ku *= f; c.kw *= f; c.kdr *= f; c.hx = undefined; } }
  if (c.still > 0) { c.still -= dt; return; }
  if (c.kx || c.kz) { const f = Math.exp(-dt * c.v * .22); c.kx *= f; c.kz *= f; if (Math.abs(c.kx) + Math.abs(c.kz) < .02) c.kx = c.kz = 0; } }
/* make room for the player: over to the right for one coming fast from behind or towards us, stop before the line of one who crosses. Returns the free way */
function platz(c, fx, fz, dt, gap) { let z = 0, eng = 0; const D = X.DV; if (an() && Math.abs(D.y - c.y) < 3) { const v = Math.hypot(D.vx, D.vz), rx = D.x - c.x, rz = D.z - c.z; if (v > 5 && rx * rx + rz * rz < 14400) { const wx = D.vx / v, wz = D.vz / v, co = wx * fx + wz * fz, al = rx * fx + rz * fz, q = rz * fx - rx * fz;
      if (co > .7) { if (al < 0 && al > -(12 + v * 1.6) && (v > c.v + 2 || S.hupe === c) && Math.abs(q) < 4) z = 1; }
      else if (co < -.7) { if (al > 0 && al < 14 + (v + c.v) * 1.5 && Math.abs(q) < 4.5) { z = 1; if (Math.abs(q) < 1.9) gap = Math.min(gap, Math.max(5.5, al * .5)); } }
      else if (!c.siren) { const den = fx * wz - fz * wx, u = (rx * wz - rz * wx) / den, s = (rx * fz - rz * fx) / den; if (s > -2 && s < v * 2.6 && u > c.len / 2 + 2 && u < 6 + c.v * 2.4 && (c.v < 3 || Math.abs(s / v - u / c.v) < 1.6)) gap = Math.min(gap, u - c.len / 2 - 2); } }
    if (S.hupe === c) z = 1;
    /* nothing moves: everybody near who drives along or towards us goes right over to the side, over the kerb where no house stands - a lane opens in the middle */
    if (S.gasse > 0 && rx * rx + rz * rz < 1200 && Math.abs(Math.cos(D.h - c.h)) > .7 && !(X.buildingAt(c.x - fz * 3.2, c.z + fx * 3.2) || X.waterAt(c.x - fz * 3.2, c.z + fx * 3.2))) eng = 1; }
  const raum = eng && !c.job && !c.halt && !(c.pz > .05) ? 2.1 : z && !c.job && !c.halt && !c.ln && !(c.pz > .05) && !(c.ov > .1) ? Math.max(0, Math.min(1.6, (c.br || 0) / 2 - c.off - .6)) : 0; if (raum || c.wi) c.wi = (c.wi || 0) + Math.max(-1 * dt, Math.min(1.8 * dt, raum - (c.wi || 0))) * (raum > 1.6 || c.wi > 1.6 ? Math.min(1, .4 + c.v * .5) : Math.min(1, c.v / 3)); return gap; }
/* ---------- autopilot ---------- */
const W = []; let nW = 0;
const PL = [0, -.8, -1.6, -2.4, -3.3, .7, 1.4, -5, 2.6, -6.6];
/* everything on the way ahead, seen along the line: s metres ahead, q metres to the right of it, vs speed along it */
function sehen(A, Rt, n, sp, weit) { nW = 0; const D = X.DV, own = X.DRV.car.len / 2, dazu = (o, c, v, q) => { /* q: what is remembered about a bus or tram */ const dx = o.x - D.x, dz = o.z - D.z; if (dx * dx + dz * dz > (weit + 12) * (weit + 12) || Math.abs((o.y || 0) - D.y) > 3.5 && dx * dx + dz * dz < 1600) return; const m = c || q; if (m && m.geist > 0) return;
      let b = 1e9, bk = -1, bs = 0, acc = 0; for (let k = A.idx; k < n && acc < weit; k++) { const d = (Rt[k * 2] - o.x) ** 2 + (Rt[k * 2 + 1] - o.z) ** 2; if (d < b) { b = d; bk = k; bs = acc; } if (k < n - 1) acc += Math.hypot(Rt[k * 2 + 2] - Rt[k * 2], Rt[k * 2 + 3] - Rt[k * 2 + 1]); }
      if (bk < 0 || b > 400) return; const a = Math.max(0, bk - 1), e = Math.min(n - 1, bk + 1); let tx = Rt[e * 2] - Rt[a * 2], tz = Rt[e * 2 + 1] - Rt[a * 2 + 1]; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l; const rx = o.x - Rt[bk * 2], rz = o.z - Rt[bk * 2 + 1], w = W[nW] || (W[nW] = {}); nW++;
      const co = Math.sin(o.h) * tx + Math.cos(o.h) * tz, br = o.art ? .5 : breite(TR_V[o.type]) / 2; w.c = c; w.m = m; w.s = bs + rx * tx + rz * tz - A.vor; w.q = rz * tx - rx * tz; w.co = co; w.vs = v * co; w.vq = v * (Math.cos(o.h) * tx - Math.sin(o.h) * tz); const si = Math.sqrt(Math.max(0, 1 - co * co)); w.hl = o.len / 2 * Math.abs(co) + br * si; w.hb = br * Math.abs(co) + o.len / 2 * si; w.g = w.s - w.hl - own; };
  { const k = Math.min(n - 2, A.idx), tx = Rt[k * 2 + 2] - Rt[k * 2], tz = Rt[k * 2 + 3] - Rt[k * 2 + 1], l = Math.hypot(tx, tz) || 1; A.vor = ((D.x - Rt[k * 2]) * tx + (D.z - Rt[k * 2 + 1]) * tz) / l; A.quer = ((D.z - Rt[k * 2 + 1]) * tx - (D.x - Rt[k * 2]) * tz) / l; }
  if (TR.on) for (const c of TR.cars) dazu(c, c, c.v); if (window.OEPNV) for (const o of OEPNV.items) { const q = LIN.get(o.key + '|' + o.k); dazu(o, null, q ? q.v : 6, q); } if (window.HXSTADT && HXSTADT.fahrer) for (const o of HXSTADT.fahrer) if (o.x !== undefined) { if (o.geist > 0) o.geist -= A.dt || 0; dazu(o, null, o.v || 0, o); } /* Runde 735 (Trier, Passau, Zwickau): cyclist and car nose to nose waited for each other for good - after 4.5 s the car goes on, as with cars */ }
/* the speed that is safe o metres beside the line; ziel: about to go there (then nothing may be beside us) */
let wer = null;
function erlaubt(o, sp, BR, ziel, own) { let v = 99; wer = null; for (let i = 0; i < nW; i++) { const w = W[i]; if (w.s < -w.hl - own - 1) { /* someone faster from behind on the way over */ if (ziel && w.vs > sp + 2 && w.s > -30 && Math.abs(w.q - o) < w.hb + 1.1) return 0; continue; }
    if (!ziel && w.g < -.4) continue; /* already beside us and not touching: straight on is free */
    const b = w.hb + .95 + Math.min(.25, sp * .02); let e = 99;
    if (Math.abs(w.co) < .6 && Math.abs(w.vq) > 1.5) { const t = w.g > 0 ? w.g / Math.max(sp, 3) : 0, q = w.q + w.vq * t, q2 = w.q + w.vq * (t + .7); if (Math.min(q, q2) < o + b && Math.max(q, q2) > o - b) e = Math.sqrt(2 * BR * .45 * Math.max(0, w.g - 2)); }
    else if (Math.abs(w.q - o) < b) { if (w.g < .3 && ziel) return 0; if (w.vs < -1) { const t = Math.max(0, w.g) / (sp - w.vs); if (ziel || t < 1.8) e = ziel ? t < 2.6 ? 0 : 99 : Math.sqrt(2 * BR * .4 * Math.max(0, w.g / 2 - 1)); }
      else { const vs = Math.max(0, w.vs), g = w.g - 1.5 - vs * .25; e = g > 0 ? Math.sqrt(vs * vs + 2 * BR * .45 * g) : vs * .7; } }
    if (e < v) { v = e; wer = w; } } return v; }
function frei(A, Rt, n, o, sp) { if (!o) return true; if (!A.li) return false; const w = 14 + sp * 1.1; let acc = 0; for (let k = A.idx; k < n - 1 && acc < w; k++) { if (!(k < A.li.length) || o < A.li[k] || o > A.re[k]) return false; if (k % 2 === 0) { let tx = Rt[k * 2 + 2] - Rt[k * 2], tz = Rt[k * 2 + 3] - Rt[k * 2 + 1]; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l; const x = Rt[k * 2] - tz * o, z = Rt[k * 2 + 1] + tx * o, q = o < 0 ? -1.2 : 1.2; if (X.buildingAt(x - tz * q, z + tx * q) || X.parkedAt(x, z) || X.parkedAt(x - tz * q, z + tx * q)) return false; }
    acc += Math.hypot(Rt[k * 2 + 2] - Rt[k * 2], Rt[k * 2 + 3] - Rt[k * 2 + 1]); } return true; }
/* vt: the speed the autopilot wants; back: the speed the traffic allows. A.vo: metres it drives beside its line (left is negative) */
function auto(A, Rt, n, sp, vt, BR, dt) { S.hupe = null; if (!an() || n < 3 || S.brech) { A.vo = A.vz = 0; A.zu = null; return vt; } const own = X.DRV.car.len / 2; A.dt = dt; sehen(A, Rt, n, sp, Math.min(150, 30 + sp * 1.2 + sp * sp / BR)); A.vo = A.vo || 0; A.vz = A.vz || 0; if (!nW && !A.vo) { A.wt = 0; return vt; }
  const bei = A.quer, cur = Math.min(erlaubt(A.vz, sp, BR, false, own), 99), w1 = wer, eng = cur < vt - 1.5;
  A.vw = (A.vw || 0) - dt; if ((eng || A.vz) && A.vw <= 0) { A.vw = .12; let best = -99, bo = 0; for (const o of PL) { if (o && !frei(A, Rt, n, o, sp)) continue; const neu = Math.abs(o - bei) > .8, e = erlaubt(o, sp, BR, neu, own); let p = Math.min(vt, e) - Math.abs(o) * .35 + (o === A.vz ? 1.5 : 0); if (neu && e <= 0) p = -20; if (p > best) { best = p; bo = o; } }
    if (best > -20 || !frei(A, Rt, n, A.vz, sp)) A.vz = bo; }
  const r = Math.max(2.2, Math.min(6.5, sp * .28)) * dt; A.vo += Math.max(-r, Math.min(r, A.vz - A.vo));
  let e = erlaubt(bei, sp, BR, false, own), w = wer; if (Math.abs(A.vz - bei) > .8) { const f = erlaubt(A.vz, sp, BR, false, own); if (f < e) { e = f; w = wer; } }
  if (e < vt - 1.5 && w && (w.vs > -1 || sp < 1.5) /* Runde 734 (Trier): nose to nose with an oncoming bus the time never counted, both stood for good */) { A.wt = (A.wt || 0) + dt; if (A.wt > .7 && w.c) { S.hupe = w.c; } if (A.wt > 1 && sp < 4) S.gasse = 1.5; if (sp < 1.5 && A.wt > (w.c || w.m && w.m.art ? 4.5 : 10) /* Runde 718: a bus may be at its stop, but never blocks for good */) { const g = w.m || null; if (g) { g.geist = 2; S.n.geist++; A.wt = w.c || g.art ? 3 : 10; /* Runde 735 (Potsdam): a tram has several cars, the next one does not start the wait anew */ } } } else A.wt = Math.max(0, (A.wt || 0) - dt * 2);
  A.zu = e < 3 ? w : null; return Math.min(vt, e); }
function seite(A, Rt, k, n) { const o = A.vo || 0; if (!o) { A.ox = A.oz = 0; return; } const a = Math.max(0, k - 1), e = Math.min(n - 1, k + 1); let tx = Rt[e * 2] - Rt[a * 2], tz = Rt[e * 2 + 1] - Rt[a * 2 + 1]; const l = Math.hypot(tx, tz) || 1; A.ox = -tz / l * o; A.oz = tx / l * o; }
function wartet(A) { return !!(A.zu && an()); }
/* ---------- setting ---------- */
{ const box = document.querySelector('details.grp[data-g="fahren"] .grpb'); if (box) { const r = document.createElement('div'); r.className = 'row'; r.innerHTML = '<span>Fahrende Autos</span><select aria-label="Was beim Zusammenstoß mit fahrenden Autos passiert"><option value="ram">rammen</option><option value="schieb">nur wegschieben</option><option value="durch">keine Kollision (durchfahren)</option></select>';
    const s = r.querySelector('select'); s.value = S.art; s.addEventListener('change', () => { S.art = s.value; try { localStorage.setItem('hx.stoss', S.art); } catch (e) { } }); const p = box.querySelectorAll('.row'); if (p[1]) p[1].after(r); else box.appendChild(r);
    const h = document.createElement('label'); h.className = 'tog'; h.innerHTML = '<input type="checkbox" id="tBrech"> Autopilot bremst für niemanden (rammt Autos und Radfahrer aus dem Weg)'; const c = h.querySelector('input'); c.checked = S.brech; c.addEventListener('change', () => { S.brech = c.checked; try { localStorage.setItem('hx.brech', c.checked ? '1' : '0'); } catch (e) { } }); box.prepend(h); } }
})();
