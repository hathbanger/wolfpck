import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildPackTemplate } from './pack-template.ts'

let dir: string | undefined

export function globalSetup() {
  dir = mkdtempSync(join(tmpdir(), 'wolfpack-template-'))
  process.env.NODE_COMPILE_CACHE ??= join(tmpdir(), 'wolfpack-test-compile-cache')
  process.env.WOLFPACK_TEST_PACK_TEMPLATE = buildPackTemplate(dir)
}

export function globalTeardown() {
  if (dir) rmSync(dir, { recursive: true, force: true })
}
