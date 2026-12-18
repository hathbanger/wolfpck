import { execFile } from 'node:child_process'
import { freemem } from 'node:os'

export type VmStat = { pageSize: number; pages: Record<string, number> }

export function parseVmStat(text: string): VmStat | undefined {
  const size = /page size of (\d+) bytes/.exec(text)
  if (!size) return undefined
  const pages: Record<string, number> = {}
  for (const line of text.split('\n')) {
    const m = /^"?([^":]+)"?:\s+(\d+)\.?\s*$/.exec(line.trim())
    if (m) pages[m[1].trim().toLowerCase()] = Number(m[2])
  }
  return { pageSize: Number(size[1]), pages }
}

export function darwinAvailable(v: VmStat) {
  const p = (name: string) => v.pages[name] ?? 0
  if (!('pages free' in v.pages) || !('pages inactive' in v.pages)) return undefined
  return (p('pages free') + p('pages inactive') + p('pages speculative') + p('pages purgeable')) * v.pageSize
}

type Run = (file: string, args: string[]) => Promise<string>
const run: Run = (file, args) =>
  new Promise((ok, bad) => execFile(file, args, { timeout: 5000, encoding: 'utf8' }, (e, out) => (e ? bad(e) : ok(out))))

export function systemMemory(o: { platform?: NodeJS.Platform; every?: number; run?: Run } = {}) {
  const platform = o.platform ?? process.platform
  const exec = o.run ?? run
  let available: number | undefined
  let pressure: number | undefined
  let busy = false
  async function refresh() {
    if (busy) return
    busy = true
    try {
      const [vm, level] = await Promise.allSettled([exec('/usr/bin/vm_stat', []), exec('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'])])
      const stat = vm.status === 'fulfilled' ? parseVmStat(vm.value) : undefined
      available = stat ? darwinAvailable(stat) : undefined
      const n = level.status === 'fulfilled' ? Number(level.value.trim()) : NaN
      pressure = Number.isFinite(n) && n > 0 ? n : undefined
    } finally {
      busy = false
    }
  }
  let timer: NodeJS.Timeout | undefined
  const ready = platform === 'darwin' ? refresh() : Promise.resolve()
  if (platform === 'darwin') {
    timer = setInterval(() => void refresh(), o.every ?? 10_000)
    timer.unref()
  }
  return {
    ready,
    available: () => (platform === 'darwin' ? available ?? freemem() : freemem()),
    pressure: () => pressure,
    stop: () => clearInterval(timer),
  }
}
