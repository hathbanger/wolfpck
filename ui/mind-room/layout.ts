import type { Goal, Idea, LinkKind, NeedLevel } from '../../runtime/oracle/map.ts'

export type Need = { idea: string; goal: string; level: NeedLevel }
export type Link = { a: string; b: string; kind: LinkKind }
export type Point = { x: number; y: number }

// An idea is drawn as an ellipse of this size. The map is wider than it is tall by `stretch`.
export const ideaWidth = 68
export const ideaHeight = 39
const stretch = 1.75

/** From the outer edge to the middle. The closer to the goals, the more a goal needs it. */
export const levels: NeedLevel[] = ['none', 'nice', 'helps', 'essential']
export const levelNames: Record<NeedLevel, string> = {
  none: 'No goal needs it',
  nice: 'Nice to have',
  helps: 'Helps a lot',
  essential: 'A goal fails without it',
}

const rowGap = 84
const seat = 88
const emptyBand = 30
const distance = ({ x, y }: Point) => Math.hypot(x / stretch, y)
const at = (angle: number, far: number): Point => ({
  x: Math.cos(angle) * far * stretch,
  y: Math.sin(angle) * far,
})

/** The strongest need of any live goal. */
export function levelOf(idea: string, needs: Need[]): NeedLevel {
  return levels[Math.max(0, ...needs.filter((need) => need.idea === idea).map((need) => levels.indexOf(need.level)))]!
}

function goalPlaces(goals: Goal[]) {
  const columns = goals.length > 1 ? 2 : 1
  const rows = Math.ceil(goals.length / columns)
  const places = new Map<string, Point>()
  goals.forEach((goal, index) => {
    const row = Math.floor(index / columns)
    const alone = columns === 1 || (index === goals.length - 1 && goals.length % 2 === 1)
    places.set(goal.id, { x: alone ? 0 : index % 2 ? 108 : -108, y: (row - (rows - 1) / 2) * 84 })
  })
  // Room for the goals' names: one, a pair, or rows of pairs.
  return { places, core: rows < 2 ? (columns === 1 ? 72 : 106) : 124 + (rows - 2) * 46 }
}

/** A steady number from 0 to 1, so that an idea without a goal keeps its direction. */
function spread(id: string) {
  let sum = 7
  for (const letter of id) sum = (sum * 31 + letter.charCodeAt(0)) >>> 0
  return (sum % 1000) / 1000
}

function direction(idea: string, needs: Need[], places: Map<string, Point>) {
  let x = 0
  let y = 0
  for (const need of needs) {
    const place = need.idea === idea && places.get(need.goal)
    if (!place) continue
    x += (place.x / stretch) * levels.indexOf(need.level)
    y += place.y * levels.indexOf(need.level)
  }
  // Ideas for the same goal fan out around it.
  if (Math.hypot(x, y) > 1) return Math.atan2(y, x) + (spread(idea) - 0.5) * 1.1
  return spread(idea) * Math.PI * 2
}

/** Moves neighbours on one ring apart until none overlap. */
function seatRing(angles: number[], gap: number) {
  const full = Math.PI * 2
  if (angles.length * gap >= full * 0.98) return angles.map((_, index) => angles[0]! + (index * full) / angles.length)
  const seats = [...angles]
  for (let round = 0; round < 400; round++) {
    let moved = false
    for (let index = 0; index < seats.length && seats.length > 1; index++) {
      const next = (index + 1) % seats.length
      const ahead = seats[next]! + (next === 0 ? full : 0) - seats[index]!
      if (ahead >= gap - 0.001) continue
      seats[index]! -= (gap - ahead) / 2
      seats[next]! += (gap - ahead) / 2
      moved = true
    }
    if (!moved) break
  }
  return seats
}

/**
 * Goals in the middle, ideas in bands around them. A band grows by whole rings, so 300 ideas get a wider map
 * instead of a crowded one.
 */
export function layOut(goals: Goal[], ideas: Idea[], needs: Need[]) {
  const { places: goalAt, core } = goalPlaces(goals)
  const live = needs.filter((need) => goalAt.has(need.goal))
  const levelBy = new Map<string, number>()
  for (const need of live) levelBy.set(need.idea, Math.max(levelBy.get(need.idea) ?? 0, levels.indexOf(need.level)))
  const ideaAt = new Map<string, Point>()
  const edges = {} as Record<NeedLevel, number>
  let edge = core + 10
  for (const level of [...levels].reverse()) {
    let left = ideas
      .filter((idea) => levels[levelBy.get(idea.id) ?? 0] === level)
      .map((idea) => ({ id: idea.id, angle: direction(idea.id, live, goalAt) }))
    if (!left.length) edge += emptyBand
    while (left.length) {
      const far = edge + rowGap / 2
      const gap = 2 * Math.asin(seat / 2 / far)
      const room = Math.max(1, Math.floor((Math.PI * 2) / gap))
      const ring = left.slice(0, room).sort((a, b) => a.angle - b.angle)
      left = left.slice(room)
      const seats = seatRing(
        ring.map((idea) => idea.angle),
        gap,
      )
      ring.forEach((idea, index) => ideaAt.set(idea.id, at(seats[index]!, far)))
      edge += rowGap
    }
    edges[level] = edge
  }
  return { goalAt, ideaAt, edges, core }
}

