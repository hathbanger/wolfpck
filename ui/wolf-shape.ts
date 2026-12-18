// A single closed contour, drawn in a 64-unit square. Each curve describes
// the right side from the crown to the chin. The left follows it in reverse.
import type { AgentGlasses, AgentPattern } from '../runtime/agent-colors'
type Point = [number, number]
type Curve = [Point, Point, Point]
export type WolfPose = 'alpha' | 'scout' | 'sentinel' | 'howler'
export type WolfGesture = 'listen' | 'scent' | 'watch' | 'lift' | 'blink'

export const wolfColors = {
  violet: ['#9a6aef', '#6942a5', '#fffaff'],
  ice: ['#52c6d5', '#287d94', '#102f39'],
  ink: ['#292829', '#111113', '#faf9f6'],
  coral: ['#ff5759', '#be3243', '#fffbed'],
  jade: ['#0bc987', '#00845c', '#fafff4'],
  blue: ['#3783ff', '#234fba', '#fbfcff'],
  gold: ['#ffb526', '#bf781b', '#372819'],
  rose: ['#ee689e', '#ad386c', '#381329'],
  tangerine: ['#fa873f', '#be5228', '#42200e'],
  lime: ['#acc943', '#6d9029', '#243008'],
  lagoon: ['#26998f', '#18645e', '#fffcee'],
  indigo: ['#646bd9', '#3b418d', '#fffcf4'],
  orchid: ['#d06dcc', '#92488f', '#36163c'],
  clay: ['#bb7867', '#894e41', '#fff9e9'],
  slate: ['#8393a4', '#526374', '#142334'],
} as const
export type WolfColor = keyof typeof wolfColors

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

const proportions = {
  alpha: { cheek: 1, ear: 0, chin: 0 },
  scout: { cheek: 0.96, ear: 0.9, chin: -0.5 },
  sentinel: { cheek: 1.04, ear: -0.7, chin: -0.8 },
  howler: { cheek: 0.98, ear: 0.2, chin: 0.7 },
}

function contour(
  ctx: CanvasRenderingContext2D,
  project: (point: Point) => Point,
  fill: string,
) {
  ctx.beginPath()
  ctx.moveTo(...project(wolfCrown))
  for (const [a, b, end] of wolfRightSide) {
    ctx.bezierCurveTo(...project(a), ...project(b), ...project(end))
  }
  const mirror = ([x, y]: Point) => project([64 - x, y])
  for (let i = wolfRightSide.length - 1; i >= 0; i--) {
    const [a, b] = wolfRightSide[i]
    const start = i > 0 ? wolfRightSide[i - 1][2] : wolfCrown
    ctx.bezierCurveTo(...mirror(b), ...mirror(a), ...mirror(start))
  }
  ctx.closePath()
  ctx.fillStyle = fill
  ctx.fill()
}

// Two simple apertures carry the expression even on the smallest chat byline.
function eye(
  ctx: CanvasRenderingContext2D,
  direction: number,
  blink: number,
  fill: string,
) {
  ctx.save()
  ctx.translate(32 + direction * 8.1, 28.9)
  ctx.scale(direction, 1 - 0.88 * blink)
  ctx.beginPath()
  ctx.moveTo(-4.25, 1.75)
  ctx.bezierCurveTo(-3.6, -0.7, -0.5, -3.1, 4.35, -2.1)
  ctx.bezierCurveTo(3.6, 0.6, 0.2, 3.15, -4.25, 1.75)
  ctx.closePath()
  ctx.fillStyle = fill
  ctx.fill()
  ctx.restore()
}

