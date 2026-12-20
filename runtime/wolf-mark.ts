// A single closed contour, drawn in a 64-unit square. Each curve describes
// the right side from the crown to the chin. The left follows it in reverse.
export type Point = [number, number]
type Curve = [Point, Point, Point]

export const wolfInk = ['#292829', '#111113', '#faf9f6'] as const

export const wolfCrown: Point = [32, 12.8]
export const wolfRightSide: Curve[] = [
  [
    [34.3, 12.8],
    [36.4, 13.0],
    [38.4, 13.4],
  ],
  [
    [40.2, 10.8],
    [43.0, 5.3],
    [45.9, 2.9],
  ],
  [
    [46.3, 2.5],
    [46.7, 2.6],
    [47.0, 3.1],
  ],
  [
    [50.1, 8.2],
    [51.2, 15.0],
    [50.2, 21.2],
  ],
  [
    [52.5, 24.2],
    [55.2, 28.1],
    [56.2, 32.7],
  ],
  [
    [55.0, 32.1],
    [54.0, 31.9],
    [52.9, 31.6],
  ],
  [
    [54.5, 35.2],
    [55.1, 38.8],
    [54.1, 42.3],
  ],
  [
    [53.6, 41.5],
    [53.2, 40.9],
    [52.7, 40.4],
  ],
  [
    [51.0, 43.3],
    [46.9, 46.4],
    [43.9, 50.8],
  ],
  [
    [43.9, 49.8],
    [44.1, 48.8],
    [44.0, 48.1],
  ],
  [
    [42.1, 50.7],
    [40.8, 54.0],
    [37.9, 56.2],
  ],
  [
    [38.1, 55.2],
    [38.0, 54.4],
    [37.9, 53.7],
  ],
  [
    [36.2, 56.2],
    [35.0, 59.0],
    [32.0, 60.7],
  ],
]

export function wolfOutline() {
  const at = ([x, y]: Point) => `${x} ${y}`
  const mirror = ([x, y]: Point): Point => [64 - x, y]
  const right = wolfRightSide.map(([a, b, end]) => `C${at(a)} ${at(b)} ${at(end)}`)
  const left = wolfRightSide.map(([a, b], i) => {
    const start = i > 0 ? wolfRightSide[i - 1][2] : wolfCrown
    return `C${at(mirror(b))} ${at(mirror(a))} ${at(mirror(start))}`
  }).reverse()
  return `M${at(wolfCrown)}${right.join('')}${left.join('')}Z`
}
