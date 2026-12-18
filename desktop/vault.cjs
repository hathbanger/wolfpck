// Only scope identifiers cross this bridge. The native window owns authentication and plaintext.
const { spawn } = require('node:child_process')
const path = require('node:path')

function vaultWindows(profile, executable) {
  let child, currentScope
  function close() {
    child?.kill()
    child = undefined
  }
  async function open(scope, title) {
    if (scope !== 'global' && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(scope))
      throw Error('Select a Pack to open its vault.')
    if (child && !child.killed && currentScope === scope) {
      child.stdin.write('show\n')
      return
    }
    close()
    const directory = scope === 'global' ? path.join(profile, 'vault') : path.join(profile, 'packs', scope, 'vault')
    const next = spawn(executable, [directory, scope, title], {stdio: ['pipe', 'ignore', 'ignore']})
    child = next
    currentScope = scope
    next.stdin.on('error', () => {}) // A window can close while receiving a focus request.
    next.once('exit', () => { if (child === next) child = undefined })
    await new Promise((resolve, reject) => {
      next.once('spawn', resolve)
      next.once('error', () => {
        if (child === next) child = undefined
        reject(Error('Couldn’t open Wolfpack Secrets. Rebuild or reinstall the desktop app.'))
      })
    })
  }
  return { open, close }
}

module.exports = { vaultWindows }
