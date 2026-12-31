/* HoodExplorer – Sprite-Figuren (Runde 349). Passanten und Zombies als Pixel-Sprites im Stil von Dead Cells:
   jede Figur wird beim Laden als kleines 3D-Modell gebaut (Körper aus Reglern: Größe, Fülle, Kraft, weiblich, Alter; Kleidung und
   Berufsausrüstung aus allgemeinen Bausteinen) und klein von schräg oben gerendert (48 × 86 px, 29°, wie die Spielkamera).
   Zwei Durchgänge: flache Grundfarben und nur Licht; das Licht wird auf 3 Stufen gerastert, jede Stufe mit Farbtonverschiebung
   (Schatten Richtung Violett, Licht Richtung Gelb), dazu Innenlinien und eine dunkle, eingefärbte Außenkontur (Sel-out).
   Jede Variante in 8 Richtungen × 6 Gehbildern + 1 Standbild in einem Bildatlas; im Spiel ist jede Figur ein Quad zur Kamera,
   der Shader wählt Richtung und Bild. Kosten: ein Draw Call je Menge (Passanten, Zombies), Bauzeit beim Laden ~20-40 ms je Variante.
   Varianten werden je Lauf neu gemischt (Körper, Haut, Haare, Kleidung; Berufe mit eigenen Spielräumen, z. B. Soldaten mit Helm,
   Barett oder ohne, mit und ohne Weste/Rucksack). Zombies: dieselben Körper, Kleidung ausgeblichen, fahle graue Haut, Blut. */
