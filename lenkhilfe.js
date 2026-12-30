/* Runde 560 (Nutzer: "einen Mechanismus, der, wenn man in einem Auto sitzt und selber lenkt, einen trotzdem so ein bisschen anhand der Splines
   lenkt oder führt, sodass man nicht aus Versehen immer wieder irgendwo gegenfährt, aber man trotzdem frei ausbrechen kann ... wenn man es extra
   provoziert" - "an- und ausschalten ... mit Reglern fein einstellen"): Lenkhilfe beim Selberfahren.
   - Fahrbahn: die nächste befahrbare Straßenlinie (dieselben Linien wie Autopilot und Verkehr), deren Richtung zur Fahrtrichtung passt
     (Einbahnstraßen und Richtungsfahrbahnen nur in ihrer Richtung).
   - Führung: ein Punkt voraus auf der Linie (6 m + 0,6 s Fahrt); auf Straßen mit Gegenverkehr die Mitte der rechten Hälfte, auf
     Richtungsfahrbahnen keine Querführung (die gewählte Spur bleibt), nur die Richtung. Am Fahrbahnrand drückt sie stärker zurück.
   - Stärke wächst mit dem Tempo (unter 3 m/s und rückwärts keine), eigene Lenkbewegung hat Vorrang (die Hilfe wirkt nur im Rest).
   - Ausbrechen: deutlich lenken (über die eingestellte Schwelle) oder 0,35 s gegen die Hilfe lenken - dann ist sie aus, bis man 1,2 s nicht
     lenkt und wieder ruhig in Fahrtrichtung einer Fahrbahn fährt. Abseits von Straßen wirkt sie nicht.
   - Einstellungen: hx.lenk = { on, k (Stärke), b (Schwelle zum Ausbrechen) }. */
