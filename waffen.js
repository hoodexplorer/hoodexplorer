/* Runde 378 (Nutzer: "eine Uzi, eine Shotgun und Sprengstoff, also TNT ... modular, damit man das noch um weitere Sachen erweitern kann ...
   Munition, Molotow-Cocktails und TNT mit einem Zähler, jetzt unendlich, später nachsammeln/nachkaufen").
   Everything that can be held and used up is ONE entry here - the game (app.js) only reads these tables:
   - WAFFEN: guns. rate (ms between shots), auto (keeps firing while held), kugeln (projectiles per shot), streu (cone, rad),
     bloom (extra spread per shot in a burst, decays), weite (m), treffer (hits a zombie needs) and erster (chance the first hit kills),
     magazin (shots before a reload, optional) and lade (s per shell pushed in), ziel (auto-aim cone, rad), blitz (muzzle flash size), klang (sound layers, see snd.shot in app.js), bild (pixel art, 16 high).
   - DINGE: other items that are used up (thrown, placed, triggered) - name, label of the use button, picture.
   - VORRAT: how many of each are left. Infinity for now; take() uses one up, add() refills (shop, traders, pick-ups later).
   Research (Splice, designingsound, PC Gamer "An ode to the shotgun", Battlefield 1 balance notes): a shotgun is damage per pellet in a cone
   that falls off with range, its sound one hard crack plus the pump; an SMG trades damage for rate and spread ("ratatatat"); every gun
   needs its own signature - here the layers (click, crack, body, low punch, tail, mechanics) are set per gun. */
