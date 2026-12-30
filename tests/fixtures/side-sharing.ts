import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import type { Row } from '../../runtime/toolkit/contracts.ts'
import { bindDiagnostics } from '../../runtime/toolkit/host.ts'
import { sideFixture, type Step } from './side-session.ts'

export const asked = 'Fix the importer and show me the window'
const signed = { peopleOwner: true, connectedOwner: true }
export const look = { action: 'observe', app: 'textedit' }

/** A main chat and its sessions on a Mac whose windows are never shared. It counts the requests that reach the desktop. */
export function chat(t: TestContext) {
  const f = sideFixture(t)
  const seen: Row[] = []
  let open = 0
  let most = 0
  let hold: Promise<void> | undefined
  bindDiagnostics(async (_, args) => {
    seen.push(args as Row)
    most = Math.max(most, ++open)
    await hold
    open--
    return { outcome: 'limited', summary: 'A window is already open.' }
  })
  t.after(() =>
    bindDiagnostics(async () => {
      throw Error('unbound')
    }),
  )
  const say = (text: string) =>
    f.p.message(f.thread, text, false, undefined, false, undefined, undefined, undefined, {
      ...signed,
      requestKey: 'key/' + text,
    })
  return Object.assign(f, {
    seen,
    say,
    most: () => most,
    holding(until: Promise<void> | undefined) {
      hold = until
    },
    async fork(goal = 'The importer is fixed') {
      say(asked + '. ' + goal)
      let id = ''
      await f.run(async (call) => {
        const started = await call('work.side', { action: 'start', goal })
        assert.equal(started.outcome, 'ok', started.summary)
        id = started.data.id
        return ''
      })
      return id
    },
  })
}
/** A step of the session and one of its main chat, at the same time. */
export const together = (f: ReturnType<typeof chat>, side: Step, main: Step) => {
  const step: Step = (call, prompt, c, images) => (c.side === 'side' ? side : main)(call, prompt, c, images)
  return Promise.all([f.run(step), f.run(step)])
}
export const signal = () => Promise.withResolvers<void>()
export const refusedFor = (result: Row, who: RegExp) => {
  assert.equal(result.outcome, 'conflict', result.summary)
  assert.match(result.summary, who)
}
