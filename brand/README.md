# Wolfpack product mark

The Predator SVG, transparent 512px master, and 18px/36px template pair in this directory are the owner's approved artwork. Keep the path and transparent cutouts intact. `runtime/product-mark.ts` contains the exact path in renderable form; `tests/product-brand.test.ts` checks that against this SVG.

The `ios-backgrounds` masters preserve the original 13 icon themes. The previous silhouette and its shadow were removed from the original flattened images, reconstructing the obscured gradient and continuing the grid, ring and wave details. Visible pixels outside that reconstruction are copied from the original icons. The replacement mark is composited on those masters.

From the repository root on macOS, regenerate the native, iPhone, PWA, website and public share assets with:

```sh
node scripts/build-product-assets.mjs
node scripts/build-public-share-art.ts
node --test tests/product-brand.test.ts tests/site-landing.test.ts tests/den-gate.test.ts
```

A regeneration from a clean checkout should leave no changes. The individual agent portraits and Pack emblems have separate artwork and are not generated here.

The iPhone launch crest is a relief of the Predator silhouette. Its mesh, orthographic camera, and studio lights live in `launch-crest.blend`. The app uses transparent renders at 192, 384, and 576 pixels in the LaunchMark asset catalog. The system launch screen and SwiftUI share that catalog entry.
