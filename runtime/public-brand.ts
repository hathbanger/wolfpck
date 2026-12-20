import { wolfInk, wolfOutline } from './wolf-mark.ts'

export const publicBrand = {
  canvas: '#f8fcff',
  ink: '#1a2536',
  quiet: '#3b4f68',
  mark: wolfInk[0],
  eye: wolfInk[2],
} as const

// The same alpha contour and eye expression as the desktop onboarding mark.
const eye = 'M-4.25 1.75C-3.6 -0.7 -0.5 -3.1 4.35 -2.1C3.6 0.6 0.2 3.15 -4.25 1.75Z'

export const wolfpackBrandMark = `<svg xmlns="http://www.w3.org/2000/svg" class="wolfpack-brand-mark" viewBox="0 0 64 64" aria-hidden="true" focusable="false"><path class="wolfpack-mark-shape" fill="${publicBrand.mark}" d="${wolfOutline()}"/><path class="wolfpack-mark-eye" fill="${publicBrand.eye}" d="${eye}" transform="translate(23.9 28.9) scale(-1 1)"/><path class="wolfpack-mark-eye" fill="${publicBrand.eye}" d="${eye}" transform="translate(40.1 28.9)"/></svg>`

export const publicBrandFontPath = '/share-assets/instrument-sans-v1.woff2'
export const publicBrandFontFace = `@font-face{font-family:"Instrument Sans";src:url("${publicBrandFontPath}") format("woff2");font-weight:400 700;font-display:swap}`
