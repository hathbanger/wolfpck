import { mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
mkdirSync('.build/native', { recursive: true })
execFileSync(
  '/usr/bin/cc',
  [
    '-Wall',
    '-Wextra',
    '-Werror',
    '-O2',
    'native/codex-guard.c',
    '-o',
    '.build/native/codex-guard',
  ],
  { stdio: 'inherit' },
)
await import('./build-coding-edit.mjs')
