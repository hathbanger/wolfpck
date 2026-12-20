// The approved product artwork. Keep this data aligned with brand/wolfpack-product.svg.
export const productMarkPaths = [
  "M 179,132 L 274,234 Q 333,220 392,234 L 487,132 L 498,256 L 484,287 L 469,223 L 438,314 L 463,289 Q 510,331 532,395 L 491,372 Q 518,414 515,466 L 487,445 Q 460,498 403,547 L 422,461 L 400,490 L 380,553 L 333,613 L 286,553 L 266,490 L 244,461 L 263,547 Q 206,498 179,445 L 151,466 Q 148,414 175,372 L 134,395 Q 156,331 203,289 L 228,314 L 197,223 L 182,287 L 168,256 Z",
  "M 219,349 L 296,402 L 312,393 L 303,419 L 257,402 Q 246,397 237,385 Z",
  "M 447,349 L 370,402 L 354,393 L 363,419 L 409,402 Q 420,397 429,385 Z",
  "M 310,548 Q 333,540 356,548 L 333,577 Z",
] as const

export const productMarkPath = productMarkPaths.join(' ')
export const productMarkBounds = { x: 56, y: 96, size: 554 } as const
export const productMarkScale = 64 / productMarkBounds.size
export const productMarkTransform = `scale(${productMarkScale}) translate(${-productMarkBounds.x} ${-productMarkBounds.y})`

// The even-odd path keeps the eye, cheek and muzzle cutouts transparent.
export function productMarkPathElement(fill: string, attributes = '') {
  return `<path${attributes} fill="${fill}" fill-rule="evenodd" d="${productMarkPath}" transform="${productMarkTransform}"/>`
}
