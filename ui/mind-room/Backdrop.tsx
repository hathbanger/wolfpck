import { Palette } from 'lucide-react'
import { memo, useEffect, useRef, useState } from 'react'
import { backdrops, type Backdrop as Kind } from '../../runtime/oracle/backdrops.ts'
import { scenes, type Pulse, type Rgb, type Scene, type Shift } from './scenes'

export const backdropNames: Record<Kind, string> = {
  plain: 'Plain',
  paper: 'Paper',
  chalkboard: 'Chalkboard',
  drafting: 'Drafting table',
  night: 'Night sky',
  sphere: 'Mind sphere',
  ink: 'Ink in water',
}

export type View = { k: number; x: number; y: number }
const still: Shift = { x: 0, y: 0 }
const thumbnail: View = { k: 0.5, x: 48, y: 30 }

/** What lies behind the map. `view` is where the map is now and `rest` where it lies by itself. */
export function Backdrop({
  kind,
  view = { k: 1, x: 0, y: 0 },
  rest = view,
  ideas,
  working,
}: {
  kind: Kind
  view?: View
  rest?: View
  ideas?: number
  working?: number
}) {
  if (kind === 'plain') return null
  if (kind === 'night' || kind === 'sphere' || kind === 'ink')
    return (
      <div className="mind-backdrop" data-kind={kind} aria-hidden="true">
        <Moving scene={scenes[kind]} x={view.x - rest.x} y={view.y - rest.y} ideas={ideas} working={working} />
      </div>
    )
  if (kind !== 'drafting')
    return (
      <div className="mind-backdrop" data-kind={kind} aria-hidden="true">
        {kind === 'chalkboard' && <Moving scene={scenes.chalk} x={0} y={0} />}
      </div>
    )
  // The squares keep a readable size: zoomed far out, one stands for two, four or eight.
  let square = 18 * view.k
  while (square < 13) square *= 2
  while (square > 26) square /= 2
  return (
    <div
      className="mind-backdrop"
      data-kind={kind}
      aria-hidden="true"
      style={{
        backgroundSize: [5, 5, 1, 1].map((of) => `${square * of}px ${square * of}px`).join(),
        backgroundPosition: `${view.x}px ${view.y}px`,
      }}
    />
  )
}

/** A theme colour as three numbers, whatever way the stylesheet writes it. */
function colourOf(node: HTMLElement, property: string): Rgb {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.fillStyle = getComputedStyle(node).getPropertyValue(property)
  ctx.fillRect(0, 0, 1, 1)
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
  return [r!, g!, b!]
}

const Moving = memo(function Moving({
  scene,
  x,
  y,
  ideas = 0,
  working = 0,
}: {
  scene: Scene
  x: number
  y: number
  ideas?: number
  working?: number
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const shift = useRef(still)
  const pulses = useRef<Pulse[]>([])
  const busy = useRef(0)
  const draw = useRef<() => void>(undefined)
  shift.current = { x, y }
  busy.current = working
  // Dragging the map moves it at once. It doesn't wait for the next beat.
  useEffect(() => draw.current?.(), [x, y])
  const had = useRef(ideas)
  useEffect(() => {
    if (ideas > had.current) pulses.current.push({ at: performance.now() / 1000, from: ideas * 2.4 })
    had.current = ideas
  }, [ideas])
  useEffect(() => {
    const node = canvas.current!
    const ctx = node.getContext('2d')!
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)')
    let paint: ReturnType<Scene['prepare']> | undefined
    let look = ''
    let timer = 0
    let frame = 0
    function prepare() {
      const { width, height } = node.getBoundingClientRect()
      if (!width || !height) return (paint = undefined)
      const scale = scene.detail ?? Math.min(2, window.devicePixelRatio)
      node.width = Math.max(1, Math.round(width * scale))
      node.height = Math.max(1, Math.round(height * scale))
      if (!scene.detail) ctx.setTransform(scale, 0, 0, scale, 0, 0)
      const [accent, light, ground] = ['outline-color', 'color', 'background-color'].map((name) => colourOf(node, name))
      paint = scene.prepare({ width, height, scale, accent: accent!, light: light!, ground: ground! })
    }
    /** The theme can change while the room is open. */
    function check() {
      const style = getComputedStyle(node)
      const now = [style.outlineColor, style.color, style.backgroundColor].join()
      if (now === look) return
      look = now
      prepare()
    }
    const once = () =>
      paint?.(ctx, calm.matches ? 40 : performance.now() / 1000, shift.current, calm.matches ? [] : pulses.current)
    draw.current = once
    let beats = 0
    function beat() {
      const now = performance.now() / 1000
      if (beats++ % (scene.perSecond * 2) === 0) check()
      const last = pulses.current.at(-1)
      if (busy.current && (!last || now - last.at > 5)) pulses.current.push({ at: now, from: now })
      if (pulses.current.length > 4) pulses.current.shift()
      once()
      plan()
    }
    function plan() {
      stop()
      if (!scene.perSecond || document.hidden || calm.matches) return
      timer = window.setTimeout(() => (frame = requestAnimationFrame(beat)), 1000 / scene.perSecond)
    }
    function stop() {
      window.clearTimeout(timer)
      cancelAnimationFrame(frame)
    }
    function start() {
      check()
      once()
      plan()
    }
    const sizes = new ResizeObserver(() => {
      prepare()
      once()
    })
    sizes.observe(node)
    start()
    document.addEventListener('visibilitychange', start)
    calm.addEventListener('change', start)
    return () => {
      stop()
      sizes.disconnect()
      draw.current = undefined
      document.removeEventListener('visibilitychange', start)
      calm.removeEventListener('change', start)
    }
  }, [scene])
  return <canvas ref={canvas} />
})

const list = 'mind-backdrops'

export function BackdropButton() {
  return (
    <button type="button" className="mind-look" aria-label="Background" title="Background" popoverTarget={list}>
      <Palette size={16} aria-hidden="true" />
    </button>
  )
}

/** Lies outside the map's stage, so each picture keeps its own colours whichever one is chosen. */
export function BackdropList({ chosen, choose }: { chosen: Kind; choose: (kind: Kind) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <div
      id={list}
      className="mind-looks"
      popover="auto"
      role="group"
      aria-label="Backgrounds"
      onBeforeToggle={(event) => {
        const at = document.querySelector(`[popovertarget='${list}']`)?.getBoundingClientRect()
        if (!at) return
        event.currentTarget.style.top = `${at.bottom + 8}px`
        event.currentTarget.style.right = `${window.innerWidth - at.right}px`
      }}
      onToggle={(event) => setOpen(event.newState === 'open')}
    >
      {backdrops.map((kind) => (
        <button type="button" key={kind} aria-pressed={kind === chosen} onClick={() => choose(kind)}>
          <span className="mind-stage" data-backdrop={kind}>
            {open && <Backdrop kind={kind} view={thumbnail} />}
            <i />
            <i />
            <i />
          </span>
          {backdropNames[kind]}
        </button>
      ))}
    </div>
  )
}
