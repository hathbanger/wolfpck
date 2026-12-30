// The moving backdrops. Each one is prepared once for a size and set of colours, then drawn a few times a second.

export type Stage = { width: number; height: number; scale: number; accent: Rgb; light: Rgb; ground: Rgb }
export type Rgb = [number, number, number]
/** How far the map was moved from where it rests, in pixels. */
export type Shift = { x: number; y: number }
/** Something happened on the map: when, and the direction it came from. */
export type Pulse = { at: number; from: number }
export type Paint = (ctx: CanvasRenderingContext2D, seconds: number, shift: Shift, pulses: Pulse[]) => void
export type Scene = {
  prepare: (stage: Stage) => Paint
  /** 0 for a picture that stands still. */
  perSecond: number
  /** Pixels drawn per pixel shown. */ detail?: number
}

const css = ([r, g, b]: Rgb, alpha = 1) => `rgb(${r} ${g} ${b} / ${alpha})`

/** The same numbers every time, so a room looks the same whenever it opens. */
function dice(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
}

function sheet(width: number, height: number, scale: number) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const ctx = canvas.getContext('2d')!
  ctx.scale(scale, scale)
  return { canvas, ctx }
}

/** Three depths of stars. The near ones drift faster, and move more when the map is dragged. */
const night: Scene = {
  perSecond: 12,
  prepare({ width, height, scale, accent, light }) {
    const roll = dice(7)
    const depths = [
      { many: 1 / 2600, size: 0.7, alpha: 0.5, drift: 0.7, follow: 0.03 },
      { many: 1 / 7000, size: 1.1, alpha: 0.75, drift: 1.6, follow: 0.08 },
      { many: 1 / 26000, size: 1.7, alpha: 0.95, drift: 3, follow: 0.16 },
    ].map((depth) => {
      const { canvas, ctx } = sheet(width, height, scale)
      for (let i = 0; i < width * height * depth.many; i++) {
        const size = depth.size * (0.6 + roll() * 0.7)
        // Kept off the edges, where the sheet repeats.
        const x = 3 + roll() * (width - 6)
        const y = 3 + roll() * (height - 6)
        ctx.fillStyle = css(roll() < 0.3 ? accent : light, depth.alpha * (0.35 + roll() * 0.65))
        ctx.beginPath()
        ctx.arc(x, y, size, 0, 7)
        ctx.fill()
      }
      return { ...depth, canvas }
    })
    const bright = Array.from({ length: 9 }, () => ({
      x: roll(),
      y: roll(),
      phase: roll() * 7,
      pace: 0.3 + roll() * 0.5,
    }))
    const wrap = (value: number, size: number) => ((value % size) + size) % size
    return (ctx, seconds, shift) => {
      ctx.clearRect(0, 0, width, height)
      for (const { canvas, drift, follow } of depths) {
        const x = wrap(-seconds * drift + shift.x * follow, width)
        const y = wrap(seconds * drift * 0.25 + shift.y * follow, height)
        for (const left of [x - width, x])
          for (const top of [y - height, y]) ctx.drawImage(canvas, left, top, width, height)
      }
      ctx.fillStyle = css(light)
      for (const star of bright) {
        const glow = 0.5 + 0.5 * Math.sin(seconds * star.pace + star.phase)
        const x = wrap(star.x * width - seconds * 3 + shift.x * 0.16, width)
        const y = wrap(star.y * height + seconds * 0.75 + shift.y * 0.16, height)
        ctx.globalAlpha = 0.25 + glow * 0.7
        ctx.beginPath()
        ctx.arc(x, y, 1.5 + glow * 0.6, 0, 7)
        ctx.fill()
        const ray = 3 + glow * 5
        ctx.globalAlpha *= 0.4
        ctx.fillRect(x - ray, y - 0.35, ray * 2, 0.7)
        ctx.fillRect(x - 0.35, y - ray, 0.7, ray * 2)
      }
      ctx.globalAlpha = 1
    }
  },
}

const ringLasts = 5

