/* HoodExplorer – Mittelalter-Baukasten im Spiel (Runde 159).
   Gebäude entstehen per Seed aus wenigen Flächen; die Details sind Pixel-Texturen (ein Atlas, welten/mittel_atlas.png),
   Sticker (Fenster, Türen, Zinnen, Tor, Schilder) und Sprites (Fässer, Kisten, Heu). Entworfen in Blender
   (werkzeuge/blender/hx_lowpoly.py, hx_tex.py, hx_atlas.py), hier dieselben Regeln in three.js-Koordinaten:
   x rechts, y oben, Vorderseite +z (wie die Modelle des Workers). Ein Mesh je Kachel, ein Material für alles.
   Shader: Zelle des Atlas per Vertex-Attribut (aCell), Wiederholung per fract(), Alpha-Schnitt für Sticker,
   aGlow = leuchtet nachts (Fenster, Laternen, Esse). */
(() => {
  const B = window.HXBK; if (!B || window.HX_WELT !== 'mittel') return; const { FELL, pferd, reiter, rind } = B; let CELLS = null;
  /* Atlas aus Blender, dazu gemalte Zellen (Runde 696): Rauch, Feuer, Rad, Beete, Marktware, Wäsche */
  const ware = (cs, n) => m => { m.r(0, 9, m.w, 7, '#8a6238'); m.r(0, 12, m.w, 1, '#5f4022'); for (let i = 0; i < n; i++) { const x = 1 + m.z() * (m.w - 5), y = 2 + m.z() * 6, c = cs[(m.z() * cs.length) | 0]; m.r(x, y, 4, 4, c); m.p(x + 1, y, '#fff0d0'); } };
  const pick0 = (m, a) => a[(m.z() * a.length) | 0], aus = (m, c, f) => { m.r(1, 0, 16, 2, '#4a3322'); m.r(3, 2, 1, 2, '#6a6a70'); m.r(14, 2, 1, 2, '#6a6a70'); m.dreh(9, 12, 8, '#d8a83a'); m.dreh(9, 12, 7, c); f(); };
  Promise.all([new Promise((a, b) => { const i = new Image(); i.onload = () => a(i); i.onerror = b; HXBILD(i, 'welten/mittel_atlas.png?v=3'); }), fetch('welten/mittel_atlas.json?v=5').then(r => r.json())]).then(([im, alt]) => {
    B.male(im.width, im.height + 192, Object.assign({}, B.TEILE, { rauch: B.RAUCH, c: [4, 4, m => m.all('#ffffff')],
      giebel: [32, 56, m => { m.all('#efe2c4'); m.r(0, 0, 32, 4, '#7a5030'); m.r(0, 52, 32, 4, '#6a4428'); m.r(0, 26, 32, 4, '#7a5030'); m.r(14, 0, 4, 56, '#7a5030'); for (let i = 0; i < 24; i++) for (const d of [0, 1, 2]) { m.p(i * .58 + d, 28 + i, '#6a4428'); m.p(31 - i * .58 - d, 28 + i, '#6a4428'); } m.korn(.07); }],
      balken: [32, 8, m => { m.all('#3f2a1a'); m.r(0, 0, 32, 2, '#8a5c38'); for (let x = 1; x < 32; x += 8) { m.r(x, 2, 4, 5, '#a8744a'); m.r(x, 2, 1, 5, '#c08c5c'); m.r(x, 6, 4, 1, '#6a4428'); } }],
      arkade: [36, 48, m => { m.all('#8f8a94'); for (let x = 0; x < 36; x++) { const t = Math.round(12 - Math.sqrt(Math.max(0, 1 - ((x - 17.5) / 15) ** 2)) * 12); if (x > 2 && x < 33) { m.r(x, 3 + t, 1, 45, '#c9c2c8'); } if (x > 5 && x < 30) { const u = Math.round(10 - Math.sqrt(Math.max(0, 1 - ((x - 17.5) / 12) ** 2)) * 10); m.r(x, 7 + u, 1, 41 - u, '#2a2028'); } } m.l(13, 22, 10, 14, '#a8662c'); m.l(15, 24, 6, 9, '#e8a24a'); m.r(0, 40, 6, 8, '#a8a2aa'); m.r(30, 40, 6, 8, '#a8a2aa'); }],
      rose: [28, 28, m => { m.dreh(14, 14, 13, '#c9c2c8'); m.dreh(14, 14, 11, '#4a4450'); for (let a = 0; a < 8; a++) { const x = 14 + Math.cos(a * .785) * 7, y = 14 + Math.sin(a * .785) * 7; m.dreh(x | 0, y | 0, 2, ['#c8485a', '#4a8ac8', '#e8b83a', '#5aa86a'][a % 4], 191); } m.dreh(14, 14, 3, '#ffd98a', 191); }],
      efeu: [28, 40, m => { for (let i = 0; i < 230; i++) { const y = m.z() * 40, b = 5 + y * .22, x = 14 + (m.z() - .5) * 2 * b; m.r(x, y, 2, 2, pick0(m, ['#4f7a38', '#6a9a48', '#3a6030', '#86b25a'])); } }],
      aus0: [18, 22, m => aus(m, '#3f6a8a', () => { m.r(5, 9, 8, 7, '#e8c27a'); m.r(6, 8, 6, 1, '#fff0c0'); m.r(4, 11, 1, 3, '#a8743a'); m.r(13, 11, 1, 3, '#a8743a'); })], aus1: [18, 22, m => aus(m, '#8e2f3a', () => { m.r(6, 7, 6, 10, '#c9ced6'); m.r(4, 8, 10, 2, '#c9ced6'); m.r(8, 16, 2, 3, '#e8b83a'); })], aus2: [18, 22, m => aus(m, '#4f7a3a', () => { m.r(5, 14, 8, 3, '#f0e6cc'); m.r(12, 9, 2, 6, '#f0e6cc'); m.r(6, 7, 2, 7, '#f0e6cc'); })],
      planem: [16, 16, m => { m.all('#e8dcc0'); for (let x = 0; x < 16; x += 4) { m.r(x, 0, 1, 16, '#c8b896'); m.r(x + 1, 0, 1, 16, '#f6eed8'); } }],
      beet: [32, 32, m => { m.all('#6b4a2e'); for (let y = 2; y < 32; y += 6) { m.r(0, y + 3, 32, 2, '#573a22'); for (let x = 1; x < 32; x += 4) { const c = ['#5f8f3e', '#7fae4c', '#4c7a36', '#a4b84e'][(y / 6 | 0) % 4]; m.r(x, y, 3, 3, c); m.p(x + 1, y, '#b8d878'); } } }],
      obst: [28, 16, ware(['#c8342c', '#e07a2a', '#7fae3c', '#e8c23a'], 26)], brot: [28, 16, ware(['#c88a42', '#a8682c', '#e0ac62'], 18)], tuch: [28, 16, ware(['#8e2f3a', '#2f5a8a', '#d8a83a', '#5a7a3a'], 14)],
      flecht: [32, 20, m => { for (let x = 1; x < 32; x += 6) m.r(x, 0, 2, 20, '#6e4b2b'); for (let y = 5; y < 19; y += 3) for (let x = 0; x < 32; x++) m.p(x, y + ((x / 6 | 0) + y) % 2, '#9a7444'); }],
      wimpel: [64, 12, m => { m.r(0, 0, 64, 1, '#8a6238'); ['#c8342c', '#f0e6cc', '#2f5a8a', '#e8b83a'].forEach((c, i) => { for (const o of [0, 32]) for (let y = 0; y < 9; y++) m.r(o + i * 8 + 1 + (y >> 1), 1 + y, 7 - (y >> 1) * 2, 1, c); }); }]
    }), im, alt); CELLS = B.CELLS; });

  // ------------------------------------------------------------------ Bauteile
  const { rnd, pick } = B, ZIEGEL = ['#f0d8cc', '#e4c0ae', '#dcb0a0', '#ccb8ae', '#f0d0b0', '#c8a89a', '#dccec0'], PASTELL = ['#ffffff', '#fff6e4', '#ffe2b0', '#f8c8a8', '#dfe8c4', '#f0d0cc', '#cfe0ea', '#ffeab8', '#e8c890'];
  const FACH = ['fach_x', 'fach_k', 'fach_leer', 'fach_raute'], GLAS = ['fenster_teal_gruen', 'fenster_blau_rot', 'fenster_teal_blau'];
  function walls(k, w, d, y, h, r, stone, putz2, hz) { // hz (Runde 167): Hansestadt - Backstein statt Bruchstein, Fachwerk mit Backstein // vier Wände: Stein als eine Fläche je Seite, Fachwerk ein Viereck je Feld
    const P = [[-w / 2, d / 2], [w / 2, d / 2], [w / 2, -d / 2], [-w / 2, -d / 2]];
    for (let i = 0; i < 4; i++) { const a = P[i], c = P[(i + 1) % 4], L = Math.hypot(c[0] - a[0], c[1] - a[1]);
      if (stone) { k.wall(a, c, y, h, hz ? 'backstein' : 'stein', hz ? [1.6, 1.6] : [3.2, 3.2]); continue; }
      const n = Math.max(1, Math.round(L / 1.6));
      for (let j = 0; j < n; j++) k.wall([a[0] + (c[0] - a[0]) * j / n, a[1] + (c[1] - a[1]) * j / n], [a[0] + (c[0] - a[0]) * (j + 1) / n, a[1] + (c[1] - a[1]) * (j + 1) / n], y, h,
        hz ? pick(r, ['fachbs_x', 'fachbs_k', 'fachbs_leer']) : putz2 ? pick(r, ['fach2_x', 'fach2_leer']) : pick(r, FACH)); }
  }
  /* Runde 164 (phone test: gaps between roof and wall): the roof planes run exactly through the top edge of the long walls and
     the ridge - the eaves hang below the wall top - so the gable triangle (wall top → ridge) closes against the roof */
  function roof(k, w, d, h, y, tex, over = .35, gi, df) { const ton = k.ton; k.farbe(df); // Satteldach, First entlang x; Giebel, Windbretter mit hochgebogenen Enden
    const L = w + over * 2, S = d / 2 + over, ye = y - h * over / (d / 2), sl = Math.hypot(S, h + y - ye);
    for (const sd of [-1, 1]) k.poly([[-L / 2, ye, sd * S], [L / 2, ye, sd * S], [L / 2, y + h, 0], [-L / 2, y + h, 0]], [[0, 0], [L / 1.6, 0], [L / 1.6, sl / 1.6], [0, sl / 1.6]], tex);
    k.farbe('#a8907c'); for (const sd of [-1, 1]) k.poly([[-L / 2, y + h - .16, sd * .24], [L / 2, y + h - .16, sd * .24], [L / 2, y + h + .1, 0], [-L / 2, y + h + .1, 0]], [[0, .1], [L / 1.6, .1], [L / 1.6, .3], [0, .3]], tex); // Firstziegel
    for (const e of [-1, 1]) { const x = e * w / 2; k.ton = gi && gi !== 'b' ? gi : ton;
      k.poly([[x, y, -d / 2], [x, y, d / 2], [x, y + h, 0]], [[0, 0], [d / 1.6, 0], [d / 3.2, h / (gi ? 2.8 : 1.6)]], gi === 'b' ? 'fachbs_leer' : gi ? 'giebel' : 'putz'); k.farbe(); // Runde 696: half-timbered gable (or plaster), apex = ridge
      if (gi && d > 5) { k.push(x, y + .25, 0, e * Math.PI / 2); k.sticker('fenster_licht', 0, 0, 0, 0, 1.2, .8, .05, 1); k.pop(); }
      const xb = e * (L / 2 + .02);
      for (const sd of [-1, 1]) { const z0 = sd * (S + .02);
        k.poly([[xb, ye - .02, z0], [xb, y + h, 0], [xb, y + h + .18, 0], [xb, ye + .16, z0]], [[0, 0], [1, 0], [1, 1], [0, 1]], 'c_holz_d'); // slim brown boards
        k.poly([[xb, ye - .02, z0], [xb, ye + .16, z0 + sd * .2], [xb, ye + .32, z0 + sd * .2], [xb, ye + .16, z0]], [[0, 0], [1, 0], [1, 1], [0, 1]], 'c_holz_d');
        k.poly([[xb, y + h, 0], [xb, y + h + .25, -sd * .22], [xb, y + h + .41, -sd * .22], [xb, y + h + .18, 0]], [[0, 0], [1, 0], [1, 1], [0, 1]], 'c_holz_d'); } }
  }
  const ROOFS = ['dach_rot', 'dach_rot', 'dach_braun', 'dach_schiefer', 'dach_rot3'], RED = ['dach_rot', 'dach_rot2', 'dach_rot3'];
  const V4 = [[.002, .002], [.998, .002], [.998, .998], [.002, .998]];
  /* Gaube auf der Dachfläche: Front bei z, Dach läuft nach hinten in die Schräge */
  function gaube(k, x, y, z, b, tief, tex, ton, licht) { const h = 1.25, g = .75; k.farbe('#e8d8bc'); k.poly([[x - b / 2, y, z], [x + b / 2, y, z], [x + b / 2, y + h, z], [x, y + h + g, z], [x - b / 2, y + h, z]], [[0, 0], [1, 0], [1, .5], [.5, .9], [0, .5]], 'putz'); for (const e of [-1, 1]) k.poly([[x + e * b / 2, y, z], [x + e * b / 2, y + h, z], [x + e * b / 2, y + h, z - tief]], [[0, 0], [0, .6], [.9, .6]], 'putz'); k.farbe(ton); for (const e of [-1, 1]) k.poly([[x + e * (b / 2 + .22), y + h - .2, z + .25], [x, y + h + g + .05, z + .25], [x, y + h + g + .05, z - tief - .5], [x + e * (b / 2 + .22), y + h - .2, z - tief]], [[0, 0], [0, .8], [1.4, .8], [1.2, 0]], tex); k.farbe(); k.sticker(licht ? 'fenster_licht' : 'fenster_teal_gruen', x, y + .3, z, 0, b * .82, .82, .04, licht ? 1 : 0); }
  function house(k, o) { // o: {w, d, fl, seed, kind, roofs, sign}; Runde 697: Giebel oder Traufe zur Straße, Gauben, Erker, Aufzug, etwas schief
    const r = rnd(o.seed), w = o.w, d = o.d, fl = o.fl, fh = 2.8, tex = pick(r, o.roofs || (o.hz ? RED : ROOFS)), putz2 = r() < .35, glas = pick(r, GLAS), kind = o.kind || 'haus', ton = rnd(o.seed + 77), pu = o.hz ? '#ffffff' : pick(ton, PASTELL), zg = pick(ton, ZIEGEL), art = rnd(o.seed + 311);
    const quer = kind === 'haus' && art() < .5, jet = kind === 'haus' ? .5 * (fl - 1) : 0; let y = 0, ww = w - jet, dd = d - jet; // Runde 164: the top floor ends at the collision edge (camera did not clip into overhangs)
    if (kind === 'haus' && !o.hz) { const a = art() * 6.28, q = .012 + art() * .018; k.sh = [Math.cos(a) * q, Math.sin(a) * q]; } // alte Häuser lehnen sich
    for (let f = 0; f < fl; f++) {
      const stone = f === 0 && (r() < .55 || kind === 'turm' || kind === 'rathaus' || kind === 'taverne');
      if (!stone) k.farbe(pu); walls(k, ww, dd, y, fh, r, stone || (o.hz && f === 0), putz2, o.hz); k.farbe();
      if (kind === 'rathaus' && f === 0) { const n = 5; for (let i = 0; i < n; i++) k.sticker('arkade', -ww / 2 + ww * (i + .5) / n, 0, dd / 2, 0, ww / n - .05, 2.75, .05); }
      else { const nb = Math.max(1, Math.round(ww / 1.6));
        for (let i = 0; i < nb; i++) { const u = -ww / 2 + ww * (i + .5) / nb;
          if (f === 0 && i === Math.floor(nb / 2)) { k.sticker(stone ? 'tuer' : 'tuer_holz', u, y, dd / 2, 0); continue; }
          if (r() < .8) { const n = pick(r, [glas, glas, 'fenster_zu', 'fenster_blumen', 'fenster_licht']); k.sticker(n, u, y + .7, dd / 2, 0, Math.min(1.5, ww / nb - .1), Math.min(1.5, ww / nb - .1) * 2 / 3, .04, n === 'fenster_licht' ? 1 : 0); } } } // Runde 164: window incl. shutters fits its bay
      for (const [rot, px, pz, L] of [[Math.PI, 0, -dd / 2, ww], [-Math.PI / 2, -ww / 2, 0, dd], [Math.PI / 2, ww / 2, 0, dd]]) {
        const n = Math.max(1, Math.round(L / 1.6));
        for (let i = 0; i < n; i++) if (r() < .42) { const u = -L / 2 + L * (i + .5) / n, nm = pick(r, [glas, 'fenster_zu', 'fenster_licht']);
          const sw = Math.min(1.5, L / n - .1); k.push(px, 0, pz, rot); k.sticker(nm, u, y + .7, 0, 0, sw, sw * 2 / 3, .04, nm === 'fenster_licht' ? 1 : 0); k.pop(); } }
      y += fh;
      if (f < fl - 1 && kind === 'haus') { ww += .5; dd += .5; k.poly([[-ww / 2, y, dd / 2], [ww / 2, y, dd / 2], [ww / 2, y, -dd / 2], [-ww / 2, y, -dd / 2]], [[0, 0], [1, 0], [1, 1], [0, 1]], 'c_balken'); // closed underside of the jetty
        for (const [a, b] of [[[-ww / 2, dd / 2 + .03], [ww / 2, dd / 2 + .03]], [[ww / 2 + .03, dd / 2], [ww / 2 + .03, -dd / 2]], [[-ww / 2 - .03, -dd / 2], [-ww / 2 - .03, dd / 2]]]) k.wall(a, b, y - .12, .4, 'balken', [1.6, .4]); } // Balkenköpfe unter dem Überhang
    }
    if (kind === 'turm') k.cone(ww * .78, ww * 1.3, 0, y, 0, 4, tex, Math.PI / 4);
    else { k.farbe(pu); const gt = k.ton, G = kind === 'rathaus' ? null : o.hz ? 'b' : gt, L = quer ? dd : ww, S = quer ? ww : dd, h = quer ? Math.min(6.2, ww * (.62 + art() * .14)) : Math.max(2.6, dd * .44); k.push(0, 0, 0, quer ? Math.PI / 2 : 0); roof(k, L, S, h, y, tex, .35, G, zg); k.pop();
      if (quer) { // Giebel zur Straße: Fenster im Dach, Aufzugsbalken
        const zf = dd / 2 + .06; k.farbe(); const li = art() < .5; k.sticker(li ? 'fenster_licht' : glas, 0, y + h * .42, zf, 0, 1.3, .87, .06, li ? 1 : 0); for (const e of [-1, 1]) if (ww > 7.5) k.sticker(art() < .4 ? 'fenster_licht' : glas, e * ww * .2, y + .35, zf, 0, 1.25, .83, .06, 0);
        if (art() < .45) { k.box(.18, 1.5, .18, 0, y + h * .8, dd / 2 + .5, 'c_holz_d'); k.box(.05, .05, h * .4, 0, y + h * .4, dd / 2 + 1.1, 'c_holz', null, false); k.kiste(0, y + h * .3, dd / 2 + 1.1, .5); }
        if (o.hz) { k.farbe('#ffffff'); const n = 4, P = [[-ww / 2 - .1, y - .1], [ww / 2 + .1, y - .1]], q = []; for (let i = 0; i < n; i++) { const x = (ww / 2 + .1) * (1 - i / n), y1 = y + (i + 1) * (h + .5) / n; q.push([x, y1 - (i ? 0 : 0)], [(ww / 2 + .1) * (1 - (i + 1) / n), y1]); } const pf = [...P, ...q, ...q.slice(0, -1).reverse().map(a => [-a[0], a[1]])]; for (const z of [dd / 2 + .1, dd / 2 - .25]) k.poly([[0, y + h * .3, z], ...pf.map(a => [a[0], a[1], z]), [pf[0][0], pf[0][1], z]], [[ww / 3.2, h * .19], ...pf.map(a => [(a[0] + ww / 2 + .1) / 1.6, Math.max(0, a[1] - y + .1) / 1.6]), [0, 0]], 'backstein'); for (let i = 0; i < pf.length - 1; i++) { const a = pf[i + 1], b = pf[(i + 2) % pf.length]; if (Math.abs(a[1] - b[1]) > .01 || i === pf.length - 2) continue; k.farbe('#e8d8cc'); k.poly([[a[0], a[1], dd / 2 + .16], [b[0], b[1], dd / 2 + .16], [b[0], b[1], dd / 2 - .32], [a[0], a[1], dd / 2 - .32]], V4, 'c_stein'); } k.farbe(); k.sticker('fenster_licht', 0, y + h * .42, dd / 2 + .1, 0, 1.3, .87, .06, 1); } } // Treppengiebel der Hansestadt
      else if (kind !== 'rathaus' && art() < .75) { const n = ww > 9 ? 2 : 1 + (art() * 2 | 0), t = .3, z0 = dd / 2 * (1 - t) - .05, yy = y + h * t - .25; for (let i = 0; i < n; i++) gaube(k, n > 1 ? (i ? 1 : -1) * ww * .24 : (art() - .5) * ww * .3, yy, z0, 1.5, 1.5 / (h / (dd / 2)), tex, zg, art() < .5); }
      if (kind === 'haus' && fl > 1 && !o.sign && art() < .3) { const u = (art() < .5 ? -1 : 1) * ww * .28, yy = y - 2.6; k.farbe(pu); k.loft([[yy, dd / 2 - .05, yy, dd / 2 + .15, .4, .3], [yy + .5, dd / 2 - .05, yy + .5, dd / 2 + .8, 1.9, 1.3]], u, 'c_holz', false, false); const E = [[u - .95, dd / 2], [u - .65, dd / 2 + .8], [u + .65, dd / 2 + .8], [u + .95, dd / 2]]; for (let i = 0; i < 3; i++) k.wall(E[i], E[i + 1], yy + .5, 1.8, 'fach_leer', [1.6, 2.8]); k.farbe(zg); for (let i = 0; i < 3; i++) { const e = E[i], f = E[i + 1]; k.poly([[e[0] * 1.02 - u * .02, yy + 2.2, e[1] + .12], [f[0] * 1.02 - u * .02, yy + 2.2, f[1] + .12], [u, yy + 3.5, dd / 2 - .1]], [[0, 0], [.8, 0], [.4, 1]], tex); } k.farbe(); k.sticker('fenster_licht', u, yy + .95, dd / 2 + .8, 0, 1.2, .8, .04, 1); } // Erker
      k.farbe('#d8ccc8'); const cx = quer ? (r() < .5 ? -1 : 1) * ww * .2 : ww * .27 * (r() < .5 ? -1 : 1), cz = -dd * .2, cy = y + h * (quer ? .5 : .5), ch = h * .5 + 1.1; k.box(.85, .85, ch, cx, cy, cz, 'stein', [3.2, 3.2], false); k.box(1.1, 1.1, .25, cx, cy + ch, cz, 'c_ziegel'); k.farbe(); if (ton() < .45) k.rauch(cx, cy + ch + .8, cz, 3, .6);
      if (kind === 'haus') { const q = ton(); if (q < .2) k.fass(ww * .34, 0, dd / 2 + .7); else if (q < .35) { k.kiste(ww * .32, 0, dd / 2 + .7, .9, .2); k.sprite('blumen', ww * .32, .8, dd / 2 + .7, .9); } else if (q < .5) k.sprite('blumen', -ww * .36, 0, dd / 2 + .5, 1.5); else if (q < .62) k.haufen(-ww * .32, 0, dd / 2 + .8, .7, .7); if (art() < .28) { const e = art() < .5 ? -1 : 1; k.push(e * ww / 2, 0, 0, e * Math.PI / 2); k.sticker('efeu', 0, 0, 0, 0, 3.6, 5, .1); k.pop(); } } }
    if (kind === 'rathaus') { // Zwerchgiebel mit Uhr, Dachreiter
      const zf = dd / 2 + .12, b = 6, G = [[-b / 2, 0], [b / 2, 0], [b / 2, 1.6], [b * .34, 1.6], [b * .34, 2.9], [b * .18, 2.9], [b * .18, 4.1], [-b * .18, 4.1], [-b * .18, 2.9], [-b * .34, 2.9], [-b * .34, 1.6], [-b / 2, 1.6]]; k.farbe(pu); k.poly([[0, y + 1, zf], ...G.map(q => [q[0], y + q[1], zf]), [G[0][0], y, zf]], [[b / 3.2, .5], ...G.map(q => [(q[0] + b / 2) / 1.6, q[1] / 1.6]), [0, 0]], 'putz'); k.farbe('#d8ccc8'); for (const [e, y0] of [[.42, 1.6], [.26, 2.9]]) for (const q of [-1, 1]) k.box(b * .18, .5, .16, q * b * e, y + y0, zf - .15, 'c_stein'); k.box(b * .4, .5, .16, 0, y + 4.1, zf - .15, 'c_stein'); k.farbe(zg); for (const e of [-1, 1]) k.poly([[e * b / 2, y, zf - .1], [e * b * .1, y + 3.8, zf - .1], [e * b * .1, y + 3.8, zf - dd * .36], [e * b / 2, y, zf - .4]], [[0, 0], [0, 2.4], [3, 2.4], [.2, 0]], tex);
      k.farbe(); k.sticker('uhr', 0, y + 2.2, zf, 0, 1.5, 1.5); for (const e of [-1, 1]) k.sticker('fenster_licht', e * 1.3, y + .5, zf, 0, 1.4, .95, .04, 1); const ty = y + dd * .44; k.box(1.7, 1.7, 2.6, 0, ty - 1, -.4, 'putz', [1.6, 1.6], false); k.farbe('#6a5a50'); k.cone(1.45, 3.4, 0, ty + 1.6, -.4, 4, 'dach_schiefer', Math.PI / 4); k.farbe(); k.sticker('fenster_bogen_licht', 0, ty + .1, .45, 0, .7, 1.2, .04, 1); k.farbe('#e8b83a'); k.box(.1, .1, 1, 0, ty + 4.9, -.4, 'c'); k.farbe(); for (const e of [-1, 1]) k.sticker('banner', e * ww * .4, 3.2, dd / 2, 0, 1, 2.4, .08); }
    if (r() < .6) k.sticker('laterne', -ww / 4, 2.0, dd / 2, 0, 0, 0, .1, 1);
    if (o.sign) { k.sticker('c_holz_d', 0, fh - .55, dd / 2, 0, Math.min(ww - 1.2, 4.4), .8, .07); const u = ww * .36; k.box(.1, 1.3, .1, u, 2.75, dd / 2 + .6, 'c_holz_d'); k.sticker('aus' + (o.seed % 3), u, 1.65, dd / 2 + .75, Math.PI / 2, .95, 1.1, 0); } // Brett hinter dem Schildtext, Ausleger
    if (kind === 'taverne') { k.sticker('schild_krug', ww * .32, 2.1, dd / 2, 0, 0, 0, .5); k.fass(-ww / 2 + .7, 0, dd / 2 + .6); k.fass(-ww / 2 + 1.5, 0, dd / 2 + .6); k.fass(-ww / 2 + 1.1, .95, dd / 2 + .6, .9); k.farbe('#9a6a40'); k.box(1.9, .8, .1, ww * .25, .75, dd / 2 + 1.9, 'c'); for (const e of [-1, 1]) { k.box(1.9, .3, .08, ww * .25, .42, dd / 2 + 1.9 + e * .75, 'c'); k.box(.12, .7, .75, ww * .25 + e * .7, 0, dd / 2 + 1.9, 'c', null, false); } k.farbe(); }
    k.sh = null;
  }
  function castle(k, seed) { // passt zur Kollision des Workers (Mauern ±17, Türme an den Ecken, Torbau vorn, Bergfried, Palas)
    const r = rnd(seed);
    k.box(42, 42, 30.4, 0, -30, 0, 'stein', [3.2, 3.2], false);                         // Felssockel bis in den Hang
    k.poly([[-17, .41, 17], [17, .41, 17], [17, .41, -17], [-17, .41, -17]], [[0, 0], [34 / 1.6, 0], [34 / 1.6, 34 / 1.6], [0, 34 / 1.6]], 'pflaster');
    const H = 9, seg = (a, b) => { k.wall(a, b, .4, H, 'stein', [3.2, 3.2]); const L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.floor(L / 1.6), ang = Math.atan2(b[0] - a[0], b[1] - a[1]) - Math.PI / 2;
      for (let i = 0; i < n; i++) { const u = (i + .5) / n; k.sticker('zinnen', a[0] + (b[0] - a[0]) * u, .4 + H, a[1] + (b[1] - a[1]) * u, ang, 1.6, 1.0, 0); } };
    // Außenseiten (im Uhrzeigersinn von vorn links), Innenseiten und Wehrgang
    seg([-17, 17], [-2.4, 17]); seg([2.4, 17], [17, 17]); seg([17, 17], [17, -17]); seg([17, -17], [-17, -17]); seg([-17, -17], [-17, 17]);
    for (const [a, b] of [[[-15, 15], [-15, -15]], [[-15, -15], [15, -15]], [[15, -15], [15, 15]], [[15, 15], [2.4, 15]], [[-2.4, 15], [-15, 15]]]) k.wall(a, b, .4, H - .3, 'stein', [3.2, 3.2]);
    for (const [x0, z0, x1, z1] of [[-17, -17, 17, -15], [15, -17, 17, 17], [-17, -17, -15, 17], [-17, 15, -2.4, 17], [2.4, 15, 17, 17]]) k.poly([[x0, H + .1, z1], [x1, H + .1, z1], [x1, H + .1, z0], [x0, H + .1, z0]], [[0, 0], [1, 0], [1, 1], [0, 1]], 'c_stein');
    for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { const cx = sx * 17, cz = sz * 17;
      k.prism(3.4, 14, cx, .4, cz, 8, 'stein_turm'); k.cone(3.9, 7, cx, 14.4, cz, 8, pick(r, RED), Math.PI / 8);
      for (let j = 0; j < 2; j++) { const a = Math.atan2(sz, sx) + (j - .5) * .9; k.sticker(j ? 'fenster_bogen_licht' : 'fenster_bogen', cx + Math.cos(a) * 3.35, 6 + j * 3, cz + Math.sin(a) * 3.35, Math.atan2(Math.cos(a), Math.sin(a)), 0, 0, .06, j); } }
    // Torbau: zwei Blöcke und Sturz, Tor-Sticker, Banner, Zinnen, kleine Kegel
    k.box(3.6, 5.5, 12.6, -4.2, .4, 15.75, 'stein_turm', [3.2, 3.2]); k.box(3.6, 5.5, 12.6, 4.2, .4, 15.75, 'stein_turm', [3.2, 3.2]); k.box(4.8, 5.5, 5.6, 0, 7.4, 15.75, 'stein_turm', [3.2, 3.2]);
    k.sticker('tor', 0, .4, 18.5, 0, 4.8, 7.0, .03);
    for (const sx of [-4.2, 4.2]) { k.sticker('banner', sx, 5, 18.5, 0, 0, 0, .08); k.cone(1.6, 3.4, sx, 13, 15.75, 8, pick(r, RED)); }
    for (let i = 0; i < 4; i++) k.sticker('zinnen', -2.4 + i * 1.6, 13, 18.5, 0, 1.6, 1, 0);
    // Bergfried
    k.box(9, 9, 24, -5.5, .4, -7.5, 'stein_turm', [3.2, 3.2], false);
    for (let s = 0; s < 4; s++) { k.push(-5.5, 0, -7.5, s * Math.PI / 2); for (let i = 0; i < 5; i++) k.sticker('zinnen', -3.6 + i * 1.8, 24.4, 4.5, 0, 1.8, 1, 0);
      k.sticker(s % 2 ? 'fenster_bogen_licht' : 'fenster_bogen', 0, 14, 4.5, 0, 0, 0, .05, s % 2); k.sticker('fenster_bogen', 0, 19, 4.5, 0); k.pop(); }
    k.cone(5.6, 8, -5.5, 24.4, -7.5, 4, 'dach_rot2', Math.PI / 4); k.sticker('banner', -5.5, 16, -3, 0, 0, 0, .08);
    // Palas (Fachwerk auf Steinsockel), Schuppen, Fässer
    k.push(8, .4, -5, 0); house(k, { w: 10, d: 16, fl: 3, seed: seed + 4, kind: 'rathaus', roofs: RED }); k.pop();
    k.box(7, 6, 3.6, -9.5, .4, 9, 'bretter', [1.6, 1.6], false); k.poly([[-13.2, 4.4, 12.2], [-5.8, 4.4, 12.2], [-5.8, 3.4, 5.8], [-13.2, 3.4, 5.8]].map(p => [p[0], p[1], p[2]]), [[0, 0], [4.6, 0], [4.6, 4], [0, 4]], 'dach_braun');
    for (let i = 0; i < 3; i++) k.fass(9 + i * .9, .4, 12); k.kiste(7, .4, 12.5); k.haufen(-11, .4, 4, (.5) * .95, (.5) * 1.1);
  }

  function church(k, seed, hz) { // Schiff 9 × 16, Westturm vorn (+z), Bogenfenster leuchten nachts; hz: Backsteingotik mit Kupferhelm
    const L = 16, W = 9, H = 7, ST = hz ? 'backstein' : 'stein', TT = hz ? 'backstein' : 'stein_turm', RF = hz ? 'dach_rot2' : 'dach_schiefer', SP = hz ? 'dach_kupfer' : 'dach_schiefer', RP = hz ? [1.6, 1.6] : [3.2, 3.2];
    k.box(W, L, H, 0, 0, 0, ST, RP, false);
    k.push(0, 0, 0, Math.PI / 2); roof(k, L, W, 5, H, RF); k.pop();
    for (const z of [-4.5, -1.5, 1.5, 4.5]) for (const s of [-1, 1]) { k.push(s * W / 2, 0, z, s * Math.PI / 2); k.sticker('fenster_bogen_licht', 0, 2.6, 0, 0, 0, 0, .05, 1); k.pop(); }
    k.farbe('#ece6ea'); for (const e of [-1, 1]) for (let i = 0; i < 4; i++) { const z = -L / 2 + 1 + i * (L - 2) / 3; k.box(1.0, .8, H * .55, e * (W / 2 + .45), 0, z, ST, [3.2, 3.2], false); k.poly([[e * (W / 2 + .95), H * .55, z - .4], [e * (W / 2 + .95), H * .55, z + .4], [e * W / 2, H * .85, z + .4], [e * W / 2, H * .85, z - .4]], V4, 'c_stein'); for (const q of [-.4, .4]) k.poly([[e * (W / 2 + .95), H * .55, z + q], [e * W / 2, H * .55, z + q], [e * W / 2, H * .85, z + q]], [[0, 0], [.3, 0], [.3, .6]], ST); } k.farbe();
    const T = 5.4, tz = L / 2 + T / 2; k.farbe('#d8d0d6'); for (const y of [6.4, hz ? 15 : 12]) k.box(T + .3, T + .3, .35, 0, y, tz, 'c_stein'); k.farbe(); k.sticker('rose', 0, 6.9, tz + T / 2, 0, 2.4, 2.4, .06);
    const TH = hz ? 22 : 17; k.box(T, T, TH, 0, 0, tz, TT, RP, false); k.cone(T * .74, hz ? 15 : 11, 0, TH, tz, hz ? 8 : 4, SP, Math.PI / 4);
    k.sticker('tuer', 0, 0, tz + T / 2, 0); k.sticker('uhr', 0, 10, tz + T / 2, 0, 1.4, 1.4); k.sticker('fenster_bogen', 0, 13, tz + T / 2, 0);
    for (const s of [1, 2, 3]) { k.push(0, 0, tz, s * Math.PI / 2); k.sticker('fenster_bogen', 0, 13, T / 2, 0); k.pop(); }
  }
  function well(k) { k.prism(1.6, .9, 0, 0, 0, 8, 'stein'); k.poly([...Array(8)].map((_, i) => [Math.cos(i / 8 * 6.283) * 1.5, .85, Math.sin(i / 8 * 6.283) * 1.5]), [...Array(8)].map(() => [.5, .5]), 'c_wasser');
    for (const s of [-1, 1]) k.box(.25, .25, 3, s * 1.3, 0, 0, 'c_holz_d'); k.farbe('#c8a48c'); const zt = '#c8a090'; k.farbe(); roof(k, 3.2, 2.2, 1.2, 3, 'dach_rot3', .25, null, zt); k.farbe('#6e4b2b'); k.box(2.5, .16, .16, 0, 2.35, 0, 'c'); k.box(.05, .05, .9, 0, 1.5, 0, 'c', null, false); k.farbe(); k.fass(0, 1.1, 0, .45); k.farbe('#c9c2c8'); k.prism(1.75, .14, 0, .82, 0, 8, 'c_stein'); k.farbe(); }
  function stall(k, seed) { const r = rnd(seed), cs = pick(r, [['c_rot', 'c_weiss'], ['c_blau', 'c_weiss'], ['c_gruen', 'c_creme'], ['c_gold', 'c_rot']]);
    k.box(3, 1.3, .9, 0, 0, 0, 'bretter_holz', [1.6, 1.6]);
    for (let i = 0; i < 6; i++) { const u0 = -1.6 + i * 3.2 / 6; k.poly([[u0, 2.4, 1.0], [u0 + 3.2 / 6, 2.4, 1.0], [u0 + 3.2 / 6, 2.9, -.8], [u0, 2.9, -.8]], [[0, 0], [1, 0], [1, 1], [0, 1]], cs[i % 2]); }
    for (const sx of [-1.45, 1.45]) k.box(.12, .12, 2.6, sx, 0, .6, 'c_holz_d', null, false);
    const wa = pick(r, ['obst', 'obst', 'brot', 'tuch']); for (const x of [-.75, .75]) k.sticker(wa, x, .9, .42, 0, 1.4, .8, 0); if (r() < .5) k.kiste(1.95, 0, .3, .9, .2); else k.fass(1.95, 0, .3, .9); k.farbe('#a8744a'); k.box(2.8, .5, .35, 0, 0, -1.4, 'c'); k.farbe(); k.sticker('wimpel', 0, 2.05, 1.02, 0, 3.2, .4, 0); }

  // ------------------------------------------------------------------ Runde 160: Mühlen und Höfe
  function spinOn(k, x, y, z, code) { const W = k.P(x, y, z), ry = k.T[k.T.length - 1][3]; k.spin = [W[0], W[1], W[2], code + ((ry % 6.2832) + 6.2832) % 6.2832]; }
  function windmill(k, seed) { // Turmwindmühle: Steinsockel, Putzturm (8 Seiten), Holzkappe, Flügelkreuz als EIN Sticker, dreht sich
    k.prism(3.5, .9, 0, 0, 0, 8, 'stein'); k.prism(3.2, 9.5, 0, .9, 0, 8, 'putz', [1.6, 1.6]); k.cone(3.6, 4.0, 0, 10.4, 0, 8, 'dach_braun', Math.PI / 8);
    k.farbe('#8a6238'); k.prism(4.3, .22, 0, 3.6, 0, 8, 'c', [3.2, 3.2]); k.poly([...Array(8)].map((_, i) => [Math.cos(i / 8 * 6.2832) * 4.3, 3.82, Math.sin(i / 8 * 6.2832) * 4.3]), [...Array(8)].map(() => [.5, .5]), 'c'); for (let i = 0; i < 8; i++) { const a = i / 8 * 6.2832, b = (i + 1) / 8 * 6.2832; k.box(.12, .12, 1, Math.cos(a) * 4.2, 3.8, Math.sin(a) * 4.2, 'c', null, false); k.wall([Math.cos(a) * 4.2, Math.sin(a) * 4.2], [Math.cos(b) * 4.2, Math.sin(b) * 4.2], 4.6, .14, 'c'); } k.farbe();
    k.sticker('tuer_holz', 0, .9, 3.0, 0); k.sticker('fenster_licht', .9, 5.5, 2.95, .2, 0, 0, .04, 1); k.sticker('fenster_teal_gruen', -.6, 8, 2.9, -.15);
    spinOn(k, 0, 11.4, 3.5, 10); k.sticker('fluegel', 0, 2.9, 3.5, 0, 17, 17, 0); k.spin = [0, 0, 0, 0];
    for (let i = 0; i < 3; i++) k.haufen(-2.2 + i * .9, 0, 4.4, (.35) * .95, (.35) * 1.1);
  }
  function watermill(k, seed) { // Fachwerkhaus, Wasserrad vor der Wasserseite (+z), halb im Wasser, dreht sich
    house(k, { w: 8, d: 9, fl: 2, seed, kind: 'haus' });
    spinOn(k, 2.2, 1.6, 5.6, 100); k.sticker('wasserrad', 2.2, -1.6, 5.6, 0, 6.4, 6.4, 0); k.spin = [0, 0, 0, 0];
    for (const x of [.4, 4.0]) k.box(.25, .25, 2.4, x, -.6, 5.6, 'c_holz_d', null, false);
    for (let i = 0; i < 3; i++) k.kiste(-3 + i * .9, 0, 5.2);
  }
  function fence(k, a, b) { // zwei Latten als flache Streifen, Pfosten alle 2 m
    for (const y of [.45, .85]) k.poly([[a[0], y, a[1]], [b[0], y, b[1]], [b[0], y + .12, b[1]], [a[0], y + .12, a[1]]], [[0, 0], [1, 0], [1, 1], [0, 1]], 'c_holz');
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.round(L / 2));
    for (let i = 0; i <= n; i++) k.box(.14, .14, 1.1, a[0] + (b[0] - a[0]) * i / n, 0, a[1] + (b[1] - a[1]) * i / n, 'c_holz_d', null, false);
  }
  function barn(k, seed) { // Scheune: Bretterwände, Strohdach, Tor mit Andreaskreuz (Sticker-Farbe), Heu, Koppel
    const r = rnd(seed);
    k.box(10, 14, 4.5, 0, 0, 0, 'bretter', [1.6, 1.6], false);
    k.push(0, 0, 0, Math.PI / 2); roof(k, 14, 10, 4.2, 4.5, 'dach_stroh', .7); k.pop();
    k.sticker('c_holz_d', 0, 0, 7, 0, 3.6, 3.6, .05);
    k.poly([[-1.8, 0, 7.07], [-1.5, 0, 7.07], [1.8, 3.6, 7.07], [1.5, 3.6, 7.07]], [[0, 0], [1, 0], [1, 1], [0, 1]], 'c_holz'); k.poly([[1.5, 0, 7.07], [1.8, 0, 7.07], [-1.5, 3.6, 7.07], [-1.8, 3.6, 7.07]], [[0, 0], [1, 0], [1, 1], [0, 1]], 'c_holz');
    k.sticker('c_holz_d', 0, 5.2, 7.05, 0, 1.4, 1.4, .05);
    for (let i = 0; i < 3; i++) k.haufen(6.6 + r() * 1.2, 0, -4 + i * 3.2, (1.0 + r() * .4) * .95, (1.0 + r() * .4) * 1.1);
    fence(k, [-6, -8], [-14, -8]); fence(k, [-14, -8], [-14, 8]); fence(k, [-14, 8], [-6, 8]);
    k.fass(3, 0, 8); k.kiste(-3, 0, 8.2);
  }
  function farmhouse(k, seed) { // Bauernhaus: eingeschossig mit Steinsockel, tiefes Dach (Stroh/Ziegel/Schindel), Brunnen-Fass, Heu
    const r = rnd(seed); house(k, { w: 8, d: 9, fl: 1 + (r() < .4 ? 1 : 0), seed, kind: 'haus', roofs: ['dach_stroh', 'dach_stroh', 'dach_rot', 'dach_braun'] });
    k.fass(-3.6, 0, 5.4); k.haufen(4.6, 0, 3, (.6) * .95, (.6) * 1.1); k.sprite('blumen', 1.5, 0, 5.2, 1.3);
  }

  // ------------------------------------------------------------------ Runde 166: Schloss und Gutshof (Port aus hx_lowpoly.py)
  /* Die Entwürfe sind in Blender-Lage geschrieben (x rechts, y nach hinten, z oben, Vorderseite -y). Der Adapter bl() setzt sie
     in three.js um: (x, y, z) → (x, z, -y); eine Drehung um z ist dieselbe wie um y. So bleibt der Code nah an der Vorlage. */
  const U1 = [[.002, .002], [.998, .002], [.998, .998], [.002, .998]], TAU = Math.PI * 2, GL = n => /_licht$|^laterne/.test(n) ? 1 : 0;
  function bl(k) {
    const b = {
      at(x, y, z, rz, fn) { k.push(x, z, -y, rz || 0); fn(); k.pop(); },
      poly(pts, uvs, cell, glow) { k.poly(pts.map(p => [p[0], p[2], -p[1]]), uvs, cell, glow); },
      wall(a, c, z0, h, cell, rep, uvs) { const L = Math.hypot(c[0] - a[0], c[1] - a[1]); if (rep) uvs = [[0, 0], [L / rep[0], 0], [L / rep[0], h / rep[1]], [0, h / rep[1]]];
        b.poly([[a[0], a[1], z0], [c[0], c[1], z0], [c[0], c[1], z0 + h], [a[0], a[1], z0 + h]], uvs || U1, cell); },
      sticker(name, x, y, z, rz = 0, w, h, out = .04) { const C = B.CELLS[name]; if (!C) return; w = w || C[4] / 20; h = h || C[5] / 20;
        b.at(x, y, z, rz, () => b.poly([[-w / 2, -out, 0], [w / 2, -out, 0], [w / 2, -out, h], [-w / 2, -out, h]], U1, name, GL(name))); },
      sprite(name, x, y, z = 0, kk = 1, rz = 0) { const C = B.CELLS[name]; if (!C) return; const w = C[4] / 20 * kk, h = C[5] / 20 * kk;
        for (const a of [rz, rz + Math.PI / 2]) { const c = Math.cos(a) * w / 2, s = Math.sin(a) * w / 2; b.poly([[x - c, y - s, z], [x + c, y + s, z], [x + c, y + s, z + h], [x - c, y - s, z + h]], U1, name); } },
      prism(r, h, x, y, z, n, cell, rep = [3.2, 3.2], top) { const Q = a => [x + Math.cos(a) * r, y + Math.sin(a) * r];
        for (let i = 0; i < n; i++) { const p = Q(i / n * TAU), q = Q((i + 1) / n * TAU), u0 = i * TAU * r / n / rep[0], u1 = (i + 1) * TAU * r / n / rep[0];
          b.poly([[...p, z], [...q, z], [...q, z + h], [...p, z + h]], [[u0, 0], [u1, 0], [u1, h / rep[1]], [u0, h / rep[1]]], cell); }
        if (top) b.poly([...Array(n)].map((_, i) => [...Q(i / n * TAU), z + h]), [...Array(n)].map(() => [.5, .5]), top); },
      cone(r, h, x, y, z, n, cell, rep = 1.6, rot = 0) { const sl = Math.hypot(r, h), wb = 2 * r * Math.sin(Math.PI / n);
        for (let i = 0; i < n; i++) { const a0 = rot + i / n * TAU, a1 = rot + (i + 1) / n * TAU;
          b.poly([[x + Math.cos(a0) * r, y + Math.sin(a0) * r, z], [x + Math.cos(a1) * r, y + Math.sin(a1) * r, z], [x, y, z + h]], [[0, 0], [wb / rep, 0], [wb / rep / 2, sl / rep]], cell); } },
      box(w, d, h, x, y, z, cell, rep = [3.2, 3.2], top = true) { const P = [[x - w / 2, y - d / 2], [x + w / 2, y - d / 2], [x + w / 2, y + d / 2], [x - w / 2, y + d / 2]];
        for (let i = 0; i < 4; i++) b.wall(P[i], P[(i + 1) % 4], z, h, cell, rep);
        if (top) b.poly(P.map(p => [...p, z + h]), [[0, 0], [w / rep[0], 0], [w / rep[0], d / rep[1]], [0, d / rep[1]]], cell); } };
    return b;
  }
  const v3 = { sub: (a, c) => [a[0] - c[0], a[1] - c[1], a[2] - c[2]], dot: (a, c) => a[0] * c[0] + a[1] * c[1] + a[2] * c[2], len: a => Math.hypot(a[0], a[1], a[2]),
    cross: (a, c) => [a[1] * c[2] - a[2] * c[1], a[2] * c[0] - a[0] * c[2], a[0] * c[1] - a[1] * c[0]] };
  v3.nrm = a => { const l = v3.len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  function face(b, pts, cell, rep = [1.6, 1.6]) { // ebenes Vieleck, UV automatisch: u entlang der ersten Kante, v in der Fläche zur Mitte hin
    const q = []; for (const p of pts) if (!q.length || v3.len(v3.sub(p, q[q.length - 1])) > 1e-5) q.push(p);
    if (q.length > 2 && v3.len(v3.sub(q[0], q[q.length - 1])) < 1e-5) q.pop(); if (q.length < 3) return;
    const p0 = q[0], e1 = v3.nrm(v3.sub(q[1], p0)), n = [0, 0, 0];
    for (let i = 0; i < q.length; i++) { const a = q[i], c = q[(i + 1) % q.length]; n[0] += (a[1] - c[1]) * (a[2] + c[2]); n[1] += (a[2] - c[2]) * (a[0] + c[0]); n[2] += (a[0] - c[0]) * (a[1] + c[1]); }
    let e2 = v3.nrm(v3.cross(n, e1)); const cen = [0, 1, 2].map(j => q.reduce((s, p) => s + p[j], 0) / q.length); if (v3.dot(e2, v3.sub(cen, p0)) < 0) e2 = e2.map(v => -v);
    b.poly(q, q.map(p => [v3.dot(v3.sub(p, p0), e1) / rep[0], v3.dot(v3.sub(p, p0), e2) / rep[1]]), cell);
  }
  function walmdach(b, w, d, h, z, cell, over = .4) { // 2 Trapeze + 2 Walmdreiecke, Traufe = Wandlinie + Überstand
    if (w < d) { b.at(0, 0, 0, Math.PI / 2, () => walmdach(b, d, w, h, z, cell, over)); return; }
    const k = h / (d / 2), W = w / 2 + over, D = d / 2 + over, ze = z - over * k, zt = z + h, r = (w - d) / 2, A = [-W, -D, ze], B = [W, -D, ze], C = [W, D, ze], E = [-W, D, ze];
    if (r < 1e-3) { const F = [0, 0, zt]; for (const [p, q] of [[A, B], [B, C], [C, E], [E, A]]) face(b, [p, q, F], cell); return; }
    const F1 = [-r, 0, zt], F2 = [r, 0, zt]; face(b, [A, B, F2, F1], cell); face(b, [C, E, F1, F2], cell); face(b, [B, C, F2], cell); face(b, [E, A, F1], cell);
  }
  function krueppelwalm(b, w, d, h, z, cell, gcell, k = .35, over = .4, gover = .35, grep = [1.6, 1.6]) { // k = 0 → Satteldach
    const s = h / (d / 2), S = d / 2 + over, ze = z - over * s, zt = z + h; let xk, xr, xe, yk, zk;
    if (k <= 0) { xk = xr = xe = w / 2 + gover; yk = 0; zk = zt; } else { zk = z + h * (1 - k); yk = d / 2 * k; xk = w / 2; xr = w / 2 - yk; xe = w / 2 + gover; }
    for (const sd of [-1, 1]) { const p = [[-xe, sd * S, ze], [xe, sd * S, ze], [xk, sd * yk, zk], [xr, 0, zt], [-xr, 0, zt], [-xk, sd * yk, zk]]; face(b, sd < 0 ? p : [p[1], p[0], p[5], p[4], p[3], p[2]], cell); }
    for (const e of [-1, 1]) { if (k > 0) face(b, [[e * xk, -e * yk, zk], [e * xk, e * yk, zk], [e * xr, 0, zt]], cell);
      const x = e * w / 2, zg = k > 0 ? zk : z + h; face(b, [[x, -e * d / 2, z], [x, e * d / 2, z], [x, e * yk, zg], [x, -e * yk, zg]], gcell, grep); }
  }
  function mansarde(b, w, d, z, h1, h2, cell, cell2, inset = 1.2, over = .25) { // steiler Unterteil, flaches Walmdach darauf; gibt die Knickhöhe zurück
    const s = h1 / inset, ze = z - over * s, z1 = z + h1, ow = w / 2 + over, od = d / 2 + over, iw = w / 2 - inset, id = d / 2 - inset;
    const O = [[-ow, -od], [ow, -od], [ow, od], [-ow, od]], I = [[-iw, -id], [iw, -id], [iw, id], [-iw, id]];
    for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; face(b, [[...O[i], ze], [...O[j], ze], [...I[j], z1], [...I[i], z1]], cell); }
    walmdach(b, w - 2 * inset, d - 2 * inset, h2, z1, cell2 || cell, 0); return z1;
  }
  function zwiebel(b, x, y, z, r, cell, n = 8) { // Zwiebelhaube: Bauch, Hals, Spitze
    const prof = [[r, 0], [r * 1.32, r * .62], [r * .42, r * 1.55], [r * .14, r * 1.9], [0, r * 2.5]], P = (rr, hh, a) => [x + Math.cos(a) * rr, y + Math.sin(a) * rr, z + hh];
    for (let j = 0; j + 1 < prof.length; j++) { const [r0, h0] = prof[j], [r1, h1] = prof[j + 1];
      for (let i = 0; i < n; i++) { const a0 = i / n * TAU, a1 = (i + 1) / n * TAU; face(b, r1 < 1e-4 ? [P(r0, h0, a0), P(r0, h0, a1), P(0, h1, a0)] : [P(r0, h0, a0), P(r0, h0, a1), P(r1, h1, a1), P(r1, h1, a0)], cell); } }
    b.cone(.08, r * .9, x, y, z + r * 2.45, 3, 'c_gold');
  }
  const frei = (p, rects, own) => rects.every((q, i) => i === own || !(q[0] + .05 < p[0] && p[0] < q[2] - .05 && q[1] + .05 < p[1] && p[1] < q[3] - .05));
  const ecken = (cx, cy, w, d) => [[cx - w / 2, cy - d / 2], [cx + w / 2, cy - d / 2], [cx + w / 2, cy + d / 2], [cx - w / 2, cy + d / 2]];
  function korpus(b, cx, cy, w, d, z0, sockel, fl, fh, cell, rep, sides = [1, 1, 1, 1], scell = 'sandstein') { // Baukörper ohne Deckel, gibt die Traufhöhe zurück
    const P = ecken(cx, cy, w, d);
    for (let i = 0; i < 4; i++) { if (!sides[i]) continue; const a = P[i], c = P[(i + 1) % 4]; if (sockel > 0) b.wall(a, c, z0, sockel, scell, [1.6, 1.6]); b.wall(a, c, z0 + sockel, fl * fh, cell, rep); }
    return z0 + sockel + fl * fh;
  }
  function fenster(b, r, cx, cy, w, d, z0, fl, fh, rects, own, wahl, o = {}) { // ein Fenster je Achse auf jeder Seite, nicht dort, wo ein Nachbarbau anschließt
    const bay = o.bay || 3.2, dz = o.dz != null ? o.dz : .7, sides = o.sides || [1, 1, 1, 1], size = o.size || [0, 0], P = ecken(cx, cy, w, d);
    for (let i = 0; i < 4; i++) { if (!sides[i]) continue; const a = P[i], c = P[(i + 1) % 4], L = Math.hypot(c[0] - a[0], c[1] - a[1]), th = Math.atan2(c[1] - a[1], c[0] - a[0]), nx = Math.sin(th), ny = -Math.cos(th), n = Math.max(1, Math.round(L / bay));
      for (let kk = 0; kk < n; kk++) { const u = (kk + .5) / n, px = a[0] + (c[0] - a[0]) * u, py = a[1] + (c[1] - a[1]) * u; if (!frei([px + nx * .3, py + ny * .3], rects, own)) continue;
        for (let f = 0; f < fl; f++) { if (o.skip && o.skip(i, kk, f)) continue; b.sticker(wahl(r), px, py, z0 + f * fh + dz, th, size[0], size[1]); } } }
  }
  function podest(b, x0, y0, x1, y1, cell) { // Fläche auf Bodenhöhe und Stützmauer bis tief in den Hang: am Hang schwebt nichts
    const P = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]; for (let i = 0; i < 4; i++) b.wall(P[i], P[(i + 1) % 4], -14, 14.01, 'sandstein', [1.6, 1.6]);
    face(b, P.map(p => [...p, .015]), cell);
  }
  /* Maße, die auch der Worker für die Kollision kennt: Flügelform W = 9 Achsen, Pavillonform 7, Tiefe 4 Achsen à 3,2 m */
  function schloss(k, seed, form, wasser) { // Barockschloss: Mittelrisalit mit Giebel, Wappen, Portal, Freitreppe; Flügel um Ehrenhof oder Eckpavillons
    const b = bl(k), r = rnd(seed), BAY = 3.2, FH = 4.0, SO = 1.2, fl = 2, FL = form === 'fluegel';
    const putz = pick(r, ['putz_ocker', 'putz_weiss', 'putz_rose']), LIS = 'c_lis_' + putz.slice(5), dach = pick(r, ['mansarde', 'mansarde', 'walm']);
    const DS = 'dach_schiefer', REP = [3.2, 4.0], W = (FL ? 9 : 7) * BAY, D = 4 * BAY, ZT = SO + fl * FH, zi = wasser ? .6 : 0;
    const lit = r_ => r_() < .28 ? 'fenster_barock_licht' : 'fenster_barock';
    if (wasser) { // Insel, Graben, Ufermauer, Brücke mit Balustrade
      const IX = W / 2 + (FL ? 3.8 : 4.7), IY0 = -(D / 2 + (FL ? 13.4 : 8.7)), IY1 = D / 2 + (FL ? 1.5 : 4.7), M = 6;
      const In = [[-IX, IY0], [IX, IY0], [IX, IY1], [-IX, IY1]], Out = [[-IX - M, IY0 - M], [IX + M, IY0 - M], [IX + M, IY1 + M], [-IX - M, IY1 + M]];
      podest(b, -IX - M - 1, IY0 - M - 1, IX + M + 1, IY1 + M + 1, 'gras');
      for (let i = 0; i < 4; i++) { const j = (i + 1) % 4;
        face(b, [[...Out[i], .05], [...Out[j], .05], [...In[j], .05], [...In[i], .05]], 'wasser'); b.wall(In[i], In[j], 0, zi, 'sandstein', [1.6, 1.6]);
        if (i === 0) { b.wall([-1.9, Out[0][1]], Out[0], 0, .3, 'sandstein', [1.6, 1.6]); b.wall(Out[1], [1.9, Out[0][1]], 0, .3, 'sandstein', [1.6, 1.6]); }
        else b.wall(Out[j], Out[i], 0, .3, 'sandstein', [1.6, 1.6]); }
      face(b, In.map(p => [...p, zi]), 'kies');
      const y0 = IY0 - M - .3, y1 = IY0, bw = 1.9, Lb = y1 - y0;
      face(b, [[-bw, y0, .1], [bw, y0, .1], [bw, y1, zi], [-bw, y1, zi]], 'pflaster');
      for (const sx of [-1, 1]) { face(b, [[sx * bw, y0, 0], [sx * bw, y1, 0], [sx * bw, y1, zi], [sx * bw, y0, .1]], 'sandstein');
        b.poly([[sx * bw, y0, .1], [sx * bw, y1, zi], [sx * bw, y1, zi + 1], [sx * bw, y0, 1.1]], [[0, .002], [Lb / 1.6, .002], [Lb / 1.6, .998], [0, .998]], 'balustrade'); }
    } else podest(b, -W / 2 - (FL ? 2 : 5.2), FL ? -D / 2 - 3 * BAY - 9 : -D / 2 - 11.4, W / 2 + (FL ? 2 : 5.2), D / 2 + (FL ? 2 : 5.2), 'gras');
    const rects = [];
    b.at(0, 0, zi, 0, () => {
      const bodies = [['haupt', 0, 0, W, D, fl, [1, 1, 1, 1]]];
      if (FL) for (const sx of [-1, 1]) bodies.push(['fluegel', sx * (W / 2 - BAY), -D / 2 - 1.5 * BAY, 2 * BAY, 3 * BAY, fl, [1, 1, 0, 1]]);
      else for (const sx of [-1, 1]) for (const sy of [-1, 1]) bodies.push(['pavillon', sx * W / 2, sy * D / 2, 2 * BAY, 2 * BAY, fl + 1, [1, 1, 1, 1]]);
      const RW = 3 * BAY, YF = -D / 2 - .8;
      bodies.push(['risalit', 0, (YF - D / 2) / 2, RW, .8, fl, [1, 1, 0, 1]]);
      for (const q of bodies) rects.push([q[1] - q[3] / 2, q[2] - q[4] / 2, q[1] + q[3] / 2, q[2] + q[4] / 2]);
      bodies.forEach(([kind, cx, cy, w, d, f, sd], i) => {
        const zt = korpus(b, cx, cy, w, d, 0, SO, f, FH, putz, REP, sd);
        if (kind === 'risalit') { fenster(b, r, cx, cy, w, d, SO, f, FH, rects, i, lit, { size: [1.4, 2.6], sides: [1, 0, 0, 0], skip: (s, kk, f_) => s === 0 && kk === 1 && f_ === 0 }); return; }
        fenster(b, r, cx, cy, w, d, SO, f, FH, rects, i, lit, { size: [1.4, 2.6], sides: sd });
        if (kind === 'haupt') { let top;
          if (dach === 'mansarde') { const zk = mansarde(b, w, d, zt, 3.2, 1.4, DS, null, 1.4);
            for (const [side, rot] of [[0, 0], [2, Math.PI]]) for (let kk = 0; kk < Math.round(w / BAY); kk++) { const u = -w / 2 + (kk + .5) * BAY, wp = side === 0 ? [u, -d / 2 - .3] : [-u, d / 2 + .3];
              if ((side === 0 && Math.abs(u) < RW / 2) || (side === 2 && kk % 2) || !frei(wp, rects, i)) continue;
              b.at(0, 0, 0, rot, () => b.sticker(r() < .25 ? 'gaube_licht' : 'gaube', u, -d / 2, zt + .25, 0, 1.4, 2.0, .05)); }
            top = zk + 1.4; }
          else { walmdach(b, w, d, 4.0, zt, DS, .45); top = zt + 4.0; }
          if (FL) { b.prism(1.0, 2.9, 0, 0, top - 1.0, 6, LIS, [1.6, 1.6]); // Dachreiter mit Uhr und Zwiebelhaube
            for (const a of [-Math.PI / 2, -Math.PI * 5 / 6]) b.sticker('uhr_gold', Math.cos(a) * .866, Math.sin(a) * .866, top + .4, a + Math.PI / 2, .7, .7, .02);
            zwiebel(b, 0, 0, top + 1.9, 1.0, 'dach_kupfer', 6); } }
        else if (kind === 'fluegel') b.at(cx, cy, 0, 0, () => { if (dach === 'mansarde') mansarde(b, w, d, zt, 2.8, 1.0, DS, null, 1.1); else walmdach(b, w, d, 3.2, zt, DS, .45); });
        else b.at(cx, cy, 0, 0, () => { if (dach === 'mansarde') { const z1 = mansarde(b, w, d, zt, 2.6, 1.8, DS, null, 1.0); b.cone(.1, 1.2, 0, 0, z1 + 1.7, 3, 'c_gold'); }
          else { walmdach(b, w, d, 4.6, zt, DS, .4); b.cone(.1, 1.2, 0, 0, zt + 4.5, 3, 'c_gold'); } });
      });
      const e = RW / 2, GH = 2.0, sl = GH / e, yb = -D / 2 + 3.4; // Mittelrisalit: Dreiecksgiebel, Giebeldach, Gesims, Wappen, Portal, Freitreppe
      face(b, [[-e, YF, ZT], [e, YF, ZT], [0, YF, ZT + GH]], LIS);
      for (const sx of [-1, 1]) { const q = [[sx * (e + .35), YF - .3, ZT - .35 * sl], [0, YF - .3, ZT + GH + .02], [0, yb, ZT + GH + .02], [sx * (e + .35), yb, ZT - .35 * sl]];
        face(b, sx < 0 ? q : [q[3], q[2], q[1], q[0]], DS);
        b.poly([q[0], q[1], [0, YF - .3, ZT + GH - .25], [sx * (e + .35), YF - .3, ZT - .35 * sl - .27]], [[.5, .5], [.5, .5], [.5, .5], [.5, .5]], LIS); }
      b.sticker(pick(r, ['wappen', 'wappen_rot']), 0, YF, ZT + .15, 0, 1.3, 1.5, .05); b.sticker('portal', 0, YF, SO, 0, 2.8, 4.2, .05);
      const ty = YF - 2.6; face(b, [[-1.8, ty, 0], [1.8, ty, 0], [1.8, YF, SO], [-1.8, YF, SO]], 'treppe');
      for (const sx of [-1, 1]) { face(b, [[sx * 1.8, ty, 0], [sx * 1.8, YF, 0], [sx * 1.8, YF, SO]], 'sandstein'); b.sticker('laterne', sx * 2.1, YF, SO + 2.2, 0, 0, 0, .1); }
      if (FL && wasser) for (const sx of [-1, 1]) { const tx = sx * W / 2, ty2 = -D / 2 - 3 * BAY, TR = 2.3, TH = ZT + 3.0; // Ecktürme mit Zwiebelhauben
        b.prism(TR, TH, tx, ty2, 0, 8, putz, [3.2, 4.0]); zwiebel(b, tx, ty2, TH, TR, 'dach_kupfer');
        for (let kk = 0; kk < 8; kk++) { const a = (kk + .5) / 8 * TAU, dx = Math.cos(a), dy = Math.sin(a); if (dx * sx - dy < .55) continue;
          for (const zz of [SO + .7, SO + FH + .7, SO + 2 * FH + .4]) b.sticker(lit(r), tx + dx * TR * .924, ty2 + dy * TR * .924, zz, a + Math.PI / 2, 1.0, 1.85, .05); } }
      const hy0 = FL ? -D / 2 - 3 * BAY : YF - 2.6, hx_ = FL ? W / 2 - 2 * BAY : W / 2 - BAY; // Ehrenhof / Garten
      if (!wasser) face(b, [[-hx_, hy0 - 8, .03], [hx_, hy0 - 8, .03], [hx_, -D / 2, .03], [-hx_, -D / 2, .03]], 'kies');
      if (FL) { const by = -D / 2 - 1.5 * BAY - 1.0; b.prism(1.5, .7, 0, by, 0, 6, 'sandstein', [1.6, 1.6], 'wasser'); b.sprite('statue', 0, by, .7, .7);
        for (const sx of [-1, 1]) for (let kk = 0; kk < 3; kk++) b.sprite('formbaum', sx * (hx_ - 1.2), -D / 2 - 1.6 - kk * 3.0, 0, 1.0); }
      else for (const sx of [-1, 1]) { for (let kk = 0; kk < 3; kk++) b.sprite('formbaum', sx * (2.6 + kk * 2.6), YF - 4.5, 0, 1.0); b.sprite('statue', sx * 2.4, YF - 2.0, 0, .9); }
    });
  }
  function gutshof(k, seed, sx, nbW, torh) { // Hof-Karree: Herrenhaus hinten, Scheune und Stall an den Seiten (sx spiegelt), Hofmauer mit offenem Tor vorn
    const b = bl(k), r = rnd(seed), HX = 12, HY0 = -12, HY1 = 10;
    const hmat = pick(r, ['putz_weiss', 'putz_ocker', 'backstein']), hroof = pick(r, ['walm', 'krueppel', 'mansarde']);
    const hdach = hroof !== 'mansarde' ? pick(r, ['dach_rot', 'dach_rot2', 'dach_schiefer']) : pick(r, ['dach_schiefer', 'dach_rot2']);
    const nb = nbW || pick(r, [4, 5]), hw = nb * 3.2, hd = 9.6, FH = 3.6, SO = .6, fl = pick(r, [1, 2, 2]);
    const sw = 19.2, sd = 11.2, sh = 5.6, tw = 17.6, td = 8.0, th = 3.2, sl_ = HX + sd, sr_ = HX + td, left = sx > 0 ? -sl_ : -sr_, right = sx > 0 ? sr_ : sl_;
    podest(b, left - 1, HY0 - 7.5, right + 1, HY1 + hd + 1, 'gras');
    face(b, [[-HX, HY0, .03], [HX, HY0, .03], [HX, HY1, .03], [-HX, HY1, .03]], 'feldstein'); face(b, [[-2.2, HY0 - 7, .03], [2.2, HY0 - 7, .03], [2.2, HY0, .03], [-2.2, HY0, .03]], 'feldstein');
    b.at(0, HY1 + hd / 2, 0, 0, () => { // Herrenhaus
      const rep = hmat !== 'backstein' ? [3.2, FH] : [1.6, 1.6], zt = korpus(b, 0, 0, hw, hd, 0, SO, fl, FH, hmat, rep), mid = Math.floor(nb / 2);
      const wf = hmat !== 'backstein' ? (r_ => r_() < .3 ? 'fenster_barock_licht' : 'fenster_barock') : (r_ => pick(r_, ['fenster_teal_gruen', 'fenster_teal_gruen', 'fenster_licht', 'fenster_blumen']));
      fenster(b, r, 0, 0, hw, hd, SO, fl, FH, [], -1, wf, { dz: .6, size: hmat !== 'backstein' ? [1.2, 2.2] : [2.4, 1.6], skip: (s, kk, f) => s === 0 && f === 0 && kk === mid });
      const u = -hw / 2 + (mid + .5) * 3.2; b.sticker('tuer_gut', u, -hd / 2, SO - .1, 0, 1.6, 3.0);
      face(b, [[u - 1.3, -hd / 2 - 1.2, SO - .1], [u + 1.3, -hd / 2 - 1.2, SO - .1], [u + 1.3, -hd / 2, SO - .1], [u - 1.3, -hd / 2, SO - .1]], 'sandstein');
      b.wall([u - 1.3, -hd / 2 - 1.2], [u + 1.3, -hd / 2 - 1.2], 0, SO - .1, 'treppe', null, [[0, 0], [1.6, 0], [1.6, .3], [0, .3]]);
      for (const e of [-1, 1]) face(b, [[u + e * 1.3, -hd / 2 - 1.2, 0], [u + e * 1.3, -hd / 2, 0], [u + e * 1.3, -hd / 2, SO - .1], [u + e * 1.3, -hd / 2 - 1.2, SO - .1]], 'sandstein');
      if (hroof === 'walm') walmdach(b, hw, hd, 4.2, zt, hdach, .5);
      else if (hroof === 'krueppel') krueppelwalm(b, hw, hd, 4.6, zt, hdach, hmat, .35, .5, .35, rep);
      else { mansarde(b, hw, hd, zt, 2.8, 1.2, hdach, null, 1.2); for (let kk = 0; kk < nb; kk++) if (kk !== mid) b.sticker('gaube', -hw / 2 + (kk + .5) * 3.2, -hd / 2, zt + .25, 0, 1.3, 1.85, .05); }
      b.box(.8, .8, hroof !== 'mansarde' ? 6.5 : 5.0, hw * .3, 1.2, zt, 'backstein', [1.6, 1.6]); });
    const smat = pick(r, ['fachbs_leer', 'backstein', 'fachbs_leer']), srep = smat.startsWith('fach') ? [1.6, 2.8] : [1.6, 1.6], rot = sx > 0 ? Math.PI / 2 : -Math.PI / 2;
    b.at(-sx * (HX + sd / 2), HY1 - sw / 2, 0, rot, () => { // Scheune, Front zur Hofmitte
      korpus(b, 0, 0, sw, sd, 0, 0, 1, sh, smat, srep); krueppelwalm(b, sw, sd, 6.0, sh, pick(r, ['dach_rot', 'dach_rot3', 'dach_stroh']), 'bretter', .3, .6, .4);
      b.sticker('scheunentor', 0, -sd / 2, 0, 0, 3.6, 4.4); for (const u of [-6.4, 6.4]) b.sticker('fenster_stall', u, -sd / 2, 2.6, 0);
      b.at(0, 0, 0, Math.PI, () => b.sticker('scheunentor', 0, -sd / 2, 0, 0, 3.6, 4.4));
      b.sticker('wagen', -4.2, -sd / 2 - 2.0, 0, .35, 0, 0, 0); b.sprite('strohballen', 4.6, -sd / 2 - 1.2, 0, 1.0, .4); b.sprite('strohballen', 5.8, -sd / 2 - 1.5, 0, 1.0, 1.1); b.sprite('strohballen_eckig', 3.2, -sd / 2 - .9, 0, 1.0, .2); });
    b.at(sx * (HX + td / 2), HY1 - tw / 2, 0, -rot, () => { // Stall
      korpus(b, 0, 0, tw, td, 0, 0, 1, th, 'backstein', [1.6, 1.6]); krueppelwalm(b, tw, td, 3.4, th, pick(r, ['dach_rot2', 'dach_rot']), 'backstein', 0, .5, .35);
      for (let i = 0; i < 6; i++) { const u = -tw / 2 + (i + .5) * tw / 6; if (i === 1 || i === 4) b.sticker('tuer_holz', u, -td / 2, 0, 0); else b.sticker('fenster_stall', u, -td / 2, 1.5, 0); }
      for (let i = 0; i < 5; i++) b.sticker('fenster_stall', -tw / 2 + (i + .5) * tw / 5, td / 2, 1.5, Math.PI);
      b.sprite('huehner', -1.0, -td / 2 - 1.6, 0, 1.0, .3); b.sprite('huehner', 2.2, -td / 2 - 2.6, 0, 1.0, 1.4); b.sprite('fass', tw / 2 - 1.0, -td / 2 - .6); b.sprite('kiste', tw / 2 - 2.0, -td / 2 - .6); });
    const MH = 2.2, MT = .5, GW = 2.2, mauer = (a, c) => { const L = Math.hypot(c[0] - a[0], c[1] - a[1]), nx = (c[1] - a[1]) / L * MT / 2, ny = -(c[0] - a[0]) / L * MT / 2;
      const A1 = [a[0] + nx, a[1] + ny], C1 = [c[0] + nx, c[1] + ny], A2 = [a[0] - nx, a[1] - ny], C2 = [c[0] - nx, c[1] - ny];
      b.wall(A1, C1, 0, MH, 'backstein', [1.6, 1.6]); b.wall(C2, A2, 0, MH, 'backstein', [1.6, 1.6]); face(b, [[...A1, MH], [...C1, MH], [...C2, MH], [...A2, MH]], 'c_ziegel'); };
    mauer([left, HY0], [-GW - .4, HY0]); mauer([GW + .4, HY0], [right, HY0]);
    mauer([left, HY0], [left, sx > 0 ? HY1 - sw : HY1 - tw]); mauer([right, HY0], [right, sx > 0 ? HY1 - tw : HY1 - sw]);
    mauer([-HX, HY1 + .25], [-hw / 2, HY1 + .25]); mauer([hw / 2, HY1 + .25], [HX, HY1 + .25]);
    if (torh) { const TD = 5, TH = 5.4; // Runde 167: Torhaus über der Einfahrt - zwei Pfeilerbauten, Raum über der Durchfahrt, Walmdach, Wappen
      for (const e of [-1, 1]) b.box(2.4, TD, TH, e * 2.6, HY0, 0, 'backstein', [1.6, 1.6], false);
      b.box(2.8, TD, TH - 3.4, 0, HY0, 3.4, 'backstein', [1.6, 1.6], false);
      b.poly([[-1.4, HY0 - TD / 2, 3.4], [1.4, HY0 - TD / 2, 3.4], [1.4, HY0 + TD / 2, 3.4], [-1.4, HY0 + TD / 2, 3.4]], U1, 'c_holz_d');
      b.at(0, HY0, 0, 0, () => walmdach(b, 7.6, TD, 2.6, TH, 'dach_rot', .35));
      b.sticker(pick(r, ['wappen', 'wappen_rot']), 0, HY0 - TD / 2, 3.7, 0, 1.0, 1.15, .05); b.sticker('fenster_stall', 0, HY0 + TD / 2, 3.8, Math.PI); }
    else for (const e of [-1, 1]) { b.box(.9, .9, 3.0, e * (GW + .45), HY0, 0, 'backstein', [1.6, 1.6], false); b.cone(.75, .8, e * (GW + .45), HY0, 3.0, 4, 'c_ziegel', 1.6, Math.PI / 4);
      const hx0 = e * GW, px = hx0 - e * GW * Math.cos(1.15), py = HY0 + GW * Math.sin(1.15), u0 = e < 0 ? .002 : .998; // Torflügel nach innen offen
      b.poly([[hx0, HY0, .05], [px, py, .05], [px, py, 2.85], [hx0, HY0, 2.85]], [[u0, .002], [.5, .002], [.5, .998], [u0, .998]], 'hoftor'); }
    b.cone(1.8, 1.1, sx * 3.5, -3.0, 0, 6, 'mist', 1.6); const wx = -sx * 3.0; // Misthaufen; Ziehbrunnen oder Taubenhaus
    if (r() < .5) { b.prism(.9, .8, wx, 2.0, 0, 6, 'stein', [1.6, 1.6], 'wasser'); for (const e of [-1, 1]) b.box(.15, .15, 2.4, wx + e * .85, 2.0, 0, 'c_holz_d', [3.2, 3.2], false);
      face(b, [[wx - 1.2, 1.1, 2.2], [wx + 1.2, 1.1, 2.2], [wx + 1.2, 2.0, 2.9], [wx - 1.2, 2.0, 2.9]], 'dach_rot'); face(b, [[wx + 1.2, 2.9, 2.2], [wx - 1.2, 2.9, 2.2], [wx - 1.2, 2.0, 2.9], [wx + 1.2, 2.0, 2.9]], 'dach_rot'); }
    else { b.box(.25, .25, 3.2, wx, 2.0, 0, 'c_holz_d', [3.2, 3.2], false); b.box(1.4, 1.4, 1.2, wx, 2.0, 3.2, 'putz', [1.6, 1.6], false);
      for (const rr of [0, -Math.PI / 2, Math.PI / 2, Math.PI]) b.at(wx, 2.0, 0, rr, () => b.sticker('taubenschlag', 0, -.7, 3.2, 0, 1.4, 1.2, .03)); b.cone(1.15, 1.3, wx, 2.0, 4.4, 4, 'dach_rot', 1.6, Math.PI / 4); }
    b.sprite('fass', -sx * 7.0, 7.5); b.sprite('kiste', -sx * 7.8, 7.0); b.sprite('heu', sx * 6.0, 6.5, 0, .8);
  }

  // ------------------------------------------------------------------ Runde 167: Nebengebäude (Kapelle, Remise, Orangerie)
  function chapel(k, seed) { // Hof- oder Dorfkapelle: Schiff 6 × 10, halbrunde Apsis hinten, Dachreiter mit Glocke vorn, Tür im Giebel (+z)
    const r = rnd(seed), W = 6, L = 10, H = 4.6, wall = pick(r, ['stein', 'putz_weiss', 'backstein']), dach = pick(r, ['dach_rot', 'dach_rot2', 'dach_schiefer']);
    k.box(W, L, H, 0, 0, 0, wall, [3.2, 3.2], false);
    k.push(0, 0, 0, Math.PI / 2); roof(k, L, W, 3.4, H, dach, .3); k.pop();
    k.prism(2.6, H - .5, 0, 0, -L / 2, 8, wall); k.cone(2.9, 2.4, 0, H - .5, -L / 2, 8, dach, Math.PI / 8);
    for (const z of [-2.6, 0, 2.6]) for (const s of [-1, 1]) { k.push(s * W / 2, 0, z, s * Math.PI / 2); const lit = r() < .3; k.sticker(lit ? 'fenster_bogen_licht' : 'fenster_bogen', 0, 1.7, 0, 0, 0, 0, .05, lit ? 1 : 0); k.pop(); }
    k.sticker('tuer', 0, 0, L / 2, 0); k.sticker('fenster_bogen', 0, 3.4, L / 2, 0, .9, 1.3, .05);
    k.box(1.1, 1.1, 1.9, 0, H + 2.4, L / 2 - 1.3, 'c_holz_d', [1.6, 1.6], false); k.cone(.95, 2.3, 0, H + 4.3, L / 2 - 1.3, 4, 'dach_schiefer', Math.PI / 4);
    k.sticker('c_eisen', 0, H + 2.9, L / 2 - .74, 0, .5, .6, .02); // Glocke im Dachreiter
    k.sprite('busch', -3.8, 0, 3.4, .9); k.sprite('blumen', 2.2, 0, 5.6, 1.1);
  }
  function remise(k, seed) { // Wagenremise: drei offene Tore nach vorn (+z), Wagen und Stroh darin
    const r = rnd(seed), W = 12, D = 6, H = 3.6, m = pick(r, ['backstein', 'bretter']);
    k.wall([-W / 2, -D / 2], [W / 2, -D / 2], 0, H, m, [1.6, 1.6]); k.wall([-W / 2, D / 2], [-W / 2, -D / 2], 0, H, m, [1.6, 1.6]); k.wall([W / 2, -D / 2], [W / 2, D / 2], 0, H, m, [1.6, 1.6]);
    for (const x of [-W / 2 + .3, -2, 2, W / 2 - .3]) k.box(.6, .6, H, x, 0, D / 2 - .3, m, [1.6, 1.6], false);
    k.wall([-W / 2, D / 2], [W / 2, D / 2], H - .7, .7, m, [1.6, 1.6]);
    k.poly([[-W / 2, .02, D / 2], [W / 2, .02, D / 2], [W / 2, .02, -D / 2], [-W / 2, .02, -D / 2]], [[0, 0], [W / 1.6, 0], [W / 1.6, D / 1.6], [0, D / 1.6]], 'kies');
    roof(k, W, D, 2.2, H, pick(r, ['dach_rot', 'dach_rot2', 'dach_stroh']), .4);
    k.sticker('wagen', -4, 0, -1.6, 0, 0, 0, 0); k.sprite('strohballen', 0, 0, -1.2, 1.0, .3); k.kiste(4, 0, -1.6); k.fass(4.8, 0, -.6);
  }
  function orangerie(k, seed) { // langer Gartensaal: Sandsteinsockel, hohe Bogenfenster, Walmdach, Kübelbäume davor (+z)
    const r = rnd(seed), W = 26, D = 8, H = 5.2, p = pick(r, ['putz_ocker', 'putz_weiss', 'putz_rose']);
    k.box(W, D, .8, 0, 0, 0, 'sandstein', [1.6, 1.6], false); k.box(W, D, H - .8, 0, .8, 0, p, [3.2, 4.0], false);
    walmdach(bl(k), W, D, 2.0, H, 'dach_schiefer', .4);
    for (let i = 0; i < 9; i++) { const x = -W / 2 + (i + .5) * W / 9;
      if (i === 4) { k.sticker('portal', x, .8, D / 2, 0, 2.4, 3.8, .05); k.sticker(pick(r, ['wappen', 'wappen_rot']), x, 4.0, D / 2, 0, 1.0, 1.15, .06); continue; }
      const lit = r() < .3; k.sticker(lit ? 'fenster_bogen_licht' : 'fenster_bogen', x, 1.2, D / 2, 0, 1.8, 3.2, .05, lit ? 1 : 0);
      if (i < 8) k.sprite('formbaum', x + W / 18, 0, D / 2 + 2.2, .85); }
    for (const s of [-1, 1]) { k.push(s * W / 2, 0, 0, s * Math.PI / 2); k.sticker('fenster_bogen', 0, 1.2, 0, 0, 1.6, 2.8, .05); k.pop(); }
  }
  // ------------------------------------------------------------------ Modell-Namen des Workers → Baukasten
  /* Runde 696: Stadtmauer (ein Abschnitt je Sehne des Rings), Stadttor, Hausgarten, Söldnerlager, Dorfanger-Kleinkram, Wagen */
  function mauer(k, it) { const [L, h, un] = it.m; k.wall([-L / 2, .55], [L / 2, .55], -un, h + un, 'stein', [3.2, 3.2]); k.wall([L / 2, -.55], [-L / 2, -.55], -un, h + un, 'stein', [3.2, 3.2]); k.platte(-L / 2, -.55, L / 2, .55, h, 'stein', 3.2); const n = Math.max(1, Math.round(L / 1.6)); for (let i = 0; i < n; i++) k.sticker('zinnen', -L / 2 + L * (i + .5) / n, h, .5, 0, L / n, 1, 0);
    if (it.t === 'T') { k.prism(2.3, h + 3 + un, -L / 2, -un, 0, 8, 'stein_turm'); k.cone(2.8, 4, -L / 2, h + 3, 0, 8, 'dach_rot', Math.PI / 8); k.sticker('fenster_bogen_licht', -L / 2, h, 2.2, 0, .9, 1.6, .06, 1); } }
  function stadttor(k, it) { const w = it.m[0]; for (const e of [-1, 1]) { k.box(3, 4, 9.4, e * (w / 2 + 1.5), -1, 0, 'stein_turm', [3.2, 3.2]); k.cone(2.7, 3.6, e * (w / 2 + 1.5), 8.4, 0, 4, 'dach_rot2', Math.PI / 4); for (const s of [0, Math.PI]) { k.push(0, 0, 0, s); k.sticker('banner', e * (w / 2 + 1.5), 3, 2, 0, 0, 0, .08); k.pop(); } }
    k.box(w + .2, 3.4, 2.6, 0, 5.2, 0, 'stein_turm', [3.2, 3.2]); k.poly([[-w / 2, 5.2, 1.7], [w / 2, 5.2, 1.7], [w / 2, 5.2, -1.7], [-w / 2, 5.2, -1.7]], [[0, 0], [1, 0], [1, 1], [0, 1]], 'c_balken'); for (const s of [0, Math.PI]) { k.push(0, 0, 0, s); const n = Math.round(w / 1.6); for (let i = 0; i < n; i++) k.sticker('zinnen', -w / 2 + w * (i + .5) / n, 7.8, 1.7, 0, w / n, 1, 0); k.sticker('wappen', 0, 5.7, 1.7, 0, 1.4, 1.6, .06); k.pop(); } }
  function garten(k, s) { const r = rnd(s), a = 5.6, b = 4.8; k.platte(-a / 2, -b / 2, a / 2, b / 2, .1, 'beet', 1.6); for (let i = 0; i < 4; i++) k.sticker('flecht', -a / 2 + a * (i + .5) / 4, 0, -b / 2 - .2, 0, a / 4, .9, 0); for (const e of [-1, 1]) for (let i = 0; i < 3; i++) k.sticker('flecht', e * (a / 2 + .2), 0, -b / 2 + b * (i + .5) / 3, Math.PI / 2, b / 3, .9, 0); if (r() < .5) k.haufen(a / 2 + 1.1, 0, 1, .8, .8); else k.fass(a / 2 + 1, 0, 1); if (r() < .5) k.sticker('waesche', -a / 2 - 2.6, .9, 0, .5, 4, 1.6, 0); if (r() < .6) k.sprite('huehner', 1, 0, b / 2 + .8); }
  function lager(k, s) { const r = rnd(s), c = pick(r, [['#c8342c', '#f4ecd8'], ['#2f5a8a', '#f4ecd8'], ['#e8b83a', '#8e2f3a']]); for (const [x, z] of [[-4, -1], [3.6, -2.4]]) { const n = 8, R = 2.3; for (let i = 0; i < n; i++) { const a0 = i / n * 6.2832, a1 = (i + 1) / n * 6.2832, P = (a, q, y) => [x + Math.cos(a) * q, y, z + Math.sin(a) * q]; k.farbe(c[i % 2]); k.poly([P(a0, R, 0), P(a1, R, 0), P(a1, R, 1.9), P(a0, R, 1.9)], U1, 'c'); k.poly([P(a0, R + .3, 1.8), P(a1, R + .3, 1.8), [x, 4.3, z]], [[0, 0], [1, 0], [.5, 1]], 'c'); } k.farbe(c[0]); k.box(1, .06, .5, x + .5, 4.4, z, 'c'); k.farbe(); k.box(.1, .1, 1, x, 4.1, z, 'c_holz_d'); } k.sprite('feuer', 0, 0, 2.6, 1); k.rauch(0, 1.8, 2.6, 3, .5); k.kiste(1.8, 0, 3.4); k.fass(-1.8, 0, 3.2); k.sprite('strohballen', -6.6, 0, 2, 1); if (r() < .6) pferd(k, 5.6, 2.6, 2 + r() * 2, pick(r, FELL), true); }
  function rad2(k, x, y, z, r, f) { if (f) { k.push(0, 0, 0, Math.PI / 2); k.dreh(-z, y, x, 400); k.pop(); } k.push(x, y - r, z, Math.PI / 2); k.sticker('rad', 0, 0, 0, 0, r * 2, r * 2, 0); k.pop(); k.dreh(); }
  function karren(k, art, steht) { k.farbe('#b88050'); k.loft([[.82, -1.35, 1.42, -1.5, 1.3, 1.75], [.82, 1.3, 1.42, 1.4, 1.3, 1.75]], 0, 'bretter_holz'); k.farbe(); // 0 Heu · 1 Fässer · 2 Händler mit Plane
    if (art === 2) { const n = 5; for (let i = 0; i < n; i++) { const a = i / n * Math.PI, b = (i + 1) / n * Math.PI, F = (q, z) => [Math.cos(q) * .95, 1.4 + Math.sin(q) * 1.25, z]; k.poly([F(a, -1.6), F(a, 1.35), F(b, 1.35), F(b, -1.6)], [[0, 0], [2.2, 0], [2.2, .5], [0, .5]], 'planem'); } k.farbe('#4a3a2a'); for (const z of [-1.5, 1.25]) k.poly([...Array(6)].map((_, i) => [Math.cos(i / 5 * Math.PI) * .93, 1.4 + Math.sin(i / 5 * Math.PI) * 1.2, z]), [...Array(6)].map(() => [.5, .5]), 'c'); k.farbe(); k.kiste(.2, 1.42, 1.0, .6, .2); k.sticker('aus' + 0, .98, 1.6, -.1, Math.PI / 2, .8, .95, .05); }
    else if (art) { k.fass(-.35, 1.15, .7, .9); k.fass(.4, 1.15, .6, .9); k.fass(0, 1.15, -.2, .9); k.kiste(0, 1.15, -.95, .95, .1); } else k.haufen(0, 1.15, -.05, 1.0, 1.25);
    for (const e of [-1, 1]) { rad2(k, e * .98, .78, -.1, .78, !steht); k.farbe('#6e4b2b'); k.box(.1, 2.4, .1, e * .55, .95, 2.4, 'c'); k.farbe(); } }
  function ochse(k, x, z) { rind(k, x, z, 0, '#a8785a', true, .38); k.farbe('#7a5434'); k.box(1.25, .16, .16, x, 1.5, z + .72, 'c'); k.farbe(); }
  function anger(k, s) { const r = rnd(s), a = r(); if (a < .2) karren(k, 0, true); else if (a < .34) karren(k, 1, true); else if (a < .44) karren(k, 2, true); else if (a < .6) { k.haufen(0, 0, 0, (1) * .95, (1) * 1.1); k.haufen(1.8, 0, .6, (.7) * .95, (.7) * 1.1); } else if (a < .75) { k.fass(-1, 0, 0); k.fass(-.2, 0, .3); k.fass(-.6, .97, .15, .9); k.kiste(1, 0, 0, 1, .3); k.kiste(1.1, .81, 0, .7, .9); } else { k.sprite('huehner', 0, 0, 0, 1); k.sprite('huehner', 1.4, 0, .8, .9); k.sprite('strohballen', -1.4, 0, -.6); } }
  B.LEBEN = { pferd, reiter, rind, karren, ochse, FELL };
  const DIM = { m_haus_a: [8.7, 10.7, 2], m_haus_b: [7.7, 11.7, 3], m_haus_c: [9.7, 10.7, 2], m_haus_d: [8.7, 12.7, 3], m_laden_a: [8.7, 10.7, 2], m_laden_b: [9.7, 11.7, 3],
    m_taverne: [10.7, 12.7, 3], m_rathaus: [14.7, 12.7, 3] };
  const KIT = new Set([...Object.keys(DIM), 'm_burg', 'm_kirche', 'm_brunnen', 'm_stand_a', 'm_stand_b', 'm_stufe', 'm_windmuehle', 'm_wassermuehle', 'm_scheune', 'm_bauernhaus', 'm_schloss', 'm_gutshof', 'm_kapelle', 'm_remise', 'm_orangerie', 'm_mauer', 'm_tor', 'm_garten', 'm_lager', 'm_anger']);
  const BR = { m_burg: -1, m_schloss: -1, m_gutshof: -1, m_kirche: 10, m_orangerie: 13, m_windmuehle: 4.5, m_wassermuehle: 6, m_scheune: 8, m_bauernhaus: 6, m_kapelle: 6, m_remise: 6.5, m_brunnen: 0, m_stand_a: 0, m_stand_b: 0, m_stufe: 0, m_mauer: -1, m_tor: -1, m_garten: 0, m_lager: 0, m_anger: 0 };
  function item(k, it, s) {
    const D0 = DIM[it.v];
    k.bc = [it.x, it.z, D0 ? Math.hypot(D0[0], D0[1]) / 2 * .85 : BR[it.v] !== undefined ? BR[it.v] : 5]; // Runde 167: see-through per building, like today's world
    if (DIM[it.v]) { const [w, d, fl] = DIM[it.v], kind = it.v === 'm_taverne' ? 'taverne' : it.v === 'm_rathaus' ? 'rathaus' : 'haus';
      house(k, { w: w - .4, d: d - .6, fl: kind === 'haus' ? fl - (fl === 3 && (s % 3 === 0) ? 1 : 0) : fl, seed: s, kind, sign: !!it.t, hz: it.f === 'h' && (it.t || s % 7 < 3) }); } /* Runde 696: brick towns mix with plaster houses */
    else if (it.v === 'm_mauer') mauer(k, it); else if (it.v === 'm_tor') stadttor(k, it); else if (it.v === 'm_garten') garten(k, s); else if (it.v === 'm_lager') lager(k, s); else if (it.v === 'm_anger') anger(k, s);
    else if (it.v === 'm_burg') castle(k, s);
    else if (it.v === 'm_kirche') church(k, s, it.f === 'h');
    else if (it.v === 'm_kapelle') chapel(k, s);
    else if (it.v === 'm_remise') remise(k, s);
    else if (it.v === 'm_orangerie') orangerie(k, s);
    else if (it.v === 'm_brunnen') well(k);
    else if (it.v === 'm_stand_a' || it.v === 'm_stand_b') stall(k, s);
    else if (it.v === 'm_stufe') k.box(5.2, 1, it.sy, 0, 0, 0, 'stein', [3.2, 3.2]);
    else if (it.v === 'm_windmuehle') windmill(k, s);
    else if (it.v === 'm_wassermuehle') watermill(k, s);
    else if (it.v === 'm_scheune') barn(k, s);
    else if (it.v === 'm_bauernhaus') farmhouse(k, s);
    else if (it.v === 'm_schloss') schloss(k, s, it.f && it.f[0] === 'p' ? 'pavillon' : 'fluegel', !!(it.f && it.f[1] === 'w')); // Grundform vom Worker (passt zur Kollision)
    else if (it.v === 'm_gutshof') gutshof(k, s, it.f && it.f[0] === 'l' ? -1 : 1, it.f ? +it.f[1] : 0, !!(it.f && it.f[2] === 't'));
  }
  // Schildanker für Text des Workers (welten.js): auf dem Brett über der Tür
  function sign(it) { const D = DIM[it.v]; if (!D) return null; return { x: 0, y: 2.8 - .15, z: (D[1] - .6) / 2 + .1, w: Math.min(D[0] - 1.6, 4.2), h: .6, st: 'mittel' }; }

  B.setze({ KIT, item, sign });
})();
