// Modèle et textures du gant sont réunis dans un seul fichier brouillé : le scan est sous licence,
// il ne doit pas pouvoir être repris tel quel depuis le site ou le dépôt.
export function scramble(bytes) {
  let x = 0x5f3759df;
  for (let i = 0; i < bytes.length; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    bytes[i] ^= x & 255;
  }
  return bytes; // même opération dans les deux sens
}

export async function openPack(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} : ${res.status}`);
  const bytes = scramble(new Uint8Array(await res.arrayBuffer()));
  const size = new DataView(bytes.buffer).getUint32(0, true);
  const index = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + size)));
  const parts = {};
  let offset = 4 + size;
  for (const [name, length] of index) {
    parts[name] = bytes.buffer.slice(offset, offset + length);
    offset += length;
  }
  return parts;
}
