import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../../runtime/store.ts'

type Cleanup = { after(fn: () => void): void }
type Binding = Parameters<Pack['agent']>[3]

export const fixtureBinding = { provider: 'ollama', model: 'fixture' } as const satisfies Binding

export function tempDir(t: Cleanup, prefix = 'wolfpack-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

export function tempPack(t: Cleanup, options: { name?: string; id?: string; prefix?: string; agents?: readonly string[]; binding?: Binding } = {}) {
  // As in a real home, people and settings live two folders up. Without these folders every test on the machine would share them.
  const dir = join(tempDir(t, options.prefix), 'packs', 'p')
  mkdirSync(dir, { recursive: true })
  const id = options.id ?? randomUUID()
  const name = options.name ?? 'Test Pack'
  const open = () => new Pack(dir, id, name)
  let p = open()
  t.after(() => { try { p.db.close() } catch {} })
  const threads = Object.fromEntries((options.agents ?? []).map((agent) =>
    [agent, p.agent(agent, agent, agent[0], options.binding ?? fixtureBinding)]))
  return {
    dir,
    id,
    threads,
    get p() { return p },
    reopen() {
      try { p.db.close() } catch {}
      p = open()
      return p
    },
  }
}
