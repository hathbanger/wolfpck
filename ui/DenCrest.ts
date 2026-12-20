import { createElement as element } from 'react'
import { productMarkPath, productMarkTransform } from '../runtime/product-mark.ts'

export function DenCrest({ orbit = true }: { orbit?: boolean } = {}) {
  return element(
    'svg',
    { className: 'den-crest', viewBox: '0 0 120 120', 'aria-hidden': true, focusable: 'false' },
    element('circle', { className: 'den-ring', cx: 60, cy: 60, r: 57 }),
    element('circle', { className: 'den-disc', cx: 60, cy: 60, r: 40 }),
    orbit && element('circle', { className: 'den-orbit', cx: 60, cy: 60, r: 57, pathLength: 100 }),
    element(
      'g',
      { transform: 'translate(31.2 31.5) scale(0.9)' },
      element('path', { className: 'den-wolf', d: productMarkPath, fillRule: 'evenodd', transform: productMarkTransform }),
    ),
  )
}
