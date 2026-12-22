import { Session, type Debugger } from 'node:inspector'
import { relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parentPort, workerData } from 'node:worker_threads'

const { shared, root, threshold } = workerData as { shared: SharedArrayBuffer; root: string; threshold: number }
const beat = new BigInt64Array(shared)
const tick = Math.max(10, Math.min(100, threshold / 10))
const firstSample = threshold * 0.6
const sampleEvery = threshold * 1.5
const maxSamples = 4
const maxFrames = 12

type Sample = { after: number; stack: string[] }
let session: Session | undefined
let current = 0n
let samples: Sample[] = []
let requested = 0
let nextSample = firstSample
let lastTick = performance.now()
let watcherLate = 0

const elapsed = (from: bigint) => Number(process.hrtime.bigint() - from) / 1e6

function place(frame: Debugger.CallFrame, files: Map<string, string>) {
  const url = frame.url || files.get(frame.location.scriptId) || ''
  const file = url.startsWith('file:') ? relative(root, fileURLToPath(url)) : url || 'native'
  return `${frame.functionName || '(anonymous)'} ${file}:${frame.location.lineNumber + 1}`
}

function detach() {
  session?.disconnect()
  session = undefined
}

function sample(from: bigint) {
  const files = new Map<string, string>()
  const opened = new Session()
  session = opened
  opened.connectToMainThread()
  opened.on('Debugger.scriptParsed', ({ params }) => files.set(params.scriptId, params.url))
  opened.on('Debugger.paused', ({ params }) => {
    opened.post('Debugger.resume')
    if (session === opened) detach()
    if (from === current)
      samples.push({
        after: Math.round(elapsed(from)),
        stack: params.callFrames.slice(0, maxFrames).map((f) => place(f, files)),
      })
  })
  requested++
  opened.post('Debugger.enable')
  opened.post('Debugger.pause')
}

function finish() {
  detach()
  if (current && requested) parentPort?.postMessage({ from: current, samples, watcherLate: Math.round(watcherLate) })
  samples = []
  requested = 0
  nextSample = firstSample
  watcherLate = 0
}

setInterval(() => {
  const now = performance.now()
  const late = now - lastTick - tick
  lastTick = now
  const from = Atomics.load(beat, 0)
  if (from !== current) {
    finish()
    current = from
    return
  }
  if (!from) return
  watcherLate = Math.max(watcherLate, late)
  const stalled = elapsed(from)
  if (session || requested >= maxSamples || stalled < nextSample) return
  nextSample = stalled + sampleEvery
  sample(from)
}, tick)