(function () {
  const store = { get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } } };
  const S = Object.assign({ on: true, k: .8, b: .6 }, store.get('hx.lenk') || {});
  const C = 16, G = new Map(); let sig = '', tBuild = 0, free = false, tAgainst = 0, tCalm = 0;
  const wrap = a => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
  function build(tiles) { G.clear();
    for (const t of tiles.values()) for (const r of t.roads || []) { if (r.k !== 'm' && !(r.k === 't' && !r.rail)) continue; const p = r.p;
      for (let i = 0; i + 3 < p.length; i += 2) { const r0 = (r.w || 6) / 2 + 3;
        for (let gx = Math.floor((Math.min(p[i], p[i + 2]) - r0) / C); gx <= Math.floor((Math.max(p[i], p[i + 2]) + r0) / C); gx++)
          for (let gz = Math.floor((Math.min(p[i + 1], p[i + 3]) - r0) / C); gz <= Math.floor((Math.max(p[i + 1], p[i + 3]) + r0) / C); gz++) { const k = gx * 100003 + gz; let l = G.get(k); if (!l) G.set(k, l = []); l.push(r, i); } } } }
  /* nearest fitting line: [road, segment index, along (0..1), direction (+1 / -1), lateral offset (m, right positive)] */
  function find(x, z, h) { const l = G.get(Math.floor(x / C) * 100003 + Math.floor(z / C)); if (!l) return null; const fx = Math.sin(h), fz = Math.cos(h); let best = null, bs = Infinity;
    for (let j = 0; j < l.length; j += 2) { const r = l[j], i = l[j + 1], p = r.p, ex = p[i + 2] - p[i], ez = p[i + 3] - p[i + 1], L = Math.hypot(ex, ez); if (L < .1) continue;
      const ux = ex / L, uz = ez / L, t = Math.max(0, Math.min(L, (x - p[i]) * ux + (z - p[i + 1]) * uz)), dx = x - p[i] - ux * t, dz = z - p[i + 1] - uz * t, d = Math.hypot(dx, dz);
      if (d > (r.w || 6) / 2 + 2.5) continue; const c = fx * ux + fz * uz; if (r.o > 0 ? c < .3 : r.o < 0 ? c > -.3 : Math.abs(c) < .6) continue;
      const dir = c >= 0 ? 1 : -1, sc = d + (1 - Math.abs(c)) * 8; if (sc < bs) { bs = sc; const rx = -uz * dir, rz = ux * dir; /* right of the travel direction: (-fz, fx) */ best = [r, i, t / L, dir, dx * rx + dz * rz]; } }
    return best; }
  /* the point la metres ahead along the line from the found place, shifted sideways by off (right positive) */
  function ahead(f, la, off) { const [r, i0, u, dir] = f, p = r.p; let i = i0, x = p[i] + (p[i + 2] - p[i]) * u, z = p[i + 1] + (p[i + 3] - p[i + 1]) * u, left = la, ux = 0, uz = 0;
    while (true) { const j = dir > 0 ? i + 2 : i, ex = p[j] - x, ez = p[j + 1] - z, L = Math.hypot(ex, ez); if (L > 1e-3) { ux = ex / L; uz = ez / L; }
      if (L >= left) { x += ux * left; z += uz * left; break; } x = p[j]; z = p[j + 1]; left -= L; i += dir > 0 ? 2 : -2; if (i < 0 || i + 3 >= p.length) break; }
    return [x - uz * off, z + ux * off]; }
  function schritt(dt, st, vF, DV, tiles) {
    if (!S.on || !tiles || vF < 3) { tAgainst = 0; return st; }
    const now = performance.now(); if (now - tBuild > 1500) { tBuild = now; let s = tiles.size + ':'; for (const k of tiles.keys()) s += k + ','; if (s !== sig) { sig = s; build(tiles); } }
    const f = find(DV.x, DV.z, DV.h); if (!f) { tAgainst = 0; return st; }
    const r = f[0], w = r.w || 6, two = !r.o, lane = two ? (w >= 5 ? window.HX_WELT === 'cyber' ? 2.2 : Math.min(w / 4, 2.2) : 0) : f[4], la = 6 + vF * .6, P = ahead(f, la, lane);
    const err = wrap(Math.atan2(P[0] - DV.x, P[1] - DV.z) - DV.h), edge = Math.max(0, Math.abs(f[4]) - (w / 2 - 1)) * Math.sign(f[4]);
    let a = Math.max(-1, Math.min(1, err * 2.4 + edge * .25)); /* positive steering turns left (the world's yaw) */
    const user = Math.abs(st);
    if (free) { tCalm = user < .1 && Math.abs(err) < .25 ? tCalm + dt : 0; if (tCalm > 1.2) { free = false; tCalm = 0; } return st; }
    tAgainst = user > .4 && st * a < 0 ? tAgainst + dt : 0;
    if (user > S.b || tAgainst > .35) { free = true; tAgainst = 0; tCalm = 0; return st; }
    const k = S.k * Math.min(1, (vF - 3) / 7); return Math.max(-1, Math.min(1, st + (1 - user) * a * k)); }
  function setze(o) { Object.assign(S, o); store.set('hx.lenk', S); }
  window.HXLENK = { S, schritt, setze, frei: () => free };
  /* settings: Einstellungen > Fahren */
  const $ = id => document.getElementById(id), t = $('tLenk'), k = $('rLenkK'), b = $('rLenkB');
  if (t && k && b) { const lab = () => { $('rLenkKL').textContent = Math.round(S.k * 100) + ' %'; $('rLenkBL').textContent = Math.round(S.b * 100) + ' %'; k.disabled = b.disabled = !S.on; };
    t.checked = S.on; k.value = S.k; b.value = S.b; lab();
    t.addEventListener('change', () => { setze({ on: t.checked }); lab(); }); k.addEventListener('input', () => { setze({ k: +k.value }); lab(); }); b.addEventListener('input', () => { setze({ b: +b.value }); lab(); }); }
})();