(() => {
  'use strict';
  const T = window.THREE, F = window.HXFIG; if (!T || !F) return;
  /* --- Kern aus werkzeuge/grundform2.js (dort entworfen; mit werkzeuge/figursprite_kern.py übernehmen) --- */
  const STIL = { name: 'E Wie Referenz', kz: 5.3, glied: 1.16, schulter: .96, taille: 1, huefte: 1, kopfB: .9, hand: 1.32, fuss: 1.35, bein: .95, seg: 8 };
  const BERUFE = [
    ['Feuerwehr', { groesse: 1.84, fuelle: .1, kraft: .6, weib: 0, alter: 'erw' }, { oberteil: 'uniform', oben: '#232c44', hose: '#232c44', streifen: '#dfe25a', haut: '#d8a27a', haar: '#3a2818', kopf: 'feuerwehr', kopfFarbe: '#d4dc5c', visier: '#b8b8b0', stiefel: true, schuhe: '#141414', handschuh: '#2a2622' }],
    ['Polizei', { groesse: 1.7, fuelle: 0, kraft: 0, weib: 1, alter: 'erw' }, { oberteil: 'hemd', oben: '#6c8cb8', kragen: '#5a7aa8', hose: '#1c2234', haut: '#f0c8a8', haar: '#3a2414', frisur: 'zopf', weste: '#c8dc3a', westeStreifen: '#cfd2d4', kopf: 'schirmmuetze', kopfFarbe: '#1e2a44', kopfBand: '#1e2a44', abzeichen: '#c8c8c0', holster: '#121214', schuhe: '#121214' }],
    ['Soldat', { groesse: 1.8, fuelle: -.1, kraft: .4, weib: 0, alter: 'erw' }, { oberteil: 'uniform', oben: '#6a7050', hose: '#6a7050', tarn: ['#3c4a2c', '#5e4c34', '#262620', '#4a5a34'], weste: '#46482e', taschen: '#34361f', knie: '#3a4030', haut: '#c98d66', haar: '#2a1a10', kopf: 'stahlhelm', kopfFarbe: '#56603e', stiefel: true, schuhe: '#161412', handschuh: '#2a2a22', rucksack: '#56603e' }],
    ['Sanitäter', { groesse: 1.75, fuelle: .2, kraft: .1, weib: 0, alter: 'erw' }, { oberteil: 'uniform', oben: '#c8342a', unterFarbe: '#dfe23c', hose: '#26304a', streifen: '#d8dcdc', haut: '#e2b08c', haar: '#5a3a1a', schuhe: '#141414', stiefel: true, rucksack: '#c8342a' }],
    ['Ärztin', { groesse: 1.66, fuelle: -.2, kraft: -.3, weib: 1, alter: 'erw' }, { oberteil: 'mantel', jacke: '#f2f2ee', oben: '#6a9ac0', hose: '#6a9ac0', haut: '#e8b894', haar: '#1a1410', lang: true, schuhe: '#e8e8e4' }],
    ['Koch', { groesse: 1.74, fuelle: .9, kraft: .1, weib: 0, alter: 'erw' }, { oberteil: 'uniform', oben: '#f2f0ea', hose: '#2a2a30', knoepfe: '#3a3a40', schuerze: '#e6e4de', haut: '#d8a27a', haar: '#2a1a10', kopf: 'kochmuetze', kopfFarbe: '#f6f4ee', schuhe: '#141414' }],
    ['Büro', { groesse: 1.8, fuelle: -.5, kraft: -.2, weib: 0, alter: 'erw' }, { oberteil: 'jacke', jacke: '#383c46', oben: '#e8eef4', krawatte: '#8a2a30', hose: '#383c46', haut: '#f0c8a8', haar: '#6a4a2a', schuhe: '#121212', tasche: 'koffer', taschenFarbe: '#4a2e1c' }],
    ['Handwerker', { groesse: 1.78, fuelle: .3, kraft: .7, weib: 0, alter: 'erw' }, { oberteil: 'tshirt', oben: '#c43a2c', hose: '#45484e', latz: true, knie: '#1c1c1e', werkzeug: '#2a2a2c', haut: '#d8a27a', haar: '#8a5a2a', stiefel: true, schuhe: '#2a2a2a', tasche: 'kiste', taschenFarbe: '#c43a2c' }],
    ['Bauarbeiter', { groesse: 1.76, fuelle: .6, kraft: .5, weib: 0, alter: 'erw' }, { oberteil: 'tshirt', oben: '#e2ddd0', hose: '#3c3f46', knie: '#1e1e20', weste: '#f07a20', westeStreifen: '#d8d8d0', haut: '#c98d66', haar: '#1a1410', kopf: 'bauhelm', kopfFarbe: '#f0f0ea', stiefel: true, schuhe: '#4a3424' }],
    ['Zimmermann', { groesse: 1.82, fuelle: -.1, kraft: .5, weib: 0, alter: 'erw' }, { oberteil: 'hemd', oben: '#eeece6', kragen: '#eeece6', weste: '#1a1a1c', knoepfe: '#c8c0a0', hose: '#1a1a1c', haut: '#d8a27a', haar: '#5a3a1a', kopf: 'hut', kopfFarbe: '#121212', schuhe: '#121212' }],
  ];
  /* sliders -> measures (metres) */
  function masse(S, r) {
    const H = r.groesse, kind = r.alter === 'kind', alt = r.alter === 'alt', f = r.fuelle, k = r.kraft, w = r.weib;
    const kz = kind ? Math.min(S.kz, 5.2) : S.kz + (alt ? .1 : 0), kopf = H / kz;
    const fussH = .035 * H, bein = H * (kind ? .46 : .5 + .01 * w) * (S.bein || 1), hals = kopf * (kind ? .22 : .3);
    const rumpf = H - bein - kopf - hals * .55;
    const B = H / 1.78; /* breadth scales a little less than height for tall people */
    return { H, kopf, kopfB: S.kopfB * (1 + .1 * f + (kind ? .06 : 0)), hals, rumpf, bein, fussH,
      schulter: .2 * B * S.schulter * (1 + .12 * k - .13 * w + .05 * f) * (kind ? .8 : 1),
      taille: .115 * B * S.taille * (1 + .5 * f + .06 * k - .12 * w) * (kind ? .85 : 1),
      bauch: Math.max(0, f) * .12 * B, brust: w * .034 * B * (1 + .3 * Math.max(0, f)),
      huefte: .13 * B * S.huefte * (1 + .25 * f + .17 * w) * (kind ? .85 : 1), tiefe: .7 + .06 * f + .03 * k,
      glied: .043 * B * S.glied * (1 + .38 * f + .16 * k - .1 * w) * (kind ? .85 : 1),
      hand: .048 * B * S.hand * (1 - .12 * w) * (kind ? .85 : 1), fuss: .14 * B * S.fuss * (1 - .1 * w) * (kind ? .85 : 1),
      haltung: alt ? .22 : 0, seg: S.seg };
  }
  const mat2 = new Map(), M2 = c => { let m = mat2.get(c); if (!m) mat2.set(c, m = new T.MeshLambertMaterial({ color: c, side: T.DoubleSide })); return m; }; const mat = new Map(), M = c => { let m = mat.get(c); if (!m) mat.set(c, m = new T.MeshLambertMaterial({ color: c })); return m; };
  const piv = (p, x, y, z) => { const o = new T.Group(); o.position.set(x, y, z); p.add(o); return o; };
  const box = (p, w, h, d, x, y, z, c) => { const m = new T.Mesh(new T.BoxGeometry(w, h, d), M(c)); m.position.set(x, y + h / 2, z); p.add(m); return m; };
  /* a turned body from a profile [[radius, y], ...] (y downward allowed), squashed in depth by sz */
  const lathe = (p, prof, c, seg, sz, x, y, z, gap) => { if (prof[0][1] > prof[prof.length - 1][1]) prof = prof.slice().reverse(); /* bottom-up, so faces point outward */ const m = new T.Mesh(new T.LatheGeometry(prof.map(([r, yy]) => new T.Vector2(Math.max(.001, r), yy)), gap ? seg + 2 : seg, gap ? gap / 2 : 0, gap ? Math.PI * 2 - gap : Math.PI * 2), M(c)); if (gap) m.material = M2(c); m.position.set(x || 0, y || 0, z || 0); if (sz) m.scale.z = sz; p.add(m); return m; };
  const ball = (p, r, x, y, z, c, sx, sy, sz) => { const m = new T.Mesh(new T.SphereGeometry(r, 8, 6), M(c)); m.position.set(x, y, z); m.scale.set(sx || 1, sy || 1, sz || 1); p.add(m); return m; };
  const dk = (hex, f) => { const c = new T.Color(hex); c.multiplyScalar(f); c.r = Math.min(1, c.r); c.g = Math.min(1, c.g); c.b = Math.min(1, c.b); return '#' + c.getHexString(); };
  /* kl: colours and clothes - oben (top colour), hose, haut, haar, schuhe; oberteil 'pulli' | 'tshirt' | 'hemd' | 'jacke' | 'mantel' (jacke = colour of
     jacket/coat over the top); unten 'hose' | 'shorts' | 'rock' | 'kleid' (rock = skirt colour; kleid: top and skirt in oben); bein = colour of bare legs
     or tights; kopf 'muetze' | 'kappe' | 'hut' (kopfFarbe); frisur 'kurz' | 'lang' | 'zopf' | 'glatze' */
  function build(g, kl, grp) {
    const J = {}, sg = g.seg, gl = g.glied, sl = (g.bein - g.fussH) * .5, tl = g.bein - g.fussH - sl;
    const ob = kl.oberteil || 'pulli', un = kl.unten || 'hose', jk = ob === 'jacke' || ob === 'mantel', top = jk ? kl.jacke : kl.oben, armC = jk ? kl.jacke : kl.oben;
    const legT = kl.lang2 && un === 'kleid' ? kl.oben : un === 'hose' ? kl.hose : un === 'shorts' ? kl.hose : (kl.bein || kl.haut), legS = kl.lang2 && un === 'kleid' ? kl.oben : un === 'hose' ? kl.hose : (kl.bein || kl.haut), rockC = un === 'kleid' ? kl.oben : kl.rock;
    J.root = piv(grp, 0, 0, 0); J.hips = piv(J.root, 0, .92, 0); J.hipH = g.bein;
    /* pelvis */
    lathe(J.hips, [[g.huefte * .55, -.14 * g.H / 1.78], [g.huefte * .92, -.09], [g.huefte, -.02], [g.taille * 1.02, .06]], ob === 'mantel' ? kl.jacke : un === 'kleid' || un === 'rock' ? rockC : kl.hose, sg, g.tiefe * 1.05); /* Runde 684: under a coat the hips take its colour - the trousers showed between the two swinging halves */
    if (un === 'rock' || un === 'kleid' || ob === 'mantel') { const mt = ob === 'mantel', c = mt ? kl.jacke : rockC, L = kl.lang2 ? tl + sl * .74 : mt ? tl + sl * .3 : .06 + tl * (kl.kurz ? .75 : 1.0) + (un === 'kleid' ? sl * .12 : 0), fl = mt ? 1.18 : un === 'kleid' ? 1.24 : 1.26, hb = Math.max(g.huefte * 1.04, mt ? g.huefte * .52 + gl * 1.5 : 0); /* Runde 684: a coat is wider than the thighs in it */
      /* A-line: snug at the hips, flaring smoothly, a straight hem; many segments so the hem pixels stay even */
      const sk = [[g.taille * 1.03 + g.bauch * .3, .07], [hb, -.05], [hb * (1 + (fl - 1) * .3), -L * .4], [hb * (1 + (fl - 1) * .7), -L * .75], [hb * fl, -L]];
      J.rockT = { sk, c, L, mt, hb, fl }; } /* built with the legs: each half swings with its thigh */
    J.chest = piv(J.hips, 0, .06, 0); const R = g.rumpf - .06;
    /* torso: waist -> belly -> chest -> shoulders -> neck */
    const TP = [[g.taille, 0], [g.taille + g.bauch * .3, R * .18], [g.taille * .98 + g.bauch * .25 + (g.schulter - g.taille) * .25, R * .4], [g.schulter * .9, R * .68], [g.schulter, R * .86], [g.schulter * .62, R * .97], [g.hals * .25 + .045, R]];
    if (jk) { lathe(J.chest, TP.map(([r, y], i) => [r * .96, i > 5 ? R * .975 : y]), kl.oben, sg, g.tiefe); /* Runde 684: its rim stood above the collar */ lathe(J.chest, TP.map(([r, y]) => [r * 1.01, y]), top, 12, g.tiefe, 0, 0, 0, .75); } /* open jacket: a gap at the front shows the top */
    else if (kl.unterFarbe) { lathe(J.chest, TP.slice(0, 3), kl.unterFarbe, sg, g.tiefe); lathe(J.chest, TP.slice(2), top, sg, g.tiefe); } /* two-tone jacket: split, no overlap */
    else lathe(J.chest, TP, top, sg, g.tiefe);
    if (g.bauch > .01) ball(J.chest, g.taille * 1.0, 0, R * .17, g.taille * .3 * g.tiefe, kl.unterFarbe || top, 1 + g.bauch * 1.2, .78 + g.bauch, .55 + g.bauch * 5); /* belly: forward and a little sideways, low */
    if (un === 'kleid') lathe(J.chest, [[g.taille * 1.03 + g.bauch * .15, -.01], [g.taille * 1.03 + g.bauch * .15, .045]], kl.guertel || dk(kl.oben, .6), sg, g.tiefe * (1 + g.bauch * 2.2)); /* dress: a sash makes the waist */
    if (ob === 'pulli' && un !== 'kleid') lathe(J.chest, [[g.taille * 1.05 + g.bauch * .2, .03], [g.taille * 1.05 + g.bauch * .2, .075]], dk(kl.oben, .8), sg, g.tiefe * (1 + g.bauch * 2.2)); /* knitted hem band */
    if (!jk && ob !== 'uniform' && un !== 'kleid' && ob !== 'pulli') lathe(J.chest, [[g.taille * 1.02 + g.bauch * .15, -.005], [g.taille * 1.02 + g.bauch * .15, .035]], kl.guertel || '#2a221c', sg, g.tiefe * (1 + g.bauch * 2.2)); /* belt: marks the waist */
    if (jk || ob === 'uniform') { const jc = jk ? kl.jacke : (kl.unterFarbe || kl.oben); lathe(J.chest, [[g.taille * 1.06 + g.bauch * .2, -.13], [g.taille * 1.05 + g.bauch * .2, .02]], jc, sg, g.tiefe * (1.05 + g.bauch * 2)); /* jacket hem over the trousers */
      lathe(J.chest, [[g.hals * .25 + .07, R * .9], [g.hals * .25 + .062, R * 1.04]], dk(jc, .85), 12, g.tiefe, 0, 0, 0, jk ? 1.4 : .5); /* stand collar, open at the front */
      for (const sx of [-1, 1]) box(J.chest, g.schulter * .34, .04, .03, sx * g.schulter * .5, -.05, (g.taille * 1.06 + g.bauch * 1.1) * g.tiefe * .9 + g.bauch * .5, dk(jc, .7)); /* pocket flaps */
      if (jk && g.bauch > .01) ball(J.chest, g.taille * .96, 0, R * .17, g.taille * .3 * g.tiefe + .01, kl.oben, 1 + g.bauch * 1.2, .78 + g.bauch, .55 + g.bauch * 5); /* belly shows in the gap */ }
    if (ob === 'hemd') { box(J.chest, g.schulter * .55, .035, g.schulter * .5, 0, R * .93, .01, kl.kragen || '#eeeae0'); for (const sx of [-1, 1]) box(J.chest, g.schulter * .16, R * .1, .02, sx * g.schulter * .12, R * .86, g.schulter * .5 * g.tiefe + .03, kl.kragen || '#eeeae0'); /* collar points */ box(J.chest, .018, R * .42, .02, 0, R * .48, g.schulter * .93 * g.tiefe, dk(kl.oben, .7)); } /* collar, button line */
    if (g.brust > .005) for (const s of [-1, 1]) ball(J.chest, g.brust, s * g.schulter * .36, R * .64, g.schulter * .55 * g.tiefe, top, 1, .9, 1);
    /* surface of the torso at height y (front, for things lying on it) */
    const rAt = y => { for (let i = 1; i < TP.length; i++) if (y <= TP[i][1]) { const [r0, y0] = TP[i - 1], [r1, y1] = TP[i], t = (y - y0) / (y1 - y0); return r0 + (r1 - r0) * t; } return TP[TP.length - 1][0]; };
    const front = y => rAt(y) * g.tiefe + (y < R * .35 ? g.bauch * (1.4 - y / R * 2) : 0) + .006, bz = g.tiefe * (1 + g.bauch * 2.2);
    const ring = (p, r, y, h, c, sz) => lathe(p, [[r, y - h], [r, y]], c, 12, sz || 1);
    if (kl.weste) { /* high-visibility vest: a shell from the waist to below the shoulders, two reflective bands */
      lathe(J.chest, TP.slice(0, 4).concat([[g.schulter * .96, R * .8], [g.schulter * .5, R * .92]]).map(([r, y], i) => [r * 1.04 + (i < 2 ? g.bauch * .2 : 0), y]), kl.weste, 12, Math.max(g.tiefe * 1.06, bz));
      if (kl.westeStreifen) for (const y of [R * .18, R * .42]) ring(J.chest, (rAt(y) + g.bauch * (y < R * .3 ? .2 : .05)) * 1.06, y, R * .07, kl.westeStreifen, y < R * .3 ? bz : g.tiefe);
      if (kl.taschen) for (const sx of [-1, 0, 1]) box(J.chest, g.schulter * .26, R * .2, .06, sx * g.schulter * .3, R * .34, front(R * .38) + .03, kl.taschen); } /* plate carrier: pouches in a row */
    if (kl.streifen && !kl.weste) for (const y of [R * .16, R * .48]) ring(J.chest, (rAt(y) + g.bauch * (y < R * .3 ? .18 : .04)) * 1.03, y, R * .07, kl.streifen, y < R * .3 ? bz : g.tiefe);
    if (kl.latz) { const lc = kl.hose; lathe(J.chest, TP.slice(0, 3).map(([r, y], i) => [r * 1.03 + (i < 2 ? g.bauch * .15 : 0), y]), lc, sg, bz * .98); /* bib overall: trouser shell up the belly, a bib, straps */
      box(J.chest, g.schulter * .62, R * .34, .02, 0, R * .4, front(R * .57), lc); for (const sx of [-1, 1]) { box(J.chest, g.schulter * .13, R * .5, .02, sx * g.schulter * .36, R * .65, front(R * .65) - .005, lc); box(J.chest, g.schulter * .13, .02, g.schulter * 1.2 * g.tiefe, sx * g.schulter * .4, R * .9, 0, lc); } }
    if (ob === 'hoodie') { lathe(J.chest, [[g.taille * 1.05 + g.bauch * .2, .01], [g.taille * 1.05 + g.bauch * .2, .06]], dk(kl.oben, .8), sg, bz); /* hood on the back, pouch pocket */
      ball(J.chest, g.schulter * .62, 0, R * .93, -g.schulter * .5 * g.tiefe, dk(kl.oben, .92), 1, .62, .7); box(J.chest, g.schulter * 1.0, R * .2, .03, 0, R * .1, front(R * .2) - .01, dk(kl.oben, .8));}
    if (kl.ringel) for (const y of [R * .2, R * .4, R * .6, R * .8]) ring(J.chest, (rAt(y) + g.bauch * (y < R * .3 ? .18 : .04)) * 1.025, y, R * .085, kl.ringel, y < R * .3 ? bz : g.tiefe);
    if (kl.schal) { lathe(J.chest, [[g.hals * .25 + .085, R * .9], [g.hals * .25 + .1, R * 1.0], [g.hals * .25 + .07, R * 1.1]], kl.schal, 10, .95, 0, 0, .012); box(J.chest, g.schulter * .24, R * .42, .035, g.schulter * .2, R * .52, front(R * .72), dk(kl.schal, .88)); }
    if (kl.umhaenge) { const c = kl.umhaenge, L = R * .98; for (const zz of [1, -1]) { const m = box(J.chest, .04, L, .02, 0, 0, zz * (g.schulter * .9 * g.tiefe + .012), dk(c, .75)); m.position.y = R * .48; m.rotation.z = zz * 0 - .55; } box(J.chest, .1, .2, .24, g.huefte * 1.18, -.14, .02, c); box(J.chest, .012, .08, .25, g.huefte * 1.18 + .056, -.02, .02, dk(c, .8)); }
    if (kl.rucksack) for (const sx of [-1, 1]) box(J.chest, g.schulter * .17, R * .5, .02, sx * g.schulter * .52, R * .42, rAt(R * .7) * g.tiefe * .93, dk(kl.rucksack, .8)); /* straps */
    if (kl.krawatte) { box(J.chest, g.schulter * .13, R * .42, .015, 0, R * .5, front(R * .7) - (jk ? rAt(R * .7) * g.tiefe * .04 : 0), kl.krawatte); box(J.chest, g.schulter * .2, .03, .02, 0, R * .9, front(R * .9) - .01, kl.krawatte); }
    if (kl.knoepfe) for (const sx of [-1, 1]) for (const y of [R * .3, R * .5, R * .7]) box(J.chest, .022, .022, .012, sx * g.schulter * .22, y, front(y), kl.knoepfe); /* double-breasted */
    if (kl.schuerze) { box(J.chest, g.schulter * .85, R * .7, .015, 0, R * .08, front(R * .72), kl.schuerze); lathe(J.chest, [[g.taille * 1.04 + g.bauch * .16, -.03], [g.taille * 1.04 + g.bauch * .16, .03]], kl.schuerze, sg, bz); { const ap = new T.Mesh(new T.LatheGeometry([[g.huefte * 1.2, -tl * .85], [g.huefte * 1.12, -tl * .3], [g.huefte * 1.06, .0]].map(([r, y]) => new T.Vector2(r, y)), 8, -1.05, 2.1), M2(kl.schuerze)); ap.scale.z = g.tiefe * 1.15 + g.bauch * 1.5; J.hips.add(ap); } } /* apron: the front half of a skirt */
    if (kl.werkzeug) { ring(J.chest, g.taille * 1.07 + g.bauch * .2, .04, .05, kl.werkzeug, bz * 1.02); for (const sx of [-1, 1]) box(J.chest, .07, .13, .11, sx * (g.taille * 1.05 + g.bauch * .3), -.06, .02, dk(kl.werkzeug, .85)); } /* tool belt with pouches */
    if (kl.holster) for (const sx of [-1, 1]) box(J.chest, .06, .11, .09, sx * (g.taille * 1.06 + g.bauch * .3), -.04, -.02, kl.holster);
    if (kl.gewehr) { const fz = g.schulter * .9 * g.tiefe; box(J.chest, .07, .1, .8, -.07, R * .72, fz + .28, kl.gewehr); box(J.chest, .06, .16, .08, -.07, R * .6, fz + .2, kl.gewehr); } /* Runde 396: rifle held at the shoulder (Einsatzkräfte im Ausbruch) */
    if (kl.rucksack) { const bk = g.schulter * .9 * g.tiefe; box(J.chest, g.schulter * 1.15, R * .56, .14, 0, R * .3, -bk - .07, kl.rucksack); box(J.chest, g.schulter * .9, R * .18, .07, 0, R * .14, -bk - .17, dk(kl.rucksack, .8)); }
    if (kl.tarn) { let sd = 7; const rnd = () => (sd = (sd * 16807) % 2147483647) / 2147483647; /* camouflage blobs sitting in the surface */
      for (let i = 0; i < 40; i++) { const a = rnd() * 6.283, y = rnd() * R * .85, r = rAt(y), c = kl.tarn[i % kl.tarn.length], m = box(J.chest, .04 + rnd() * .035, .035 + rnd() * .03, .06, Math.sin(a) * r * .97, y, Math.cos(a) * r * g.tiefe * .97, c); m.rotation.y = a; } }
    if (kl.rippen) { const y0 = R * .3; box(J.chest, g.schulter * .8, R * .44, .02, -g.schulter * .12, y0, front(R * .5) - .004, '#5a1410'); for (let i = 0; i < 3; i++) box(J.chest, g.schulter * .72, R * .055, .02, -g.schulter * .12, y0 + R * (.06 + i * .14), front(R * .5) + .008, '#e6dcc0'); } /* open chest, ribs */
    if (kl.loecher) { let sd = (kl.seed || 3) + 101; const rnd = () => (sd = (sd * 16807 + 11) % 2147483647) / 2147483647; /* torn clothes: holes showing skin, with a dark rim */
      for (let i = 0; i < kl.loecher; i++) { const a = (rnd() - .5) * 5.5, y = R * (.08 + rnd() * .7), r = rAt(y) + (y < R * .35 ? g.bauch * .3 : 0), zs = g.tiefe * (y < R * .35 ? 1 + g.bauch * 2 : 1), bw = .12 + rnd() * .06, bh = .1 + rnd() * .06;
        const m1 = box(J.chest, bw * 1.3, bh * 1.3, .05, Math.sin(a) * r * .985, y, Math.cos(a) * r * zs * .985, '#2a1c18'); m1.rotation.y = a; const m2 = box(J.chest, bw, bh, .05, Math.sin(a) * r * .995, y, Math.cos(a) * r * zs * .995, kl.haut); m2.rotation.y = a; } }
    if (kl.flecken) { let sd = kl.seed || 3; const rnd = () => (sd = (sd * 16807 + 11) % 2147483647) / 2147483647; /* blood and dirt: spots lying in the surface, mostly at the front */
      for (let i = 0; i < kl.flecken.n; i++) { const a = (rnd() - .5) * 3.6, y = R * (.05 + rnd() * .85), r = rAt(y) + (y < R * .35 ? g.bauch * .3 : 0), m = box(J.chest, .08 + rnd() * .08, .08 + rnd() * .1, .06, Math.sin(a) * r * .97, y, Math.cos(a) * r * g.tiefe * (y < R * .35 ? 1 + g.bauch * 2 : 1) * .97, kl.flecken.c[i % kl.flecken.c.length]); m.rotation.y = a; } }
    lathe(J.chest, [[.05, 0], [.052, g.hals + .03]], kl.haut, 7, 1, 0, R - .02, 0); /* neck */
    J.neck = piv(J.chest, 0, R + g.hals * .8, 0); const K = g.kopf, w = K * g.kopfB * .5;
    lathe(J.neck, [[w * .32, 0], [w * .7, K * .1], [w * .92, K * .3], [w, K * .5], [w * .97, K * .68], [w * .8, K * .88], [w * .3, K * .99], [.001, K]], kl.haut, 9, 1.02);
    for (const s of [-1, 1]) { const zb = kl.hoehlen; if (zb) box(J.neck, w * .5, K * .24, .01, s * w * .4, K * .35, w * .955, zb);
      box(J.neck, w * (zb ? .36 : .27), K * .17, .016, s * w * .42, K * .35, w * .97, kl.augen || '#120c0c');
      ball(J.neck, w * .2, s * w * 1.0, K * .42, 0, kl.haut, .6, 1.2, .9); } /* ear */
    if (!kl.hoehlen && !kl.bart) box(J.neck, w * .4, K * .07, .012, 0, K * .1, w * .84, dk(kl.haut, .62)); /* mouth; brows and nose were lost in the noise at phone size */
    if (kl.bart) { lathe(J.neck, [[w * .5, -K * .03], [w * .82, K * .06], [w * .97, K * .25], [w * .99, K * .34]], kl.haar, 9, 1.06); box(J.neck, w * .44, K * .05, .02, 0, K * .16, w * 1.0, dk(kl.haut, .5)); }
    if (kl.brille) { for (const s of [-1, 1]) box(J.neck, w * .56, K * .2, .02, s * w * .42, K * .35, w * .985, kl.brille); box(J.neck, w * 2.06, K * .05, w * .9, 0, K * .46, w * .1, kl.brille); }
    if (kl.mund) box(J.neck, w * (kl.mundB || .5), K * (kl.mundH || .07), .02, w * .05, K * (kl.mundH ? .06 : .16), w * .88, kl.mund); /* all flat, so their sides catch no light */
    const fr = kl.kopf && kl.frisur === 'locken' ? 'kurz' : kl.frisur || (kl.lang ? 'lang' : 'kurz'), hc = kl.haar, kc = kl.kopfFarbe || '#3a3a3a';
    if (fr === 'iro') { for (let i = 0; i < 5; i++) box(J.neck, w * .3, K * [.26, .4, .46, .42, .3][i], w * .5, 0, K * [.72, .86, .9, .78, .5][i], w * (.72 - i * .42), hc); box(J.neck, w * 1.92, K * .3, w * 1.1, 0, K * .46, -w * .38, dk(kl.haut, .8)); }
    else if (fr !== 'glatze') { lathe(J.neck, kl.kopf && kl.kopf !== 'barett' ? [[w * 1.0, K * .6], [w * 1.03, K * .72], [w * .85, K * .8], [.001, K * .84]] : [[w * 1.07, K * .72], [w * 1.06, K * .82], [w * .9, K * .97], [w * .36, K * 1.08], [.001, K * 1.1]], hc, 9, 1.05, 0, 0, -w * .04); /* Runde 682: under a hat the hair stays low - it stuck out through caps */
      box(J.neck, w * 1.96, K * .34, w * .95, 0, K * .42, -w * .5, hc); /* temples and back of the head */
      if (!kl.kopf && fr !== 'buersten') { const t = box(J.neck, w * 1.2, K * .16, w * .3, -w * .28, K * .7, w * .82, hc); t.rotation.z = -.22; } } /* fringe with a parting */
    if (fr === 'dutt') { ball(J.neck, w * .46, 0, K * 1.02, -w * .72, hc); box(J.neck, w * 1.7, K * .4, w * .4, 0, K * .25, -w * .84, hc); }
    if (fr === 'locken') for (let i = 0; i < 11; i++) { const a = i / 11 * 6.283 + .3, up = i % 2; if (Math.cos(a) > .72 && !up) continue; ball(J.neck, w * .46, Math.sin(a) * w * .86, K * (up ? .96 : .62), Math.cos(a) * w * .8 - w * .12, hc); }
    if (fr === 'bob') { box(J.neck, w * 2.1, K * .72, w * .5, 0, K * .08, -w * .8, hc); for (const s of [-1, 1]) box(J.neck, w * .3, K * .6, w * 1.3, s * w * .98, K * .12, -w * .12, hc); }
    if (fr === 'kurz') box(J.neck, w * 1.8, K * .5, w * .5, 0, K * .2, -w * .82, hc); /* Runde 352: back hair reaches past the skull (it lay inside it - bald from behind) */
    if (fr === 'lang') { box(J.neck, w * 2.02, K * 1.0, w * .42, 0, -K * .22, -w * .86, hc); for (const s of [-1, 1]) box(J.neck, w * .28, K * .72, w * 1.0, s * w * .98, K * -.02, -w * .28, hc); }
    if (fr === 'zopf') { box(J.neck, w * 1.8, K * .45, w * .4, 0, K * .25, -w * .84, hc); box(J.neck, w * .42, K * .55, w * .4, 0, -K * .1, -w * 1.12, hc); }
    if (fr === 'glatze') box(J.neck, w * 2.04, K * .17, w * 1.2, 0, K * .4, -w * .5, hc);
    if (kl.kopf === 'muetze') { lathe(J.neck, [[w * 1.1, K * .64], [w * 1.08, K * .8], [w * .9, K * .98], [w * .3, K * 1.1], [.001, K * 1.12]], kc, 9, 1.05); lathe(J.neck, [[w * 1.13, K * .62], [w * 1.13, K * .72]], dk(kc, .8), 9, 1.06); }
    if (kl.kopf === 'kappe') { lathe(J.neck, [[w * 1.08, K * .7], [w * 1.05, K * .82], [w * .88, K * .96], [w * .3, K * 1.06], [.001, K * 1.07]], kc, 9, 1.05); box(J.neck, w * 1.5, K * .05, w * .9, 0, K * .7, w * 1.15, kc); }
    if (kl.kopf === 'hut') { lathe(J.neck, [[w * 1.42, K * .84], [w * 1.42, K * .88], [w * 1.0, K * .9], [w * .92, K * 1.2], [.001, K * 1.21]], kc, 12, 1, 0, 0, -w * .12); lathe(J.neck, [[w * 1.01, K * .91], [w * 1.01, K * .98]], dk(kc, .55), 12, 1.01, 0, 0, -w * .12); /* brim high and set back so the face stays visible from above */ }
    if (kl.hoerer) { lathe(J.neck, [[w * 1.16, -.02], [w * 1.16, .025]], kl.hoerer, 12, .3, 0, K * .62, 0).rotation.x = Math.PI / 2; for (const s of [-1, 1]) ball(J.neck, w * .3, s * w * 1.1, K * .42, -w * .15, kl.hoerer, .5, 1, 1); }
    const kp = kl.kopf;
    /* Runde 697: Kleidung der anderen Welten */
    if (kp === 'cowboy') { lathe(J.neck, [[w * 1.72, K * .82], [w * 1.72, K * .87], [w * 1.0, K * .9], [w * .95, K * 1.22], [w * .62, K * 1.36], [.001, K * 1.28]], kc, 12, 1.08, 0, 0, -w * .1); lathe(J.neck, [[w * 1.03, K * .9], [w * 1.01, K * 1.0]], dk(kc, .45), 12, 1.08, 0, 0, -w * .1); for (const q of [-1, 1]) box(J.neck, w * .2, K * .13, w * 2.0, q * w * 1.58, K * .84, -w * .1, dk(kc, 1.12)); }
    if (kp === 'zylinder') { lathe(J.neck, [[w * 1.4, K * .82], [w * 1.4, K * .87], [w * .98, K * .89], [w * 1.0, K * 1.62], [.001, K * 1.63]], kc, 12, 1, 0, 0, -w * .1); lathe(J.neck, [[w * 1.02, K * .9], [w * 1.02, K * 1.02]], kl.kopfBand || '#8a2a30', 12, 1, 0, 0, -w * .1); }
    if (kp === 'stroh') lathe(J.neck, [[w * 1.95, K * .72], [w * 1.95, K * .76], [w * 1.05, K * .92], [w * .8, K * 1.14], [.001, K * 1.18]], kc, 12, 1, 0, 0, -w * .1);
    if (kp === 'haube' || kp === 'bonnet') { lathe(J.neck, [[w * 1.3, -K * .16], [w * 1.16, K * .3], [w * 1.16, K * .66], [w * .95, K * .96], [w * .35, K * 1.08], [.001, K * 1.1]], kc, 12, 1.08, 0, 0, -w * .06, 1.9); if (kp === 'bonnet') lathe(J.neck, [[w * 1.2, K * .3], [w * 1.62, K * .7], [w * 1.2, K * 1.12]], dk(kc, .9), 12, .5, 0, 0, w * .5, 3.4); }
    if (kp === 'kapuze') { lathe(J.neck, [[w * 1.35, -K * .2], [w * 1.22, K * .3], [w * 1.2, K * .7], [w * .9, K * 1.02], [w * .3, K * 1.2], [.001, K * 1.22]], kc, 12, 1.12, 0, 0, -w * .1, 1.7); box(J.neck, w * .5, K * .4, w * .5, 0, K * .74, -w * 1.25, kc); lathe(J.chest, [[g.schulter * 1.22, R * .62], [g.schulter * 1.12, R * .86], [g.hals * .25 + .08, R * 1.04]], dk(kc, .9), 12, g.tiefe * 1.12); }
    if (kp === 'helm') { lathe(J.neck, [[w * 1.0, -K * .06], [w * 1.18, K * .12], [w * 1.18, K * .7], [w * .86, K * 1.0], [.001, K * 1.2]], kc, 9, 1.08); box(J.neck, w * 1.7, K * .1, .03, 0, K * .42, w * 1.2, '#14161c'); box(J.neck, w * .14, K * .5, .03, 0, K * .12, w * 1.24, dk(kc, 1.2)); if (kl.busch) { box(J.neck, w * .3, K * .42, w * 1.3, 0, K * 1.1, -w * .2, kl.busch); box(J.neck, w * .26, K * .7, w * .4, 0, K * .62, -w * 1.1, dk(kl.busch, .85)); } }
    if (kp === 'visier') { lathe(J.neck, [[w * 1.14, K * .5], [w * 1.14, K * .8], [w * .92, K * 1.02], [.001, K * 1.14]], kc, 9, 1.06); box(J.neck, w * 1.9, K * .2, .04, 0, K * .34, w * 1.0, kl.glut || '#38e1ff'); box(J.neck, w * 1.7, K * .26, .03, 0, K * .04, w * .92, dk(kc, .7)); }
    if (kl.maske) { box(J.neck, w * 1.6, K * .32, w * .5, 0, K * .0, w * .66, kl.maske); for (const q of [-1, 1]) ball(J.neck, w * .24, q * w * .6, K * .1, w * .98, dk(kl.maske, 1.4)); }
    if (kl.umhang) lathe(J.chest, [[g.schulter * 1.55, -tl * .98], [g.schulter * 1.32, -tl * .3], [g.schulter * 1.2, R * .55], [g.schulter * 1.08, R * .88], [g.hals * .25 + .07, R * 1.02]], kl.umhang, 12, g.tiefe * 1.2, 0, 0, -.02, 2.7);
    if (kl.wappenrock) { for (const q of [1, -1]) { const zz = q * (g.schulter * .96 * g.tiefe + .012); box(J.chest, g.schulter * 1.25, R * .9, .02, 0, 0, zz, kl.wappenrock); box(J.hips, g.huefte * 1.7, tl * .62, .02, 0, -tl * .56, q * (g.huefte * 1.35 * g.tiefe + .02), dk(kl.wappenrock, .92)); if (kl.wappen) { box(J.chest, g.schulter * .24, R * .5, .02, 0, R * .24, zz + q * .012, kl.wappen); box(J.chest, g.schulter * .74, R * .15, .02, 0, R * .46, zz + q * .012, kl.wappen); } } lathe(J.chest, [[g.taille * 1.22, -.02], [g.taille * 1.22, .05]], '#4a3020', 12, g.tiefe * 1.25); }
    if (kl.poncho) { lathe(J.chest, [[g.schulter * 1.5, R * .12], [g.schulter * 1.32, R * .6], [g.schulter * .9, R * .9], [g.hals * .25 + .07, R * 1.02]], kl.poncho, 12, g.tiefe * 1.15); for (const [y0, q] of [[.17, 1.5], [.42, 1.42]]) lathe(J.chest, [[g.schulter * q, R * y0], [g.schulter * (q - .05), R * (y0 + .12)]], kl.ponchoStreif || '#e8dcc0', 12, g.tiefe * 1.15); }
    if (kl.stab) { const x = g.schulter * 1.42, y0 = -g.bein * .92; box(J.chest, .045, g.H * (kl.stab === 'speer' ? 1.12 : .98), .045, x, y0, g.schulter * .5, '#6e4b2b'); if (kl.stab === 'speer') { box(J.chest, .1, .2, .03, x, y0 + g.H * 1.1, g.schulter * .5, '#c9d0d6'); box(J.chest, .02, .16, .2, x, y0 + g.H * .92, g.schulter * .5 - .12, kl.busch || '#a8242f'); } }
    if (kl.schirm) { const y = R + g.kopf * 1.42; box(J.chest, .03, y - R * .4, .03, g.schulter * .7, R * .4, g.schulter * .7, '#c8ccd8'); lathe(J.chest, [[.44, y - .12], [.4, y - .03], [.24, y + .07], [.001, y + .12]], kl.schirm, 8, 1); lathe(J.chest, [[.45, y - .15], [.45, y - .1]], kl.schirmRand || '#ffffff', 8, 1); }
    if (kp === 'muetze') ball(J.neck, w * .28, 0, K * 1.13, 0, kl.bommel || dk(kc, .7), 1, 1, 1); /* bobble */
    if (kp === 'feuerwehr') { lathe(J.neck, [[w * 1.2, K * .64], [w * 1.2, K * .72], [w * 1.16, K * .88], [w * .95, K * 1.06], [w * .42, K * 1.2], [.001, K * 1.22]], kc, 12, 1.04, 0, 0, -w * .16); /* firefighter helmet with a ridge, visor and neck cloth */
      box(J.neck, w * .3, K * .12, w * 2.1, 0, K * 1.12, -w * .1, dk(kc, .82)); box(J.neck, w * 1.6, K * .1, w * .2, 0, K * .92, w * 1.0, kl.visier || '#c8a848'); box(J.neck, w * 2.1, K * .6, w * .3, 0, K * .15, -w * 1.0, kl.nacken || '#2a2a30'); }
    if (kp === 'stahlhelm') { lathe(J.neck, [[w * 1.26, K * .66], [w * 1.24, K * .76], [w * 1.1, K * .98], [w * .55, K * 1.18], [.001, K * 1.21]], kc, 12, 1.04, 0, 0, -w * .1); lathe(J.neck, [[w * 1.27, K * .68], [w * 1.27, K * .76]], dk(kc, .75), 12, 1.04, 0, 0, -w * .1); } /* combat helmet */
    if (kp === 'bauhelm') { lathe(J.neck, [[w * 1.12, K * .74], [w * 1.1, K * .9], [w * .9, K * 1.08], [w * .38, K * 1.2], [.001, K * 1.22]], kc, 12, 1.06, 0, 0, -w * .08); lathe(J.neck, [[w * 1.3, K * .72], [w * 1.3, K * .77], [w * 1.12, K * .8]], kc, 12, 1.06, 0, 0, -w * .08); box(J.neck, w * .22, K * .08, w * 2.0, 0, K * 1.1, 0, dk(kc, .85)); } /* hard hat: brim all round, top ridge */
    if (kp === 'schirmmuetze') { lathe(J.neck, [[w * 1.07, K * .72], [w * 1.07, K * .88]], kl.kopfBand || '#1a1a20', 12, 1.05); lathe(J.neck, [[w * 1.07, K * .88], [w * 1.2, K * 1.0], [w * 1.2, K * 1.05], [.001, K * 1.07]], kc, 12, 1.06, 0, 0, -w * .06);
      box(J.neck, w * 1.4, K * .05, w * .55, 0, K * .73, w * 1.12, '#141418'); box(J.neck, w * .3, K * .12, .02, 0, K * .93, w * 1.12, kl.abzeichen || '#d8c060'); } /* peaked cap: band, flat crown, black peak, badge */
    if (kp === 'barett') { const b = ball(J.neck, w * 1.12, w * .12, K * .98, -w * .05, kc, 1.05, .3, 1.0); b.rotation.z = -.32; } /* beret, pulled to one side */
    if (kp === 'kochmuetze') { lathe(J.neck, [[w * 1.06, K * .74], [w * 1.06, K * .9]], kc, 12, 1.04); lathe(J.neck, [[w * 1.06, K * .9], [w * 1.34, K * 1.15], [w * 1.36, K * 1.4], [w * 1.0, K * 1.55], [.001, K * 1.58]], kc, 12, 1.04); } /* chef's toque */
    J.upper = []; J.fore = []; J.thigh = []; J.shin = []; J.foot = []; J.hand = [];
    const ua = g.H * .19, fa = g.H * .15, hl = g.hand * 1.9, ts = ob === 'tshirt';
    for (const s of [-1, 1]) {
      const sh = piv(J.chest, s * (g.schulter * .92), R * .84, 0);
      ball(sh, gl * 1.15, 0, -ua * .08, 0, armC, 1, 1, .95); /* shoulder (deltoid) */
      if (ts) { lathe(sh, [[gl * 1.15, .03], [gl * 1.2, -ua * .2], [gl * 1.12, -ua * .48]], kl.oben, sg); lathe(sh, [[gl * .9, -ua * .4], [gl * .86, -ua * .6], [gl * .7, -ua * .95], [gl * .66, -ua]], kl.haut, sg); }
      else lathe(sh, [[gl * .95, .03], [gl * 1.0, -ua * .15], [gl * .92, -ua * .5], [gl * .72, -ua * .95], [gl * .68, -ua]], armC, sg);
      if (kl.streifen) ring(sh, gl * 1.04, -ua * .55, ua * .12, kl.streifen);
      if (kl.tarn) { let sd = 23 + s * 7; const rnd = () => (sd = (sd * 16807) % 2147483647) / 2147483647; for (let i = 0; i < 7; i++) { const a = rnd() * 6.283, y = -rnd() * ua * .9, r = gl * .95, m = box(sh, .03 + rnd() * .02, .035 + rnd() * .03, .04, Math.sin(a) * r, y, Math.cos(a) * r, kl.tarn[i % kl.tarn.length]); m.rotation.y = a; } }
      if (kl.armAbz) box(sh, .02, ua * .22, gl * 1.1, s * gl * 1.0, -ua * .25, 0, kl.armAbz); /* shoulder patch */
      J.upper.push(sh);
      const el = piv(sh, 0, -ua, 0), torn = kl.zerrissen && (s > 0 || kl.zerrissen === 2), fc = ts || torn ? kl.haut : armC;
      lathe(el, [[gl * .7, 0], [gl * .8, -fa * .25], [gl * .6, -fa * .75], [gl * .5, -fa * .9]], fc, sg);
      if (torn) lathe(sh, [[gl * .9, -ua * .78], [gl * .72, -ua * .95], [gl * .7, -ua]], kl.haut, sg); /* torn sleeve */
      if (!ts && !torn) lathe(el, [[gl * .6, -fa * .86], [gl * .6, -fa]], dk(armC, .78), sg); /* sleeve cuff */
      lathe(el, [[g.hand * .4, -fa], [g.hand * .62, -fa - hl * .3], [g.hand * .58, -fa - hl * .7], [g.hand * .3, -fa - hl * .95], [.001, -fa - hl]], kl.handschuh || kl.haut, 7, .55); /* hand: wrist, palm, fingers */
      box(el, g.hand * .3, hl * .38, g.hand * .3, -s * g.hand * .1, -fa - hl * .55, g.hand * .3, kl.handschuh || kl.haut); /* thumb, forward */
      if (s < 0 && kl.korb) { lathe(el, [[.09, -fa - hl - .16], [.14, -fa - hl - .02]], kl.korb, 8, .8); ball(el, .1, 0, -fa - hl - .01, 0, kl.korbVoll || '#c8442c', 1.1, .5, .9); }
      if (s > 0 && kl.tasche) { const tb = kl.tasche === 'kiste'; box(J.hand.length ? el : el, tb ? .12 : .05, tb ? .14 : .22, tb ? .3 : .34, 0, -fa - hl - (tb ? .03 : .1), 0, kl.taschenFarbe || '#4a3020'); } /* briefcase or toolbox, carried */
      J.fore.push(el); J.hand.push(piv(el, 0, -fa - hl, 0));
      const hp = piv(J.hips, s * g.huefte * .52, -.06, 0);
      if (un === 'shorts') { const sw = Math.max(gl * 1.7, g.huefte * .58); lathe(hp, [[sw, .04], [sw * 1.02, -tl * .15], [sw * .96, -tl * .6]], kl.hose, sg); lathe(hp, [[gl * 1.3, -tl * .55], [gl * 1.1, -tl * .8], [gl * .98, -tl]], kl.bein || kl.haut, sg); }
      else lathe(hp, [[gl * 1.55, .04], [gl * 1.6, -tl * .15], [gl * 1.38, -tl * .55], [gl * 1.0, -tl * .95], [gl * .98, -tl]], legT, sg);
      if (J.rockT) { const e = Math.min(tl, J.rockT.L * .82 - .06), rr = y => { const P = [[1.6, 0], [1.6, .15], [1.38, .55], [1.0, .95], [.98, 1]]; for (let i = 1; i < 5; i++) if (y <= P[i][1]) return P[i - 1][0] + (P[i][0] - P[i - 1][0]) * (y - P[i - 1][1]) / (P[i][1] - P[i - 1][1]); return .98; }; lathe(hp, [0, .33, .66, 1].map(t => [gl * rr(t * e / tl) * 1.03, .04 - t * (e + .04)]), J.rockT.c, sg); } /* Runde 684: where a thigh presses through coat or skirt it shows cloth, not trousers or skin */
      if (kl.tarn) { let sd = 11 + s * 5; const rnd = () => (sd = (sd * 16807) % 2147483647) / 2147483647; for (let i = 0; i < 12; i++) { const a = rnd() * 6.283, y = -rnd() * tl * .9, r = gl * (1.5 - .45 * (-y / tl)), m = box(hp, .035 + rnd() * .03, .04 + rnd() * .03, .05, Math.sin(a) * r * .95, y, Math.cos(a) * r * .95, kl.tarn[i % kl.tarn.length]); m.rotation.y = a; } }
      if (J.rockT && kl.lang2 && !J.rockT.mt) { if (s > 0) { const { sk, c, L, hb } = J.rockT, Q = [sk[0], sk[1], [hb * 1.16, -L * .4], [hb * 1.42, -L * .75], [hb * 1.62, -L]]; lathe(J.hips, Q, c, 12, g.tiefe * 1.15); lathe(J.hips, [[hb * 1.6, -L + .05], [hb * 1.65, -L]], dk(c, .72), 12, g.tiefe * 1.15); } } /* Runde 697: langes Kleid aus einem Stück, die Beine bleiben darunter */
      else if (J.rockT) { const { sk, c, L, mt, hb, fl } = J.rockT, gp = mt ? .25 : 0, a0 = s > 0 ? gp : Math.PI, a1 = s > 0 ? Math.PI : Math.PI * 2 - gp; /* Runde 352 (Nutzer: the coat cuts through when walking):
           coat tails, skirts and dresses in two halves hung on the thighs, so the legs never pass through the cloth */
        for (const [pr, col] of [[sk, c], [[[hb * fl * 1.005, -L + .045], [hb * fl * 1.01, -L]], dk(c, .72)]]) { const pp = pr[0][1] > pr[pr.length - 1][1] ? pr.slice().reverse() : pr;
          const m = new T.Mesh(new T.LatheGeometry(pp.map(([r, yy]) => new T.Vector2(Math.max(.001, r), yy)), 9, a0, a1 - a0), M2(col)); m.position.set(-s * g.huefte * .52, .06, 0); m.scale.z = g.tiefe * 1.1; hp.add(m); } }
      J.thigh.push(hp);
      const kn = piv(hp, 0, -tl, 0);
      const rip = kl.hosenRiss && s > 0; lathe(kn, [[gl * 1.0, 0], [gl * 1.18, -sl * .3], [gl * .9, -sl * .65], [gl * .66, -sl * .95], [gl * .64, -sl]], un === 'shorts' || rip ? (kl.bein || kl.haut) : legS, sg); J.shin.push(kn);
      if (rip) { lathe(kn, [[gl * 1.08, .02], [gl * 1.22, -sl * .2]], legS, sg); for (let k = 0; k < 4; k++) box(kn, gl * .5, sl * (.12 + .1 * (k % 2)), gl * .5, Math.sin(k * 1.6) * gl * 1.05, -sl * .24, Math.cos(k * 1.6) * gl * 1.05, legS); } /* ripped off below the knee, ragged */
      if (kl.streifen) { ring(kn, gl * 1.0, -sl * .5, sl * .1, kl.streifen); ring(kn, gl * .86, -sl * .72, sl * .1, kl.streifen); }
      if (kl.knie) box(kn, gl * 1.6, sl * .18, gl * .8, 0, -sl * .1, gl * .75, kl.knie); /* knee pad */
      if (kl.stiefel) lathe(kn, [[gl * .98, -sl * .62], [gl * .86, -sl * .8], [gl * .82, -sl]], kl.schuhe || '#1e1a16', sg); /* boots */
      if (un === 'hose' && !kl.stiefel) lathe(kn, [[gl * .74, -sl * .9], [gl * .74, -sl]], dk(kl.hose, .78), sg);
      const fo = piv(kn, 0, -sl, 0), sc = kl.schuhe || '#2a1d14'; box(fo, gl * 1.45, g.fussH, g.fuss * .72, 0, -g.fussH, g.fuss * .14, sc); box(fo, gl * 1.2, g.fussH * .72, g.fuss * .34, 0, -g.fussH, g.fuss * .62, sc); if (kl.sohle) box(fo, gl * 1.5, g.fussH * .3, g.fuss * 1.0, 0, -g.fussH, g.fuss * .28, kl.sohle); /* sneakers: light sole */ J.foot.push(fo); }
    return J;
  }
  /* poses: 'stehen' upright with a little weight on one leg; 'zombie' bent forward, arms out, a dragged leg */
  function pose(J, g, art, ph) {
    const zb = art === 'zombie' || art === 'zombie2'; F.pose(J, { walk: zb ? .5 : art === 'gehen' || art === 'zielen' ? .85 : 0, run: 0, phase: ph !== undefined ? ph : 1.1, air: 0, tuck: 0, crouch: zb ? .2 : 0, t: 0 }); J.hips.position.y += J.hipH - .92;
    /* Runde 716: laufen (Jogger), sitzen, Gitarre, Foto, Laubbläser, Leine */
    if (art === 'laufen') { F.pose(J, { walk: 1, run: .8, phase: ph !== undefined ? ph : 1.1, air: 0, tuck: 0, crouch: 0, t: 0 }); J.hips.position.y += J.hipH - .92; for (let i = 0; i < 2; i++) { J.upper[i].rotation.z = (i ? 1 : -1) * .16; J.fore[i].rotation.x = -1.5; } return; }
    if (art === 'sitzen') { const s = Math.sin(ph || 0); J.hips.position.y = .53; J.chest.rotation.set(-.04 + s * .015, 0, 0); J.neck.rotation.set(.08, s * .28, 0); for (let i = 0; i < 2; i++) { J.thigh[i].rotation.set(-1.5, 0, (i ? 1 : -1) * .1); J.shin[i].rotation.x = 1.42; J.foot[i].rotation.x = 0; J.upper[i].rotation.set(-.5, 0, (i ? 1 : -1) * .08); J.fore[i].rotation.set(-.95, 0, (i ? -1 : 1) * .35); } return; }
    if (art === 'gitarre' || art === 'foto') { const q = ph || 0, s = Math.sin(q); J.hips.position.y -= .012; J.hips.rotation.z = .03 * s; J.chest.rotation.set(0, .05 * s, -.04 * s); for (let i = 0; i < 2; i++) { J.thigh[i].rotation.set(i ? -.1 : .06, 0, (i ? 1 : -1) * .09); J.shin[i].rotation.x = i ? .14 : .02; J.foot[i].rotation.x = 0; }
      if (art === 'gitarre') { J.neck.rotation.set(.12, .22, .05 * s); J.upper[0].rotation.set(-.42, 0, -.34); J.fore[0].rotation.set(-1.2 + .3 * Math.sin(q * 3), 0, 1.0); J.upper[1].rotation.set(-.55, 0, .5); J.fore[1].rotation.set(-1.5, 0, -.1); }
      else { J.neck.rotation.set(.02, 0, 0); J.upper[0].rotation.set(-1.1, 0, -.18); J.fore[0].rotation.set(-1.25, 0, .5); J.upper[1].rotation.set(-1.1, 0, .18); J.fore[1].rotation.set(-1.25, 0, -.5); } return; }
    if (art === 'leine' || art === 'blasen') { const st = ph === undefined; pose(J, g, st ? 'stehen' : 'gehen', ph); J.upper[0].rotation.set(-.5, 0, -.1); J.fore[0].rotation.set(-.65, 0, 0); if (art === 'blasen') { J.upper[0].rotation.set(-.3, .25 * Math.sin(ph || 0), -.2); J.fore[0].rotation.set(-.55, 0, 0); } return; }
    if (art.startsWith('stehen')) { J.hips.rotation.z = .07; J.chest.rotation.z = -.1; J.chest.rotation.y = .12; J.hips.position.y -= .012; J.thigh[0].rotation.set(.02, 0, -.09); J.shin[0].rotation.x = .02; J.thigh[1].rotation.set(-.24, 0, .1); J.shin[1].rotation.x = .3; J.foot[1].rotation.x = -.06;
      for (let i = 0; i < 2; i++) { J.upper[i].rotation.set(.08 * (i ? 1 : -1), 0, (i ? 1 : -1) * .16); J.fore[i].rotation.set(-.34 - i * .1, 0, (i ? -1 : 1) * .12); } J.neck.rotation.set(-.02, -.16, .05); J.chest.rotation.x = g.haltung; J.neck.rotation.x -= g.haltung * .8;
      if (art === 'stehenHuefte') { J.upper[1].rotation.set(.34, 0, .72); J.fore[1].rotation.set(-.35, 0, -1.45); }
      else if (art === 'stehenHandy') { J.upper[1].rotation.set(-.5, 0, -.12); J.fore[1].rotation.set(-1.75, 0, -.35); J.neck.rotation.set(.26, .1, 0); }
      else if (art === 'stehenArme') { J.upper[0].rotation.set(-.45, 0, .1); J.upper[1].rotation.set(-.5, 0, -.1); J.fore[0].rotation.set(-1.35, 0, 1.0); J.fore[1].rotation.set(-1.45, 0, -1.0); } }
    else if (art === 'zielen' || art === 'anschlag') { J.chest.rotation.x = .08; J.neck.rotation.x = -.08; /* Runde 396: rifle raised, both arms forward to it */
      J.upper[0].rotation.set(-1.2, 0, .32); J.fore[0].rotation.x = -.35; J.upper[1].rotation.set(-1.0, 0, -.12); J.fore[1].rotation.x = -.9;
      if (art === 'anschlag') { J.thigh[0].rotation.x = -.18; J.shin[0].rotation.x = .1; J.thigh[1].rotation.x = .14; J.shin[1].rotation.x = .12; } }
    else if (art === 'gehen') { if (g.kl && g.kl.lang2) for (let i = 0; i < 2; i++) { J.thigh[i].rotation.x *= .5; J.shin[i].rotation.x *= .5; } /* Runde 697: im langen Kleid kleine Schritte */ J.chest.rotation.x += g.haltung; J.neck.rotation.x -= g.haltung * .8; const si = Math.sin(ph === undefined ? 1.1 : ph); J.hips.position.y += Math.abs(si) * -.012; J.hips.rotation.z = Math.cos(ph || 0) * .045; J.chest.rotation.z = -Math.cos(ph || 0) * .06; J.chest.rotation.y *= 1.5; J.neck.rotation.y = -J.chest.rotation.y - J.hips.rotation.y;
      for (let i = 0; i < 2; i++) { J.upper[i].rotation.z = (i ? 1 : -1) * .12; if (g.traegt && i) { J.upper[i].rotation.x *= .3; J.fore[i].rotation.x = -.1; } } }
    else if (art === 'zombie2') { J.thigh[1].rotation.x *= .5; J.shin[1].rotation.x *= .5; J.chest.rotation.set(.3, .15, .12); J.neck.rotation.set(-.12, -.2, .45); /* slumped: arms hang, head lolls to one side */
      J.upper[0].rotation.set(.1, 0, -.05); J.fore[0].rotation.x = -.1; J.upper[1].rotation.set(-.45, 0, .15); J.fore[1].rotation.x = -.5; }
    else { J.thigh[1].rotation.x *= .55; J.shin[1].rotation.x *= .5; J.chest.rotation.x = .42; J.neck.rotation.set(-.42, 0, .12); /* bent forward but the face looks ahead: eyes and mouth stay visible */
      J.upper[0].rotation.set(-.55, 0, -.08); J.fore[0].rotation.x = -.35; J.upper[1].rotation.set(-.95, 0, .08); J.fore[1].rotation.x = -.2; }
    if (zb) zpose(J, g, ph);
  }
  /* Runde 681: five ways to shamble, so a horde is not one figure repeated */
  function zpose(J, g, ph) { const k = g.kl && g.kl.zart || 0, si = Math.sin(ph || 0);
    if (k === 1) { J.upper[0].rotation.set(-1.5, 0, -.12); J.upper[1].rotation.set(-1.35 + si * .1, 0, .14); J.fore[0].rotation.x = -.12; J.fore[1].rotation.x = -.25; J.chest.rotation.x = .2; J.neck.rotation.set(-.3, 0, -.2); }
    else if (k === 2) { J.chest.rotation.set(.62, .2, .1); J.neck.rotation.set(-.7, -.1, .2); J.upper[0].rotation.set(-.5 + si * .2, 0, -.3); J.upper[1].rotation.set(-.35 - si * .2, 0, .3); J.fore[0].rotation.x = -.9; J.fore[1].rotation.x = -.7; }
    else if (k === 3) { J.chest.rotation.set(.1, .3 * si, -.2); J.neck.rotation.set(.1, 0, -.5); J.upper[0].rotation.set(-1.7, 0, .1); J.fore[0].rotation.x = -.3; J.upper[1].rotation.set(.15, 0, .2); J.fore[1].rotation.x = -.1; }
    if (g.kl && g.kl.einarm) J.fore[0].scale.setScalar(.001); J.chest.rotation.z += si * .09; }
  /* turn any outfit into a zombie: pale grey skin (never green), clothes dulled and dirty, dark eye sockets, blood */
  function zombie(kl, seed, stil) { const Cc = new T.Color(), h = {}; const dull = c => { if (!c || typeof c !== 'string') return c; Cc.set(c); Cc.getHSL(h); Cc.setHSL(h.h, h.s * .7, Math.min(.62, h.l * .85 + .03)); return '#' + Cc.getHexString(); };
    const z = {}; for (const k in kl) z[k] = typeof kl[k] === 'string' && kl[k][0] === '#' ? dull(kl[k]) : kl[k];
    const skins = ['#b9b2a4', '#a8a696', '#c2b4a6', '#9c948a', '#b0a28e']; z.haut = skins[seed % skins.length]; if (z.bein && kl.bein === kl.haut) z.bein = z.haut;
    z.augen = '#3a0c0a'; z.mund = '#4a1210';
    if (kl.handschuh) z.handschuh = dull(kl.handschuh); const HAUTZ = { kalt: ['#a4aeb4', '#96a2aa', '#b0b6b8', '#8a969e'], gruenAlt: ['#9aa88a', '#8c9c80', '#a6ae90', '#84927a'], gruen: ['#9cc05a', '#86b04c', '#aac86e', '#7ca04a'], gruenDunkel: ['#6c8a46', '#5e7c3e', '#78944e', '#566e3a'] }; /* green: less pastel, more saturated */ if (HAUTZ[stil]) { z.haut = HAUTZ[stil][seed % 4]; z.augen = '#ffe45a'; z.hoehlen = '#2a1626'; delete z.brille; delete z.hoerer; delete z.bart; z.zart = seed % 5; z.rippen = seed % 4 === 1; z.einarm = seed % 7 === 3; delete z.ringel; delete z.schal; delete z.umhaenge; delete z.tasche; z.mund = '#6a1410'; z.mundB = .8; z.mundH = .26; z.handschuh = '#5a1410'; z.loecher = 2; z.zerrissen = 2; z.hosenRiss = seed % 3 !== 0; if (z.unten === 'hose' && z.hosenRiss) z.bein = z.haut; z.flecken = { n: 12 + seed % 5, c: ['#7a1810', '#5a100c', '#8a2016', '#3a3026'] }; } z.seed = seed * 7 + 3; z.flecken = { n: 4, c: ['#6a1410', '#4a0e0c', '#3a3026', '#7a1c14'] }; z.zerrissen = 2; delete z.kopf; if (seed % 3 === 0 && kl.kopf) z.kopf = kl.kopf; return z; }
  /* --- Ende Kern --- */
  /* ---------- random variants ---------- */
  const pick = (r, a) => a[(r() * a.length) | 0], rng = s => { let x = (s * 9301 + 49297) % 2147483647 || 7; return () => (x = (x * 16807) % 2147483647) / 2147483647; };
  const SKIN = ['#f0c8a8', '#e8b894', '#e2b08c', '#d8a27a', '#c98d66', '#a8714a', '#8d5a3a', '#6a4028'], HAIR = ['#1a1410', '#2a1a10', '#3a2a1a', '#5a3a1a', '#7a4a22', '#b07a3a', '#d9b05a', '#8a3a1a', '#c86a2a', '#3a2418'];
  const TOPS = ['#3f6aa8', '#a84a3a', '#7a8a5a', '#c4a04a', '#6a4a8a', '#4a7a6a', '#8a6a4a', '#e0503a', '#d8d4c8', '#2a2a2e', '#5a6a80', '#b86a8a', '#3a5a3a', '#c8b89a', '#7a2a30', '#e8e4dc', '#e0a030', '#3a8a9a', '#d86a4a', '#8ab0c8'];
  const BOTS = ['#3c3c46', '#34446a', '#46628e', '#5a7ca8', '#5a5a58', '#6a6248', '#3a4048', '#7a6448', '#a08c64', '#48566a'];
  const JACK = ['#34465e', '#5a5444', '#2a2a2e', '#6a5a46', '#4a3a2a', '#7a3a2a', '#3a4a3a', '#8a8278', '#1e2a44'];
  function body(r, o) { o = o || {}; const weib = o.weib !== undefined ? o.weib : r() < .5 ? 1 : 0, alter = o.alter || (r() < .08 ? 'kind' : r() < .14 ? 'alt' : 'erw');
    const g = alter === 'kind' ? 1.05 + r() * .4 : (weib ? 1.6 : 1.72) + (r() + r() + r() - 1.5) * .12;
    return { groesse: o.groesse || g, fuelle: o.fuelle !== undefined ? o.fuelle : Math.max(-1, Math.min(1, (r() + r() - 1) * 1.1 + (alter === 'alt' ? .2 : 0))), kraft: (r() - .5) * 1.2 + (o.kraft || 0), weib, alter }; }
  function civil(r) { const b = body(r), kl = { haut: pick(r, SKIN), haar: b.alter === 'alt' ? pick(r, ['#8a8a86', '#aaa69e', '#c2beb4']) : pick(r, HAIR), oben: '', hose: pick(r, BOTS), schuhe: pick(r, ['#2a1d14', '#121212', '#4a3424', '#e8e4dc']) };
    kl.oberteil = pick(r, b.alter === 'kind' ? ['tshirt', 'pulli'] : ['pulli', 'tshirt', 'hoodie', 'hoodie', 'hemd', 'jacke', 'jacke', 'mantel']); if (/pulli|tshirt/.test(kl.oberteil) && r() < .35) kl.ringel = pick(r, ['#e8e4dc', '#2c3446', '#c43a2c', '#e0a030']); if (kl.oberteil === 'jacke' || kl.oberteil === 'mantel') kl.jacke = pick(r, JACK);
    { const a = new T.Color(kl.haut), c = new T.Color(); for (let i = 0; i < 6; i++) { kl.oben = pick(r, TOPS); c.set(kl.oben); if (Math.abs(a.r - c.r) + Math.abs(a.g - c.g) + Math.abs(a.b - c.b) > .42) break; } }
    if (kl.oberteil === 'hemd') kl.kragen = r() < .5 ? '#eeeae0' : kl.oben;
    kl.unten = b.weib && b.alter !== 'kind' ? pick(r, ['hose', 'hose', 'rock', 'kleid']) : r() < .15 ? 'shorts' : 'hose'; if (kl.unten === 'rock') kl.rock = pick(r, BOTS.concat(['#8a3a3a', '#3a5a8a'])); if (kl.unten !== 'hose' && kl.unten !== 'shorts' || r() < .3) kl.bein = r() < .5 ? kl.haut : pick(r, ['#3a3036', '#1a1a1e', '#7a6260']);
    kl.frisur = b.alter === 'alt' && !b.weib && r() < .5 ? 'glatze' : b.weib ? pick(r, ['lang', 'lang', 'zopf', 'bob', 'dutt', 'locken']) : pick(r, ['kurz', 'kurz', 'buersten', 'locken', 'lang']);
    if (!b.weib && b.alter !== 'kind' && r() < .35) kl.bart = 1;
    if (r() < .22) { kl.kopf = pick(r, ['muetze', 'kappe', 'kappe', 'hut']); kl.kopfFarbe = pick(r, kl.kopf === 'hut' ? ['#8a6a44', '#4a3a2a', '#b89a68', '#3a3a40'] : JACK.concat(['#a83a3a', '#2a6aa8'])); } else if (r() < .12) kl.hoerer = pick(r, ['#2a2a2e', '#d84a3a', '#e8e4dc']);
    if (r() < .12) kl.brille = '#1a1a20'; if (r() < .16 && kl.oberteil !== 'tshirt') kl.schal = pick(r, ['#c43a2c', '#e0a030', '#3a7a8a', '#e8e4dc', '#6a4a8a']);
    { const q = r(); if (q < .2) kl.rucksack = pick(r, ['#c4502c', '#34608a', '#4a6a3a', '#3a3a44', '#d0a030']); else if (q < .38 && b.alter !== 'kind') kl.umhaenge = pick(r, ['#8a5a34', '#4a2e1c', '#a83a3a', '#34445a']); }
    if (kl.unten === 'shorts' || kl.oberteil === 'tshirt' && r() < .5) kl.sohle = '#e8e4dc'; if (r() < .12 && b.alter === 'erw') { kl.tasche = 'koffer'; kl.taschenFarbe = pick(r, ['#4a2e1c', '#1a1a1a']); }
    return { name: 'Passant', r: b, kl, stand: pick(r, ['stehen', 'stehen', 'stehenHuefte', 'stehenHandy', 'stehenHandy']) }; }
  const BI = n => BERUFE.find(b => b[0] === n);
  function beruf(name, r, o) { const e = BI(name); if (!e) return civil(r); const kl = Object.assign({}, e[2]); o = o || {};
    const b = body(r, Object.assign({ alter: 'erw', weib: o.weib !== undefined ? o.weib : e[1].weib ? (r() < .8 ? 1 : 0) : (r() < .2 ? 1 : 0), kraft: e[1].kraft * .5 }, o));
    kl.haut = pick(r, SKIN); kl.haar = pick(r, HAIR.slice(0, 8)); kl.frisur = b.weib ? pick(r, ['zopf', 'zopf', 'lang', 'kurz']) : 'kurz';
    if (name === 'Soldat') { const k = r(); if (k < .4) { kl.kopf = 'stahlhelm'; } else if (k < .75) { kl.kopf = 'barett'; kl.kopfFarbe = pick(r, ['#7a1e24', '#2e4a2a', '#2a2a2e', '#5a1e3a']); } else delete kl.kopf;
      if (r() < .4) delete kl.weste; if (r() < .5) delete kl.rucksack; if (r() < .4) delete kl.handschuh; if (r() < .5) delete kl.knie; kl.frisur = b.weib ? 'zopf' : 'kurz'; }
    if (name === 'Polizei') { if (r() < .4) { delete kl.weste; kl.oben = '#2e4a78'; kl.oberteil = 'uniform'; kl.armAbz = '#c8c8c0'; } if (r() < .35) delete kl.kopf; }
    if (name === 'Feuerwehr' && r() < .3) delete kl.kopf;
    if (name === 'Bauarbeiter') { kl.kopfFarbe = pick(r, ['#f0f0ea', '#f2cc28', '#f07a20', '#3a6ad0']); kl.weste = pick(r, ['#f07a20', '#e0e040']); kl.oben = pick(r, ['#e2ddd0', '#3a3a40', '#a84a3a', '#5a6a80']); if (r() < .3) delete kl.kopf; }
    if (name === 'Handwerker') { kl.oben = pick(r, ['#c43a2c', '#2a2a2e', '#3a5a8a', '#e2ddd0', '#5a7a3a']); kl.hose = pick(r, ['#45484e', '#2a3a5a', '#5a4a3a', '#1e1e22']); if (r() < .5) delete kl.tasche; if (r() < .5) delete kl.latz; }
    if (name === 'Büro') { const s = pick(r, ['#383c46', '#1e2a44', '#2a2a2e', '#5a5a60', '#4a4036']); kl.jacke = kl.hose = s; kl.krawatte = r() < .7 && !b.weib ? pick(r, ['#8a2a30', '#2a3a6a', '#3a3a3a', '#6a5a2a']) : null; kl.oben = pick(r, ['#e8eef4', '#f0ece4', '#c8d8e8']);
      if (b.weib) { kl.unten = r() < .6 ? 'rock' : 'hose'; kl.rock = s; kl.bein = '#3a3036'; } if (r() < .4) delete kl.tasche; }
    if (name === 'Ärztin' && !b.weib) kl.frisur = 'kurz';
    if (name === 'Koch' && r() < .3) delete kl.kopf;
    return { name, r: b, kl }; }
  /* the passer-by mix: mostly ordinary people, some at work */
  const JOBS = ['Bauarbeiter', 'Handwerker', 'Büro', 'Büro', 'Koch', 'Ärztin', 'Polizei', 'Sanitäter', 'Feuerwehr', 'Soldat', 'Soldat', 'Zimmermann'];
  function passant(seed) { const r = rng(seed); return r() < .7 ? civil(r) : beruf(pick(r, JOBS), r); }

  /* ---------- the atlas ---------- */
  const FW = 48, FH = 86, PPM = 40, EL = 29 * Math.PI / 180, ND = 8, NF = 8, NC = ND * (NF + 1);
  let GL = null;
  function ctx() { if (GL) return GL; const R = new T.WebGLRenderer({ antialias: false, alpha: true, preserveDrawingBuffer: false }); R.setPixelRatio(1); R.setSize(FW, FH);
    const rt = new T.WebGLRenderTarget(FW * NC, FH), sc = new T.Scene(), sun = new T.DirectionalLight(0xffffff, 1); sc.add(new T.AmbientLight(0xffffff, .28), sun);
    const cam = new T.OrthographicCamera(-FW / 2 / PPM, FW / 2 / PPM, FH / PPM - .25, -.25, -20, 20); return GL = { R, rt, sc, sun, cam, BASIC: new Map(), WHITE: new T.MeshLambertMaterial({ color: 0xffffff }) }; }
  function free() { if (!GL) return; GL.rt.dispose(); GL.R.dispose(); try { GL.R.forceContextLoss(); } catch (e) { } GL = null; }
  const Cc = new T.Color(), hsl = {};
  const ramp = (r, g, b, lv) => { Cc.setRGB(r / 255, g / 255, b / 255); Cc.getHSL(hsl); let { h, s, l } = hsl; const tw = (h0, t, k) => { let dh = t - h0; dh -= Math.round(dh); return h0 + dh * k; };
    if (l < .2) l = .1 + l * .5; if (lv === 0) { const c = s * (1 - Math.abs(2 * l - 1)); h = tw(h, .72, .08); l *= .68; s = Math.min(s * .85, c * .74 / (1.001 - Math.abs(2 * l - 1))); } /* Runde 684: a light colour got more colourful when darkened (HSL) - pale skin turned bright orange in the shade */ else if (lv === 2) { h = tw(h, .13, .06); l = Math.min(.86, l * 1.1 + .045); s *= .95; } Cc.setHSL((h + 1) % 1, s, l); return [Cc.r * 255, Cc.g * 255, Cc.b * 255]; };
  /* one variant: pose every cell, render all cells of a pass into the wide target, read back once; then shade, inner lines, outline */
  function ding(d, J, g) { const R = g.rumpf - .06, vo = g.schulter * g.tiefe, hy = -g.H * .15 - g.hand * 1.2;
    if (d === 'gitarre') { const G = piv(J.chest, -.02, R * .26, vo + .1); G.rotation.z = .32; ball(G, .19, -.13, 0, 0, '#c07a34', 1, 1, .32); ball(G, .145, .08, 0, 0, '#c07a34', 1, 1, .4); box(G, .1, .1, .03, .0, -.05, .06, '#3a2418'); box(G, .5, .055, .05, .42, -.028, .02, '#4a2f1c'); box(G, .13, .09, .05, .71, -.045, .02, '#2a1c14'); }
    if (d === 'kamera') { box(J.neck, .19, .13, .1, 0, g.kopf * .42, g.kopf * .62, '#26262c'); box(J.neck, .1, .1, .1, 0, g.kopf * .46, g.kopf * .62 + .09, '#4a4e58'); }
    if (d === 'buch') { const B = piv(J.chest, 0, R * .22, vo + .24); B.rotation.x = -.9; box(B, .32, .22, .03, 0, 0, 0, '#f1ece0'); box(B, .34, .24, .02, 0, -.01, -.025, '#a83f3a'); }
    if (d === 'blaeser') { box(J.chest, .36, .42, .2, 0, R * .2, -vo - .12, '#e8731c'); box(J.chest, .26, .16, .1, 0, R * .32, -vo - .24, '#3a3c42'); const T0 = piv(J.fore[0], 0, hy, 0); T0.rotation.x = -.25; box(T0, .1, .12, .12, 0, -.06, 0, '#e8731c'); box(T0, .09, .72, .09, 0, -.74, .05, '#34363c'); box(T0, .13, .1, .13, 0, -.8, .05, '#e8731c'); } }
  function variant(v, out, W) {
    const { R, rt, sc, sun, cam, BASIC, WHITE } = ctx(), g = masse(STIL, v.r), grp = new T.Group(), J = build(g, v.kl, grp); g.kl = v.kl; g.traegt = !!v.kl.tasche; if (v.stand === 'stehenHandy') box(J.fore[1], .05, .11, .02, 0, -g.H * .15 - g.hand * 1.9, g.hand * .5, '#181820'); if (v.ding) ding(v.ding, J, g); sc.add(grp); /* phone in the hand, hidden while walking? it swings along */
    const meshes = []; grp.traverse(m => { if (m.isMesh) { meshes.push(m); m.userData.c = m.material.color.getHex(); } });
    const pass = lit => { for (const m of meshes) { if (lit) m.material = WHITE; else { const c = m.userData.c; let b = BASIC.get(c); if (!b) BASIC.set(c, b = new T.MeshBasicMaterial({ color: c })); m.material = b; } }
      R.setRenderTarget(rt); rt.scissorTest = false; R.setClearColor(0, 0); R.clear(); rt.scissorTest = true;
      for (let f = 0; f <= NF; f++) for (let d = 0; d < ND; d++) { const c = d * (NF + 1) + f, az = d * Math.PI / 4; /* standing cells last: that pose sets joints the walk does not reset */
        pose(J, g, f < NF ? v.art : v.stand, f < NF ? (f + .5) / NF * Math.PI * 2 : undefined);
        const cx = Math.sin(az) * Math.cos(EL), cz = Math.cos(az) * Math.cos(EL), cy = Math.sin(EL); cam.position.set(cx * 6, cy * 6, cz * 6); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
        const left = new T.Vector3(-1, 0, 0).applyQuaternion(cam.quaternion); sun.position.set(cx * 4 + left.x * 3, 5.5, cz * 4 + left.z * 3);
        rt.viewport.set(c * FW, 0, FW, FH); rt.scissor.set(c * FW, 0, FW, FH); R.setRenderTarget(rt); /* r128 takes a target's viewport and scissor only here */ R.render(sc, cam); }
      rt.scissorTest = false; const b = new Uint8Array(FW * NC * FH * 4); R.readRenderTargetPixels(rt, 0, 0, FW * NC, FH, b); R.setRenderTarget(null); return b; };
    const base = pass(false), lit = pass(true); sc.remove(grp); grp.traverse(m => { if (m.isMesh) m.geometry.dispose(); });
    const BW = FW * NC, at = (x, y) => ((FH - 1 - y) * BW + x) * 4, tmp = new Uint8ClampedArray(BW * FH * 4);
    for (let c = 0; c < NC; c++) { const x0 = c * FW, op = (x, y) => x >= x0 && y >= 0 && x < x0 + FW && y < FH && base[at(x, y) + 3] > 128;
      for (let y = 0; y < FH; y++) for (let x = x0; x < x0 + FW; x++) { if (!op(x, y)) continue; const i = at(x, y), o = (y * BW + x) * 4, L = lit[i] / 255; let col = ramp(base[i], base[i + 1], base[i + 2], L < .38 ? 0 : L < .79 ? 1 : 2);
        if (op(x, y - 1)) { const j = at(x, y - 1); if (Math.abs(base[j] - base[i]) + Math.abs(base[j + 1] - base[i + 1]) + Math.abs(base[j + 2] - base[i + 2]) > 60 && base[j] + base[j + 1] + base[j + 2] > base[i] + base[i + 1] + base[i + 2]) col = col.map(q => q * .82); }
        tmp[o] = col[0]; tmp[o + 1] = col[1]; tmp[o + 2] = col[2]; tmp[o + 3] = 255; }
      for (let y = 0; y < FH; y++) for (let x = x0; x < x0 + FW; x++) { const o = (y * BW + x) * 4, oo = ((v.row * FH + y) * W + x) * 4; if (tmp[o + 3]) { out[oo] = tmp[o]; out[oo + 1] = tmp[o + 1]; out[oo + 2] = tmp[o + 2]; out[oo + 3] = 255; continue; } let n = -1;
        for (const [dx, dy] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) { const xx = x + dx, yy = y + dy; if (xx < x0 || yy < 0 || xx >= x0 + FW || yy >= FH) continue; const q = (yy * BW + xx) * 4; if (tmp[q + 3]) { n = q; break; } }
        if (n < 0) continue; Cc.setRGB(tmp[n] / 255, tmp[n + 1] / 255, tmp[n + 2] / 255); Cc.getHSL(hsl); { let dh = .74 - hsl.h; dh -= Math.round(dh); Cc.setHSL((hsl.h + dh * .35 + 1) % 1, Math.min(.6, hsl.s * .7 + .1), Math.min(.22, .05 + hsl.l * .3)); }
        out[oo] = Cc.r * 255; out[oo + 1] = Cc.g * 255; out[oo + 2] = Cc.b * 255; out[oo + 3] = 254; } } /* 254 marks the outline */
  }
  const colsOf = kl => { const c = []; for (const k of ['oben', 'hose', 'jacke', 'haut', 'haar', 'weste', 'rock', 'unterFarbe']) if (kl[k] && kl[k][0] === '#') { Cc.set(kl[k]); c.push([Cc.r, Cc.g, Cc.b]); } return c.length ? c : [[.6, .5, .4]]; };

  /* ---------- a crowd: one instanced quad per figure, cell chosen per figure every frame ---------- */
  const QUAD = (() => { const g = new T.BufferGeometry(); g.setAttribute('position', new T.BufferAttribute(new Float32Array([-.5, 0, 0, .5, 0, 0, .5, 1, 0, -.5, 1, 0]), 3)); g.setIndex([0, 1, 2, 0, 2, 3]); return g; })();
  /* list: [{ r, kl, art, stand }], done(crowd) when the atlas is ready; built a few variants per frame so loading never stalls */
  const SHQ = (() => { const g = new T.BufferGeometry(); g.setAttribute('position', new T.BufferAttribute(new Float32Array([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1]), 3)); g.setIndex([0, 2, 1, 0, 3, 2]); return g; })();
  /* the patch lies on the ground, a little towards the camera so slopes don't swallow it, but behind the shoes of its figure (.6) */
  const shMat = (attr, pos, gr, U, dir, vor) => new T.ShaderMaterial({ uniforms: U || {}, transparent: true, depthWrite: false, blending: T.MultiplyBlending, premultipliedAlpha: true,
    vertexShader: attr + ' varying vec2 vP; varying float vF; void main() { vP = position.xz; vec2 gr = ' + gr + '; if (gr.x < .01) { gl_Position = vec4(2., 2., 2., 1.); return; } vec2 q = position.xz * gr, w = ' + (dir || 'vec2(1., 0.)') + '; vec4 mv = viewMatrix * vec4(' + pos + ' + vec3(q.x * w.x - q.y * w.y, .04, q.x * w.y + q.y * w.x), 1.); vF = clamp((-mv.z - 45.) / 25., 0., 1.); if (vF >= 1.) { gl_Position = vec4(2., 2., 2., 1.); return; } vec4 a = projectionMatrix * vec4(mv.xy, mv.z + ' + (vor || '.6') + ', 1.), b = projectionMatrix * vec4(mv.xy, mv.z + ' + (vor ? vor + ' * 2.5' : '.28') + ', 1.); a.z = b.z / b.w * a.w; gl_Position = a; }',
    fragmentShader: 'varying vec2 vP; varying float vF; void main() { float r = dot(vP, vP); if (r > 1.) discard; gl_FragColor = vec4(vec3(mix(r < .4 ? .62 : .78, 1., vF)), 1.); }' });
  function schatten(geo, attr, pos, gr, dir, vor) { const g = new T.InstancedBufferGeometry(); g.setIndex(SHQ.index); g.setAttribute('position', SHQ.getAttribute('position')); for (const k in geo.attributes) if (k !== 'position') g.setAttribute(k, geo.attributes[k]); g.instanceCount = 0;
    const m = new T.Mesh(g, shMat(attr, pos, gr, null, dir, vor)); m.frustumCulled = false; m.renderOrder = -1; return m; }
  /* Runde 681 (Nutzer: outlines only from a certain size on?): the smaller copies of the picture for far figures are built here - an outline pixel
     counts 30 % at half size and nothing at a quarter, so a far figure keeps its colours instead of turning into a dark stick */
  function klein(d, W, H, w) { const w2 = W >> 1, h2 = H >> 1, o = new ImageData(w2, h2), q = o.data;
    for (let y = 0, k = 0; y < h2; y++) for (let x = 0; x < w2; x++, k += 4) { let r = 0, g = 0, b = 0, n = 0, i = (y * 2 * W + x * 2) * 4; for (let j = 0; j < 4; j++) { const p = i + (j & 1) * 4 + (j >> 1) * W * 4, a = d[p + 3]; if (!a) continue; const f = a === 254 ? w : 1; r += d[p] * f; g += d[p + 1] * f; b += d[p + 2] * f; n += f; }
      if (n >= 1) { q[k] = r / n; q[k + 1] = g / n; q[k + 2] = b / n; q[k + 3] = 255; } } return o; }
  function crowd(list, max, scene, done) {
    const NV = list.length, W = FW * NC, H = FH * NV, cv = document.createElement('canvas'); cv.width = W; cv.height = H; const g2 = cv.getContext('2d'), img = g2.createImageData(W, H);
    if (self.HXPAL) HXPAL.canvas(cv); /* Runde 364: palette */
    const tex = new T.CanvasTexture(cv); tex.magFilter = T.NearestFilter; tex.minFilter = T.NearestMipmapNearestFilter; tex.generateMipmaps = false;
    const SU = typeof spriteUniforms !== 'undefined' ? spriteUniforms : null;
    const U = { uRS: HXRS, uTSz: { value: new T.Vector2(W, H) }, uTex: { value: tex }, uGrid: { value: new T.Vector2(NC, NV) }, uLight: SU ? SU.uLight : { value: new T.Color(1, 1, 1) }, uFogColor: SU ? SU.uFogColor : { value: new T.Color() }, uFogDensity: SU ? SU.uFogDensity : { value: 0 } };
    const mat = new T.ShaderMaterial({ uniforms: U, side: T.DoubleSide, extensions: { derivatives: true, shaderTextureLOD: true },
      vertexShader: HXSNAP + `attribute vec4 iP; uniform vec2 uGrid; varying vec2 vUv; varying float vFog, vZu;
        void main() { float w = iP.w; vZu = floor(w / 8192.0); w -= vZu * 8192.0; /* Runde 617: 1 frozen, 2 burnt to ash */ vec4 mv = viewMatrix * vec4(iP.xyz, 1.0); mv.xy += vec2(position.x * ${(FW / PPM).toFixed(3)}, position.y * ${(FH / PPM).toFixed(3)} - .25 + .15 * clamp(1.0 - abs(viewMatrix[1][2]) / .48, 0.0, 1.0)); mv.z += .6; /* screen-facing, feet on the spot, a little towards the camera so slopes don't cut the feet */
          gl_Position = projectionMatrix * mv; /* Runde 490: no pixel snap (figures danced against each other) */ float c = mod(w, uGrid.x), r = floor(w / uGrid.x + .001);
          vUv = vec2((c + position.x + .5) / uGrid.x, 1.0 - (r + 1.0 - position.y) / uGrid.y); vFog = -mv.z; }`,
      fragmentShader: HXSHARP + HXDUNST.glsl + `uniform sampler2D uTex; uniform vec2 uTSz; uniform vec3 uLight, uFogColor; uniform float uFogDensity; varying vec2 vUv; varying float vFog, vZu;
        void main() { vec2 fw = fwidth(vUv) * uTSz; float tp = max(fw.x, fw.y); vec4 c; float ko = smoothstep(1.1, 1.75, tp); if (ko < 1.) { c = hxSharp(uTex, vUv, uTSz, fw); if (ko > 0.) { vec4 e = texture2DLodEXT(uTex, vUv, 1.); c = vec4(mix(c.rgb * c.a, e.rgb * e.a, ko), mix(c.a, e.a, ko)); c.rgb /= max(c.a, .01); } } else c = texture2DLodEXT(uTex, vUv, tp < 2.8 ? 1. : 2.); if (c.a < .5) discard; if (vZu > .5) { float l = dot(c.rgb, vec3(.3, .59, .11)); c.rgb = vZu > 1.5 ? vec3(.13, .11, .10) * (.5 + l) : l > .5 ? vec3(.85, .97, 1.) : l > .26 ? vec3(.45, .74, 1.) : l > .12 ? vec3(.22, .47, .95) : vec3(.10, .23, .62); } vec3 col = c.rgb * min(vZu > .5 && vZu < 1.5 ? max(uLight * 1.05, vec3(.72)) : uLight * 1.05, vec3(1.15)); float f = hxDunst(uFogDensity, vFog);
          gl_FragColor = vec4(mix(col, uFogColor, clamp(f, 0.0, 1.0)), 1.0); }` });
    const geo = new T.InstancedBufferGeometry(); geo.setIndex(QUAD.index); geo.setAttribute('position', QUAD.getAttribute('position'));
    const arr = new Float32Array(max * 4), att = new T.InstancedBufferAttribute(arr, 4); att.setUsage(T.DynamicDrawUsage); geo.setAttribute('iP', att); geo.instanceCount = 0;
    const mesh = new T.Mesh(geo, mat); mesh.frustumCulled = false; mesh.visible = false; scene.add(mesh); const sm = schatten(geo, 'attribute vec4 iP;', 'iP.xyz', 'vec2(.36, .3)'); mesh.add(sm);
    const C = { ready: false, NV, mesh, cols: list.map(v => colsOf(v.kl)), list };
    /* Runde 504 (Nutzer: ruckelt im Stehen): up to 30 ms of variants at a time were one hitch each on the phone (~150 ms) - one variant at a
       time with a frame or two in between */
    let i = 0; const step = () => { list[i].row = i; variant(list[i], img.data, W); i++;
      if (i < NV) return setTimeout(step, list.langsam || 40); g2.putImageData(img, 0, 0); { const m = [cv], a = klein(img.data, W, H, .3); let b = klein(klein(img.data, W, H, 0).data, W >> 1, H >> 1, 1); m.push(a, b); for (let w = W >> 2, h = H >> 2; w > 1 || h > 1;) { w = Math.max(1, w >> 1); h = Math.max(1, h >> 1); m.push(new ImageData(w, h)); } tex.mipmaps = m; } tex.needsUpdate = true; free(); C.ready = true; mesh.visible = true; if (done) done(C); };
    setTimeout(step, 0);
    const SEC = Math.PI / 4;
    /* figures: { x, y, z, h, var, step, stand } - cam: the camera position */
    C.draw = (figs, cam, fk) => { if (!C.ready) return; let n = 0; fk = (fk || 1) * NF / 6;
      for (const p of figs) { if (n >= max) break; const rel = Math.atan2(cam.x - p.x, cam.z - p.z) - p.h, d = ((Math.round(rel / SEC) % ND) + ND) % ND, f = p.stand ? NF : (((p.step * fk) | 0) % NF + NF) % NF;
        arr[n * 4] = p.x; arr[n * 4 + 1] = p.y; arr[n * 4 + 2] = p.z; arr[n * 4 + 3] = (p.var % NV) * NC + d * (NF + 1) + f + (p.tod ? p.tod === 'eis' ? 8192 : 16384 : 0); n++; }
      geo.instanceCount = sm.geometry.instanceCount = n; att.needsUpdate = true; mesh.visible = n > 0; };
    return C; }

  /* ---------- old catalog roles (figur.js, figure editor) -> the new building blocks ---------- */
  const KOPF = { hut: 'hut', polizei: 'schirmmuetze', fwhelm: 'feuerwehr', kappe: 'kappe', muetze: 'muetze', bauhelm: 'bauhelm', kochmuetze: 'kochmuetze', cowboy: 'hut', ritterhelm: 'stahlhelm', haube: 'muetze', visier: 'kappe', militaerhelm: 'stahlhelm', barett: 'barett' };
  function fromDef(d) { d = Object.assign({ bau: 'normal', haut: '#d8a27a', haar: '#3a2a1a', oben: '#3f6aa8', hose: '#33333a', schuhe: '#2a1d14', stil: 'jacke', frisur: 'kurz' }, d);
    const weib = d.bau === 'feminin' || ((d.frisur === 'lang' || d.frisur === 'zopf') && d.bau !== 'kraeftig') ? 1 : 0;
    const r = { groesse: (d.bau === 'kraeftig' ? 1.82 : d.bau === 'schmal' ? 1.75 : 1.77) - weib * .1, fuelle: d.bau === 'kraeftig' ? .25 : d.bau === 'schmal' ? -.5 : d.bau === 'feminin' ? -.2 : 0, kraft: d.bau === 'kraeftig' ? .7 : 0, weib, alter: 'erw' };
    const kl = { haut: d.haut, haar: d.haar, oben: d.oben, hose: d.hose, schuhe: d.schuhe, frisur: d.frisur === 'keine' ? 'glatze' : d.frisur === 'irokese' ? 'kurz' : d.frisur };
    if (d.frisur === 'keine') kl.haar = d.haut;
    const st = d.stil;
    if (st === 'mantel' || st === 'kittel') { kl.oberteil = 'mantel'; kl.jacke = d.oben; kl.oben = d.besatz || '#d8d4c8'; }
    else if (st === 'weste') { kl.oberteil = 'hemd'; kl.weste = d.oben; kl.oben = d.besatz && d.besatz !== d.oben ? d.besatz : '#e2ddd0'; kl.kragen = kl.oben; if (d.streifen) kl.westeStreifen = d.streifen; }
    else if (st === 'hemd') { kl.oberteil = 'hemd'; kl.kragen = d.besatz && d.besatz !== '#1a1a1a' ? d.besatz : d.oben; }
    else if (st === 'kleid') { kl.unten = 'kleid'; kl.kurz = !!d.kurz; kl.bein = d.haut; kl.oberteil = 'pulli'; }
    else { kl.oberteil = 'uniform'; }
    if (d.streifen && st !== 'weste') kl.streifen = d.streifen;
    const k = KOPF[d.kopf]; if (k) { kl.kopf = k; kl.kopfFarbe = d.kopfFarbe || '#3a3a3a'; }
    if (d.ruecken && d.ruecken !== 'umhang') kl.rucksack = d.packFarbe || { flasche: '#c8c8c0', pizzabox: '#c8a060', tasche: '#5a3a24' }[d.ruecken] || '#5a4a32';
    if (d.tarn) kl.tarn = [d.tarn, dk(d.oben, .7), '#2a2a22'];
    if (/soldat|feuerwehr|jaeger|bauarbeiter|ritter/.test(d.id || '')) kl.stiefel = true;
    return { r, kl }; }
  /* a full 3D figure from the new kit for the player (or the editor): same joints as HXFIG (pose works), hips lifted to this body's leg length */
  function make(def, grp) { while (grp.children.length) grp.remove(grp.children[0]); const v = fromDef(def), g = masse(STIL, v.r), base = new T.Group(); grp.add(base);
    const J = build(g, v.kl, base); base.position.y = J.hipH - .92; J.def = Object.assign({}, def); grp.userData = J; return J; }

  /* ---------- the player as a live sprite: every frame the jointed figure is drawn small (base colours + light, own layer, own scene)
     and a quad facing the camera turns it into the same pixel look on the GPU: 3 light steps with hue shift, inner lines, outline ---------- */
  function live(player) {
    const LW = FW * 2; /* Runde 352: twice as wide as a crowd cell, so the figure lying flat mid-flip (1.8 m) still fits */
    const LY = 5, mk = () => new T.WebGLRenderTarget(LW, FH, { minFilter: T.NearestFilter, magFilter: T.NearestFilter, generateMipmaps: false });
    const tB = mk(), tL = mk(), pS = new T.Scene(), cam = new T.OrthographicCamera(-LW / 2 / PPM, LW / 2 / PPM, FH / PPM - .25, -.25, -30, 30); cam.layers.set(LY);
    const sun = new T.DirectionalLight(0xffffff, 1), amb = new T.AmbientLight(0xffffff, .28); sun.layers.set(LY); amb.layers.set(LY); pS.add(sun, amb, sun.target);
    const SU = typeof spriteUniforms !== 'undefined' ? spriteUniforms : null, BASIC = new Map(), WHITE = new T.MeshLambertMaterial({ color: 0xffffff });
    const U = { uRS: HXRS, tB: { value: tB.texture }, tL: { value: tL.texture }, uRes: { value: new T.Vector2(LW, FH) }, uPos: { value: new T.Vector3() }, uLight: SU ? SU.uLight : { value: new T.Color(1, 1, 1) }, uFogColor: SU ? SU.uFogColor : { value: new T.Color() }, uFogDensity: SU ? SU.uFogDensity : { value: 0 } };
    const mat = new T.ShaderMaterial({ uniforms: U, side: T.DoubleSide,
      vertexShader: HXSNAP + `uniform vec3 uPos; varying vec2 vUv; varying float vFog;
        void main() { vec4 mv = viewMatrix * vec4(uPos, 1.0); mv.xy += vec2(position.x * ${(LW / PPM).toFixed(3)}, position.y * ${(FH / PPM).toFixed(3)} - .25); mv.z += .6; gl_Position = projectionMatrix * mv; vUv = vec2(position.x + .5, position.y); vFog = -mv.z; }`,
      fragmentShader: HXDUNST.glsl + `uniform sampler2D tB, tL; uniform vec2 uRes; uniform vec3 uLight, uFogColor; uniform float uFogDensity; varying vec2 vUv; varying float vFog;
        vec3 rgb2hsl(vec3 c) { float mx = max(max(c.r, c.g), c.b), mn = min(min(c.r, c.g), c.b), l = (mx + mn) * .5, h = 0., s = 0.;
          if (mx > mn) { float d = mx - mn; s = l > .5 ? d / (2. - mx - mn) : d / (mx + mn); if (mx == c.r) h = (c.g - c.b) / d + (c.g < c.b ? 6. : 0.); else if (mx == c.g) h = (c.b - c.r) / d + 2.; else h = (c.r - c.g) / d + 4.; h /= 6.; } return vec3(h, s, l); }
        float h2r(float p, float q, float t) { t = fract(t); if (t < 1. / 6.) return p + (q - p) * 6. * t; if (t < .5) return q; if (t < 2. / 3.) return p + (q - p) * (2. / 3. - t) * 6.; return p; }
        vec3 hsl2rgb(vec3 c) { if (c.y <= 0.) return vec3(c.z); float q = c.z < .5 ? c.z * (1. + c.y) : c.z + c.y - c.z * c.y, p = 2. * c.z - q; return vec3(h2r(p, q, c.x + 1. / 3.), h2r(p, q, c.x), h2r(p, q, c.x - 1. / 3.)); }
        float tw(float h0, float t, float k) { float dh = t - h0; dh -= floor(dh + .5); return h0 + dh * k; }
        bool op(vec2 uv) { return uv.x > 0. && uv.y > 0. && uv.x < 1. && uv.y < 1. && texture2D(tB, uv).a > .5; }
        vec3 shade(vec2 uv) { vec4 b = texture2D(tB, uv), li = texture2D(tL, uv); float L = li.a < .5 ? .6 : li.r; vec3 h = rgb2hsl(b.rgb);
          if (L < .38) { h.x = tw(h.x, .72, .08); h.y *= .8; h.z *= .66; } else if (L >= .84) { h.x = tw(h.x, .13, .05); h.z = min(.84, h.z * 1.07 + .025); h.y *= .95; } h.x = fract(h.x); return hsl2rgb(h); }
        void main() { vec2 e = 1. / uRes, uv = (floor(vUv * uRes) + .5) * e; vec3 col;
          if (!op(uv)) { vec2 n = vec2(-1.); if (op(uv - vec2(0., e.y))) n = uv - vec2(0., e.y); else if (op(uv + vec2(0., e.y))) n = uv + vec2(0., e.y); else if (op(uv + vec2(e.x, 0.))) n = uv + vec2(e.x, 0.); else if (op(uv - vec2(e.x, 0.))) n = uv - vec2(e.x, 0.);
            if (n.x < 0.) discard; vec3 h = rgb2hsl(shade(n)); h.x = fract(tw(h.x, .74, .35)); h.y = min(.6, h.y * .6 + .1); h.z = min(.16, h.z * .28); col = hsl2rgb(h); }
          else { col = shade(uv); vec2 up = uv + vec2(0., e.y); if (op(up)) { vec3 a = texture2D(tB, uv).rgb, b = texture2D(tB, up).rgb; vec3 d = abs(a - b); if (d.r + d.g + d.b > .235 && b.r + b.g + b.b > a.r + a.g + a.b) col *= .82; } }
          col *= min(uLight * 1.05, vec3(1.15)); float f = hxDunst(uFogDensity, vFog); gl_FragColor = vec4(mix(col, uFogColor, clamp(f, 0.0, 1.0)), 1.0); }` });
    const g4 = new T.BufferGeometry(); g4.setAttribute('position', QUAD.getAttribute('position')); g4.setIndex(QUAD.index);
    const quad = new T.Mesh(g4, mat); quad.frustumCulled = false; quad.renderOrder = 1; quad.visible = false; const sU = { uG: { value: new T.Vector4() } }, sq = new T.Mesh(SHQ, shMat('uniform vec4 uG;', 'uG.xyz', 'vec2(.36, .3) * uG.w', sU)); sq.frustumCulled = false; sq.renderOrder = -1; quad.add(sq);
    const cc = new T.Color(), dir = new T.Vector3(), left = new T.Vector3(), foot = new T.Vector3();
    const L = { quad, on: true,
      render(R, gameCam) { const par = player.parent; if (!quad.parent && par) par.add(quad);
        if (!L.on || !player.visible || !par) { quad.visible = false; player.traverse(o => o.layers.enableAll()); return; }
        player.traverse(o => o.layers.set(LY)); /* hidden from the game camera, seen by the sprite camera */
        if (gameCam.isOrthographicCamera) dir.setFromMatrixColumn(gameCam.matrixWorld, 2); else dir.copy(gameCam.position).sub(player.position); dir.normalize();
        /* Runde 352 (Nutzer: in the double-jump flip the figure vanishes for a moment): the frame follows the body's middle, not the feet -
           upside down the body hung below the picture. foot = where the feet would be if the figure stood upright at its middle */
        player.updateMatrixWorld(true); foot.set(0, .9, 0); player.localToWorld(foot); foot.y -= .9;
        cam.position.copy(foot).addScaledVector(dir, 12); cam.up.set(0, 1, 0); cam.lookAt(foot); cam.updateMatrixWorld();
        left.set(-1, 0, 0).applyQuaternion(cam.quaternion); sun.position.set(player.position.x + dir.x * 4 + left.x * 3, player.position.y + 5.5, player.position.z + dir.z * 4 + left.z * 3); sun.target.position.copy(player.position); sun.target.updateMatrixWorld();
        const ms = []; player.traverse(o => { if (o.isMesh && o.material && o.material.color && !o.material.map) ms.push(o); });
        R.getClearColor(cc); const ca = R.getClearAlpha(), rt0 = R.getRenderTarget(); pS.add(player); R.setClearColor(0, 0);
        for (const m of ms) { if (!m.userData.lam) m.userData.lam = m.material; const c = m.userData.lam.color.getHex(); let b = BASIC.get(c); if (!b) BASIC.set(c, b = new T.MeshBasicMaterial({ color: c, side: m.userData.lam.side })); m.material = b; }
        R.setRenderTarget(tB); R.clear(); R.render(pS, cam);
        for (const m of ms) m.material = WHITE; R.setRenderTarget(tL); R.clear(); R.render(pS, cam);
        for (const m of ms) m.material = m.userData.lam; par.add(player); R.setRenderTarget(rt0); R.setClearColor(cc, ca);
        U.uPos.value.copy(foot); quad.visible = true; { const p = L.p, y = player.position.y; if (!p || p.ground) L.gy = y; const d = Math.max(0, y - (L.gy === undefined ? y : Math.min(L.gy, y))); sU.uG.value.set(player.position.x, y - d, player.position.z, p && (p.swim || p.wade) || d > 4 ? 0 : 1 - d * .12); } } };
    return L; }
  /* a variant { r, kl } as 3D model (tests: side by side with its sprite) */
  function model(v, grp, art) { const g = masse(STIL, v.r), J = build(g, v.kl, grp); g.kl = v.kl; pose(J, g, art || 'stehen'); return J; }
  window.HXFS = { schatten, crowd, passant, beruf, civil, zombie, rng, BERUFE, NF, fromDef, make, live, model };
})();
