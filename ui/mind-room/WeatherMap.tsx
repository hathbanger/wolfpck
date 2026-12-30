import type { Backdrop as Kind } from '../../runtime/oracle/backdrops.ts'
import { Backdrop } from './Backdrop'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { Goal, Idea, LinkKind, NeedLevel } from '../../runtime/oracle/map.ts'
import {
  bandAt,
  front,
  ideaHeight,
  ideaWidth,
  isobar,
  layOut,
  levelNames,
  levelOf,
  levels,
  nameLines,
  nearestGoal,
  type Link,
  type Need,
  type Point,
} from './layout'

export const linkNames: Record<LinkKind, string> = {
  unlocks: 'Unlocks',
  needs: 'Needs',
  together: 'Better together',
  clashes: 'Clashes with',
}
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches
type View = Point & { k: number }
// Below this size the names are too small to read.
const readable = 0.85

/** Eases every idea to its new place. The first map is drawn in place. */
function useDrift(target: Map<string, Point>, held: { id: string; at: Point } | undefined) {
  const [shown, setShown] = useState(target)
  const latest = useRef(shown)
  latest.current = shown
  useEffect(() => {
    const from = latest.current
    if (from === target) return
    if (still() || !from.size) return setShown(target)
    const start = performance.now()
    let frame = requestAnimationFrame(function step(now) {
      const part = Math.min(1, Math.max(0, (now - start) / 600))
      const eased = 1 - (1 - part) ** 4
      if (part === 1) return setShown(target)
      setShown(
        new Map(
          [...target].map(([id, to]) => {
            const was = from.get(id) ?? to
            return [id, { x: was.x + (to.x - was.x) * eased, y: was.y + (to.y - was.y) * eased }]
          }),
        ),
      )
      frame = requestAnimationFrame(step)
    })
    return () => cancelAnimationFrame(frame)
  }, [target])
  return useMemo(() => (held ? new Map(shown).set(held.id, held.at) : shown), [shown, held])
}

function LinkMarks({ kind, line }: { kind: LinkKind; line: ReturnType<typeof front> }) {
  const place = (part: number) => {
    const { x, y, turn } = line.along(part)
    return `translate(${x} ${y}) rotate(${turn})`
  }
  if (kind === 'unlocks' || kind === 'needs')
    return <path className="mark" d="M0 0L-10 -5L-10 5Z" transform={place(1)} />
  const count = Math.max(1, Math.min(3, Math.floor(line.length / 32)))
  return Array.from({ length: count }, (_, index) => (
    <path
      key={index}
      className="mark"
      d={kind === 'clashes' ? 'M-6 0L0 -10L6 0Z' : 'M-6 0A6 6 0 0 1 6 0Z'}
      transform={place(0.5 + ((index - (count - 1) / 2) * 20) / Math.max(line.length, 40))}
    />
  ))
}

export function LinkKey({ off, toggle }: { off: Set<LinkKind>; toggle: (kind: LinkKind) => void }) {
  const line = {
    path: 'M1 8L41 8',
    length: 40,
    along: (part: number) => ({ x: 1 + part * 40, y: 8, turn: 0 }),
  }
  return (
    <div className="mind-key" role="group" aria-label="Links shown on the map">
      {(Object.keys(linkNames) as LinkKind[]).map((kind) => (
        <button type="button" key={kind} aria-pressed={!off.has(kind)} onClick={() => toggle(kind)}>
          <svg viewBox="0 0 42 14" aria-hidden="true">
            <g className="mind-link" data-kind={kind}>
              <path className="line" d={line.path} />
              <LinkMarks kind={kind} line={line} />
            </g>
          </svg>
          {linkNames[kind]}
        </button>
      ))}
    </div>
  )
}

// Rows at the top and bottom of the map that hold its controls. Nothing is placed under them.
const controls = { top: 58, bottom: 52 }

