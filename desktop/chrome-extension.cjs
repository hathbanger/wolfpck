const fs = require('node:fs')
const path = require('node:path')

// Chrome loads an unpacked extension from its folder every time it starts, so the copy lives in the
// profile, where app updates cannot move it.
const folder = (profile) => path.join(profile, 'Wolfpack for Chrome')
const version = (dir) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).version
  } catch {
    return undefined
  }
}

function installExtension(profile, renderer) {
  const source = path.join(renderer, 'chrome')
  if (!version(source)) throw Error('This build does not include the Chrome extension. Update Wolfpack and try again.')
  const target = folder(profile)
  fs.cpSync(source, target, { recursive: true, force: true })
  return target
}

/** Bring a copy the owner already has up to this app's version. Chrome uses it after a restart or reload. */
function updateExtension(profile, renderer) {
  const current = version(folder(profile))
  const next = version(path.join(renderer, 'chrome'))
  if (current && next && current !== next) installExtension(profile, renderer)
}

// Keep the one-time link in the main process until it is written to the native clipboard.
async function copyChromeConnection(server, clipboard, assertCurrent) {
  if (typeof server.pairingLink !== 'function') {
    throw Error('Copy the connection from Wolfpack on the Mac that runs the server.')
  }
  const result = await server.pairingLink('member')
  if (typeof result?.link !== 'string' || !result.link.trim() || !Number.isFinite(result.expires)) {
    throw Error('The server did not return a usable connection.')
  }
  assertCurrent()
  try {
    clipboard.writeText(result.link)
  } catch {
    throw Error('Wolfpack couldn’t write to the system clipboard. Try again.')
  }
  return { expires: result.expires }
}

module.exports = { copyChromeConnection, installExtension, updateExtension }
