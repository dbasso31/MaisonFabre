import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { loadGlove, buildCuff, buildForearm, leatherMaterials, knitMaterial, glassMaterial } from './glove.js';
import { knitTexture } from './texture.js';
import { Rig, POSES } from './rig.js';
import { createDetector, toPose } from './tracking.js';
import { openPack } from './pack.js';

const canvas = document.querySelector('#scene');
const status = document.querySelector('#status');
const video = document.querySelector('#video');
const button = document.querySelector('#cam');

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setClearColor(0xffffff);

const scene = new THREE.Scene();
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.6;
// éclairage de studio : une source principale, un contre-jour et un liseré pour lire les volumes
for (const [intensity, x, y, z] of [[2.1, -1.4, 1.2, 1.3], [1.6, 1.8, 0.4, -0.8], [0.7, 0.9, -0.3, 1.2]]) {
  const light = new THREE.DirectionalLight(0xffffff, intensity);
  light.position.set(x, y, z);
  scene.add(light);
}

const camera = new THREE.PerspectiveCamera(22, 1, 0.05, 10);
const resize = () => {
  // le gant n'occupe qu'une partie de la page (écran partagé)
  renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
  camera.aspect = canvas.clientWidth / canvas.clientHeight;
  // cadre le gant au centre quel que soit le format de l'écran
  const half = Math.max(0.205, 0.13 / camera.aspect);
  camera.position.set(0, -0.012, half / Math.tan(THREE.MathUtils.degToRad(11)));
  camera.updateProjectionMatrix();
};
addEventListener('resize', resize);
resize();

status.textContent = 'Préparation du gant…';
const BASE = import.meta.env.BASE_URL;
const PHOTO = `${BASE}img/steeve-poignet.jpg`;
const parts = await openPack(`${BASE}models/glove.pak`);
const [{ geometry, joints, wrist, ribs, welts }, { leather, piping, tint }, knit] = await Promise.all([
  loadGlove(parts['glove.bin']),
  leatherMaterials(parts),
  knitTexture(PHOTO, [605, 680, 310]),   // cinq côtes exactement
]);

// squelette placé dans le scan, dans l'ordre des repères de la détection
const bones = joints.map((p) => { const b = new THREE.Bone(); b.position.copy(p); return b; });
const skeleton = new THREE.Skeleton(bones, joints.map((p) => new THREE.Matrix4().makeTranslation(-p.x, -p.y, -p.z)));
const rig = new Rig(bones);

const glass = glassMaterial(wrist.hem);

const model = new THREE.Group();
model.add(...bones);
const skinned = (g, material, order = 0) => {
  const m = new THREE.SkinnedMesh(g, material);
  m.bind(skeleton, new THREE.Matrix4());
  m.frustumCulled = false;
  m.renderOrder = order;
  model.add(m);
};
skinned(geometry, leather);
skinned(ribs, piping);
skinned(welts, piping);
const wool = knitMaterial(knit);
skinned(buildCuff(wrist), wool);
skinned(buildForearm(wrist), glass, 1);
scene.add(model);
status.textContent = '';