export type Layout = ReturnType<typeof layOut>

/** The band a point lies in. Past the last one still counts as the outer band. */
export function bandAt(point: Point, edges: Layout['edges']): NeedLevel {
  const far = distance(point)
  return [...levels].reverse().find((level) => far < edges[level]) ?? 'none'
}

export function nearestGoal(point: Point, goalAt: Layout['goalAt']) {
  return [...goalAt].sort(
    ([, a], [, b]) => Math.hypot(a.x - point.x, a.y - point.y) - Math.hypot(b.x - point.x, b.y - point.y),
  )[0]?.[0]
}

/** What changes when the owner drops an idea in another band: its goals never need it more than that band says. */
export function needsAfterMove(idea: string, to: NeedLevel, needs: Need[], goal: string | undefined) {
  const own = needs.filter((need) => need.idea === idea)
  const rank = (level: NeedLevel) => levels.indexOf(level)
  const strongest = [...own].sort((a, b) => rank(b.level) - rank(a.level))[0]
  if (rank(to) > rank(strongest?.level ?? 'none')) {
    const target = strongest && strongest.level !== 'none' ? strongest.goal : goal
    return target ? [{ goal: target, level: to }] : []
  }
  return own.filter((need) => rank(need.level) > rank(to)).map((need) => ({ goal: need.goal, level: to }))
}

/** Breaks a name into at most three lines. */
export function nameLines(name: string, width = 15) {
  const lines = ['']
  for (const word of name.split(/\s+/)) {
    const last = lines.length - 1
    if (lines[last] && `${lines[last]} ${word}`.length > width) lines.push(word)
    else lines[last] = `${lines[last]} ${word}`.trim()
  }
  const shown = lines.map((line) => (line.length > width + 1 ? line.slice(0, width) + '…' : line))
  return shown.length > 3 ? [shown[0]!, shown[1]!, shown[2]!.slice(0, width - 1).replace(/…$/, '') + '…'] : shown
}

/** A slightly uneven line of equal necessity, like an isobar. */
export function isobar(far: number) {
  let path = ''
  for (let degree = 0; degree <= 360; degree += 5) {
    const angle = (degree * Math.PI) / 180
    const wave = far * (1 + 0.012 * Math.sin(3 * angle + far / 60) + 0.008 * Math.sin(5 * angle - far / 90))
    const { x, y } = at(angle, wave)
    path += `${degree ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`
  }
  return path + 'Z'
}

/** A curve from one idea's edge to the other's that bends around the goals. */
export function front(from: Point, to: Point, core: number) {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const length = Math.hypot(dx, dy) || 1
  const middle = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }
  const side = -dy * middle.x + dx * middle.y < 0 ? -1 : 1
  const crosses = [0.25, 0.4, 0.5, 0.6, 0.75].some(
    (part) => distance({ x: from.x + dx * part, y: from.y + dy * part }) < core * 0.85,
  )
  const pull = (crosses ? length * 0.55 : Math.min(92, length * 0.26)) * side
  const bend = { x: middle.x - (dy / length) * pull, y: middle.y + (dx / length) * pull }
  const edge = (idea: Point): Point => {
    const x = bend.x - idea.x
    const y = bend.y - idea.y
    const part = 1 / (Math.hypot(x / (ideaWidth + 5), y / (ideaHeight + 5)) || 1)
    return { x: idea.x + x * part, y: idea.y + y * part }
  }
  const start = edge(from)
  const end = edge(to)
  const along = (part: number): Point & { turn: number } => {
    const rest = 1 - part
    const x = rest * rest * start.x + 2 * rest * part * bend.x + part * part * end.x
    const y = rest * rest * start.y + 2 * rest * part * bend.y + part * part * end.y
    const slopeX = 2 * rest * (bend.x - start.x) + 2 * part * (end.x - bend.x)
    const slopeY = 2 * rest * (bend.y - start.y) + 2 * part * (end.y - bend.y)
    return { x, y, turn: (Math.atan2(slopeY, slopeX) * 180) / Math.PI }
  }
  return {
    path: `M${start.x} ${start.y}Q${bend.x} ${bend.y} ${end.x} ${end.y}`,
    length: Math.hypot(end.x - start.x, end.y - start.y),
    along,
  }
}
