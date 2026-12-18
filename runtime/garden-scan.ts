import { parentPort, Worker, workerData } from 'node:worker_threads'
import type { CodeGarden } from './code-garden.ts'
import type { runbookCatalog } from './runbooks.ts'

type Results = { code: CodeGarden; runbooks: Awaited<ReturnType<typeof runbookCatalog>> }
type Kind = keyof Results
type Scan = <K extends Kind>(kind: K, root: string) => Promise<Results[K]>

if (parentPort && workerData?.gardenScan) {
  const { kind, root }: { kind: Kind; root: string } = workerData.gardenScan
  const result = kind === 'code'
    ? await (await import('./code-garden.ts')).codeGarden(root)
    : await (await import('./runbooks.ts')).runbookCatalog(root)
  parentPort.postMessage(result)
}

async function runWorker<K extends Kind>(kind: K, root: string): Promise<Results[K]> {
  const worker = new Worker(new URL('./garden-scan.ts', import.meta.url), {
    execArgv: [],
    workerData: { gardenScan: { kind, root } },
  })
  try {
    return await new Promise<Results[K]>((resolve, reject) => {
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.once('exit', () => reject(Error('The homebase scan was interrupted. Try again.')))
    })
  } finally {
    await worker.terminate()
  }
}

function lane<K extends Kind>(kind: K, run: Scan) {
  const inFlight = new Map<string, Promise<Results[K]>>()
  let tail = Promise.resolve()
  return (root: string): Promise<Results[K]> => {
    const current = inFlight.get(root)
    if (current) return current
    const next = tail.then(() => run(kind, root)).finally(() => inFlight.delete(root))
    inFlight.set(root, next)
    tail = next.then(() => undefined, () => undefined)
    return next
  }
}

// One worker per feature across Packs, at most two total. Identical queued or
// running scans share a result; completed scans are never cached.
export function createGardenScanner(run: Scan = runWorker): Scan {
  const lanes: { [K in Kind]: (root: string) => Promise<Results[K]> } = {
    code: lane('code', run),
    runbooks: lane('runbooks', run),
  }
  return (kind, root) => lanes[kind](root)
}

export const scanGarden = createGardenScanner()
