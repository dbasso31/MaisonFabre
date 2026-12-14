import * as THREE from 'three';

async function crop(url, [x, y, size], out = 512) {
  const img = new Image();
  img.src = url;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = c.height = out;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, x, y, size, size, 0, 0, out, out);
  return { c, g };
}

const repeat = (map) => {
  map.wrapS = map.wrapT = THREE.MirroredRepeatWrapping;
  map.anisotropy = 8;
  return map;
};

// Grain du cuir : on retire l'éclairage de la photo (passe-haut) pour ne garder que la peau.
export async function grainTexture(url, area) {
  const { c, g } = await crop(url, area);
  const low = document.createElement('canvas');
  low.width = low.height = 110; // ne laisse passer que le grain fin
  low.getContext('2d').drawImage(c, 0, 0, 24, 24);
  const full = g.getImageData(0, 0, 512, 512);
  g.imageSmoothingQuality = 'high';
  g.drawImage(low, 0, 0, 512, 512);
  const blur = g.getImageData(0, 0, 512, 512).data;
  const d = full.data;
  for (let i = 0; i < d.length; i += 4) {
    const v = 128 + (d[i] + d[i + 1] + d[i + 2] - blur[i] - blur[i + 1] - blur[i + 2]) * 1.5;
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  g.putImageData(full, 0, 0);
  return repeat(new THREE.CanvasTexture(c));
}

// Maille côtelée : la zone découpée couvre un nombre entier de côtes.
export async function knitTexture(url, area) {
  const { c } = await crop(url, area);
  const map = repeat(new THREE.CanvasTexture(c));
  map.wrapS = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  return map;
}

// Pointillés des piqûres.
export function dashTexture() {
  const t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 255]), 3, 1);
  t.wrapS = THREE.RepeatWrapping;
  t.needsUpdate = true;
  return t;
}