/** The inside of a slowly turning ball of light points. What happens on the map runs over it as a ring of light. */
const sphere: Scene = {
  perSecond: 14,
  prepare({ width, height, accent, light }) {
    const many = Math.round(Math.min(760, Math.max(150, (width * height) / 1050)))
    const golden = Math.PI * (3 - Math.sqrt(5))
    const points = Array.from({ length: many }, (_, i) => {
      const y = 1 - (2 * (i + 0.5)) / many
      const around = Math.sqrt(1 - y * y)
      return { x: Math.cos(golden * i) * around, y, z: Math.sin(golden * i) * around }
    })
    // Each point is joined to the one a few steps further on, which on this ball is always a neighbour.
    const step = many > 400 ? 34 : 21
    const wide = width * 0.54
    const tall = height * 0.6
    const size = Math.min(1.45, 0.5 + width / 1100)
    // How bright: four steps, so that points alike are drawn in one go.
    const steps = 5
    return (ctx, seconds, shift, pulses) => {
      ctx.clearRect(0, 0, width, height)
      const turn = seconds * 0.025 + shift.x * 0.0004
      const tilt = -0.28 + shift.y * 0.0004
      const [ct, st, ci, si] = [Math.cos(turn), Math.sin(turn), Math.cos(tilt), Math.sin(tilt)]
      const middle = { x: width / 2 + shift.x * 0.05, y: height / 2 + shift.y * 0.05 }
      const live = pulses.filter(({ at }) => seconds - at < ringLasts && seconds >= at)
      const rings = live.map(({ at, from }) => ({
        x: Math.cos(from),
        y: Math.sin(from),
        front: (seconds - at) * 0.8,
        fade: 1 - (seconds - at) / ringLasts,
      }))
      const placed = points.map((point) => {
        const x = point.x * ct + point.z * st
        const depth = point.z * ct - point.x * st
        const y = point.y * ci - depth * si
        const z = point.y * si + depth * ci
        const rim = Math.sqrt(Math.min(1, x * x + y * y))
        let lit = 0
        for (const ring of rings) {
          const off = (Math.acos(Math.max(-1, Math.min(1, x * ring.x + y * ring.y))) - ring.front) / 0.22
          lit += Math.exp(-off * off) * ring.fade
        }
        // Faint in the middle, where the goals are read, and brighter towards the edge.
        const glow = Math.min(1, (0.1 + 0.6 * rim ** 5) * (z > 0 ? 1 : 0.55) + Math.min(1, lit) * 0.6)
        return { x: middle.x + x * wide, y: middle.y + y * tall, glow, rim }
      })
      ctx.lineWidth = 0.6
      for (let level = 1; level <= steps; level++) {
        const mine = (glow: number) => Math.ceil(glow * steps) === level
        ctx.strokeStyle = css(accent, (level / steps) * 0.42)
        ctx.beginPath()
        for (let i = 0; i + step < many; i++) {
          const a = placed[i]!
          const b = placed[i + step]!
          if (!mine(Math.min(a.glow, b.glow))) continue
          ctx.moveTo(a.x, a.y)
          ctx.lineTo(b.x, b.y)
        }
        ctx.stroke()
        ctx.fillStyle = css(level > 3 ? light : accent, 0.12 + (level / steps) * 0.75)
        ctx.beginPath()
        for (const point of placed) {
          if (!mine(point.glow)) continue
          const r = size * (0.7 + point.glow * 1.1)
          ctx.moveTo(point.x + r, point.y)
          ctx.arc(point.x, point.y, r, 0, 7)
        }
        ctx.fill()
      }
    }
  },
}