export function drawWolf(
  canvas: HTMLCanvasElement,
  pose: WolfPose,
  color: WolfColor,
  gesture?: WolfGesture,
  phase = 0,
  pattern: AgentPattern = 'solid',
  glasses: AgentGlasses = 'none',
) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.setTransform(canvas.width / 64, 0, 0, canvas.height / 64, 0, 0)
  ctx.clearRect(0, 0, 64, 64)
  const [coat, side, iris] = wolfColors[color]
  const { cheek, ear, chin } = proportions[pose]
  const pulse = Math.sin(Math.PI * phase) ** 2
  const listen =
    gesture === 'listen'
      ? pulse * (1 + 0.22 * Math.sin(4 * Math.PI * phase))
      : 0
  const watch = gesture === 'watch' ? pulse : 0
  const lift = gesture === 'lift' ? pulse : 0
  const scent =
    gesture === 'scent'
      ? pulse * (0.8 + 0.2 * Math.cos(5 * Math.PI * phase))
      : 0
  const blink = gesture === 'blink' ? pulse * pulse : 0

  ctx.translate(32, 34)
  ctx.rotate(0.046 * listen - 0.038 * watch)
  ctx.translate(-32, -34 - 1.3 * lift - 0.8 * scent)

  function pointAtDepth([x, y]: Point, depth: number): Point {
    const earTip = Math.max(0, (21 - y) / 18)
    const lowerRuff = Math.max(0, (y - 36) / 25)
    const earFlex = x > 32 ? listen : -0.3 * listen
    return [
      32 + (x - 32) * cheek + earTip * 2.7 * earFlex + depth * 0.45 * watch,
      y -
        earTip * ear +
        earTip * Math.abs(earFlex) * 2.1 +
        lowerRuff * (chin - 2.1 * lift - 1.1 * scent) +
        depth * (1.05 + lift * 0.45),
    ]
  }
  // Only the thin underside shows at rest, keeping the gaze square to the viewer.
  contour(ctx, (p) => pointAtDepth(p, 1), side)
  contour(ctx, (p) => pointAtDepth(p, 0), coat)
  // The current path is the front contour. Clip markings to the same moving face.
  if (pattern !== 'solid') {
    ctx.save()
    ctx.clip()
    ctx.fillStyle = side
    ctx.globalAlpha = 0.78
    if (pattern === 'freckles') {
      for (const [x, y, radius] of [
        [17, 34, 2.4],
        [23, 37, 1.8],
        [15, 40, 1.4],
        [47, 34, 2.4],
        [41, 37, 1.8],
        [49, 40, 1.4],
      ]) {
        ctx.beginPath()
        ctx.arc(x, y, radius, 0, Math.PI * 2)
        ctx.fill()
      }
    } else {
      const shapes: Record<
        Exclude<AgentPattern, 'freckles' | 'solid'>,
        Point[][]
      > = {
        band: [
          [
            [2, 31],
            [56, 4],
            [61, 12],
            [6, 42],
          ],
        ],
        blaze: [
          [
            [24, 8],
            [36, 8],
            [31, 21],
            [36, 20],
            [27, 37],
            [29, 24],
            [24, 25],
          ],
        ],
        chevrons: [
          [
            [5, 35],
            [32, 44],
            [59, 35],
            [56, 41],
            [32, 50],
            [7, 41],
          ],
          [
            [12, 47],
            [32, 54],
            [52, 47],
            [49, 53],
            [32, 60],
            [14, 53],
          ],
        ],
        patch: [[[4, 9], [26, 14], [30, 31], [24, 42], [7, 38]]],
        stripes: [
          [[3, 31], [23, 37], [21, 41], [3, 37]],
          [[9, 42], [25, 46], [24, 50], [9, 48]],
          [[61, 31], [41, 37], [43, 41], [61, 37]],
          [[55, 42], [39, 46], [40, 50], [55, 48]],
        ],
        ruff: [[[2, 33], [18, 39], [32, 49], [46, 39], [62, 33], [62, 64], [2, 64]]],
        diamond: [[[32, 10], [39, 18], [32, 25], [25, 18]]],
        saddle: [
          [
            [1, 1],
            [63, 1],
            [63, 29],
            [47, 20],
            [39, 20],
            [32, 29],
            [25, 20],
            [17, 20],
            [1, 29],
          ],
        ],
      }
      for (const points of shapes[pattern]) {
        ctx.beginPath()
        points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
        ctx.closePath()
        ctx.fill()
      }
    }
    ctx.restore()
  }
  eye(ctx, -1, blink, iris)
  eye(ctx, 1, blink, iris)
  if (glasses !== 'none') drawGlasses(ctx, glasses)
}

function drawGlasses(ctx: CanvasRenderingContext2D, glasses: Exclude<AgentGlasses, 'none'>) {
  ctx.save()
  ctx.strokeStyle = '#232128'
  ctx.lineWidth = 2.2
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  ctx.moveTo(16.5, 28)
  ctx.lineTo(13, 26)
  ctx.moveTo(47.5, 28)
  ctx.lineTo(51, 26)
  ctx.moveTo(30, 28)
  ctx.quadraticCurveTo(32, 26, 34, 28)
  ctx.stroke()
  for (const x of [23, 41]) {
    ctx.beginPath()
    if (glasses === 'round') {
      ctx.ellipse(x, 29, 7, 6.5, 0, 0, 2 * Math.PI)
    } else if (glasses === 'square') {
      ctx.roundRect(x - 7, 23, 14, 12, 2)
    } else {
      ctx.moveTo(x - 7, 24)
      ctx.lineTo(x + 7, 24)
      ctx.bezierCurveTo(x + 7, 31, x + 3, 37, x, 36)
      ctx.bezierCurveTo(x - 5, 36, x - 7, 30, x - 7, 24)
      ctx.closePath()
    }
    ctx.stroke()
  }
  ctx.restore()
}

const stills = new Map<string, string>()
export function wolfStill(
  pose: WolfPose,
  color: WolfColor,
  pattern: AgentPattern = 'solid',
  glasses: AgentGlasses = 'none',
) {
  const key = pose + '/' + color + '/' + pattern + '/' + glasses
  let image = stills.get(key)
  if (!image) {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 192
    drawWolf(canvas, pose, color, undefined, 0, pattern, glasses)
    image = canvas.toDataURL()
    stills.set(key, image)
  }
  return image
}