// Souris : faire tourner le gant sans caméra
let dragX = 0, dragY = 0, last = null;
canvas.addEventListener('pointerdown', (e) => { last = e; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointerup', () => { last = null; });
canvas.addEventListener('pointermove', (e) => {
  if (!last) return;
  dragX += (e.clientX - last.clientX) * 0.008;
  dragY = THREE.MathUtils.clamp(dragY + (e.clientY - last.clientY) * 0.006, -1, 1);
  last = e;
});

// Coloris, relevés sur les visuels produit (Vino : teinte d'origine) et photo de gauche associée
const WORN = { src: `${BASE}img/photo-steeve.webp`, alt: 'Gants STEEVE McQUEEN Vino portés, mains croisées dans le dos' };
const COLORS = {
  vino: { leather: null, knit: null, photo: WORN },
  black: { leather: 0x12141a, knit: 0x0d0f13, photo: { src: `${BASE}img/photo-steeve-black.jpg`, alt: 'Gants STEEVE McQUEEN Black portés' } },
};
const photos = document.querySelector('#photo');
let shown = 'vino';
// la nouvelle photo se dévoile par un masque en glissant légèrement, dans le sens du bouton
async function showPhoto(name) {
  if (name === shown) return;
  shown = name;
  const img = Object.assign(new Image(), COLORS[name].photo);
  img.dataset.color = name; // recadrage et voile dépendent de la photo
  await img.decode().catch(() => {});
  if (name !== shown) return; // un autre clic a eu lieu entre-temps
  photos.append(img);
  const down = name === 'black';
  await img.animate(
    [
      { clipPath: down ? 'inset(0 0 100% 0)' : 'inset(100% 0 0 0)', transform: `translateY(${down ? -5 : 5}%)` },
      { clipPath: 'inset(0 0 0 0)', transform: 'translateY(0)' },
    ],
    { duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 500, easing: 'cubic-bezier(.7, 0, .2, 1)' },
  ).finished;
  while (img.previousElementSibling) img.previousElementSibling.remove();
}
for (const { photo: { src } } of Object.values(COLORS)) new Image().src = src; // pas d'attente au clic

// bouton à deux positions : un clic bascule, un clic sur un nom choisit ce coloris
const toggle = document.querySelector('#colors');
toggle.addEventListener('click', (e) => {
  const name = e.target.dataset.color ?? (toggle.getAttribute('aria-checked') === 'true' ? 'vino' : 'black');
  const color = COLORS[name];
  toggle.setAttribute('aria-checked', String(name === 'black'));
  tint(color.leather);
  wool.userData.tint(color.knit);
  showPhoto(name);
  if (e.detail) toggle.blur(); // après un clic, la barre d'espace reste aux positions
});

// Barre d'espace : position suivante (hors caméra)
let pose = 0;
const hint = document.querySelector('#hint');
addEventListener('keydown', (e) => {
  // au clavier, Espace doit toujours pouvoir actionner le lien quand il a le focus
  if (e.code !== 'Space' || e.repeat || active || document.activeElement?.matches('button:focus-visible')) return;
  e.preventDefault();
  pose = (pose + 1) % POSES.length;
});

let detector = null, active = false, videoTime = -1, seen = -Infinity, flip = false;

function stopCamera(message = '') {
  active = false;
  seen = -Infinity;
  video.srcObject?.getTracks().forEach((t) => t.stop());
  video.srcObject = null;
  video.hidden = true;
  hint.hidden = false;
  button.textContent = 'Activer la caméra';
  status.textContent = message;
}

async function startCamera() {
  hint.hidden = true;
  status.textContent = 'Autorisez l’accès à la caméra…';
  video.srcObject = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480, facingMode: 'user' } });
  await video.play();
  video.hidden = false;
  status.textContent = 'Chargement de la détection…';
  detector ??= await createDetector(); // gardé en mémoire pour les réactivations
  videoTime = -1;
  active = true;
  pose = 0;
  button.textContent = 'Désactiver la caméra';
}

button.addEventListener('click', async () => {
  button.blur(); // sinon Espace « reclique » le lien au lieu de changer la position
  if (active) return stopCamera();
  button.disabled = true;
  try {
    await startCamera();
  } catch (err) {
    console.error(err);
    stopCamera(err.name === 'NotAllowedError' ? 'Accès à la caméra refusé.' : 'Caméra ou détection indisponible.');
  }
  button.disabled = false;
});

const timer = new THREE.Timer();
renderer.setAnimationLoop((now) => {
  timer.update(now);
  const dt = THREE.MathUtils.clamp(timer.getDelta(), 0, 0.1)  /* négatif à la 1re image */, time = timer.getElapsed();
  if (active && video.currentTime !== videoTime) {
    videoTime = video.currentTime;
    const pose = toPose(detector.detectForVideo(video, performance.now()));
    if (pose) {
      flip = pose.flip;
      seen = time;
      rig.fromLandmarks(pose.points);
    }
  }
  const tracked = time - seen < 0.6;
  if (!tracked) { flip = false; rig.idle(time, dragX, dragY, POSES[pose]); }
  if (active) status.textContent = tracked ? '' : 'Montrez votre main à la caméra';
  model.scale.x = flip ? -1 : 1;
  rig.update(dt, tracked ? 18 : 5);
  renderer.render(scene, camera);
});

if (import.meta.env.DEV) window.__glove = { rig, model, renderer, scene, camera, toPose, createDetector };
