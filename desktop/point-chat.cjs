const { execFile } = require('node:child_process')
const { mkdtemp, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { promisify } = require('node:util')
const { nativeImage } = require('electron')

const execute = promisify(execFile)

function pointChat({ helper, notice, show, deliver }) {
  let active
  async function pick(origin, mode) {
    if (active) { active.abort(); return }
    const action = new AbortController()
    active = action
    try {
      if (mode === 'region') {
        const dir = await mkdtemp(join(tmpdir(), 'wolfpack-point-'))
        try {
          const file = join(dir, 'Screen selection.png')
          await execute('/usr/sbin/screencapture', ['-i', '-s', '-x', file], { signal: action.signal, timeout: 90_000 })
          if (action.signal.aborted) return
          let image = nativeImage.createFromPath(file)
          if (image.isEmpty()) return
          for (let size = 1600; size >= 400; size = Math.floor(size * 0.75)) {
            const { width, height } = image.getSize()
            if (Math.max(width,height) > size)
              image = image.resize(width >= height ? { width:size } : { height:size })
            const png = image.toPNG()
            if (png.length <= 5_000_000) {
              deliver({ ...origin, picture: { name: 'Screen selection.png', bytes: png.toString('base64') } })
              break
            }
          }
          show()
        } finally {
          await rm(dir, { force: true, recursive: true })
        }
      } else {
        const { stdout } = await execute(helper, ['point'], { signal: action.signal, timeout: 90_000, maxBuffer: 16_000 })
        const result = JSON.parse(stdout)
        if (action.signal.aborted || result.outcome === 'cancelled') return
        if (!result.label) return notice(result.message, result.outcome === 'setup_required')
        deliver({ ...origin, item: { app: result.app, role: result.role, label: result.label } })
        show()
      }
    } catch (error) {
      if (mode === 'region' && error.code === 1 && !error.stderr?.trim()) return
      if (!action.signal.aborted) await notice(mode === 'region'
        ? 'Screen selection was unavailable. Check Screen & System Audio Recording in System Settings.'
        : 'Point & Chat could not start. Reopen Wolfpack and try again.', mode !== 'region')
    } finally {
      active = undefined
    }
  }

  return { pick, stop: () => active?.abort() }
}

module.exports = { pointChat }
