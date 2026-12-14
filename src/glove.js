import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const RIBS = 20;
const { clamp, lerp, smoothstep } = THREE.MathUtils;
const V = () => new THREE.Vector3();

// Repère de la main au repos : U vers les doigts, R vers le pouce, N vers le dos.
export function restFrame(rest) {
  const U = rest[11].clone().sub(rest[0]).normalize();
  const R = rest[6].clone().sub(rest[21]);
  R.addScaledVector(U, -R.dot(U)).normalize();
  const N = R.clone().cross(U).normalize();
  return { R, U, N };
}

function skinnedGeometry(position, weights, index, { local, tip, uv }) {
  const n = position.length;
  const skinIndex = new Uint16Array(n * 4), skinWeight = new Float32Array(n * 4);
  weights.forEach((w, i) => w.forEach(([j, v], k) => { skinIndex[i * 4 + k] = j; skinWeight[i * 4 + k] = v; }));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position.flatMap((p) => [p.x, p.y, p.z]), 3));
  g.setAttribute('skinIndex', new THREE.BufferAttribute(skinIndex, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeight, 4));
  g.setAttribute('bind', new THREE.Float32BufferAttribute(position.flatMap(local), 3));
  g.setAttribute('tip', new THREE.Float32BufferAttribute(tip ?? position.map(() => 0), 1));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv ?? position.flatMap(() => [0, 0]), 2));
  // plis : [distance à l'articulation, force du pli, dessus(+)/paume(-), distance à la couture]
  g.setAttribute('fold', new THREE.Float32BufferAttribute(position.flatMap(() => [1, 0, 0, 1]), 4));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

// Gant scanné préparé par tools/build-glove.mjs
export function loadGlove(buffer) {
  const size = new Uint32Array(buffer, 0, 1)[0];
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, size)));
  let offset = 4 + size;
  const read = (Type, count) => {
    const array = new Type(buffer, offset, count);
    offset += array.byteLength;
    return array;
  };
  const n = meta.vertices;
  const g = new THREE.BufferGeometry();
  const attribute = (name, array, items) => g.setAttribute(name, new THREE.BufferAttribute(array, items));
  attribute('position', read(Float32Array, n * 3), 3);
  attribute('normal', read(Float32Array, n * 3), 3);
  attribute('uv', read(Float32Array, n * 2), 2);
  attribute('skinWeight', read(Float32Array, n * 4), 4);
  attribute('tip', read(Float32Array, n), 1);
  g.setIndex(new THREE.BufferAttribute(read(Uint32Array, meta.indices), 1));
  attribute('skinIndex', Uint16Array.from(read(Uint8Array, n * 4)), 4);
  const joints = meta.joints.map((j) => new THREE.Vector3(...j));

  const { R, U, N } = restFrame(joints);
  const local = (p) => { const d = p.clone().sub(joints[0]); return [d.dot(R), d.dot(U), d.dot(N)]; };
  const wrist = wristOpening(meta.rim.map((p) => local(new THREE.Vector3(...p))), { origin: joints[0], R, U, N });

  return { geometry: g, joints, wrist, ...buildSeams(g, meta, joints, local) };
}

