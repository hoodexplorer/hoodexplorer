/* HoodExplorer – ground shadow under every vehicle (Runde 717), the same kind as under the figures: one flat dark patch with a softer rim that lies in the
   plane of the vehicle's wheels. Two instanced draws for all of them: 'park' (parked cars, made again only when their list changes) and 'fahr' (traffic, buses,
   trams, trailers, the own car, cyclists; copied from the matrices that are made anyway). No light, no shadow map */
(() => {
const T = THREE, S = window.HXSCHAT = { n: 0, an: true, extra: [] }, N = { park: 700, fahr: 200 }, M = {};
const MAT = new T.ShaderMaterial({ transparent: true, depthWrite: false, blending: T.MultiplyBlending, premultipliedAlpha: true, side: T.DoubleSide,
  vertexShader: `varying vec2 vP; varying vec2 vR; varying float vF; void main() { vP = position.xz; vR = vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[2].xyz)); vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.);
    bool pers = projectionMatrix[3][3] < .5; vF = pers ? clamp((-mv.z - 90.) / 50., 0., 1.) : 0.; if (vF >= 1.) { gl_Position = vec4(2., 2., 2., 1.); return; }
    vec4 a = projectionMatrix * mv, b = projectionMatrix * vec4(mv.xy, mv.z + .25, 1.); a.z = b.z / b.w * a.w; gl_Position = a; }`,
  fragmentShader: `varying vec2 vP; varying vec2 vR; varying float vF; void main() { float r = min(.6, vR.x * .8); vec2 q = abs(vP) * vR, k = max(q - (vR - r), 0.); float d = length(k) / r; if (d > 1.) discard; gl_FragColor = vec4(vec3(mix(d < .52 ? .5 : .74, 1., vF)), 1.); }` });
function netz(k) { const g = new T.BufferGeometry(); g.setAttribute('position', new T.BufferAttribute(new Float32Array([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1]), 3)); g.setIndex([0, 2, 1, 0, 3, 2]); const m = new T.InstancedMesh(g, MAT, N[k]); m.frustumCulled = false; m.renderOrder = -1; m.count = 0; m.visible = false; window.HXTR.scene.add(m); return M[k] = m; }
/* half width, half length and middle of a form, seen on the ground */
function mass(o) { if (o.schatt) return o.schatt; const p = o.geo.attributes.position; let w = 0, a = 1e9, b = -1e9; for (let i = 0; i < p.count; i++) { const y = p.getY(i); if (y > 1.4) continue; if (y < .75) w = Math.max(w, Math.abs(p.getX(i))); /* without the mirrors */ const z = p.getZ(i); if (z < a) a = z; if (z > b) b = z; } if (b < a) { a = -1; b = 1; w = .5; }
  return o.schatt = [Math.min(1.5, w) + .22, (b - a) / 2 + .22, (a + b) / 2]; }
function eins(k, e, hw, hl, mz) { const m = M[k] || netz(k); let n = k === 'park' ? S.p : S.n; if (n >= N[k]) return; const q = m.instanceMatrix.array, i = n * 16;
  q[i] = e[0] * hw; q[i + 1] = e[1] * hw; q[i + 2] = e[2] * hw; q[i + 3] = 0; q[i + 4] = e[4]; q[i + 5] = e[5]; q[i + 6] = e[6]; q[i + 7] = 0; q[i + 8] = e[8] * hl; q[i + 9] = e[9] * hl; q[i + 10] = e[10] * hl; q[i + 11] = 0;
  q[i + 12] = e[12] + e[8] * mz; q[i + 13] = e[13] + e[9] * mz + .05; q[i + 14] = e[14] + e[10] * mz; q[i + 15] = 1; if (k === 'park') S.p++; else S.n++; }
S.p = 0; S.los = k => { if (k === 'park') S.p = 0; else S.n = 0; };
S.dazu = (k, o, mat) => { const a = mass(o); eins(k, mat.elements, a[0], a[1], a[2]); };
S.rad = (x, y, z, h) => S.extra.push(x, y, z, h);
S.fertig = k => { if (k === 'fahr') { const X = window.HXTR, D = X.DRV; if (D.on && D.mesh && D.car && !X.DV.air) { const g = D.mesh.geometry; D.mesh.getMatrixAt(0, _sm); const o = g.userData.so || (g.userData.so = { geo: g }); if (D.car.moto) eins(k, _sm.elements, .42, D.car.len / 2 + .1, 0); else S.dazu(k, o, _sm); }
    const e = S.extra; for (let i = 0; i < e.length; i += 4) { const s = Math.sin(e[i + 3]), c = Math.cos(e[i + 3]); _se[0] = c; _se[2] = -s; _se[8] = s; _se[10] = c; _se[12] = e[i]; _se[13] = e[i + 1]; _se[14] = e[i + 2]; eins(k, _se, .55, 1.05, 0); } e.length = 0; }
  const m = M[k], n = k === 'park' ? S.p : S.n; if (!m) return; m.count = n; m.visible = n > 0 && S.an; m.instanceMatrix.updateRange.count = n * 16; m.instanceMatrix.needsUpdate = true; };
const _sm = new T.Matrix4(), _se = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
})();
