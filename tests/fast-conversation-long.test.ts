import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Pack } from '../runtime/store.ts'
import { conversationTasks, trackConversationWork } from '../runtime/conversation-work.ts'
import { acceptConversationMessage, FastConversation } from '../runtime/fast-conversation.ts'
import { Engine } from '../runtime/engine.ts'
import { binding, until, workerReply } from './fixtures/fast-conversation.ts'

const firstRequest = 'Investigate why the onboarding wizard resets.'

test(
  'the owner gets a useful reply during a two-minute execution attempt',
  {
    skip: process.env.WOLFPACK_TWO_MINUTE_PROOF !== '1',
  },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'wolfpack-two-minute-proof-'))
    const p = new Pack(dir, uuid())
    const packs = new Set([p])
    const engine = new Engine(packs, async () =>
      workerReply('Investigation complete. The fixture reset on the sixth answer.'),
    )
    const fast = new FastConversation(
      packs,
      async () => {
        throw Error('Unexpected provider call')
      },
      () => {},
      async () => ({
        text: JSON.stringify({
          action: 'reply',
          text: 'The reset investigation is still running.',
        }),
      }),
    )
    try {
      const thread = p.agent('Scout', 'Investigator', 'S', binding)
      p.tx(() => {
        const task = p.message(thread, firstRequest)
        trackConversationWork(p, thread, task, firstRequest)
      })
      const active = p.tx(() => p.claim())!
      const start = performance.now()
      const worker = new AbortController()
      const gated = (async () => {
        await delay(120000, undefined, { signal: worker.signal })
        await engine.run(p, active, worker)
      })()
      try {
        p.tx(() => acceptConversationMessage(p, thread, uuid(), 'Is the investigation still running?', {}))
        fast.tick()
        await until(
          async () =>
            p.rows("select 1 from events where json_extract(body,'$.text')='The reset investigation is still running.'")
              .length > 0,
        )
        assert.equal(conversationTasks(p, thread)[0].state, 'running')
        t.diagnostic('Useful response arrived ' + Math.round(performance.now() - start) + ' ms into the attempt')
        await gated
        assert.equal(conversationTasks(p, thread)[0].state, 'completed')
        assert(conversationTasks(p, thread)[0].result)
        assert(performance.now() - start >= 120000)
      } finally {
        worker.abort()
        await gated.catch(() => {})
      }
    } finally {
      fast.stop()
      p.db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  },
)
