/* HoodExplorer – Weltenwechsler (Runde 93): Heute / Western / Cyberpunk / Mittelalter.
   Der Worker wendet die Regeln der Welt auf die OSM-Karte an und schickt je Kachel eine Liste von Modellen (m.welt:
   {v: Modell, x, y, z, ry, sx, sy, sz, t: Schildtext}). Die Modelle kommen aus Blender (welten/*.glb, gebaut von
   werkzeuge/blender/hx_spiel.py): je Modell ein beleuchteter Körper und optional leuchtende Teile. Hier wird je Modell
   ein InstancedMesh gezeichnet (ein Draw Call pro Modell und Teil). Schilder: ein gemeinsamer Textatlas, je Kachel ein Mesh.
   Umschalten: Optionen → Stimmung → Welt (lädt neu). URL: ?welt=heute|west|cyber|mittel */
(() => {
  const X = window.HXTR, WELT = window.HX_WELT || 'heute';
  const NAMES = { heute: 'Heute', west: 'Western', cyber: 'Cyberpunk', mittel: 'Mittelalter' };
  const MOOD = { heute: null, west: 'mittag', cyber: 'nacht', mittel: 'mittag' };
  // ---- switch in the options sheet
  const seg = document.getElementById('weltSeg');
  if (seg) for (const id in NAMES) {
    const b = document.createElement('button'); b.className = 'pl'; b.type = 'button'; b.textContent = NAMES[id]; b.setAttribute('aria-pressed', id === WELT ? 'true' : 'false');
    b.addEventListener('click', () => reise(id));
    seg.appendChild(b);
  }
  /* Runde 707 (Nutzer: "das Weltenwechseln per Telefonzelle soll möglich sein"): one way for the settings and the telephone booth. The place stays
     the same; the mood of today's world is kept and comes back on the way home */
  function reise(id) {
    if (id === WELT || !NAMES[id]) return; const L = localStorage, P = X && X.P;
    try { if (P && P.placed && window.HXGO) { const l = HXGO.toLatLon(P.x, P.z); L.setItem('hx.lastPos', JSON.stringify({ lat: +l[0].toFixed(7), lon: +l[1].toFixed(7), yaw: P.yaw, ride: 0 })); L.setItem('hx.reise', JSON.stringify({ t: Date.now() })); }
      if (WELT === 'heute') L.setItem('hx.moodHeute', JSON.stringify([L.getItem('hx.mood'), L.getItem('hx.auto')]));
      if (MOOD[id]) { L.setItem('hx.mood', JSON.stringify(MOOD[id])); L.setItem('hx.auto', 'false'); }
      else ['hx.mood', 'hx.auto'].forEach((k, i) => { const v = (JSON.parse(L.getItem('hx.moodHeute')) || [])[i]; if (v) L.setItem(k, v); else L.removeItem(k); });
      L.setItem('hx.welt', JSON.stringify(id)); } catch (e) {}
    const u = new URL(location.href); for (const k of ['welt', 'lat', 'lon']) u.searchParams.delete(k); u.hash = ''; const z = u.toString().replace(/#$/, ''); if (z === location.href) location.reload(); else location.href = z;
  }
  window.HXREISE = { NAMES, welt: WELT, los: reise };
  if (WELT === 'heute') { window.HXW = { tile() {}, drop() {}, welt: WELT }; return; }

  /* ---- Runde 707 (Nutzer: "in den Welten sollten die jeweiligen relevanten Dinge angezeigt werden"): map layers of this world, filled from the
     models the worker has placed: [id, label, one of them, models, colour, picture 9 x 9, from this map scale on, own names on the signs?] */
  const BILD = { bahn: '.#######./.#.....#./.#.....#./.#######./.#######./.#.###.#./.#######./..#...#../.#.....#.', markt: '........./#########/#.#.#.#.#/#.#.#.#.#/.#.....#./.#.....#./.#######./.#######./.#.....#.', lift: '....#..../...###.../..#####../....#..../........./....#..../..#####../...###.../....#....', kuppel: '........./...###.../..#.#.#../.#..#..#./.#######./#...#...#/#...#...#/#########/.........',
    stern: '....#..../....#..../...###.../#########/.#######./..#####../..##.##../.##...##./.#.....#.', halde: '.####..../.#..#..../.#..#..../.#.###.../.#......./.#....#../.#...###./###.#####/#########', zelt: '....#..../....#..../...###.../...#.#.../..##.##../..#...#../.##...##./.#.....#./#########', krug: '........./.#####.../.#####.##/.#.#.#..#/.#.#.#..#/.#.#.#.##/.#####.../.#####.../.........', bank: '....#..../..#####../.##.#.##./.##.#..../..#####../....#.##./.##.#.##./..#####../....#....', bett: '........./#......../#......../#.##...../#.#######/#########/#.......#/#.......#/.........', sack: '...###.../...#.#.../.#######./.#######./.#######./.#######./.#######./.#######./.........',
    kreuz: '........./...###.../...###.../.#######./.#######./.#######./...###.../...###.../.........', kirche: '....#..../...###.../....#..../...###.../..#####../.#######./.###.###./.##...##./.##...##.', hufeisen: '..#####../.##...##./##.....##/##.....##/##.....##/.##...##./.##...##./###...###/.........', hacke: '..#####../.##.###../##...###./#...##.#./...##..#./..##....../.##....../##......./#........', stein: '...###.../..#####../..##.##../..#...#../..##.##../..##.##../..#####../..#####../#########',
    burg: '........./#.#.#.#.#/#.#.#.#.#/#########/.#######./.###.###./.##...##./.##...##./.##...##.', tor: '#.#...#.#/###.#.###/#########/#########/###...###/##.....##/##.....##/##.....##/##.....##', haus: '....#..../..#####../#########/.#.#.#.#./.#.#.#.#./.#.#.#.#./.#.#.#.#./#########/.........', hammer: '........./.######../.#######./.######../....#..../....#..../....#..../....#..../....#....', flügel: '##.....##/###...###/.###.###./..#####../...###.../..#####../.###.###./###...###/##.....##', tropfen: '....#..../....#..../...###.../..#####../..#####../.#######./.#######./..#####../...###...' };
  const EBENEN = {
    cyber: [['halt', 'Bahnhöfe und Haltestellen', 'Haltestelle', /^c_(halt|halle)$/, '#2f7c84', 'bahn', .03, 1], ['maerkte', 'Märkte', 'Markt', /^c_markt$/, '#c04a30', 'markt', .03], ['lift', 'Fahrstühle aufs Dach', 'Fahrstuhl', /^c_knoten$/, '#c8902c', 'lift', .1], ['kuppel', 'Gärten und Kuppeln', 'Garten', /^c_(kuppel|beete)$/, '#4c8450', 'kuppel', .1],
      ['bau', 'Besondere Bauten', 'Bauwerk', /^c_(ring|tor|kunst|schuessel|solturm|sport)$/, '#4c6890', 'stern', .05], ['halde', 'Müllhalden und Maschinen', 'Müllhalde', /^c_(halde|koloss|wrack)$/, '#7c5c40', 'halde', .05], ['camp', 'Camps und Tankstellen', 'Camp', /^c_(camp|tanke)$/, '#a05c38', 'zelt', .05]],
    west: [['sheriff', 'Sheriff', 'Sheriff', /^w_sheriff$/, '#b8862c', 'stern', .03], ['saloon', 'Saloons', 'Saloon', /^w_saloon$/, '#a83c30', 'krug', .1], ['bank', 'Banken', 'Bank', /^w_bank$/, '#4c7c48', 'bank', .03], ['hotel', 'Hotels', 'Hotel', /^w_hotel$/, '#3f6484', 'bett', .1], ['store', 'Gemischtwarenläden', 'Laden', /^w_store$/, '#8a6238', 'sack', .1], ['arzt', 'Ärzte', 'Arzt', it => it.t === 'DOC', '#c04040', 'kreuz', .1],
      ['kapelle', 'Kapellen', 'Kapelle', /^w_kapelle$/, '#6c7884', 'kirche', .05], ['ranch', 'Ranches', 'Ranch', /^w_stall$/, '#9c5a34', 'hufeisen', .05], ['mine', 'Minen', 'Mine', /^w_mine$/, '#54504c', 'hacke', .05], ['friedhof', 'Friedhöfe', 'Friedhof', /^w_friedhof$/, '#5c6c50', 'stein', .05]],
    mittel: [['burgen', 'Burgen und Schlösser', 'Burg', it => /^m_(burg|schloss)$/.test(it.v) || it.v === 'm_gutshof' && it.t, '#7c7468', 'burg', .03, 1], ['stadttor', 'Stadttore', 'Stadttor', /^m_tor$/, '#6c5c50', 'tor', .45], ['rathaus', 'Rathäuser', 'Rathaus', /^m_rathaus$/, '#a8662c', 'haus', .03], ['kirche', 'Kirchen und Kapellen', 'Kirche', /^m_(kirche|kapelle)$/, '#5c6c8c', 'kirche', .05], ['taverne', 'Tavernen', 'Taverne', /^m_taverne$/, '#a83c30', 'krug', .1],
      ['handwerk', 'Handwerker und Läden', 'Laden', /^m_laden_/, '#8a6238', 'hammer', .15, 1], ['muehle', 'Mühlen', 'Mühle', /^m_(wind|wasser)muehle$/, '#4c7c84', 'flügel', .05], ['brunnen', 'Marktbrunnen', 'Brunnen', /^m_brunnen$/, '#3f74a0', 'tropfen', .1]] }[WELT];
  const NAMEN = { c_halle: 'Hauptbahnhof', c_kuppel: 'Kuppelgarten', c_ring: 'Arena', c_tor: 'Großes Tor', c_kunst: 'Kunstwerk', c_schuessel: 'Antennenschüssel', c_solturm: 'Solarturm', c_sport: 'Sportplatz', c_koloss: 'Schrottmaschine', c_wrack: 'Wrack', c_tanke: 'Tankstelle', m_schloss: 'Schloss', m_gutshof: 'Gutshof', m_kapelle: 'Kapelle', m_wassermuehle: 'Wassermühle', m_windmuehle: 'Windmühle' };
  const klar = t => t === t.toUpperCase() ? t[0] + t.slice(1).toLowerCase() : t, EL = window.HXZ_API.LAYERS, KART = new Map(); // tile -> its places
  for (const q of EBENEN) { const c = q.bildchen = document.createElement('canvas'), n = c.width = c.height = 44, g = c.getContext('2d'); g.fillStyle = '#1a1206'; g.fillRect(2, 0, n - 4, n); g.fillRect(0, 2, n, n - 4); g.fillStyle = q[4]; g.fillRect(3, 3, n - 6, n - 6); g.fillStyle = '#fff'; BILD[q[5]].split('/').forEach((z, y) => { for (let x = 0; x < 9; x++) if (z[x] === '#') g.fillRect(4 + x * 4, 4 + y * 4, 4, 4); }); if (!(q[0] in EL)) EL[q[0]] = true; }
  document.querySelectorAll('.lyMarkt').forEach(m => { const kasten = !!m.closest('.bmLayBox'); if (WELT === 'cyber') m.remove(); for (const q of EBENEN) { const l = document.createElement('label'), i = document.createElement('input'), b = document.createElement('img'); l.className = 'tog'; i.type = 'checkbox'; i.dataset.layer = q[0]; b.className = 'lyBild'; b.alt = ''; b.src = q.bildchen.toDataURL(); l.append(i, ' ', b, ' ', q[1]); (kasten ? document.getElementById('bmLayBox') : document.getElementById('tLayZellen').closest('.grpb')).insertBefore(l, (kasten ? document.querySelector('.bmLayBox [data-layer=zellen]') : document.getElementById('tLayZellen')).closest('label')); } });
  if (window.HXLAYSYNC) HXLAYSYNC();
  function karte(key, list) { const L = []; if (list) for (const it of list) for (const q of EBENEN) if (q[3].test ? q[3].test(it.v) : q[3](it)) { const e = !!(q[7] && it.t), t = e ? klar(it.t) : NAMEN[it.v] || q[2]; if (!(e && L.some(o => o[2] === q && o[3] === t && Math.hypot(o[0] - it.x, o[1] - it.z) < 120))) /* both platforms of a stop: one sign */ L.push([it.x, it.z, q, t, e]); break; } if (L.length) KART.set(key, L); else KART.delete(key); }
  function drawMini(g, MS) { const R = window.HXMINIR; g.imageSmoothingEnabled = true; for (const L of KART.values()) for (const [x, z, q] of L) if (EL[q[0]] && !(R && (Math.abs(x - R[0]) > R[2] || Math.abs(z - R[1]) > R[2]))) { const r = 12; g.drawImage(q.bildchen, x * MS - r, z * MS - r, 2 * r, 2 * r); } g.imageSmoothingEnabled = false; }
  /* Runde 709: the nearest lift outside the little map sits on its rim, with the distance */
  let lz = 0, ln = null, gemalt = [];
  const orte = big => { if (big) return gemalt; const L = []; for (const l of KART.values()) for (const o of l) if (EL[o[2][0]]) L.push(o); return L; }; // Runde 710: what is drawn, for tapping
  function drawRand(g, c, zm, rot) { HXW.rand = null; if (WELT !== 'cyber' || !EL.lift) return; const P = X.P, t = performance.now(); if (t - lz > 700) { lz = t; ln = null; let bd = 1500; for (const L of KART.values()) for (const o of L) if (o[2][0] === 'lift') { const d = Math.hypot(o[0] - P.x, o[1] - P.z); if (d < bd) { bd = d; ln = o; } } }
    if (!ln) return; const dx = (ln[0] - P.x) * zm, dz = (ln[1] - P.z) * zm, m = Math.hypot(ln[0] - P.x, ln[1] - P.z), cr = Math.cos(rot), sr = Math.sin(rot); let x = dx * cr - dz * sr, y = dx * sr + dz * cr; const l = Math.hypot(x, y), lim = c - 16; if (l <= lim) return; HXW.rand = ln; x *= lim / l; y *= lim / l;
    g.imageSmoothingEnabled = true; g.drawImage(ln[2].bildchen, c + x - 11, c + y - 11, 22, 22); g.imageSmoothingEnabled = false; const s = Math.round(m / 10) * 10 + ' m', f = (lim - 24) / lim; g.font = '600 12px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineWidth = 3; g.strokeStyle = '#1a1206'; g.fillStyle = '#fff'; g.strokeText(s, c + x * f, c + y * f); g.fillText(s, c + x * f, c + y * f); }
  function drawBig(g, toScr, d, s) { const r = 11 * d * Math.max(.5, Math.min(1, s / .3)), W = g.canvas.width, H = g.canvas.height; g.save(); g.imageSmoothingEnabled = true; g.textAlign = 'center'; g.font = '600 ' + 11 * d + 'px sans-serif'; g.lineWidth = 3 * d; g.strokeStyle = '#1a1206'; const dicht = []; gemalt = [];
    for (const text of [0, 1]) if (!text || s >= .45) for (const L of KART.values()) for (const [x, z, q, t, e] of L) { if (!EL[q[0]] || s < q[6] || text && !e && s < .9) continue; const [a, b] = toScr(x, z); if (a < -r || b < -r || a > W + r || b > H + r) continue;
      if (!text && q[0] === 'lift' && s < .9) { if (dicht.some(o => Math.hypot(o[0] - a, o[1] - b) < 5 * r)) continue; dicht.push([a, b]); } /* Runde 709: hundreds of lifts - zoomed out only some of them */ if (!text) { g.drawImage(q.bildchen, a - r, b - r, 2 * r, 2 * r); gemalt.push([x, z, q, t]); } else { g.fillStyle = '#f3ead6'; g.strokeText(t, a, b + r + 11 * d); g.fillText(t, a, b + r + 11 * d); } } g.restore(); }

  // ---- models
  const loader = new THREE.GLTFLoader(), V = new Map(), TILES = new Map(), dirty = new Set();
  const KITN = n => !!(window.HXMB && HXMB.KIT.has(n));
  const matBody = new THREE.MeshLambertMaterial({ vertexColors: true }), matGlow = new THREE.MeshBasicMaterial({ vertexColors: true });
  // line of sight to the player stays free: a hole through the models in front of the player (like the houses, Runde 68)
  const U = X.bldU;
  function seeThrough(mat) { mat.onBeforeCompile = sh => {
    sh.uniforms.uPlayer = U.uPlayer; sh.uniforms.uToCam = U.uToCam; sh.uniforms.uCamDist = U.uCamDist;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform vec3 uPlayer;\nvarying vec3 vRelW;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvec4 hxW = vec4(transformed, 1.0);\n#ifdef USE_INSTANCING\nhxW = instanceMatrix * hxW;\n#endif\nvRelW = (modelMatrix * hxW).xyz - uPlayer;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform vec3 uToCam;\nuniform float uCamDist;\nvarying vec3 vRelW;\nfloat hxB2(vec2 a){a=floor(a);return fract(a.x*0.5+a.y*a.y*0.75);} float hxBayer(vec2 a){return hxB2(0.5*a)*0.25+hxB2(a);}')
      .replace('void main() {', 'void main() {\n  { vec3 rel = vRelW - vec3(0.0, 1.0, 0.0); float s = dot(rel, uToCam);\n    if (s > 0.3 && s < uCamDist && dot(rel.xz, uToCam.xz) > 0.4) { float dl = length(rel - uToCam * s); if (dl < 5.0 && hxBayer(gl_FragCoord.xy) < 0.85 * (1.0 - smoothstep(3.0, 5.0, dl))) discard; } }'); // Runde 167: a small dithered hole instead of a hard 12 m cylinder
  }; }
  if (U) [matBody, matGlow].forEach(seeThrough);
  const MAN = {}; /* Runde 696: every model of the three worlds comes from the kits */
  /* Runde 154: the castle of the medieval world is built here in code (no Blender model): rock base, curtain wall with battlements,
     four corner towers, gatehouse facing the town (+z), keep with lit windows and a banner, a hall with a steep roof */
  function burgParts() {
    const body = [], glow = []; let sd = 3; const q = () => (sd = (sd * 16807) % 2147483647) / 2147483647;
    const box = (L, x0, y0, z0, x1, y1, z1, c, j) => { const t = j === 0 ? 1 : .92 + q() * .16, k = [c[0] * t, c[1] * t, c[2] * t];
      const F = [[[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], [1, 0, 0]], [[x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [x0, y0, z0], [-1, 0, 0]],
        [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [0, 1, 0]], [[x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [0, -1, 0]],
        [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1]], [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1]]];
      for (const [a, b, c2, d, n] of F) for (const v of [a, b, c2, a, c2, d]) L.push([v, n, k]); };
    const ST = [.64, .6, .54], ST2 = [.52, .49, .44], ROCK = [.4, .37, .33], ROOF = [.42, .2, .16], DARK = [.1, .08, .07], WOOD = [.35, .23, .14], RED = [.62, .1, .1];
    const W = 17, T = 2, H = 9;
    box(body, -W - 2, -30, -W - 2, W + 2, .4, W + 2, ROCK, 0); // rock base: carries the castle over sloping ground
    const merl = (x0, z0, x1, z1, y) => { const L = Math.hypot(x1 - x0, z1 - z0), n = Math.floor(L / 2); for (let i = 0; i < n; i += 1) { if (i % 2) continue; const u0 = i / n, u1 = (i + 1) / n;
      const ax = x0 + (x1 - x0) * u0, az = z0 + (z1 - z0) * u0, bx = x0 + (x1 - x0) * u1, bz = z0 + (z1 - z0) * u1; box(body, Math.min(ax, bx) - .5, y, Math.min(az, bz) - .5, Math.max(ax, bx) + .5, y + 1.2, Math.max(az, bz) + .5, ST); } };
    // curtain walls with battlements (gate gap on +z)
    box(body, -W, 0, -W, W, H, -W + T, ST); merl(-W, -W + .5, W, -W + .5, H);
    box(body, -W, 0, -W, -W + T, H, W, ST); merl(-W + .5, -W, -W + .5, W, H);
    box(body, W - T, 0, -W, W, H, W, ST); merl(W - .5, -W, W - .5, W, H);
    box(body, -W, 0, W - T, -4, H, W, ST); box(body, 4, 0, W - T, W, H, W, ST); merl(-W, W - .5, -4, W - .5, H); merl(4, W - .5, W, W - .5, H);
    // corner towers with pointed roofs (stepped, pixel style)
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { const cx = sx * W, cz = sz * W, r = 3.4;
      box(body, cx - r, 0, cz - r, cx + r, 14, cz + r, ST2); for (let k = 0; k < 5; k++) { const rr = r + .4 - k * .8; box(body, cx - rr, 14 + k * 1.3, cz - rr, cx + rr, 15.3 + k * 1.3, cz + rr, ROOF); }
      box(glow, cx - .4, 10, cz + sz * r - (sz > 0 ? .02 : -.02) - (sz > 0 ? 0 : .1), cx + .4, 11.3, cz + sz * r + (sz > 0 ? .1 : .02), [1, .78, .4], 0); }
    // gatehouse: two towers over the gate, a dark gate with a wooden door
    box(body, -6, 0, W - 4, -2.4, 13, W + 1.5, ST2); box(body, 2.4, 0, W - 4, 6, 13, W + 1.5, ST2); box(body, -6, 9, W - 4, 6, 13, W + 1.5, ST2); merl(-6, W + 1, 6, W + 1, 13);
    box(body, -2.4, 6.3, W - 4, 2.4, 9, W + 1.5, DARK, 0); box(body, 2.2, 0, W - 3.6, 2.4, 6.2, W - .8, WOOD); box(body, -2.4, 0, W - 3.6, -2.2, 6.2, W - .8, WOOD); // open gate: dark passage roof, both wooden leaves swung back
    box(glow, -.5, 10.5, W + 1.5, .5, 11.8, W + 1.62, [1, .78, .4], 0);
    // keep (Bergfried) at the back, with lit windows and a banner
    box(body, -10, 0, -12, -1, 24, -3, ST2); merl(-10.5, -12.5, -.5, -12.5, 24); merl(-10.5, -2.5, -.5, -2.5, 24); merl(-10.5, -12.5, -10.5, -2.5, 24); merl(-.5, -12.5, -.5, -2.5, 24);
    for (const y of [12, 17, 21]) box(glow, -6.2, y, -2.95, -4.8, y + 1.6, -2.85, [1, .8, .45], 0);
    box(body, -5.6, 24, -7.6, -5.4, 31, -7.4, WOOD, 0); box(body, -5.4, 28.4, -7.55, -2.4, 30.6, -7.45, RED, 0);
    // hall (Palas) along the east wall, steep roof
    box(body, 3, 0, -13, 13, 10, 3, ST); for (let k = 0; k < 6; k++) { const w = 5.6 - k * 1; box(body, 8 - w, 10 + k * 1.2, -13.5, 8 + w, 11.2 + k * 1.2, 3.5, ROOF); }
    for (const z of [-10, -6, -2]) box(glow, 2.9, 6, z, 3, 7.6, z + 1.2, [1, .8, .45], 0);
    box(body, -13, 0, 6, -6, 4, 12, WOOD); // stable / shed in the bailey
    const geo = L => { const pos = [], nor = [], col = []; for (const [v, n, c] of L) { pos.push(...v); nor.push(...n); col.push(...c); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); return g; };
    return [{ geo: geo(body), mat: matBody }, { geo: geo(glow), mat: matGlow }];
  }
  function stufeParts() { // one stair step: 5.2 m wide, 1 m deep, 1 m high (scaled in height per step), stone with a darker front edge
    const P = [], N = [], C = []; const add = (x0, y0, z0, x1, y1, z1, k) => { const F = [[[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], [1, 0, 0]], [[x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [x0, y0, z0], [-1, 0, 0]],
      [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [0, 1, 0]], [[x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [0, -1, 0]],
      [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1]], [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1]]];
      for (const [a, b, c, d, n] of F) for (const q of [a, b, c, a, c, d]) { P.push(...q); N.push(...n); C.push(...k); } };
    add(-2.6, 0, -.5, 2.6, 1, .5, [.58, .55, .5]); add(-2.9, 0, -.5, -2.6, 1.02, .5, [.48, .45, .41]); add(2.6, 0, -.5, 2.9, 1.02, .5, [.48, .45, .41]);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
    return [{ geo: g, mat: matBody }]; }
  function load(name) {
    let v = V.get(name); if (v) return v;
    if (name === 'm_burg') { V.set(name, v = { parts: burgParts(), meshes: [], cap: 0, sign: null }); return v; }
    if (name === 'm_stufe') { V.set(name, v = { parts: stufeParts(), meshes: [], cap: 0, sign: null }); return v; }
    V.set(name, v = { parts: null, meshes: [], cap: 0, sign: MAN && MAN[name] ? MAN[name].schild : null });
    loader.load('welten/' + name + '.glb?v=441', g => {
      v.parts = []; g.scene.traverse(o => { if (o.isMesh) v.parts.push({ geo: o.geometry, mat: o.name.startsWith('leuchten') ? matGlow : matBody }); });
      rebuild(name);
    }, undefined, () => { v.parts = []; });
    return v;
  }
  const M4 = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(), P3 = new THREE.Vector3(), S3 = new THREE.Vector3();
  function rebuild(name) {
    if (KITN(name)) return; // Runde 159: drawn by the medieval kit (mittel_bau.js), one mesh per tile
    const v = V.get(name); if (!v || !v.parts) return;
    const list = []; for (const arr of TILES.values()) for (const it of arr) if (it.v === name) list.push(it);
    if (list.length > v.cap) { // grow: new instanced meshes
      for (const m of v.meshes) X.scene.remove(m); v.cap = Math.max(16, 1 << Math.ceil(Math.log2(list.length)));
      v.meshes = v.parts.map(p => { const m = new THREE.InstancedMesh(p.geo, p.mat, v.cap); m.frustumCulled = false; X.scene.add(m); return m; });
    }
    for (const m of v.meshes) {
      list.forEach((it, i) => { P3.set(it.x, it.y, it.z); Q.setFromEuler(E.set(0, it.ry, 0)); S3.set(it.sx, it.sy, it.sz); M4.compose(P3, Q, S3); m.setMatrixAt(i, M4); });
      m.count = list.length; m.visible = list.length > 0; m.instanceMatrix.needsUpdate = true;
    }
  }

  // ---- sign text atlas (one texture for all signs, one mesh per tile)
  const AW = 2048, AH = 1024, RH = 64, atlas = document.createElement('canvas'); atlas.width = AW; atlas.height = AH;
  const actx = atlas.getContext('2d'), tex = new THREE.CanvasTexture(atlas), words = new Map(); let ax = 0, ay = 0;
  tex.anisotropy = 4;
  const signMat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, alphaTest: .3, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 });
  if (U) seeThrough(signMat);
  const NEON = ['#4fe3ff', '#ff4fd8', '#ffd24f', '#7dff6a', '#a07bff'];
  function word(st, t) {
    const key = st + '|' + t; let w = words.get(key); if (w) return w;
    const font = st === 'cyber' ? 'bold 46px Bahnschrift, "Arial Narrow", Arial, sans-serif' : st === 'mittel' ? 'italic bold 44px Georgia, serif' : 'bold 44px Georgia, serif';
    actx.font = font; const tw = Math.min(AW - 8, Math.ceil(actx.measureText(t).width) + 24);
    if (ax + tw > AW) { ax = 0; ay += RH; } if (ay + RH > AH) { actx.clearRect(0, 0, AW, AH); words.clear(); ax = ay = 0; } // full: start over (signs are redrawn on the next tiles)
    actx.save(); actx.font = font; actx.textAlign = 'center'; actx.textBaseline = 'middle';
    const cx = ax + tw / 2, cy = ay + RH / 2 + 2;
    if (st === 'cyber') { const c = NEON[Math.floor((t.length * 7 + t.charCodeAt(0)) % NEON.length)]; actx.shadowColor = c; actx.shadowBlur = 10; actx.fillStyle = c; actx.fillText(t, cx, cy); actx.shadowBlur = 0; actx.fillStyle = '#ffffff'; actx.globalAlpha = .85; actx.fillText(t, cx, cy); }
    else { actx.fillStyle = st === 'mittel' ? '#f0d78a' : '#f6e6bf'; actx.fillText(t, cx, cy); }
    actx.restore();
    w = { u0: ax / AW, u1: (ax + tw) / AW, v0: 1 - (ay + RH) / AH, v1: 1 - ay / AH, asp: tw / RH }; words.set(key, w); ax += tw + 4; tex.needsUpdate = true; return w;
  }
  const signMeshes = new Map();
  function signs(key) {
    const old = signMeshes.get(key); if (old) { X.scene.remove(old); old.geometry.dispose(); signMeshes.delete(key); }
    const arr = TILES.get(key); if (!arr) return;
    const pos = [], uv = [];
    for (const it of arr) {
      if (!it.t) continue; const s = KITN(it.v) ? HXMB.sign(it) : MAN[it.v] && MAN[it.v].schild; if (!s) continue;
      const w = word(s.st, it.t), H = s.h * it.sy, W = Math.min(s.w * it.sx, w.asp * H), H2 = W / w.asp;
      const c = Math.cos(it.ry), sn = Math.sin(it.ry), lx = s.x * it.sx, ly = s.y * it.sy, lz = s.z * it.sz + .03;
      const px = it.x + lx * c + lz * sn, py = it.y + ly, pz = it.z - lx * sn + lz * c, ux = c, uz = -sn; // ux, uz: the sign's right
      const a = [px - ux * W / 2, py - H2 / 2, pz - uz * W / 2], b = [px + ux * W / 2, py - H2 / 2, pz + uz * W / 2], d = [px + ux * W / 2, py + H2 / 2, pz + uz * W / 2], e = [px - ux * W / 2, py + H2 / 2, pz - uz * W / 2];
      pos.push(...a, ...b, ...d, ...a, ...d, ...e); uv.push(w.u0, w.v0, w.u1, w.v0, w.u1, w.v1, w.u0, w.v0, w.u1, w.v1, w.u0, w.v1);
    }
    if (!pos.length) return;
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    const m = new THREE.Mesh(g, signMat); m.frustumCulled = false; X.scene.add(m); signMeshes.set(key, m);
  }

  // ---- tiles from the worker
  let pend = false;
  function flush() { pend = false; for (const n of dirty) { if (KITN(n)) continue; load(n); rebuild(n); } dirty.clear(); }
  function tile(key, list) {
    const old = TILES.get(key); if (old) for (const it of old) dirty.add(it.v);
    if (list && list.length) { TILES.set(key, list); for (const it of list) dirty.add(it.v); } else TILES.delete(key);
    karte(key, list); kitTile(key); signs(key); if (!pend) { pend = true; setTimeout(flush, 120); }
  }
  /* Runde 159/696: buildings from the kit, one material for all; per tile merged meshes of 280 m squares (what is out of view is not drawn),
     built nearest first, a few milliseconds per frame. HXW.offen: squares near the player still to build (the world opens after them) */
  const KMESH = new Map(), KQ = []; let kaktiv = false;
  const kweg = m => { if (window.HXNH) HXNH.feinWeg(m); X.scene.remove(m); m.geometry.dispose(); };
  function kitTile(key) {
    if (!window.HXMB) return; for (let i = KQ.length - 1; i >= 0; i--) if (KQ[i].key === key) KQ.splice(i, 1);
    const alt = KMESH.get(key) || new Map(), arr = TILES.get(key); if (!arr) { for (const m of alt.values()) kweg(m); KMESH.delete(key); return; } if (!HXMB.ready) return;
    const G = new Map(); for (const it of arr) { if (!HXMB.KIT.has(it.v)) continue; const k = Math.floor(it.x / 280) + ',' + Math.floor(it.z / 280); let g = G.get(k); if (!g) G.set(k, g = []); g.push(it); }
    for (const [k, m] of alt) if (!G.has(k)) { kweg(m); alt.delete(k); }
    KMESH.set(key, alt); for (const [k, list] of G) { const [a, b] = k.split(',').map(Number); KQ.push({ key, k, list, x: (a + .5) * 280, z: (b + .5) * 280 }); } if (!kaktiv) { kaktiv = true; setTimeout(kbau, 0); }
  }
  const kfern = q => Math.hypot(q.x - X.P.x, q.z - X.P.z);
  /* Runde 704: the triangles of a block sorted by size, the big ones first; far away only those bigger than about one pixel of the small picture are drawn (nothing to see is lost, the graphics chip has far less to do) */
  const KG = [.4, .8, 1.6, 3.2, 6.4], KN = KG.length;
  function kstufen(g) { const p = g.attributes.position.array, I = g.index.array, n = I.length / 3, c = new Uint8Array(n), Z = new Int32Array(KN + 2);
    for (let i = 0, t = 0; t < n; t++, i += 3) { const a = I[i] * 3, b = I[i + 1] * 3, d = I[i + 2] * 3; let m = 0; for (let j = 0; j < 3; j++) { const x = p[a + j], y = p[b + j], z = p[d + j], h = (x > y ? x > z ? x : z : y > z ? y : z) - (x < y ? x < z ? x : z : y < z ? y : z); if (h > m) m = h; } let k = 0; while (k < KN && m >= KG[k]) k++; c[t] = KN - k; Z[KN - k + 1]++; }
    for (let k = 1; k <= KN + 1; k++) Z[k] += Z[k - 1]; g.kst = Z.slice(); const J = new I.constructor(I.length); for (let i = 0, t = 0; t < n; t++, i += 3) { const o = Z[c[t]]++ * 3; J[o] = I[i]; J[o + 1] = I[i + 1]; J[o + 2] = I[i + 2]; } g.setIndex(new THREE.BufferAttribute(J, 1)); }
  const KV = new THREE.Vector2(); function kweit(r, s, cam) { const g = this.geometry, b = g.boundingSphere, e = cam.matrixWorld.elements, T = r.getRenderTarget(), H = T ? T.height : r.getDrawingBufferSize(KV).y;
    const px = cam.isOrthographicCamera ? (cam.top - cam.bottom) / cam.zoom / H : Math.max(0, Math.hypot(b.center.x - e[12], b.center.y - e[13], b.center.z - e[14]) - b.radius) * 2 / cam.projectionMatrix.elements[5] / H, w = px * 1.2; let k = 0; while (k < KN && KG[k] <= w) k++; g.setDrawRange(0, g.kst[KN + 1 - k] * 3); }
  function kbau() { const frei = window.HXD && HXD.worldReady, t0 = performance.now(); do { if (!KQ.length) { kaktiv = false; return; } let b = 0; for (let i = 1; i < KQ.length; i++) if (kfern(KQ[i]) < kfern(KQ[b])) b = i; const q = KQ.splice(b, 1)[0], M = KMESH.get(q.key); if (!M) continue;
      const g = HXMB.build(q.list, !!window.HXNH), alt = M.get(q.k); if (alt) { kweg(alt); M.delete(q.k); } if (g) { kstufen(g); const m = new THREE.Mesh(g, HXMB.mat); m.onBeforeRender = kweit; X.scene.add(m); M.set(q.k, m); if (g.fein && g.fein.length) HXNH.feinDazu(m, g.fein); } } while (performance.now() - t0 < (frei ? 3 : 14)); if (frei) requestAnimationFrame(kbau); else setTimeout(kbau, 0); }
  function drop(prefix) { for (const k of [...TILES.keys()]) if (k.startsWith(prefix)) tile(k, null); for (const k of [...KMESH.keys()]) if (k.startsWith(prefix)) kitTile(k); }
  window.HXW = { tile, drop, welt: WELT, drawMini, drawBig, drawRand, orte, rand: null, KART, get offen() { let n = 0; for (const q of KQ) if (kfern(q) < 420) n++; return n + (window.HXMB && !HXMB.ready ? 1 : 0); }, get count() { let n = 0; for (const a of TILES.values()) n += a.length; return n; }, V, TILES };
})();
