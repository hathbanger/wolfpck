const { execFile } = require('node:child_process')
const { setTimeout: delay } = require('node:timers/promises')
const { promisify } = require('node:util')

const run = promisify(execFile)

async function desktopAccessStatus(executable, signal, request = false) {
  const { stdout } = await run(executable, [request ? 'request-access' : 'access'], {
    signal, timeout: 5000, maxBuffer: 1000,
  })
  const status = JSON.parse(stdout)
  if (typeof status.allowed !== 'boolean') throw Error('Invalid Mac permission status')
  return status
}

function accessibilityGate(executable, { waitMs = 45_000, pollMs = 750 } = {}) {
  let waiting = 0
  let prompt
  const stop = (outcome, message) => ({ outcome, message })

  return async (stillActive, signal) => {
    const active = () => !signal.aborted && stillActive()
    const cancelled = () => stop('cancelled', 'The Mac request ended during Accessibility setup.')
    if (!active()) return cancelled()
    const deadline = AbortSignal.timeout(waitMs)
    const pending = AbortSignal.any([signal, deadline])
    try {
      const { allowed } = await desktopAccessStatus(executable, pending)
      if (!active()) return cancelled()
      if (allowed) return

      // macOS reports false both while the prompt is open and after a refusal.
      // Request once and keep checking from the same helper until the grant is visible.
      if (waiting++ === 0) {
        prompt = new AbortController()
        // The helper that requests the OS prompt can remain busy. It must not
        // gate the independent, non-prompting checks or belong to one waiter.
        void desktopAccessStatus(executable, prompt.signal, true).catch(() => {})
      }
      try {
        while (active()) {
          await delay(pollMs, undefined, { signal: pending })
          if (!active()) break
          if ((await desktopAccessStatus(executable, pending)).allowed)
            return active() ? undefined : cancelled()
        }
        return cancelled()
      } finally {
        if (--waiting === 0) {
          prompt.abort()
          prompt = undefined
        }
      }
    } catch {
      if (!active()) return cancelled()
      return deadline.aborted
        ? stop('setup_required', 'The Mac request expired waiting for Accessibility for the running Wolfpack app. Use Computer → Computer Access → Show This Wolfpack in Finder to locate the exact copy to authorize, then retry.')
        : stop('setup_required', 'The Wolfpack Mac client could not check Accessibility.')
    }
  }
}

module.exports = { accessibilityGate, desktopAccessStatus }