export function WeatherMap({
  backdrop,
  goals,
  ideas,
  needs,
  links,
  selected,
  goal,
  found,
  working,
  openIdea,
  openGoal,
  move,
}: {
  backdrop: Kind
  goals: Goal[]
  ideas: Idea[]
  needs: Need[]
  links: Link[]
  selected?: string
  /** The goal whose panel is open. */
  goal?: string
  /** The ideas a search matches. Undefined when nothing is searched for. */
  found?: Set<string>
  working: Set<string>
  openIdea: (id: string) => void
  openGoal: (id: string) => void
  move: (id: string, to: NeedLevel, goal: string | undefined) => void
}) {
  const layout = useMemo(() => layOut(goals, ideas, needs), [goals, ideas, needs])
  const [held, setHeld] = useState<{ id: string; at: Point }>()
  const places = useDrift(layout.ideaAt, held)
  const [hover, setHover] = useState<string>()
  const frame = useRef<SVGSVGElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  // Where the owner left the map. Without it the map keeps itself in view.
  const [own, setOwn] = useState<View>()
  const nodes = useRef(new Map<string, SVGGElement>())
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect
      setSize({ width, height })
    })
    observer.observe(frame.current!)
    return () => observer.disconnect()
  }, [])
  const focus = selected ?? hover
  const near = useMemo(
    () => new Set(links.flatMap(({ a, b }) => (a === focus ? [b] : b === focus ? [a] : []))),
    [links, focus],
  )
  useEffect(() => setOwn(undefined), [selected, goal])
  const fitted = useMemo((): View => {
    const { width } = size
    const height = Math.max(1, size.height - controls.top - controls.bottom)
    const middle = controls.top + height / 2
    const chosen = (selected && layout.ideaAt.get(selected)) || (goal && layout.goalAt.get(goal))
    // Everything on the map, or the chosen idea or goal with what it links to and the goals.
    const ideasShown = chosen
      ? [chosen, ...[...near].flatMap((id) => layout.ideaAt.get(id) ?? [])]
      : [...layout.ideaAt.values()]
    const boxes = [
      ...ideasShown.map((at) => ({ ...at, wide: ideaWidth, tall: ideaHeight })),
      ...[...layout.goalAt.values()].map((at) => ({ ...at, wide: 104, tall: 40 })),
      ...(chosen
        ? []
        : [
            { x: 0, y: 0, wide: layout.edges.helps * 1.2, tall: layout.edges.nice },
            // The name of the outermost ring.
            { x: 0, y: layout.edges.none - 14, wide: 60, tall: 8 },
          ]),
    ]
    const left = Math.min(...boxes.map((box) => box.x - box.wide)) - 26
    const right = Math.max(...boxes.map((box) => box.x + box.wide)) + 26
    const top = Math.min(...boxes.map((box) => box.y - box.tall)) - 26
    const bottom = Math.max(...boxes.map((box) => box.y + box.tall)) + 26
    const fits = Math.min(1.15, width / (right - left), height / (bottom - top)) || 1
    if (!chosen || fits >= readable)
      return { k: fits, x: width / 2 - ((left + right) / 2) * fits, y: middle - ((top + bottom) / 2) * fits }
    // Too far apart to read all of it, so what was chosen stays in the middle.
    return { k: readable, x: width / 2 - chosen.x * readable, y: middle - chosen.y * readable }
  }, [size, layout, selected, goal, near])
  const view = own ?? fitted
  const zoom = (by: number, x = size.width / 2, y = size.height / 2) =>
    setOwn((mine) => {
      const now = mine ?? fitted
      const k = Math.max(0.08, Math.min(2.4, now.k * by))
      return { k, x: x - ((x - now.x) * k) / now.k, y: y - ((y - now.y) * k) / now.k }
    })
  const wheel = useRef(zoom)
  wheel.current = zoom
  useEffect(() => {
    const svg = frame.current!
    const turn = (event: WheelEvent) => {
      event.preventDefault()
      const box = svg.getBoundingClientRect()
      wheel.current(
        Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0016)),
        event.clientX - box.left,
        event.clientY - box.top,
      )
    }
    // React listens passively, which cannot stop the page from scrolling.
    svg.addEventListener('wheel', turn, { passive: false })
    return () => svg.removeEventListener('wheel', turn)
  }, [])

  function pan(event: PointerEvent<SVGSVGElement>) {
    if (event.button || (event.target as Element).closest('[role="button"]')) return
    const svg = event.currentTarget
    const start = { x: event.clientX - view.x, y: event.clientY - view.y, k: view.k }
    svg.setPointerCapture(event.pointerId)
    const drag = (next: globalThis.PointerEvent) =>
      setOwn({ k: start.k, x: next.clientX - start.x, y: next.clientY - start.y })
    svg.addEventListener('pointermove', drag)
    svg.addEventListener('lostpointercapture', () => svg.removeEventListener('pointermove', drag), { once: true })
  }
  function lift(event: PointerEvent<SVGGElement>, id: string) {
    if (event.button) return
    event.stopPropagation()
    const node = event.currentTarget
    const from = places.get(id)!
    const start = { x: event.clientX, y: event.clientY }
    let at: Point | undefined
    const drag = (next: globalThis.PointerEvent) => {
      const by = { x: next.clientX - start.x, y: next.clientY - start.y }
      if (!at && Math.hypot(by.x, by.y) < 5) return
      at = { x: from.x + by.x / view.k, y: from.y + by.y / view.k }
      setHeld({ id, at })
    }
    const drop = (last: Event) => {
      node.removeEventListener('pointermove', drag)
      node.removeEventListener('pointerup', drop)
      node.removeEventListener('pointercancel', drop)
      setHeld(undefined)
      if (last.type === 'pointercancel') return
      if (!at) return openIdea(id)
      const to = bandAt(at, layout.edges)
      if (to !== levelOf(id, needs)) move(id, to, nearestGoal(at, layout.goalAt))
    }
    node.setPointerCapture(event.pointerId)
    node.addEventListener('pointermove', drag)
    node.addEventListener('pointerup', drop)
    node.addEventListener('pointercancel', drop)
  }
  const press = (event: KeyboardEvent, open: () => void) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    open()
  }
  /** Arrow keys go to the closest idea in that direction. */
  function step(event: KeyboardEvent, id: string) {
    const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]
    if (!way) return press(event, () => openIdea(id))
    event.preventDefault()
    const from = layout.ideaAt.get(id)!
    const [next] = [...layout.ideaAt]
      .filter(([other]) => other !== id)
      .map(([other, { x, y }]) => {
        const along = (x - from.x) * way[0]! + (y - from.y) * way[1]!
        const aside = Math.abs((x - from.x) * way[1]! + (y - from.y) * way[0]!)
        return { other, far: along > 0 ? along + 2 * aside : Infinity }
      })
      .filter(({ far }) => far < Infinity)
      .sort((a, b) => a.far - b.far)
    if (next) nodes.current.get(next.other)?.focus()
  }

  const outer = layout.edges.none
  const lines = useMemo(() => {
    const count = Math.min(40, Math.floor((outer * 1.5 - layout.core) / 14))
    return Array.from({ length: count }, (_, index) => layout.core + index * ((outer * 1.5 - layout.core) / count))
  }, [outer, layout.core])
  return (
    <div className="mind-map">
      <Backdrop kind={backdrop} view={view} rest={fitted} ideas={ideas.length} working={working.size} />
      <svg ref={frame} onPointerDown={pan} role="group" aria-label="Idea map" data-focus={focus ? '' : undefined}>
        <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
          <g aria-hidden="true">
            {(['nice', 'helps', 'essential'] as const).map((level) => (
              <path key={level} className="band" data-level={level} d={isobar(layout.edges[level])} />
            ))}
            {lines.map((far) => (
              <path key={far} className="isobar" d={isobar(far)} />
            ))}
            {levels.map((level) => (
              <g key={level} transform={`translate(0 ${layout.edges[level] - 14})`}>
                <text className="band-name">{levelNames[level]}</text>
              </g>
            ))}
          </g>
          {links.map((link) => {
            const from = places.get(link.a)
            const to = places.get(link.b)
            if (!from || !to) return null
            const line = front(from, to, layout.core)
            const on = focus === link.a || focus === link.b
            // Two links side by side keep their names apart.
            const place = on ? links.filter((other) => focus === other.a || focus === other.b).indexOf(link) : 0
            const middle = line.along([0.5, 0.32, 0.68][place % 3]!)
            return (
              <g
                key={link.a + link.b + link.kind}
                className="mind-link"
                data-kind={link.kind}
                data-on={on || undefined}
                aria-hidden="true"
              >
                <path className="line" d={line.path} />
                <LinkMarks kind={link.kind} line={line} />
                {/* A shorter one has no room for its name. The idea's case spells it out. */}
                {on && line.length > 70 && (
                  <text x={middle.x} y={middle.y - 13}>
                    {linkNames[link.kind].toLowerCase()}
                  </text>
                )}
              </g>
            )
          })}
          {goals.map((goal) => {
            const place = layout.goalAt.get(goal.id)!
            const name = nameLines(goal.name, 16)
            return (
              <g
                key={goal.id}
                className="mind-goal"
                role="button"
                tabIndex={0}
                aria-label={`Goal: ${goal.name}. ${goal.state === 'confirmed' ? 'Confirmed by you' : 'Draft'}`}
                transform={`translate(${place.x} ${place.y})`}
                onClick={() => openGoal(goal.id)}
                onKeyDown={(event) => press(event, () => openGoal(goal.id))}
              >
                <rect x={-104} y={-37} width={208} height={76} rx={12} />
                {name.map((line, index) => (
                  <text key={index} y={(index - (name.length - 1) / 2) * 20 - 3}>
                    {line}
                  </text>
                ))}
                <text className="state" y={name.length > 2 ? 37 : 32}>
                  {goal.state === 'confirmed' ? 'Confirmed by you' : 'Draft goal'}
                </text>
              </g>
            )
          })}
          {ideas.map((idea) => {
            const place = places.get(idea.id) ?? layout.ideaAt.get(idea.id)
            if (!place) return null
            const name = nameLines(idea.name)
            const level = levelOf(idea.id, needs)
            return (
              <g
                key={idea.id}
                ref={(node) => {
                  if (node) nodes.current.set(idea.id, node)
                  else nodes.current.delete(idea.id)
                }}
                className="mind-idea"
                role="button"
                tabIndex={0}
                aria-label={`${idea.name}. ${levelNames[level]}${working.has(idea.id) ? '. Thinking' : ''}`}
                aria-pressed={selected === idea.id}
                data-idea={idea.id}
                data-near={near.has(idea.id) || hover === idea.id || undefined}
                data-dim={(found && !found.has(idea.id)) || undefined}
                data-real={idea.state === 'made_real' || undefined}
                data-working={working.has(idea.id) || undefined}
                data-held={held?.id === idea.id || undefined}
                transform={`translate(${place.x} ${place.y})`}
                onPointerDown={(event) => lift(event, idea.id)}
                onPointerEnter={() => setHover(idea.id)}
                onPointerLeave={() => setHover(undefined)}
                onKeyDown={(event) => step(event, idea.id)}
              >
                <ellipse className="ring" rx={ideaWidth + 5} ry={ideaHeight + 5} />
                <ellipse className="body" rx={ideaWidth} ry={ideaHeight} />
                {name.map((line, index) => (
                  <text key={index} y={(index - (name.length - 1) / 2) * 16.5 + 5}>
                    {line}
                  </text>
                ))}
              </g>
            )
          })}
        </g>
      </svg>
      <div className="mind-zoom" role="group" aria-label="Zoom">
        <button type="button" aria-label="Zoom out" onClick={() => zoom(0.8)}>
          −
        </button>
        <button type="button" onClick={() => setOwn(undefined)}>
          See all
        </button>
        <button type="button" aria-label="Zoom in" onClick={() => zoom(1.25)}>
          +
        </button>
      </div>
    </div>
  )
}
