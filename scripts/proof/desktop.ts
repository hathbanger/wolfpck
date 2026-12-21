import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from '@playwright/test'

export function tempRoot(prefix: string) {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)))
}

export function launchDesktop(profile: string, env: Record<string, string> = {}) {
  const bundle = process.env.WOLFPACK_APP
  return _electron.launch({
    ...(bundle ? { executablePath: join(bundle, 'Contents/MacOS/Electron'), args: [] } : { args: [resolve('.')] }),
    env: {
      HOME: process.env.HOME!,
      PATH: process.env.PATH!,
      WOLFPACK_PROFILE: profile,
      WOLFPACK_TEST_WINDOW: 'hidden',
      ...(bundle ? {} : { WOLFPACK_NODE: process.execPath }),
      ...env,
    },
  })
}
