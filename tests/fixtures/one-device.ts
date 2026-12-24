import { lstatSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// A container's layered disk can report a file and its folder as different devices.
export function oneDeviceTmp() {
  const probe = mkdtempSync(join(tmpdir(), 'wolfpack-device-'))
  try {
    writeFileSync(join(probe, 'file'), '')
    return lstatSync(probe).dev === lstatSync(join(probe, 'file')).dev ? tmpdir() : '/dev/shm'
  } finally {
    rmSync(probe, { recursive: true, force: true })
  }
}
