import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

async function processes() {
  const { stdout } = await run('ps', ['-Aww', '-o', 'pid=,ppid=,command='], { maxBuffer: 32 * 1024 * 1024 })
  const table = new Map()
  for (const line of stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    if (match) table.set(Number(match[1]), { parent: Number(match[2]), command: match[3] })
  }
  return table
}

// GitHub ends a cancelled or timed-out step by stopping only the shell it started.
// ci-run.sh then belongs to process 1 and its tests would keep running beside the next job.
function abandoned(table, pid) {
  for (let entry = table.get(pid); entry; entry = table.get(entry.parent))
    if (entry.parent === 1 && /\bci-run\.sh checks$/.test(entry.command)) return true
  return false
}

function descendants(table, pid) {
  const found = [pid]
  for (const parent of found) for (const [child, entry] of table) if (entry.parent === parent) found.push(child)
  return found.slice(1)
}

/** Stop this process and everything it started once the CI step that owns it is gone. */
export async function stopWhenAbandoned(cleanup = () => {}, interval = 3000) {
  const look = async () => {
    const table = await processes().catch(() => undefined)
    if (!table || !abandoned(table, process.pid)) return
    console.error('GitHub ended this check. Stopping its tests.')
    for (const pid of descendants(table, process.pid).reverse())
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // It already exited.
      }
    try {
      cleanup()
    } finally {
      process.kill(process.pid, 'SIGKILL')
    }
  }
  await look()
  const again = () => setTimeout(() => look().then(again), interval).unref()
  again()
}
