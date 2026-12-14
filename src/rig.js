import * as THREE from 'three';
import { restFrame } from './glove.js';

const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);
const PIVOT = 0.052; // la main tourne autour du creux de la paume

// Chaque chaîne : os de la main 3D et repères MediaPipe correspondants.
const CHAINS = [
  { base: null, bones: [1, 2, 3, 4], marks: [1, 2, 3, 4] },
  { base: 5, bones: [6, 7, 8, 9], marks: [5, 6, 7, 8] },
  { base: 10, bones: [11, 12, 13, 14], marks: [9, 10, 11, 12] },
  { base: 15, bones: [16, 17, 18, 19], marks: [13, 14, 15, 16] },
  { base: 20, bones: [21, 22, 23, 24], marks: [17, 18, 19, 20] },
];

// Positions au clavier. Doigts : [écartement vers le pouce, flexion cumulée des 3 phalanges], en degrés.
// Pouce : direction de ses 3 segments dans le repère de la main [vers le pouce, vers les doigts, vers le dos].
const straight = (spread) => [spread, [0, 4, 6]];
const folded = (spread = 0) => [spread, [78, 168, 228]];
const tucked = [[0.45, 0.75, -0.5], [-0.35, 0.75, -0.55], [-0.85, 0.3, -0.45]];
// poing : pouce moins replié, posé devant l'index sans le traverser (valeurs obtenues par mesure sur le maillage)
const fistThumb = [[0.44, 0.74, -0.51], [-0.12, 0.86, -0.5], [-0.13, 0.86, -0.5]];
// en quittant le poing, le pouce s'écarte un instant avant que l'index ne se déplie
const thumbAside = [[0.6, 0.7, -0.4], [0.45, 0.85, -0.3], [0.4, 0.9, -0.2]];
const CLEARANCE = 0.18; // secondes

export const POSES = [
  { name: 'Relax' },
  { name: 'Open', thumb: [[0.7, 0.68, -0.12], [0.72, 0.69, -0.05], [0.68, 0.73, 0]], fingers: [straight(12), straight(1), straight(-10), straight(-21)] },
  { name: 'Fist', thumb: fistThumb, fingers: [folded(2), folded(), folded(-2), folded(-4)] },
  { name: 'Peace', thumb: tucked, fingers: [straight(13), straight(-9), folded(-2), folded(-4)] },
  { name: 'Point', thumb: tucked, fingers: [straight(3), folded(), folded(-2), folded(-4)] },
];

// Butées anatomiques [extension, flexion] en degrés, pour les 3 articulations de chaque doigt.
export const LIMITS = {
  finger: [[-10, 95], [0, 115], [0, 85]],
  thumb: [null, [-12, 80], [-10, 90]], // la base du pouce pivote librement
};

const basis = (r, u, n) => new THREE.Matrix4().makeBasis(r, u, n);

export class Rig {
  constructor(bones) {
    this.bones = bones;
    this.rest = bones.map((b) => b.position.clone());
    this.restQ = bones.map((b) => b.quaternion.clone());
    this.frame = restFrame(this.rest);
    const { R, U, N } = this.frame;
    this.restBasisInv = basis(R, U, N).invert();
    this.delta = bones.map(() => new THREE.Quaternion());
    this.target = bones.map(() => new THREE.Quaternion());
    this.parent = bones.map(() => 0);
    for (const { bones: chain } of CHAINS) for (let s = 1; s < 4; s++) this.parent[chain[s]] = chain[s - 1];
    this.joints = this.hinges();
    this.idle(0, 0, 0);
    this.delta.forEach((q, i) => q.copy(this.target[i]));
    this.update(0, 0); // les butées valent dès la première image
  }

  // Pour chaque articulation : le segment qu'elle porte et le plan dans lequel elle plie.
  hinges() {
    const { R, U, N } = this.frame;
    const segment = (a, b) => this.rest[b].clone().sub(this.rest[a]).normalize();
    const list = new Map();
    CHAINS.forEach(({ bones }, f) => {
      const limits = f ? LIMITS.finger : LIMITS.thumb;
      // côté de l'ongle : le dos de la main, tourné vers l'extérieur pour le pouce
      const nail = f ? N : N.clone().multiplyScalar(0.8).addScaledVector(R, 0.6);
      for (let s = 0; s < 3; s++) {
        if (!limits[s]) continue;
        const along = s ? segment(bones[s - 1], bones[s]) : U.clone();
        const back = nail.clone().addScaledVector(along, -nail.dot(along)).normalize();
        const axis = back.clone().cross(along).normalize(); // tourner autour plie vers la pulpe
        list.set(bones[s], { dir: segment(bones[s], bones[s + 1]), along, back, axis, limits: limits[s] });
      }
    });
    return list;
  }

  // flexion d'une articulation, en degrés (négative = vers l'arrière)
  flexion(local, { dir, along, back }) {
    const d = dir.clone().applyQuaternion(local);
    return THREE.MathUtils.radToDeg(Math.atan2(-d.dot(back), d.dot(along)));
  }

  limit(local, i) {
    const joint = this.joints.get(i);
    if (!joint) return local;
    const flex = this.flexion(local, joint);
    const held = THREE.MathUtils.clamp(flex, ...joint.limits);
    if (held === flex) return local;
    return local.premultiply(new THREE.Quaternion().setFromAxisAngle(joint.axis, THREE.MathUtils.degToRad(held - flex)));
  }

