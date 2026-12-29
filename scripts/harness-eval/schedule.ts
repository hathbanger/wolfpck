export type Order = 'interleaved' | 'random' | 'blocked'
export type Slot<L, T> = { lane: L; task: T; rep: number; block: number; position: number }

export function prng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffle<X>(items: X[], next: () => number) {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [out[i], out[j]] = [out[j], out[i]] }
  return out
}

// One queue per provider. Every arm runs the same task and rep back to back,
// so arms share the provider's load and quota at the same moment. Queues for
// different providers can run in parallel.
export function schedule<L, T>(lanes: L[], tasks: T[], reps: number, order: Order, seed: number, group: (lane: L) => string): Slot<L, T>[][] {
  const next = prng(seed)
  const providers = [...new Set(lanes.map(group))]
  return providers.map(provider => {
    const arms = lanes.filter(l => group(l) === provider)
    if (order === 'blocked')
      return arms.flatMap(lane => Array.from({ length: reps }, (_, r) => tasks.map(task => ({ lane, task, rep: r + 1 }))).flat())
        .map((s, position) => ({ ...s, block: position, position }))
    const blocks = Array.from({ length: reps }, (_, r) => tasks.map((task, index) => ({ task, rep: r + 1, reverse: (index + r) % 2 !== 0 }))).flat()
    const ordered = order === 'random' ? shuffle(blocks, next) : blocks
    let position = 0
    return ordered.flatMap((b, block) => {
      // Alternate within each fixture, not merely between adjacent blocks.
      // Otherwise an even fixture count gives each fixture the same order every rep.
      const sequence = order === 'random' ? shuffle(arms, next) : b.reverse ? [...arms].reverse() : arms
      return sequence.map(lane => ({ lane, task: b.task, rep: b.rep, block, position: position++ }))
    })
  })
}

// Give each worker its own pair of Packs. Keep every repetition of a fixture
// on that pair and retain the original plan's block and position numbers.
export function pairQueues<L, T>(pairs: L[][], tasks: T[], reps: number, seed: number) {
  const [slots] = schedule([0, 1], tasks, reps, 'interleaved', seed, () => 'pair')
  const queues: Slot<L, T>[][] = pairs.map(() => [])
  for (const slot of slots) {
    const worker = (slot.block % tasks.length) % pairs.length
    queues[worker].push({ ...slot, lane: pairs[worker][slot.lane] })
  }
  return queues
}

// A partial paired experiment cannot pass CI. Preserve every planned slot as
// unavailable without spending the remaining workers' provider quota.
export function checkPairSetup(lanes: { arm: { name: string }; worker: number; issue?: string }[]) {
  const failed = lanes.find(lane => lane.issue)
  if (!failed) return
  const reason = `${failed.arm.name} worker ${failed.worker + 1}: ${failed.issue}`
  for (const lane of lanes) lane.issue ??= reason
  return reason
}
