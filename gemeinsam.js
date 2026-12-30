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
/* Runde 490: a pixel-art texture read so that a texel edge is blended over one screen pixel (fw = texels per screen pixel) - the sprite glides
   smoothly instead of its texel edges jumping (premultiplied, so transparent texels add no dark fringe) */
var HXSHARP = 'vec4 hxSharp(sampler2D t, vec2 uv, vec2 sz, vec2 fw) { vec2 p = uv * sz - .5, i = floor(p), f = clamp((fract(p) - .5) / max(fw, vec2(1e-4)) + .5, 0., 1.), b = (i + .5) / sz, d = 1. / sz;\n vec4 a = texture2D(t, b), c = texture2D(t, b + vec2(d.x, 0.)), e = texture2D(t, b + vec2(0., d.y)), g = texture2D(t, b + d); a.rgb *= a.a; c.rgb *= c.a; e.rgb *= e.a; g.rgb *= g.a;\n vec4 r = mix(mix(a, c, f.x), mix(e, g, f.x), f.y); r.rgb /= max(r.a, 1e-4); return r; }\n';
var HXSNAP = 'uniform vec2 uRS;\nvec4 hxSnap(vec4 g, vec4 a) { if (a.w <= 0.0) return g; vec2 px = (a.xy / a.w * .5 + .5) * uRS; g.xy += (floor(px + .5) - px) / uRS * 2.0 * g.w; return g; }\n';
function hxBedDepth(dm, hard) { return hard ? Math.min(4, 1.6 + .12 * dm) : Math.min(4, .12 + .28 * dm); }
/* Runde 615 (Nutzer: "in der Ferne sollte die Landschaft, die schon geladen ist, auch sichtbar sein"): the haze of the clear moods no longer
   covers the loaded landscape completely - it follows the old curve near the figure and then levels off (22 % at 200 m, 42 % at 1.6 km; Runde 711, Nutzer: less pale), like
   the haze of the distant hills. Dense air (fog, morning mist, thunderstorm, snow, Sin City, pencil) keeps the full haze; in between it blends.
   One function for all shaders: hxDunst(density, distance); HXDUNST.klar(density) is the same share for the culling in app.js */
if (typeof THREE !== 'undefined') { const V = (() => { try { const v = +localStorage.getItem('hx.view'); return [1, .62, .42][(v >= 1 && v <= 3 ? v : 1) - 1]; } catch (e) { return 1; } })(), A = .0075 * V, B = .011 * V;
  window.HXDUNST = { klar: d => { const t = Math.max(0, Math.min(1, (d - A) / (B - A))); return 1 - t * t * (3 - 2 * t); },
    glsl: 'float hxDunst(float d, float r) { float e = d * r; return min(1.0 - exp(-e * e), mix(1.0, 0.22 + 0.20 * smoothstep(200.0, 1600.0, r), 1.0 - smoothstep(' + A.toFixed(6) + ', ' + B.toFixed(6) + ', d))); }\n' };
  THREE.ShaderChunk.fog_pars_fragment += '\n#if defined( USE_FOG ) && defined( FOG_EXP2 )\n' + HXDUNST.glsl + '#endif\n';
  THREE.ShaderChunk.fog_fragment = THREE.ShaderChunk.fog_fragment.replace(/1\.0 - exp\(\s*-\s*fogDensity \* fogDensity \* (\w+) \* \1\s*\)/, 'hxDunst( fogDensity, $1 )'); }
/* Runde 705: a short hiccup of the web server (503, broken connection) left out the animals or the trees until the next start - own files are
   asked for again after 0.5 and 1.5 s; missing files (404) and the servers of others keep their own rules. For the page and the workers. */
{ const f0 = self.fetch.bind(self), wart = t => new Promise(r => setTimeout(r, t)); self.fetch = (u, o) => { const q = typeof u === 'string' ? u : ''; if (!q || o && o.method && o.method !== 'GET' || /^[a-z]+:/i.test(q) && !/^https?:\/\/(hoodexplorer\.github\.io|127\.0\.0\.1|localhost)[:/]/.test(q)) return f0(u, o);
    const los = n => f0(u, o).then(r => n < 2 && (r.status >= 500 || r.status === 429) ? wart(500 + n * 1000).then(() => los(n + 1)) : r, e => { if (n >= 2 || e && e.name === 'AbortError' || o && o.signal && o.signal.aborted) throw e; return wart(500 + n * 1000).then(() => los(n + 1)); }); return los(0); };
  self.HXBILD = (i, url) => { const weg = i.onerror; let n = 0; i.onerror = e => { if (n++ < 2) setTimeout(() => { i.src = url + '&w=' + n; }, n * 700); else if (weg) weg(e); }; i.src = url; }; }
