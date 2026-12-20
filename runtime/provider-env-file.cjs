const fs = require('node:fs')
const { parseEnv } = require('node:util')
const { basename } = require('node:path')

const providerNames = {
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  'vercel-token-pass': 'VERCEL_TOKEN_PASS_API_KEY',
}

function readProviderEnvFile(path) {
  if (!/^\.env(?:\.[\w-]+)*$/.test(basename(path)))
    throw Error('Choose a .env file.')
  let fd
  try {
    fd = fs.openSync(
      path,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    )
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.size > 131072) throw Error()
    const buf = Buffer.alloc(131073)
    let length = 0,
      count = 0
    do {
      count = fs.readSync(fd, buf, length, buf.length - length, null)
      length += count
    } while (count && length < buf.length)
    if (length === buf.length) throw Error()
    const entries = parseEnv(
      new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, length)),
    )
    return Object.fromEntries(
      Object.values(providerNames)
        .map(name => [name, entries[name]])
        .filter(
          ([, v]) => typeof v === 'string' && /^[\x21-\x7e]{1,8192}$/.test(v),
        ),
    )
  } catch {
    throw Error('Choose a readable .env file up to 128 KiB.')
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}
module.exports = { providerNames, readProviderEnvFile }