// Coutures en relief posées sur la surface du scan : nervures du dos, joncs du pouce.
function buildSeams(glove, { ribs, gusset }, joints, local) {
  const probe = new THREE.Mesh(glove, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  const ray = new THREE.Raycaster();
  const { skinIndex, skinWeight, normal } = glove.attributes;
  const cast = (origin, dir, lift) => {
    ray.set(origin, dir);
    const h = ray.intersectObject(probe)[0];
    if (!h) return null;
    const i = h.face.a;
    return {
      point: h.point.addScaledVector(V().fromBufferAttribute(normal, i), lift),
      skin: [0, 1, 2, 3].map((j) => [skinIndex.getComponent(i, j), skinWeight.getComponent(i, j)]),
    };
  };
  const tube = (hits, radius, closed = false) => {
    const curve = new THREE.CatmullRomCurve3(hits.map((h) => h.point), closed);
    const steps = Math.ceil(curve.getLength() / 0.0009), sides = 6;
    const g = new THREE.TubeGeometry(curve, steps, radius, sides, closed);
    const verts = Array.from({ length: g.attributes.position.count }, (_, i) => V().fromBufferAttribute(g.attributes.position, i));
    const skin = verts.map((_, i) => hits[Math.round((Math.floor(i / (sides + 1)) / steps) * (hits.length - 1))].skin);
    return skinnedGeometry(verts, skin, [...g.index.array], { local });
  };

  // trois nervures ondulées sur le dos
  const down = new THREE.Vector3(0, -1, 0), up = new THREE.Vector3(0, 1, 0);
  const waves = ribs.map(([x0, z0, x1, z1]) => {
    const length = Math.hypot(x1 - x0, z1 - z0), steps = Math.ceil(length / 0.0009), hits = [];
    for (let k = 0; k <= steps; k++) {
      const t = k / steps, wave = 0.0012 * Math.sin((t * length / 0.0062) * Math.PI * 2);
      const x = lerp(x0, x1, t) - ((z1 - z0) / length) * wave, z = lerp(z0, z1, t) + ((x1 - x0) / length) * wave;
      const h = cast(new THREE.Vector3(x, 0.2, z), down, 0.0003);
      if (h) hits.push(h);
    }
    return tube(hits, 0.00095);
  });

  // double jonc courbe du pouce, côté paume
  const curve = new THREE.CatmullRomCurve3(gusset.map(([x, z]) => new THREE.Vector3(x, -0.2, z)));
  const welts = [-0.0017, 0.0017].map((offset) => tube(curve.getSpacedPoints(90).map((p, k) => {
    const tangent = curve.getTangentAt(k / 90);
    return cast(new THREE.Vector3(p.x - tangent.z * offset, -0.2, p.z + tangent.x * offset), up, 0.0001);
  }).filter(Boolean), 0.00075));

  // couture qui borde le bout tactile, côté pulpe seulement
  const axis = joints[4].clone().sub(joints[3]).normalize();
  const pad = new THREE.Vector3(0.6, -0.8, 0); // opposé à l'ongle
  pad.addScaledVector(axis, -pad.dot(axis)).normalize();
  const side = axis.clone().cross(pad);
  const centre = joints[3].clone().addScaledVector(axis, -0.0015);
  const arc = Array.from({ length: 25 }, (_, k) => {
    const th = (k / 24 - 0.5) * Math.PI * 1.1;
    // rayon parti de l'axe : il rencontre d'abord la peau du pouce, jamais le doigt voisin
    return cast(centre, pad.clone().multiplyScalar(Math.cos(th)).addScaledVector(side, Math.sin(th)), 0);
  }).filter(Boolean);
  if (arc.length > 18) welts.push(tube(arc, 0.00065));

  return { ribs: mergeGeometries(waves), welts: mergeGeometries(welts) };
}

const AROUND = 240;

// Contour du bord du cuir, rééchantillonné tout autour du poignet : la maille part exactement de là.
function wristOpening(rim, frame) {
  const box = new THREE.Box2().setFromPoints(rim.map(([x, , z]) => new THREE.Vector2(x, z)));
  const c = box.getCenter(new THREE.Vector2()), r = box.getSize(new THREE.Vector2()).multiplyScalar(0.5);
  const polar = rim.map(([x, b, z]) => ({ th: Math.atan2(z - c.y, x - c.x), rho: Math.hypot(x - c.x, z - c.y), b }))
    .sort((p, q) => p.th - q.th);
  const loop = Array.from({ length: AROUND }, (_, i) => {
    const th = (i / AROUND) * Math.PI * 2 - Math.PI;
    let k = polar.findIndex((p) => p.th >= th);
    if (k < 0) k = 0;
    const p = polar[(k + polar.length - 1) % polar.length], q = polar[k];
    const span = (q.th - p.th + Math.PI * 2) % (Math.PI * 2) || 1;
    const t = clamp(((th - p.th + Math.PI * 2) % (Math.PI * 2)) / span, 0, 1);
    return { th, rho: lerp(p.rho, q.rho, t), b: lerp(p.b, q.b, t) };
  });
  return { ...frame, c, rx: r.x, ry: r.y, hem: loop.reduce((s, p) => s + p.b, 0) / AROUND, loop };
}

const around = ({ c, origin, R, U, N }, th, rho, b) => origin.clone().addScaledVector(U, b)
  .addScaledVector(R, c.x + Math.cos(th) * rho)
  .addScaledVector(N, c.y + Math.sin(th) * rho);

// Manchon le long du poignet, rigidement lié à l'os du poignet (indice 0).
function sleeve(wrist, rows, cols, point) {
  const position = [], uv = [], index = [];
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= cols; i++) {
      const [p, b] = point(j / rows, i);
      position.push(p);
      uv.push((i / cols) * (RIBS / 5), b / 0.042);
    }
  }
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const k = j * (cols + 1) + i, l = k + cols + 1;
    index.push(k, k + 1, l, k + 1, l + 1, l);
  }
  const { origin, R, U, N } = wrist;
  const local = (p) => { const d = p.clone().sub(origin); return [d.dot(R), d.dot(U), d.dot(N)]; };
  return skinnedGeometry(position, position.map(() => [[0, 1]]), index, { local, uv });
}

