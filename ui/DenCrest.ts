import { createElement as element } from 'react'
import { wolfOutline } from './wolf-shape.ts'

const outline = wolfOutline()
const eye = 'M-4.25 1.75C-3.6 -0.7 -0.5 -3.1 4.35 -2.1C3.6 0.6 0.2 3.15 -4.25 1.75Z'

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
      element('path', { className: 'den-wolf', d: outline }),
      element('path', { className: 'den-eye', d: eye, transform: 'translate(23.9 28.9) scale(-1 1)' }),
      element('path', { className: 'den-eye', d: eye, transform: 'translate(40.1 28.9)' }),
    ),
  )
}
