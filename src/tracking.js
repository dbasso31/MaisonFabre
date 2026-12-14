import * as THREE from 'three';
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';

const MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

export async function createDetector() {
  const files = await FilesetResolver.forVisionTasks(`${import.meta.env.BASE_URL}wasm`);
  const options = (delegate) => ({ baseOptions: { modelAssetPath: MODEL, delegate }, runningMode: 'VIDEO', numHands: 1 });
  try {
    return await HandLandmarker.createFromOptions(files, options('GPU'));
  } catch {
    return HandLandmarker.createFromOptions(files, options('CPU'));
  }
}

// Résultat MediaPipe (image non retournée) → points en repère scène, vue « miroir ».
// « handedness » désigne la vraie main. Le reflet d'une main gauche est une main droite :
// on retourne alors le gant (flip).
export function toPose(result) {
  if (!result.worldLandmarks?.length) return null;
  const flip = result.handedness[0][0].categoryName === 'Left';
  const points = result.worldLandmarks[0].map((l) => new THREE.Vector3(flip ? l.x : -l.x, -l.y, -l.z));
  return { points, flip };
}
