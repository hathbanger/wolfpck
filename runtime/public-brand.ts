import { wolfInk } from './wolf-mark.ts'
import { productMarkPathElement } from './product-mark.ts'

export const publicBrand = {
  canvas: '#f8fcff',
  ink: '#1a2536',
  quiet: '#3b4f68',
  mark: wolfInk[0],
  eye: wolfInk[2],
} as const

// The shared product mark; individual wolf portraits retain their own artwork.
export const wolfpackBrandMark = `<svg xmlns="http://www.w3.org/2000/svg" class="wolfpack-brand-mark" viewBox="0 0 64 64" aria-hidden="true" focusable="false">${productMarkPathElement(publicBrand.mark, ' class="wolfpack-mark-shape"')}</svg>`

export const publicBrandFontPath = '/share-assets/instrument-sans-v1.woff2'
export const publicBrandFontFace = `@font-face{font-family:"Instrument Sans";src:url("${publicBrandFontPath}") format("woff2");font-weight:400 700;font-display:swap}`
