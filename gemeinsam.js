/* Runde 462: rules the world worker (importScripts) and the game (script tag) share - one source, so they cannot drift apart
   (the game's boats sat 0.7 m low for a while because its own copy of the water drop was not changed with the worker's) */
const HX_WL = .5; /* with terrain the drawn water surface lies this far below its level: quay walls and banks show */
/* water level from the level raster of a water field (8 m nodes, bilinear); NaN where the field has none */
function hxLv(f, x, z) { const E = f && f.lv; if (!E) return NaN; const fx = Math.max(0, Math.min(E.w - 1, (x - f.x0) / E.c)), fz = Math.max(0, Math.min(E.h - 1, (z - f.z0) / E.c));
  const i = Math.min(E.w - 2, Math.floor(fx)), j = Math.min(E.h - 2, Math.floor(fz)), u = fx - i, v = fz - j, a = E.a;
  return (a[j * E.w + i] * (1 - u) + a[j * E.w + i + 1] * u) * (1 - v) + (a[(j + 1) * E.w + i] * (1 - u) + a[(j + 1) * E.w + i + 1] * u) * v; }
/* depth of the river or lake bed below the surface: dm = metres from the bank, hard = quay */
/* Runde 487 (Nutzer: Figuren und Pixelkanten flimmern beim Laufen): a sprite at a sub-pixel place is sampled anew every frame - its pixel
   pattern shimmers as it moves. hxSnap moves the whole sprite so its anchor (foot) sits on a whole pixel of the render target (HXRS = its
   size, set in app.js makeRT): it then moves in whole pixels and its picture stays the same */
var HXRS = { value: typeof THREE !== "undefined" ? new THREE.Vector2(400, 300) : null }; /* (the worker loads this file too, without THREE) */
var HXSNAP = 'uniform vec2 uRS;\nvec4 hxSnap(vec4 g, vec4 a) { if (a.w <= 0.0) return g; vec2 px = (a.xy / a.w * .5 + .5) * uRS; g.xy += (floor(px + .5) - px) / uRS * 2.0 * g.w; return g; }\n';
function hxBedDepth(dm, hard) { return hard ? Math.min(4, 1.6 + .12 * dm) : Math.min(4, .12 + .28 * dm); }
