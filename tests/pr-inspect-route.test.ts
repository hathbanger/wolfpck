import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { access, ownerPrincipal } from '../runtime/toolkit/host.ts'
import { updateIssue } from '../runtime/toolkit/issue-update.ts'
import { KitError } from '../runtime/toolkit/contracts.ts'

test('inspect uses the canonical PR read and respects a refused PR read', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wp-pr-inspect-'))
  const p = new Pack(join(dir, 'packs'), randomUUID(), 'PR inspect')
  try {
    const thread = p.agent('Reviewer', 'Review', 'R', { provider: 'ollama', model: 'fixture' })
    const c = ownerPrincipal(p, p.one('select owner from threads where id=?', thread).owner)
    const url = 'https://github.com/example/project/pull/'
    const head = 'a'.repeat(40)
    const routes: string[] = []
    const inspect = (number: number) =>
      updateIssue(
        p,
        c,
        { action: 'inspect', target: url + number },
        AbortSignal.timeout(5000),
        new Set(),
        () => access(p, c, 'github.issue_update'),
        async () =>
          async (route, method = 'GET') => {
            routes.push(method + ' ' + route)
            if (route !== 'pulls/17') throw new KitError('denied', 'Fixture refused access.')
            return {
              html_url: url + '17',
              state: 'open',
              comments: 0,
              review_comments: 0,
              head: { sha: head },
              base: { ref: 'main' },
            }
          },
      )
    assert.equal((await inspect(17)).revision, head)
    await assert.rejects(inspect(18), { outcome: 'denied' })
    assert.deepEqual(routes, ['GET pulls/17', 'GET pulls/18'])
  } finally {
    p.db.close()
    await rm(dir, { recursive: true, force: true })
  }
})
