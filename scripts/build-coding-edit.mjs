import { mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

const platform = process.platform
if (platform !== 'darwin' && platform !== 'linux')
  throw new Error(`No atomic file-edit helper for ${platform}`)

mkdirSync('.build/native', { recursive: true })
execFileSync(
  '/usr/bin/cc',
  [
    '-Wall',
    '-Wextra',
    '-Werror',
    '-O2',
    'native/coding-edit.c',
    '-o',
    '.build/native/coding-edit',
    ...(platform === 'linux' ? ['-lcrypto'] : []),
  ],
  { stdio: 'inherit' },
)