  // rotation d'une articulation par rapport à la précédente
  relative(q, i) {
    return i ? q[this.parent[i]].clone().invert().multiply(q[i]) : q[0].clone();
  }

  // rotation qui amène la main au repos face à la caméra, doigts en haut
  get facing() {
    return new THREE.Quaternion().setFromRotationMatrix(this.restBasisInv);
  }

  // Pose à partir des 21 points 3D (déjà dans le repère de la scène).
  fromLandmarks(p) {
    const u = p[9].clone().sub(p[0]).normalize();
    const r = p[5].clone().sub(p[17]);
    r.addScaledVector(u, -r.dot(u)).normalize();
    const n = r.clone().cross(u);
    const root = new THREE.Quaternion().setFromRotationMatrix(basis(r, u, n).multiply(this.restBasisInv));
    for (const q of this.target) q.copy(root);
    for (const { bones, marks } of CHAINS) {
      let parent = root;
      for (let s = 0; s < 3; s++) {
        const from = this.rest[bones[s + 1]].clone().sub(this.rest[bones[s]]).normalize().applyQuaternion(parent);
        const to = p[marks[s + 1]].clone().sub(p[marks[s]]).normalize();
        parent = new THREE.Quaternion().setFromUnitVectors(from, to).multiply(parent);
        this.target[bones[s]].copy(parent);
      }
      this.target[bones[3]].copy(parent);
    }
  }

  // Hors caméra : léger balancement, rotation à la souris (dragX, dragY) et position choisie.
  idle(time, dragX, dragY, pose = POSES[0]) {
    const root = new THREE.Quaternion().setFromAxisAngle(Y, Math.sin(time * 0.45) * 0.55 + dragX)
      .multiply(new THREE.Quaternion().setFromAxisAngle(X, dragY))
      .multiply(new THREE.Quaternion().setFromAxisAngle(Z, Math.sin(time * 0.3) * 0.06))
      .multiply(this.facing);
    for (const q of this.target) q.copy(root);
    if (pose !== this.pose) {
      this.via = this.pose?.name === 'Fist' && pose.fingers ? { ...this.pose, thumb: thumbAside } : null;
      this.hold = this.via ? CLEARANCE : 0;
      this.pose = pose;
    }
    if (this.hold > 0) return this.shape(root, this.via);
    if (pose.fingers) return this.shape(root, pose);
    CHAINS.forEach(({ bones }, f) => {
      const curl = 0.1 + 0.09 * Math.sin(time * 1.1 - f * 0.55);
      for (let s = 0; s < 4; s++) {
        const bend = curl * Math.min(s + 1, 3) * (f === 0 ? 0.4 : 1);
        this.target[bones[s]].copy(root).multiply(new THREE.Quaternion().setFromAxisAngle(this.frame.R, -bend));
      }
    });
  }

  shape(root, { thumb, fingers }) {
    const { R, U, N } = this.frame;
    const dir = (r, u, n) => R.clone().multiplyScalar(r).addScaledVector(U, u).addScaledVector(N, n).normalize();
    CHAINS.forEach(({ bones }, f) => {
      let parent = root;
      for (let s = 0; s < 3; s++) {
        let local;
        if (f === 0) local = dir(...thumb[s]);
        else {
          const [spread, curls] = fingers[f - 1];
          const a = THREE.MathUtils.degToRad(curls[s]), b = THREE.MathUtils.degToRad(spread);
          local = dir(Math.sin(b) * Math.cos(a), Math.cos(b) * Math.cos(a), -Math.sin(a)); // la paume est côté -N
        }
        const from = this.rest[bones[s + 1]].clone().sub(this.rest[bones[s]]).normalize().applyQuaternion(parent);
        parent = new THREE.Quaternion().setFromUnitVectors(from, local.applyQuaternion(root)).multiply(parent);
        this.target[bones[s]].copy(parent);
      }
      this.target[bones[3]].copy(parent);
    });
  }

  update(dt, speed) {
    this.hold = Math.max(0, (this.hold ?? 0) - dt);
    const k = 1 - Math.exp(-dt * speed);
    // On interpole chaque articulation par rapport à la précédente : en absolu, un doigt
    // replié de plus de 180° se dépliait par le plus court chemin, donc à l'envers.
    const local = this.delta.map((_, i) => this.relative(this.delta, i).slerp(this.relative(this.target, i), k));
    // les parents précèdent toujours leurs enfants dans l'ordre des articulations
    this.delta.forEach((q, i) => (i ? q.copy(this.delta[this.parent[i]]).multiply(this.limit(local[i], i)) : q.copy(local[0])));
    const pos = this.rest.map(() => new THREE.Vector3());
    const at = (child, parent) => pos[child].copy(this.rest[child]).sub(this.rest[parent]).applyQuaternion(this.delta[parent]).add(pos[parent]);
    pos[0].copy(this.frame.U).multiplyScalar(-PIVOT).applyQuaternion(this.delta[0]);
    for (const { base, bones } of CHAINS) {
      if (base === null) at(bones[0], 0);
      else { at(base, 0); pos[bones[0]].copy(this.rest[bones[0]]).sub(this.rest[base]).applyQuaternion(this.delta[0]).add(pos[base]); }
      for (let s = 1; s < 4; s++) at(bones[s], bones[s - 1]);
    }
    this.bones.forEach((b, i) => {
      b.position.copy(pos[i]);
      b.quaternion.copy(this.delta[i]).multiply(this.restQ[i]);
    });
  }
}
