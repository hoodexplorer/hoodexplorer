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
const VORRAT = {}; for (const id in WAFFEN) VORRAT[id] = Infinity; for (const id in DINGE) if (DINGE[id].verbraucht !== false) VORRAT[id] = Infinity;
const listeners = [];
const W = {
  WAFFEN, DINGE, VORRAT,
  ist: id => !!WAFFEN[id],
  hat: id => !(id in VORRAT) || VORRAT[id] > 0,
  take: (id, n = 1) => { if (!(id in VORRAT)) return true; if (VORRAT[id] < n) { W.leer(id); return false; } VORRAT[id] -= n; W.changed(id); return true; },
  add: (id, n) => { if (!(id in VORRAT)) return; VORRAT[id] = Math.max(0, (VORRAT[id] || 0) + n); W.changed(id); },
  set: (id, n) => { VORRAT[id] = n; W.changed(id); },
  zahl: id => !(id in VORRAT) ? '' : VORRAT[id] === Infinity ? '∞' : String(VORRAT[id]),
  onChange: f => listeners.push(f), changed: id => { for (const f of listeners) try { f(id); } catch (e) { } },
  leer: id => { if (W.toast) W.toast('Kein ' + ((WAFFEN[id] || DINGE[id] || {}).name || id) + ' mehr – nachkaufen oder einsammeln.', 1800); },
  breite: id => (WAFFEN[id] || DINGE[id] || {}).breite || 16,
  /* pixel art, 16 px high (same style as the other hand items: drawn here, outlined and palette-mapped by itemTex in app.js) */
  draw: {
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