export function buildCuff(wrist) {
  const ROWS = 96, TOP = 0.006, LENGTH = 0.066;
  const drops = [];
  const cuff = sleeve(wrist, ROWS, AROUND, (t, i) => {
    const { th, rho, b } = wrist.loop[i % AROUND];
    const drop = t * (LENGTH + TOP) - TOP; // négatif : la partie cachée sous le cuir
    // les côtes creusent vers l'intérieur : la maille ne dépasse jamais le cuir
    const rib = 1 - 0.022 * (1 - Math.cos(th * RIBS)) * smoothstep(drop, 0, 0.004);
    const narrow = 1 - 0.025 * smoothstep(drop, 0.02, LENGTH) - 0.04 * smoothstep(drop, LENGTH - 0.004, LENGTH);
    const inside = 0.0005 + 0.0012 * smoothstep(-drop, 0, TOP);
    drops.push(drop);
    return [around(wrist, th, (rho - inside) * rib * narrow, b - drop), b - drop];
  });
  cuff.setAttribute('drop', new THREE.Float32BufferAttribute(drops, 1)); // distance sous le bord du cuir
  return cuff;
}

// Avant-bras de verre : reprend le contour du bas de la maille, avec le même retrait tout autour.
export function buildForearm(wrist) {
  const start = 0.058, end = 0.19; // il démarre caché dans la maille
  return sleeve(wrist, 20, AROUND, (t, i) => {
    const { th, rho, b } = wrist.loop[i % AROUND];
    const drop = lerp(start, end, t);
    const radius = (rho - 0.0005) * (0.9 + 0.08 * smoothstep(drop, 0.08, end));
    return [around(wrist, th, radius, b - drop), b - drop];
  });
}

// Cuir : relief et ombres du scan, teint en bordeaux.
export async function leatherMaterials(parts, color = 0x4e131a) {
  const loader = new THREE.TextureLoader();
  const [map, normalMap, roughnessMap, aoMap] = await Promise.all(
    ['albedo', 'normal', 'roughness', 'ao'].map(async (name) => {
      const url = URL.createObjectURL(new Blob([parts[`${name}.jpg`]], { type: 'image/jpeg' }));
      const texture = await loader.loadAsync(url);
      URL.revokeObjectURL(url);
      return texture;
    }));
  map.colorSpace = THREE.SRGBColorSpace;
  for (const t of [map, normalMap, roughnessMap, aoMap]) t.anisotropy = 8;

  // moyennes du scan (cuir noir), pour ne garder que ses nuances
  const average = (image, linear) => {
    const c = Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0, 256, 256);
    const d = ctx.getImageData(0, 0, 256, 256).data;
    let sum = 0, count = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 1] < 4) continue; // vides du dépliage
      sum += linear ? ((d[i + 1] / 255 + 0.055) / 1.055) ** 2.4 : d[i + 1] / 255;
      count++;
    }
    return sum / count;
  };

  const leather = new THREE.MeshPhysicalMaterial({
    color: 0xffffff, map, normalMap, roughnessMap, aoMap, aoMapIntensity: 0.9,
    normalScale: new THREE.Vector2(1.3, 1.3), roughness: 0.4 / average(roughnessMap.image, false),
    clearcoat: 0.14, clearcoatRoughness: 0.35, specularIntensity: 0.75,
  });
  const mean = average(map.image, true);
  const dye = { value: new THREE.Color(color) };
  leather.onBeforeCompile = (s) => {
    s.uniforms.dye = dye;
    s.uniforms.mean = { value: mean };
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float tip; varying float vTip;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTip = tip;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 dye; uniform float mean; varying float vTip;')
      .replace('#include <map_fragment>', `
        float shade = dot(texture2D(map, vMapUv).rgb, vec3(0.2126, 0.7152, 0.0722)) / mean;
        diffuseColor.rgb = dye * clamp(pow(shade, 0.22), 0.8, 1.45) * mix(1.0, 0.45, vTip);`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor + vTip * 0.3, 0.22, 1.0);');
  };
  const piping = new THREE.MeshPhysicalMaterial({ color: new THREE.Color(color).multiplyScalar(0.7), roughness: 0.45, clearcoat: 0.14 });
  const tint = (hex) => {
    dye.value.set(hex ?? color);
    piping.color.set(hex ?? color).multiplyScalar(0.7);
  };
  return { leather, piping, tint };
}

