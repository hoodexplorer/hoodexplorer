/* Runde 411 (Nutzer: statt „Zombies erledigt: 13“ ein kleines Symbol mit Zahl; antippen öffnet eine Statistikseite – Schüsse, Zombies,
   in welcher Zeit, überfahrene Passanten, geklaute Autos, Geld …; dort wählen, welche Zahl oben steht; nicht auf der großen Karte).
   Counters are plain numbers bumped by the game (HXSTAT.add) - no per-frame work except one position sample a second for the distances.
   Two columns: this session and all time (saved on the device, hx.stat, at most every 5 s). */
(function () {
'use strict';
const K = [ // key, label, icon (drawn as pixels), unit
  ['zombies', 'Zombies erledigt', 'skull'], ['schuss', 'Schüsse', 'bullet'], ['wurf', 'Molotows geworfen', 'bottle'], ['zauber', 'Zauber gewirkt', 'stab'], ['brand', 'Häuser angezündet', 'flame'],
  ['einsturz', 'Häuser eingestürzt', 'ruin'], ['passanten', 'Passanten überfahren', 'person'], ['autos', 'Autos genommen', 'car'], ['explosion', 'Explosionen', 'boom'],
  ['ausbruch', 'Ausbrüche', 'skull'], ['gold', 'Goldstücke', 'coin'], ['fuss', 'Zu Fuß', 'foot', 'm'], ['fahrt', 'Gefahren', 'car', 'm'], ['zeit', 'Spielzeit', 'clock', 's']];
const ICON = { // 7x7 pixel icons: '#' = main colour, 'o' = light
  stab: ['....oo.', '...oooo', '....oo.', '...#...', '..#....', '.#.....', '.......'], skull: ['.#####.', '#######', '#.##.##', '#######', '.##o##.', '.#.#.#.', '.......'], bullet: ['...##..', '..####.', '..####.', '..####.', '..oooo.', '..####.', '.......'],
  bottle: ['...o...', '...#...', '..###..', '.#####.', '.#ooo#.', '.#####.', '.......'], flame: ['...#...', '..##...', '..###..', '.##o##.', '.#ooo#.', '..###..', '.......'],
  ruin: ['#......', '#..#...', '##.#..#', '##.##.#', '#######', '#######', '.......'], person: ['..##...', '..##...', '.####..', '#.##.#.', '..##...', '.#..#..', '.......'],
  car: ['.......', '..###..', '.#ooo#.', '#######', '#######', '.#...#.', '.......'], boom: ['#..#..#', '.#.#.#.', '..ooo..', '##ooo##', '..ooo..', '.#.#.#.', '#..#..#'],
  coin: ['..###..', '.#ooo#.', '#oo#oo#', '#oo#oo#', '#oo#oo#', '.#ooo#.', '..###..'], foot: ['..##...', '.###...', '.###...', '..##...', '...##..', '..###..', '..##...'],
  clock: ['..###..', '.#ooo#.', '#oo#oo#', '#oo##o#', '#ooooo#', '.#ooo#.', '..###..'] };
const COL = { skull: ['#b9d98a', '#20301a'], bullet: ['#e8c070', '#fff0c0'], bottle: ['#5fa060', '#f0a040'], flame: ['#f07030', '#ffd060'], ruin: ['#b0a090', '#e0d0c0'],
  person: ['#e0b090', '#fff'], car: ['#7fb0e0', '#e0f0ff'], boom: ['#f0a040', '#fff0a0'], coin: ['#e0a000', '#fff1b0'], foot: ['#d0c0a0', '#fff'], clock: ['#c0c8d0', '#fff'] };
function iconSvg(n, px) { const I = ICON[n] || ICON.skull, c = COL[n] || COL.skull; let r = '';
  I.forEach((row, y) => { for (let x = 0; x < 7; x++) if (row[x] !== '.') r += '<rect x="' + x + '" y="' + y + '" width="1" height="1" fill="' + (row[x] === 'o' ? c[1] : c[0]) + '"/>'; });
  return '<svg viewBox="0 0 7 7" width="' + px + '" height="' + px + '" style="image-rendering:pixelated;shape-rendering:crispEdges;vertical-align:-2px">' + r + '</svg>'; }
let all = {}; try { all = JSON.parse(localStorage.getItem('hx.stat') || '{}') || {}; } catch (e) { }
const ses = {}; let show = localStorage.getItem('hx.statShow') || 'zombies', dirty = false;
const fmt = (k, v, unit) => { v = v || 0; if (unit === 'm') return v >= 1000 ? (v / 1000).toFixed(1).replace('.', ',') + ' km' : Math.round(v) + ' m';
  if (unit === 's') { const h = Math.floor(v / 3600), m = Math.floor(v / 60) % 60; return h ? h + ' h ' + m + ' min' : m + ' min'; } return String(Math.round(v)); };
function add(k, n) { n = n === undefined ? 1 : n; ses[k] = (ses[k] || 0) + n; all[k] = (all[k] || 0) + n; dirty = true; if (k === show) pill(); }
setInterval(() => { if (dirty) { dirty = false; try { localStorage.setItem('hx.stat', JSON.stringify(all)); } catch (e) { } } }, 5000);

// ------------------------------------------------------------------ the small pill (replaces the old "Zombies erledigt: n" badge)
const el = document.createElement('button'); el.type = 'button'; el.id = 'statPill'; el.setAttribute('aria-label', 'Statistik öffnen');
el.style.cssText = 'position:fixed;left:calc(14px + env(safe-area-inset-left,0px));top:calc(102px + env(safe-area-inset-top,0px));z-index:6;padding:3px 9px 3px 7px;border-radius:12px;border:0;background:rgba(20,28,18,.82);color:#e8ecd8;font:600 13px/1.4 sans-serif;display:none;gap:5px;align-items:center;cursor:pointer';
document.body.appendChild(el);
function value(k) { if (k === 'gold') { const g = document.getElementById('gold'); return g ? +g.textContent || 0 : 0; } return ses[k] || 0; }
function zombieTime() { return (window.HXZOMBIES && HXZOMBIES.on) || (window.HXAUSBRUCH && HXAUSBRUCH.on); }
function pill() { const k = K.find(e => e[0] === show), big = document.getElementById('bigmap'), sh = document.getElementById('statSheet');
  const vis = k && show !== 'aus' && (!big || big.hidden) && (!sh || sh.hidden) && (show === 'zombies' ? zombieTime() || ses.zombies > 0 : true) && !document.querySelector('.hud.laden');
  el.style.display = vis ? 'flex' : 'none'; if (vis) el.innerHTML = iconSvg(k[2], 14) + '<span>' + fmt(k[0], value(k[0]), k[3]) + '</span>'; }
setInterval(pill, 500);

// ------------------------------------------------------------------ the statistics page
const sheet = document.createElement('div'); sheet.className = 'sheet'; sheet.id = 'statSheet'; sheet.hidden = true; sheet.setAttribute('role', 'dialog');
sheet.innerHTML = '<h3>Statistik <button class="ib glass" type="button" id="statClose" aria-label="Schließen" style="float:right">×</button></h3>' +
  '<p class="small">Tippe eine Zeile an, um ihre Zahl oben links zu zeigen. „Jetzt“ zählt seit dem Laden der Seite.</p>' +
  '<table id="statTab" style="width:100%;border-collapse:collapse;font-size:14px"></table>' +
  '<div class="row" style="margin-top:10px"><button class="pl" type="button" id="statOff">Oben nichts zeigen</button> <button class="pl" type="button" id="statReset">Gesamt zurücksetzen</button></div>';
document.body.appendChild(sheet);
function table() { const t = sheet.querySelector('#statTab');
  let h = '<tr style="opacity:.7;font-size:12px"><td></td><td></td><td style="text-align:right">Jetzt</td><td style="text-align:right">Gesamt</td></tr>';
  for (const [k, lab, ic, unit] of K) { const on = k === show; const nowV = k === 'gold' ? value('gold') : ses[k], allV = k === 'gold' ? value('gold') : all[k];
    h += '<tr data-k="' + k + '" style="cursor:pointer;' + (on ? 'background:rgba(185,217,138,.18)' : '') + '"><td style="padding:5px 4px;width:20px">' + iconSvg(ic, 16) + '</td><td>' + lab + (on ? ' ✓' : '') + '</td><td style="text-align:right">' + fmt(k, nowV, unit) + '</td><td style="text-align:right;opacity:.8">' + fmt(k, allV, unit) + '</td></tr>'; }
  const z = ses.zombies || 0, m = (ses.zeitZ || 0) / 60; if (z && m > .2) h += '<tr><td></td><td colspan="3" class="small" style="padding-top:6px">' + (z / m).toFixed(1).replace('.', ',') + ' Zombies pro Minute, solange Zombies unterwegs waren</td></tr>';
  t.innerHTML = h; }
sheet.addEventListener('click', e => { const tr = e.target.closest('tr[data-k]'); if (tr) { show = tr.dataset.k; localStorage.setItem('hx.statShow', show); table(); } });
sheet.querySelector('#statClose').addEventListener('click', () => { sheet.hidden = true; pill(); });
sheet.querySelector('#statOff').addEventListener('click', () => { show = 'aus'; localStorage.setItem('hx.statShow', show); table(); });
sheet.querySelector('#statReset').addEventListener('click', e => { const b = e.target; if (b.dataset.sure) { all = {}; dirty = true; delete b.dataset.sure; b.textContent = 'Gesamt zurücksetzen'; table(); } else { b.dataset.sure = 1; b.textContent = 'Wirklich zurücksetzen?'; } });
el.addEventListener('click', () => { table(); sheet.hidden = false; pill(); });
setInterval(() => { if (!sheet.hidden) table(); }, 1000);

// ------------------------------------------------------------------ distances and time: one sample a second
let lx = null, lz = null;
setInterval(() => { if (document.hidden) return; const X = window.HXD; if (!X || !X.P || !X.P.placed) return; const D = X.DRV && X.DRV.on, p = D ? X.DV : X.P;
  if (lx !== null) { const d = Math.hypot(p.x - lx, p.z - lz); if (d < 80) add(D ? 'fahrt' : 'fuss', d); } /* more than 80 m a second is a jump on the map, not walking */
  lx = p.x; lz = p.z; add('zeit', 1); if (zombieTime()) add('zeitZ', 1); }, 1000);

window.HXSTAT = { add, get: k => ses[k] || 0, all: k => all[k] || 0, open: () => el.click() };
})();
