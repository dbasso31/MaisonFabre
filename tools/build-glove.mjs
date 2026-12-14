// Prépare le gant scanné (acheté) pour le web : allègement, coupe de la maille, squelette et poids.
//   node --max-old-space-size=8000 tools/build-glove.mjs
//   →  public/models/glove.pak  (intermédiaires dans vendor/, non versionnés : contenu sous licence)
import { createReadStream, writeFileSync, mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { execFileSync } from 'node:child_process';
import { MeshoptSimplifier } from 'meshoptimizer';

const DIR = 'vendor/leather-gloves-004/src';
const v = [], vt = [], pos = [], uv = [], index = [], ids = new Map();
for await (const line of createInterface({ input: createReadStream(`${DIR}/glove_left.obj`) })) {
  const p = line.trim().split(/\s+/);
  if (p[0] === 'v') v.push(+p[1], +p[2], +p[3]);
  else if (p[0] === 'vt') vt.push(+p[1], +p[2]);
  else if (p[0] === 'f') {
    const corners = p.slice(1).map((c) => {
      const key = c.slice(0, c.lastIndexOf('/'));
      let id = ids.get(key);
      if (id === undefined) {
        const [a, b] = key.split('/').map((n) => n - 1);
        ids.set(key, (id = pos.length / 3));
        pos.push(v[a * 3], v[a * 3 + 1], v[a * 3 + 2]);
        uv.push(vt[b * 2], vt[b * 2 + 1]);
      }
      return id;
    });
    for (let k = 2; k < corners.length; k++) index.push(corners[0], corners[k - 1], corners[k]);
  }
}
await MeshoptSimplifier.ready;
const P = new Float32Array(pos), T = new Float32Array(uv);
const [simple] = MeshoptSimplifier.simplifyWithAttributes(new Uint32Array(index), P, 3, T, 2, [0.6, 0.6], null, 60000 * 3, 0.02);

// repères relevés sur la vue de dos du scan : (u, v) en pixels à 36 px/cm
const at = ([u, w]) => [1.23 + (u - 10) / 36, 10.33 - (w - 10) / 36]; // → (x, z) du scan, en cm
const cutLine = (x) => at([0, 634 + ((x - 1.23) * 36 + 10 - 185) * 0.075])[1];
const keep = [];
for (let t = 0; t < simple.length; t += 3) {
  const tri = [simple[t], simple[t + 1], simple[t + 2]];
  if (tri.every((i) => P[i * 3 + 2] > cutLine(P[i * 3]))) keep.push(...tri);
}
const remap = new Map(), position = [], tex = [], tris = [];
for (const i of keep) {
  if (!remap.has(i)) { remap.set(i, position.length); position.push([P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]); tex.push(T[i * 2], T[i * 2 + 1]); }
  tris.push(remap.get(i));
}

// sommets confondus (coutures UV) : mêmes normales et mêmes poids, sinon le gant se fend
const welded = new Map(), group = position.map((p) => {
  const key = p.map((c) => c.toFixed(3)).join();
  if (!welded.has(key)) welded.set(key, welded.size);
  return welded.get(key);
});
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const near = Array.from({ length: welded.size }, () => new Set());
for (let t = 0; t < tris.length; t += 3) {
  const [a, b, c] = [group[tris[t]], group[tris[t + 1]], group[tris[t + 2]]];
  near[a].add(b).add(c); near[b].add(a).add(c); near[c].add(a).add(b);
}

let border = []; // contour du poignet, d'où part la maille
// bord du cuir : on efface le bourrelet du gant d'origine, le produit finit en souplesse
{
  const points = Array(welded.size), edge = new Map();
  position.forEach((p, i) => (points[group[i]] = p.slice()));
  for (let t = 0; t < tris.length; t += 3) for (let k = 0; k < 3; k++) {
    const a = group[tris[t + k]], b = group[tris[t + ((k + 1) % 3)]];
    edge.set(`${a} ${b}`, [a, b]);
  }
  const rim = new Map();
  for (const [a, b] of edge.values()) {
    if (edge.has(`${b} ${a}`) || points[a][2] > cutLine(points[a][0]) + 1) continue;
    for (const [i, j] of [[a, b], [b, a]]) rim.set(i, (rim.get(i) ?? new Set()).add(j));
  }
  for (const i of rim.keys()) points[i][2] = cutLine(points[i][0]); // bord net, sans dents de scie
  // force du lissage : entière sur le bord, nulle 2,6 cm plus haut
  const force = points.map((p) => { const t = Math.min(1, Math.max(0, (p[2] - cutLine(p[0]) - 0.4) / 2.2)); return 1 - t * t * (3 - 2 * t); });
  for (let it = 0; it < 120; it++) {
    const k = it % 2 ? -0.52 : 0.5; // Taubin : lisse sans rétrécir
    const next = points.map((p, i) => {
      const around = rim.get(i) ?? near[i]; // le bord ne se lisse que le long de lui-même
      if (!force[i] || !around.size) return p;
      return p.map((c, axis) => { let m = 0; for (const j of around) m += points[j][axis]; return c + (m / around.size - c) * k * force[i]; });
    });
    next.forEach((p, i) => (points[i] = p));
  }
  // le bas se resserre sur la maille en suivant un profil régulier : plus de revers évasé
  const BAND = 2.8;
  const height = points.map((p) => p[2] - cutLine(p[0]));
  const section = (lo, hi) => {
    const box = [1e9, -1e9, 1e9, -1e9];
    points.forEach((p, i) => {
      if (height[i] < lo || height[i] > hi) return;
      box[0] = Math.min(box[0], p[0]); box[1] = Math.max(box[1], p[0]); box[2] = Math.min(box[2], p[1]); box[3] = Math.max(box[3], p[1]);
    });
    return [(box[0] + box[1]) / 2, (box[2] + box[3]) / 2, (box[1] - box[0]) / 2, (box[3] - box[2]) / 2];
  };
  const top = section(BAND - 0.3, BAND + 0.3), end = section(-0.1, 0.5);
  end[2] *= 0.95; end[3] *= 0.93;
  points.forEach((p, i) => {
    const t = height[i] / BAND;
    if (t >= 1) return;
    const u = Math.min(1, Math.max(0, t));
    const [cx, cy, rx, ry] = end.map((v, k) => v + (top[k] - v) * u);
    const rho = Math.hypot((p[0] - cx) / rx, (p[1] - cy) / ry);
    const k = 1 + (1 / rho - 1) * (1 - u * u * (3 - 2 * u)); // net au bord, les plis reviennent plus haut
    p[0] = cx + (p[0] - cx) * k;
    p[1] = cy + (p[1] - cy) * k;
  });
  position.forEach((_, i) => (position[i] = points[group[i]].slice()));
  border = [...rim.keys()].map((i) => points[i]);
}

const normals = Array.from({ length: welded.size }, () => [0, 0, 0]);
for (let t = 0; t < tris.length; t += 3) {
  const [a, b, c] = [tris[t], tris[t + 1], tris[t + 2]];
  const e = sub(position[b], position[a]), f = sub(position[c], position[a]);
  const n = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
  for (const i of [a, b, c]) for (let k = 0; k < 3; k++) normals[group[i]][k] += n[k];
}

// --- squelette, dans l'ordre des 25 articulations de la détection ---
const depth = ([x, z], radius) => {
  let lo = 1e9, hi = -1e9;
  for (const p of position) if (Math.hypot(p[0] - x, p[2] - z) < radius) { lo = Math.min(lo, p[1]); hi = Math.max(hi, p[1]); }
  return [x, (lo + hi) / 2, z];
};
const mix = (a, b, t) => a.map((c, k) => c + (b[k] - c) * t);
const wrist = depth(at([312, 590]), 2);
const thumb = [[215, 520], [132, 390], [75, 320], [28, 268]].map((p, i) => depth(at(p), i ? 0.6 : 1));
const fingers = [[[248, 305], [204, 48]], [[337, 298], [354, 30]], [[420, 312], [469, 82]], [[477, 355], [566, 197]]]
  .map(([mcp, tip]) => [0, 0.47, 0.74, 1].map((t) => depth(at(mix(mcp, tip, t)), 0.6)));
const joints = [wrist, ...thumb, ...fingers.flatMap((f) => [mix(wrist, f[0], 0.25), ...f])];

// --- poids : chaque sommet suit le doigt le plus proche, avec un fondu aux articulations ---
const smooth = (x, a, b) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const along = (p, chain) => { // distance au doigt et abscisse depuis sa base
  let best, start = 0;
  for (let s = 0; s + 1 < chain.length; s++) {
    const d = sub(chain[s + 1], chain[s]), len = Math.sqrt(dot(d, d));
    let t = dot(sub(p, chain[s]), d) / (len * len);
    t = Math.min(s === chain.length - 2 ? 1.6 : 1, Math.max(s === 0 ? -1.5 : 0, t));
    const dist = Math.hypot(...sub(p, mix(chain[s], chain[s + 1], t)));
    if (!best || dist < best.dist) best = { dist, s: start + t * len };
    start += len;
  }
  return best;
};
const length = (a, b) => Math.hypot(...sub(a, b));
const CHAINS = [
  { chain: thumb, bones: [1, 2, 3], radius: 1.5, base: 1.2 },
  ...fingers.map((f, i) => ({ chain: f, bones: [6, 7, 8].map((b) => b + 5 * i), radius: 1, base: 0.9 })),
];
let weights = Array.from({ length: welded.size }, () => new Array(25).fill(0));
const done = new Set();
position.forEach((p, i) => {
  if (done.has(group[i])) return;
  done.add(group[i]);
  const found = CHAINS.map((c) => ({ ...c, ...along(p, c.chain) })).filter((c, k) => k || c.dist < 2.6);
  const min = Math.min(...found.map((c) => c.dist / c.radius));
  let total = 0;
  for (const c of found) c.share = Math.exp(-(c.dist / c.radius - min) / 0.18), total += c.share;
  for (const { share, s, chain, bones, base } of found) {
    const l1 = length(chain[0], chain[1]), l2 = length(chain[1], chain[2]);
    const a = smooth(s, -base, base * 0.8), b = smooth(s - l1, -0.55, 0.55), c = smooth(s - l1 - l2, -0.45, 0.45);
    const w = weights[group[i]], f = share / total;
    w[0] += f * (1 - a); w[bones[0]] += f * a * (1 - b); w[bones[1]] += f * a * b * (1 - c); w[bones[2]] += f * a * b * c;
  }
});
for (let it = 0; it < 8; it++) {
  weights = weights.map((w, i) => {
    const out = w.map((x) => x * 0.5);
    for (const j of near[i]) for (let k = 0; k < 25; k++) out[k] += (weights[j][k] * 0.5) / near[i].size;
    return out;
  });
}

// --- écriture, en mètres ---
const skinIndex = new Uint8Array(position.length * 4), skinWeight = new Float32Array(position.length * 4);
const tip = new Float32Array(position.length);
const THUMB_BACK = [-0.6, 0.8, 0]; // direction de l'ongle : vers l'extérieur de la main et son dos
position.forEach((p, i) => {
  const top = weights[group[i]].map((w, j) => [j, w]).sort((a, b) => b[1] - a[1]).slice(0, 4);
  const sum = top.reduce((s, t) => s + t[1], 0);
  top.forEach(([j, w], k) => { skinIndex[i * 4 + k] = j; skinWeight[i * 4 + k] = w / sum; });
  const t = along(p, thumb), ip = length(thumb[0], thumb[1]) + length(thumb[1], thumb[2]);
  // bout tactile : côté pulpe seulement, le dessus reste dans le cuir du gant
  const n = normals[group[i]], inside = smooth(-dot(n, THUMB_BACK) / (Math.hypot(...n) || 1), -0.1, 0.25);
  if (t.dist < 1.8 && weights[group[i]][2] + weights[group[i]][3] > 0.6) tip[i] = smooth(t.s, ip - 0.25, ip - 0.05) * inside;
});
const unit = (n) => { const l = Math.hypot(...n) || 1; return n.map((c) => c / l); };
const arrays = [
  new Float32Array(position.flat().map((c) => c / 100)),
  new Float32Array(position.flatMap((_, i) => unit(normals[group[i]]))),
  new Float32Array(tex),
  skinWeight,
  tip,
  new Uint32Array(tris),
  skinIndex,
];
const meta = JSON.stringify({ rim: border.map((p) => p.map((c) => +(c / 100).toFixed(6))), vertices: position.length, indices: tris.length, joints: joints.map((j) => j.map((c) => c / 100)),
  // les trois piqûres du dos, là où le produit porte ses nervures ondulées
  ribs: [[[280, 345], [300, 540]], [[362, 345], [350, 530]], [[435, 385], [395, 535]]].map((l) => l.flatMap((p) => at(p).map((c) => c / 100))),
  // la couture courbe du pouce, relevée sur la vue de paume (image retournée de gauche à droite)
  gusset: [[390, 296], [370, 340], [359, 392], [361, 440], [378, 488], [403, 526], [430, 550]]
    .map(([u, v]) => [(17.25 - (u - 10) / 36) / 100, at([0, v])[1] / 100]) });
const json = Buffer.from(meta.padEnd(Math.ceil(meta.length / 4) * 4));
mkdirSync(`${DIR}/build`, { recursive: true });
writeFileSync(`${DIR}/build/glove.bin`, Buffer.concat([Buffer.from(new Uint32Array([json.length]).buffer), json, ...arrays.map((a) => Buffer.from(a.buffer))]));

for (const [from, to] of [['glove', 'albedo'], ['glove_normal', 'normal'], ['glove_roughness', 'roughness'], ['glove_occlusion', 'ao']])
  execFileSync('sips', ['-Z', '2048', '-s', 'formatOptions', '82', `${DIR}/tex/${from}.jpg`, '--out', `${DIR}/build/${to}.jpg`], { stdio: 'ignore' });
console.log({ triangles: tris.length / 3, sommets: position.length, joints: joints.length });
await import('./pack-glove.mjs');