// luminosité moyenne (linéaire) d'une texture
function meanLight(image) {
  const c = Object.assign(document.createElement('canvas'), { width: 64, height: 64 });
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, 64, 64);
  const d = ctx.getImageData(0, 0, 64, 64).data;
  const linear = (v) => ((v / 255 + 0.055) / 1.055) ** 2.4;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += 0.2126 * linear(d[i]) + 0.7152 * linear(d[i + 1]) + 0.0722 * linear(d[i + 2]);
  return sum / (d.length / 4);
}

export function knitMaterial(map) {
  const knit = new THREE.MeshStandardMaterial({ map, bumpMap: map, bumpScale: 3, color: 0xd49ca4, roughness: 1, envMapIntensity: 0.5, side: THREE.DoubleSide });
  // teinte : la photo bordeaux d'origine, ou ses seules nuances reteintes
  const dye = { value: new THREE.Color() }, dyed = { value: 0 }, mean = { value: meanLight(map.image) };
  knit.userData.tint = (hex) => {
    dyed.value = hex === null ? 0 : 1;
    if (hex !== null) dye.value.set(hex);
  };
  // fine ligne noire sous le bord du cuir : dessinée sur la maille, rien ne dépasse
  knit.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { dye, dyed, mean });
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float drop; varying float vDrop;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvDrop = drop;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vDrop; uniform vec3 dye; uniform float dyed; uniform float mean;')
      .replace('#include <map_fragment>', `
        vec4 wool = texture2D(map, vMapUv);
        float light = dot(wool.rgb, vec3(0.2126, 0.7152, 0.0722)) / mean;
        diffuseColor.rgb = mix(diffuseColor.rgb * wool.rgb, dye * clamp(light, 0.35, 2.2), dyed);`)
      .replace('#include <opaque_fragment>', `outgoingLight *= mix(0.15, 1.0, smoothstep(0.0009, 0.0012, vDrop));
        #include <opaque_fragment>`);
  };
  return knit;
}

// Main « de verre » : presque invisible de face, dessinée par ses contours.
export function glassMaterial(hem) {
  return new THREE.ShaderMaterial({
    uniforms: { hem: { value: hem + 0.014 } },
    transparent: true,
    depthWrite: false,
    vertexShader: `
      #include <common>
      #include <skinning_pars_vertex>
      attribute vec3 bind;
      uniform float hem;
      varying vec3 vN; varying vec3 vV; varying float vB;
      void main() {
        vB = bind.y - hem;
        #include <beginnormal_vertex>
        #include <skinbase_vertex>
        #include <skinnormal_vertex>
        #include <begin_vertex>
        #include <skinning_vertex>
        vec4 mv = modelViewMatrix * vec4(transformed, 1.0);
        vN = normalize(normalMatrix * objectNormal);
        vV = -mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      varying vec3 vN; varying vec3 vV; varying float vB;
      void main() {
        vec3 n = normalize(vN), v = normalize(vV);
        float rim = pow(1.0 - abs(dot(n, v)), 1.6);
        float spec = pow(max(dot(reflect(-normalize(vec3(-0.5, 0.6, 0.8)), n), v), 0.0), 40.0);
        vec3 color = mix(vec3(0.76, 0.83, 0.87), vec3(0.33, 0.43, 0.50), rim);
        float alpha = 0.3 + 0.6 * rim;
        color = mix(color, vec3(1.0), spec); alpha = max(alpha, spec);
        alpha *= smoothstep(-0.17, -0.11, vB);
        gl_FragColor = vec4(color, alpha);
        #include <colorspace_fragment>
      }`,
  });
}
