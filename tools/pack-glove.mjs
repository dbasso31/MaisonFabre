// vendor/leather-gloves-004/build/  →  public/models/glove.pak
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { scramble } from '../src/pack.js';

const FROM = 'vendor/leather-gloves-004/build';
const names = ['glove.bin', 'albedo.jpg', 'normal.jpg', 'roughness.jpg', 'ao.jpg'];
const parts = names.map((name) => readFileSync(`${FROM}/${name}`));
const index = Buffer.from(JSON.stringify(names.map((name, i) => [name, parts[i].length])));
const head = Buffer.alloc(4);
head.writeUInt32LE(index.length);
mkdirSync('public/models', { recursive: true });
writeFileSync('public/models/glove.pak', scramble(Buffer.concat([head, index, ...parts])));