(function () {
'use strict';
const WAFFEN = {
  gewehr: { name: 'Gewehr', knopf: 'Schuss', rate: 120, auto: true, kugeln: 1, streu: .004, bloom: 0, weite: 90, treffer: 2, erster: .2, ziel: .245, blitz: 1, breite: 32, groesse: .95, achse: { gu: .25, gv: .38, up: .12 },
    klang: { pitch: 1, mech: [4500, .006, .35], crack: [900, .012, 1.6], body: [2200, 180, .09, 1.3], punch: [120, 38, .14, 1.1], tail: [2900, 700, .7, .5], echo: .32, proben: ['gewehr_aus'] } },
  uzi: { name: 'Uzi', knopf: 'Feuer', rate: 58, auto: true, kugeln: 1, streu: .05, bloom: .012, bloomMax: .14, weite: 45, treffer: 2, erster: 0, ziel: .3, blitz: .7, breite: 20, groesse: .62, achse: { gu: .3, gv: .45, up: .08 },
    klang: { pitch: 1.12, mech: [5200, .005, .55], crack: [1500, .009, 1.5], body: [3200, 380, .055, 1.15], punch: [170, 62, .07, .85], tail: [3600, 1100, .32, .32], echo: .22, proben: ['uzi_aus'] } },
  schrot: { name: 'Schrotflinte', knopf: 'Schuss', rate: 820, auto: false, magazin: 6, lade: .4, kugeln: 12, streu: .2, bloom: 0, weite: 14, treffer: 1, erster: 1, ziel: .35, blitz: 1.7, breite: 30, groesse: .9, achse: { gu: .25, gv: .4, up: .1 },
    klang: { pitch: .88, mech: [3800, .008, .3], crack: [650, .02, 1.9], body: [1600, 90, .19, 1.8], punch: [92, 27, .3, 1.6], tail: [2300, 420, 1.05, .72], echo: .45, pumpe: .42, proben: ['schrot1', 'schrot2'] } } };
const DINGE = {
  molotow: { name: 'Molotow-Cocktail', knopf: 'Werfen' },
  tnt: { name: 'TNT', knopf: 'Ablegen', breite: 16, groesse: .38 },
  zuender: { name: 'Zünder', knopf: 'Zünden', breite: 16, groesse: .34, verbraucht: false } };
/* Runde 573 (Nutzer: "ein Katana-Schwert oder eine Machete; in der Nähe eines Zombies auf Schlagen: dahin gezogen werden, der Zombie wird mit
   1 oder 2 Schlägen zerschnetzelt, wie bei Hack-and-Slay-Spielen"): melee weapons. Research (Halo/Marathon melee magnetism, GDQuest "juicy attack",
   Slynyrd Pixelblog 9 melee, hitstop guides): the attack locks on to the nearest zombie in a cone in front (any side when very close), the figure
   lunges there in a fraction of a second, a short wind-up, the strike with a crescent slash shape for 1-2 frames, a hitstop of 3-6 frames that
   freezes figure AND zombie, a held follow-through; the button can be pressed again during the follow-through (buffered), three strikes make a
   combo (right-left, left-right, overhead), the third always kills.
   reichweite: lunge range (m), nah: closer than this any direction counts, bogen: width of the strike (rad), treffer/erster as the guns,
   takt: ms of one strike. Not used up, no supply. */
const NAHKAMPF = {
  katana: { name: 'Katana', knopf: 'Schlagen', reichweite: 9, nah: 2.6, bogen: 2.2, schnitt: 2.5, treffer: 2, erster: .55, takt: 330, breite: 32, groesse: 1.15, achse: { gu: .14, gv: .5, up: .45 } },
  machete: { name: 'Machete', knopf: 'Schlagen', reichweite: 6.5, nah: 2.2, bogen: 1.9, schnitt: 2.1, treffer: 2, erster: .35, takt: 290, breite: 22, groesse: .75, achse: { gu: .2, gv: .5, up: .4 } } };
/* Runde 617 (Nutzer: ein Zauber, der im Umkreis alle Zombies tötet, und ein stärkerer, der zusätzlich alles im Kreis anzündet): staffs, cast
   in zauber.js. radius (m), zeit: s until the ring is out, breite/hoehe: of the ring (m), rest: s the rime or scorched ground stays, pause: s between two casts */
const ZAUBER = {
  frost: { name: 'Froststab', knopf: 'Frostnova', radius: 12, zeit: .62, breite: 2.4, hoehe: 1, rest: 4, pause: 1.6, feuer: false, breitePx: 26, groesse: .85, achse: { gu: .3, gv: .5, up: 1.6 } },
  gift: { name: 'Giftstab', knopf: 'Giftnova', radius: 14, zeit: .8, breite: 3, hoehe: 1.3, rest: 5, pause: 2.5, feuer: false, gift: true, breitePx: 26, groesse: .85, achse: { gu: .3, gv: .5, up: 1.6 } }, /* Nutzer: "noch einen grünen Zauber, der die Zombies zerplatzen lässt ... einfach wie beim Erschießen" */
  feuerstab: { name: 'Feuerstab', knopf: 'Feuernova', radius: 18, zeit: .85, breite: 3.2, hoehe: 2.2, rest: 14, pause: 5, feuer: true, breitePx: 26, groesse: .85, achse: { gu: .3, gv: .5, up: 1.6 } } };
const VORRAT = {}; for (const id in ZAUBER) VORRAT[id] = Infinity; for (const id in WAFFEN) VORRAT[id] = Infinity; for (const id in DINGE) if (DINGE[id].verbraucht !== false) VORRAT[id] = Infinity;
const listeners = [];
function stab(g, k, h1, h2) { const R = (c, x, y, w, h) => { g.fillStyle = c; g.fillRect(x, y, w, h); }; /* pointing right: a long shaft, a claw, a glowing crystal at the tip */
  R(h1, 0, 7, 18, 2); R(h2, 0, 7, 18, 1); R('#c9a24a', 5, 7, 1, 2); R('#c9a24a', 9, 7, 1, 2); R('#c9a24a', 16, 6, 2, 4); R('#c9a24a', 18, 4, 3, 1); R('#c9a24a', 18, 11, 3, 1);
  for (let x = 0; x < 8; x++) { const h = x < 4 ? x + 1 : 8 - x; R(k[0], 18 + x, 8 - h, 1, h * 2); if (h > 1) R(k[1], 18 + x, 8 - h + 1, 1, h * 2 - 2); if (h > 2) R(k[2], 18 + x, 8 - h + 1, 1, h); } R(k[3], 21, 6, 2, 2); }
const W = {
  WAFFEN, DINGE, NAHKAMPF, ZAUBER, VORRAT,
  ist: id => !!WAFFEN[id], nah: id => !!NAHKAMPF[id], zauber: id => !!ZAUBER[id],
  hat: id => !(id in VORRAT) || VORRAT[id] > 0,
  take: (id, n = 1) => { if (!(id in VORRAT)) return true; if (VORRAT[id] < n) { W.leer(id); return false; } VORRAT[id] -= n; W.changed(id); return true; },
  add: (id, n) => { if (!(id in VORRAT)) return; VORRAT[id] = Math.max(0, (VORRAT[id] || 0) + n); W.changed(id); },
  set: (id, n) => { VORRAT[id] = n; W.changed(id); },
  zahl: id => !(id in VORRAT) ? '' : VORRAT[id] === Infinity ? '∞' : String(VORRAT[id]),
  onChange: f => listeners.push(f), changed: id => { for (const f of listeners) try { f(id); } catch (e) { } },
  leer: id => { if (W.toast) W.toast('Kein ' + ((WAFFEN[id] || DINGE[id] || NAHKAMPF[id] || ZAUBER[id] || {}).name || id) + ' mehr – nachkaufen oder einsammeln.', 1800); },
  breite: id => ZAUBER[id] ? ZAUBER[id].breitePx : (WAFFEN[id] || DINGE[id] || NAHKAMPF[id] || {}).breite || 16,
  /* pixel art, 16 px high (same style as the other hand items: drawn here, outlined and palette-mapped by itemTex in app.js) */
  draw: {
    frost(g) { stab(g, ['#1f4fb8', '#4a90f0', '#9adcff', '#ffffff'], '#5a6a86', '#8fa2c4'); }, gift(g) { stab(g, ['#1f6a1c', '#4fb52a', '#a8ec4a', '#f0ffc0'], '#3c3a24', '#66623a'); }, feuerstab(g) { stab(g, ['#a8281e', '#f4902a', '#ffd040', '#fff4b0'], '#4a2a18', '#7a4a28'); },
    katana(g) { const R = (c, x, y, w, h) => { g.fillStyle = c; g.fillRect(x, y, w, h); }; /* pointing right, grip left: wrapped handle, round guard, long slightly curved blade */
      R('#1c1d22', 0, 7, 9, 3); for (let k = 0; k < 4; k++) R('#7a2a2a', 1 + k * 2, 7 + (k % 2), 1, 2); R('#c9a24a', 0, 7, 1, 3);
      R('#8a6a2a', 9, 5, 2, 7); R('#c9a24a', 9, 5, 1, 7); R('#b8bcc4', 11, 7, 2, 3);
      for (let x = 13; x < 32; x++) { const y = 7 - Math.round(((x - 13) / 18) ** 2 * 3); R('#c8ccd4', x, y, 1, 2); R('#f4f6fa', x, y, 1, 1); R('#8c9096', x, y + 2, 1, 1); }
      R('#f4f6fa', 31, 4, 1, 1); },
    machete(g) { const R = (c, x, y, w, h) => { g.fillStyle = c; g.fillRect(x, y, w, h); }; /* black grip, broad blade widening to the tip */
      R('#1c1d22', 0, 8, 7, 3); R('#3a3c44', 0, 8, 7, 1); R('#8c9096', 2, 9, 1, 1); R('#8c9096', 5, 9, 1, 1); R('#2b2d33', 7, 7, 1, 5);
      for (let x = 8; x < 22; x++) { const h = 3 + Math.round((x - 8) / 13 * 2); R('#9aa0a8', x, 10 - h, 1, h); R('#d6dae0', x, 10 - h, 1, 1); R('#6a6e76', x, 9, 1, 1); }
      R('#9aa0a8', 21, 5, 1, 3); },
    uzi(g) { const R = (c, x, y, w, h) => { g.fillStyle = c; g.fillRect(x, y, w, h); };
      R('#2b2d33', 2, 5, 13, 4); R('#4a4d55', 2, 5, 13, 1); R('#2b2d33', 15, 6, 4, 2); R('#1c1d22', 6, 9, 3, 6); R('#3a3c44', 6, 9, 1, 6); R('#2b2d33', 10, 9, 2, 3); R('#1c1d22', 0, 6, 3, 2); R('#8c9096', 3, 6, 1, 1); },
    schrot(g) { const R = (c, x, y, w, h) => { g.fillStyle = c; g.fillRect(x, y, w, h); };
      R('#6b4423', 0, 7, 8, 4); R('#6b4423', 1, 11, 4, 3); R('#8a5a30', 0, 7, 8, 1); R('#2b2d33', 8, 7, 6, 3); R('#2b2d33', 14, 7, 15, 2); R('#4a4d55', 14, 7, 15, 1);
      R('#6b4423', 14, 9, 8, 2); R('#8a5a30', 14, 9, 8, 1); R('#2b2d33', 22, 9, 7, 1); R('#1c1d22', 9, 10, 2, 2); },
    tnt(g) { const R = (c, x, y, w, h) => { g.fillStyle = c; g.fillRect(x, y, w, h); };
      for (let k = 0; k < 3; k++) { R('#b3261e', 2 + k * 4, 4, 4, 10); R('#d8402f', 2 + k * 4, 4, 1, 10); R('#7d1712', 5 + k * 4, 4, 1, 10); }
      R('#2b2d33', 2, 8, 12, 2); R('#f2ead8', 6, 7, 4, 4); R('#1c1d22', 7, 8, 2, 2); R('#3a3c44', 7, 1, 2, 3); R('#ff3b2f', 9, 1, 2, 1); },
    zuender(g) { const R = (c, x, y, w, h) => { g.fillStyle = c; g.fillRect(x, y, w, h); };
      R('#3a3c44', 4, 5, 8, 10); R('#55585f', 4, 5, 8, 1); R('#1c1d22', 5, 7, 6, 3); R('#c4262a', 6, 11, 4, 3); R('#ff5a4a', 6, 11, 4, 1); R('#8c9096', 10, 0, 1, 5); R('#ff3b2f', 9, 0, 3, 1); } }
};
window.HXWAFFEN = W;
})();
