/* HoodExplorer – Farbpalette (Runde 364, Nutzer: "alles umstellen, auch Autos usw.").
   91 Farben in Reihen zu je 6 Stufen (dunkel -> hell), gebaut in OKLab (gleichmäßige Helligkeit, Farbton dreht: Schatten kühler, Lichter
   wärmer), Abstände mit Delta E 2000 geprüft (werkzeuge/palette2.py). Alles, was das Spiel selbst zeichnet - Figuren, Handstücke, Autos,
   Fahrzeugaufdrucke, Bäume und Kleinzeug -, nimmt nur Farben aus dieser Liste: HXPAL.hex() für einzelne Farben, HXPAL.canvas() für fertige
   Bilder (jede Farbe -> die nach Delta E 2000 nächste Palettenfarbe, Ergebnisse zwischengespeichert). Die Welt aus den Daten (Häuser,
   Straßen, Gelände) behält ihre echten Farben. */
(() => {
  const RAMPS = {"Haut hell": ["#4b2b17", "#6b4423", "#9d6e52", "#cea07d", "#f3d0b2", "#feefdf"], "Haut dunkel": ["#280c07", "#472215", "#6b4423", "#905e41", "#b0896f", "#bfa590"], "Braun (Haar, Holz)": ["#100401", "#2a180c", "#4a2e17", "#6b4423", "#8a5a30", "#967757"], "Rot": ["#380111", "#5f0f1b", "#922425", "#ba4d3c", "#da846b", "#e3a78f"], "Ziegel": ["#521614", "#782b1a", "#ab431c", "#d36b38", "#f1a275", "#fac4a0"], "Gold/Gelb": ["#5c3907", "#7b5507", "#c98a2a", "#d3ac46", "#f5dd92", "#fff9dc"], "Laub": ["#001703", "#023219", "#2f5a34", "#3f7a45", "#9bb580", "#b5cda9"], "Gras": ["#30450c", "#3b6524", "#608d2b", "#91b34d", "#c5d889", "#dcf1bc"], "Blau": ["#061431", "#1f2a53", "#2c4c81", "#4578ab", "#79abcf", "#a3c1de"], "Wasser/Glas": ["#073343", "#1e4d67", "#307b9a", "#60b1cb", "#aaeaf9", "#eefbff"], "Lila": ["#1f0c29", "#3e2045", "#603b72", "#8365a1", "#ac9acd", "#c6b5d9"], "Stein/Putz": ["#2e2822", "#484139", "#797064", "#aca396", "#eae4d9", "#fbf8f0"], "Metall": ["#03060a", "#161b22", "#313942", "#515963", "#7a8189", "#94999f"], "Pink": ["#3c0b38", "#631c50", "#9f3473", "#da6495", "#fda8bc", "#ffd0d6"], "Feuer": ["#8e1724", "#be2517", "#ef7a1c", "#fdb35f", "#f5dd92", "#fff9dc"], "Signal": ["#a82233", "#db2d27", "#ef7a1c", "#f8b824", "#f2ed2b", "#f7ffc7"]};
  const LIST = [].concat(...Object.values(RAMPS)).filter((c, i, a) => a.indexOf(c) === i);
  const lin = c => (c /= 255) <= .04045 ? c / 12.92 : Math.pow((c + .055) / 1.055, 2.4);
  const lab = (r, g, b) => { r = lin(r); g = lin(g); b = lin(b); const X = (.4124 * r + .3576 * g + .1805 * b) / .95047, Y = .2126 * r + .7152 * g + .0722 * b, Z = (.0193 * r + .1192 * g + .9505 * b) / 1.08883;
    const f = t => t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116, fx = f(X), fy = f(Y), fz = f(Z); return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)]; };
  const D = Math.PI / 180;
  function de2000(A, B) { const [L1, a1, b1] = A, [L2, a2, b2] = B, C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2), Cb = (C1 + C2) / 2, c7 = Math.pow(Cb, 7), G = .5 * (1 - Math.sqrt(c7 / (c7 + 6103515625)));
    const a1p = a1 * (1 + G), a2p = a2 * (1 + G), C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2), h1 = (Math.atan2(b1, a1p) / D + 360) % 360, h2 = (Math.atan2(b2, a2p) / D + 360) % 360;
    const dL = L2 - L1, dC = C2p - C1p; let dh = 0; if (C1p * C2p) { dh = h2 - h1; if (dh > 180) dh -= 360; else if (dh < -180) dh += 360; } const dH = 2 * Math.sqrt(C1p * C2p) * Math.sin(dh * D / 2);
    const Lb = (L1 + L2) / 2, Cbp = (C1p + C2p) / 2; let hb = h1 + h2; if (C1p * C2p) hb = Math.abs(h1 - h2) <= 180 ? (h1 + h2) / 2 : (h1 + h2 < 360 ? (h1 + h2 + 360) / 2 : (h1 + h2 - 360) / 2);
    const T = 1 - .17 * Math.cos((hb - 30) * D) + .24 * Math.cos(2 * hb * D) + .32 * Math.cos((3 * hb + 6) * D) - .2 * Math.cos((4 * hb - 63) * D);
    const SL = 1 + .015 * (Lb - 50) * (Lb - 50) / Math.sqrt(20 + (Lb - 50) * (Lb - 50)), SC = 1 + .045 * Cbp, SH = 1 + .015 * Cbp * T, cp7 = Math.pow(Cbp, 7);
    const RT = -2 * Math.sqrt(cp7 / (cp7 + 6103515625)) * Math.sin(60 * Math.exp(-Math.pow((hb - 275) / 25, 2)) * D);
    return Math.sqrt(Math.pow(dL / SL, 2) + Math.pow(dC / SC, 2) + Math.pow(dH / SH, 2) + RT * (dC / SC) * (dH / SH)); }
  const P = LIST.map(h => { const r = parseInt(h.slice(1, 3), 16), g = parseInt(h.slice(3, 5), 16), b = parseInt(h.slice(5, 7), 16); return { h, r, g, b, lab: lab(r, g, b) }; });
  const cache = new Map();
  function near(r, g, b) { const k = (r << 16) | (g << 8) | b; let p = cache.get(k); if (p) return p; const L = lab(r, g, b); let best = P[0], bd = 1e9;
    for (const q of P) { const d = de2000(L, q.lab); if (d < bd) { bd = d; best = q; } } cache.set(k, best); return best; }
  function hex(c) { if (typeof c !== 'string' || c[0] !== '#' || (c.length !== 7 && c.length !== 4)) return c; const s = c.length === 4 ? '#' + c[1] + c[1] + c[2] + c[2] + c[3] + c[3] : c;
    return near(parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)).h; }
  function color(col) { /* THREE.Color in place (sRGB values as the game uses them) */ const p = near(Math.round(col.r * 255), Math.round(col.g * 255), Math.round(col.b * 255)); col.setRGB(p.r / 255, p.g / 255, p.b / 255); return col; }
  function canvas(cv, x, y, w, h) { /* every opaque pixel -> nearest palette colour; transparent and half-transparent edges keep their alpha */
    try { const g = cv.getContext('2d'); x = x || 0; y = y || 0; w = w || cv.width; h = h || cv.height; const im = g.getImageData(x, y, w, h), d = im.data;
      for (let i = 0; i < d.length; i += 4) { if (d[i + 3] < 8) continue; const p = near(d[i], d[i + 1], d[i + 2]); d[i] = p.r; d[i + 1] = p.g; d[i + 2] = p.b; }
      g.putImageData(im, x, y); } catch (e) { } return cv; }
  self.HXPAL = { RAMPS, LIST, hex, color, canvas, near };
})();