/** Soft clouds, worked out small and shown large. */
const ink: Scene = {
  perSecond: 8,
  detail: 1 / 6,
  prepare({ width, height, scale, accent, ground }) {
    const side = 256
    const noise = new Float32Array(side * side)
    const roll = dice(23)
    // Four sizes of smooth noise that repeats, added up.
    for (const [cells, weight] of [
      [4, 0.52],
      [8, 0.27],
      [16, 0.14],
      [32, 0.07],
    ] as const) {
      const grid = Float32Array.from({ length: cells * cells }, roll)
      const span = side / cells
      const at = (x: number, y: number) => grid[(y % cells) * cells + (x % cells)]!
      const ease = (t: number) => t * t * t * (t * (t * 6 - 15) + 10)
      for (let y = 0; y < side; y++)
        for (let x = 0; x < side; x++) {
          const [cx, cy] = [Math.floor(x / span), Math.floor(y / span)]
          const [fx, fy] = [ease(x / span - cx), ease(y / span - cy)]
          const top = at(cx, cy) * (1 - fx) + at(cx + 1, cy) * fx
          const low = at(cx, cy + 1) * (1 - fx) + at(cx + 1, cy + 1) * fx
          noise[y * side + x]! += (top * (1 - fy) + low * fy) * weight
        }
    }
    const read = (x: number, y: number) => {
      const [left, top] = [Math.floor(x), Math.floor(y)]
      const [fx, fy] = [x - left, y - top]
      const [x0, x1, y0, y1] = [left & 255, (left + 1) & 255, (top & 255) << 8, ((top + 1) & 255) << 8]
      return (
        (noise[y0 | x0]! * (1 - fx) + noise[y0 | x1]! * fx) * (1 - fy) +
        (noise[y1 | x0]! * (1 - fx) + noise[y1 | x1]! * fx) * fy
      )
    }
    const wide = Math.max(1, Math.round(width * scale))
    const tall = Math.max(1, Math.round(height * scale))
    const zoom = 118 / Math.max(wide, tall)
    const picture = new ImageData(wide, tall)
    return (ctx, seconds, shift) => {
      const t = seconds * 0.9
      const [mx, my] = [-shift.x * scale * 0.12, -shift.y * scale * 0.12]
      for (let y = 0, i = 0; y < tall; y++)
        for (let x = 0; x < wide; x++, i += 4) {
          const [px, py] = [(x + mx) * zoom, (y + my) * zoom]
          // One reading bends where the next is taken, twice. That is what makes threads and curls.
          const bend = read(px + t * 0.5, py - t * 0.35) - 0.5
          const curl = read(px + bend * 95 - t * 0.3, py + bend * 70 + 91) - 0.5
          const depth = read(px * 0.9 + curl * 150 + 40, py * 0.9 + bend * 120 + t * 0.2)
          const cloud = Math.max(0, Math.min(1, (depth - 0.4) / 0.3))
          const thread = Math.max(0, 1 - Math.abs(((depth * 9 + curl * 2) % 1) - 0.5) / 0.32) * cloud
          const much = cloud * cloud * (3 - 2 * cloud) * 0.27 + thread * 0.1
          for (let c = 0; c < 3; c++) picture.data[i + c] = ground[c]! + (accent[c]! - ground[c]!) * much
          picture.data[i + 3] = 255
        }
      ctx.putImageData(picture, 0, 0)
    }
  },
}

/** What a cloth and a stick of chalk left on a board, away from the middle where the goals are read. */
const chalk: Scene = {
  perSecond: 0,
  prepare({ width, height, light }) {
    return (ctx) => {
      const roll = dice(41)
      ctx.clearRect(0, 0, width, height)
      ctx.lineCap = 'round'
      const reach = Math.min(width, height)
      // Each wipe is one arm's swing: many fine, broken lines side by side.
      for (const [x, y, from, turn, radius] of [
        [0.1, 0.52, -1.25, 1.05, 0.3],
        [0.06, 0.3, -0.75, 0.9, 0.26],
        [0.9, 0.2, 2.1, 1.0, 0.27],
        [0.97, 0.82, 2.75, 0.95, 0.34],
        [0.3, 1.02, -1.9, 0.8, 0.22],
      ] as const) {
        const broad = reach * 0.085
        for (let i = 0; i < 46; i++) {
          const across = i / 45 - 0.5
          const start = from + (roll() - 0.5) * 0.16
          ctx.strokeStyle = css(light, (0.035 + roll() * 0.085) * (1 - Math.abs(across) * 1.1))
          ctx.lineWidth = 0.6 + roll() * 1.6
          ctx.setLineDash([30 + roll() * 90, 2 + roll() * 16])
          ctx.beginPath()
          ctx.arc(
            x * width,
            y * height,
            Math.max(1, radius * reach + across * broad),
            start,
            start + turn * (0.75 + roll() * 0.3),
          )
          ctx.stroke()
        }
      }
      ctx.setLineDash([])
      ctx.fillStyle = css(light)
      for (let i = 0; i < (width * height) / 900; i++) {
        const [x, y] = [roll(), roll()]
        const out = Math.hypot((x - 0.5) * 2, (y - 0.5) * 2)
        ctx.globalAlpha = roll() * 0.34 * Math.max(0, out - 0.4)
        const size = 0.4 + roll() * roll() * 1.5
        ctx.fillRect(x * width, y * height, size, size)
      }
      ctx.globalAlpha = 1
    }
  },
}

export const scenes = { night, sphere, ink, chalk }
