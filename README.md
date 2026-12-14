# maisonfabre

Page produit : gants STEEVE McQUEEN en 3D, animés par la main via la caméra.

```bash
npm install
```

```bash
npm run dev
```

## Modèle du gant

Le gant est dérivé du scan « Leather Gloves 004 » (DualSetStudio, acheté sur CGTrader).
**Ce scan reste la propriété de son auteur** : `public/models/glove.pak` ne peut être ni extrait ni réutilisé.
Les fichiers d'origine ne sont pas versionnés. Pour reconstruire le paquet, placer l'archive dans
`vendor/leather-gloves-004/`, l'extraire dans `src/` (textures dans `src/tex/`), puis (macOS) :

```bash
node --max-old-space-size=8000 tools/build-glove.mjs
```

## Code

- `tools/build-glove.mjs` : allègement du scan, coupe de la maille, squelette et poids
- `tools/pack-glove.mjs` / `src/pack.js` : regroupement du modèle et des textures
- `src/glove.js` : teintes, coutures ajoutées, maille du poignet, avant-bras de verre
- `src/rig.js` : articulation de la main, positions au clavier (`POSES`, barre d'espace hors caméra)
- `src/tracking.js` : détection MediaPipe Hands

Les photos et le logo Maison Fabre ne sont pas libres de droits.
