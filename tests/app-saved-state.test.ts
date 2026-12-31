import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { build } from '../runtime/apps/compiler.ts'
import { appsCommand } from '../runtime/apps/runtime.ts'

for (const withFeed of [false, true])
  test(
    withFeed
      ? 'an app with a feed keeps its original save limit'
      : 'a state-only app can keep earlier results, retry a write, and reject oversize saves atomically',
    async (t) => {
      const dir = mkdtempSync(join(tmpdir(), 'wp-results-'))
      const p = new Pack(dir, randomUUID(), 'Demo')
      t.after(() => {
        p.db.close()
        rmSync(dir, { recursive: true, force: true })
      })
      const thread = p.agent('Lab', 'Keep results', 'L', { provider: 'ollama', model: 'fixture' })
      const member = p.one('select owner from threads where id=?', thread).owner
      const app = 'result-book'
      const { pkg, bundle, compiled, preview, version } = await build({
        api: 1,
        id: app,
        title: 'Results',
        description: 'Save results',
        capabilities: withFeed ? ['state', 'gallery'] : ['state'],
        fixtures: [],
        ui: 'function View(){return <div>Results</div>}',
        initialState: { text: '' },
        stateSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
        tools: [
          {
            name: 'append',
            visibility: 'both',
            writes: true,
            description: 'Append one result',
            input: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
            output: { type: 'integer' },
            code: 'function handle({state},input){const text=state.text+input.text;return {state:{text},value:text.length}}',
          },
        ],
        tests: [{ tool: 'append', input: { text: 'one' }, expected: 3 }],
      })
      p.run('insert into apps values(?,?,?,?)', app, pkg.title, member, thread)
      p.run(
        'insert into app_versions values(?,?,?,?,?,?,?)',
        version,
        app,
        JSON.stringify(pkg),
        bundle,
        JSON.stringify(compiled),
        preview,
        Date.now(),
      )
      const initial = 'x'.repeat(60743 - Buffer.byteLength(JSON.stringify(pkg.initialState)))
      p.run(
        'insert into app_installs(app,version,grants,state) values(?,?,?,?)',
        app,
        version,
        JSON.stringify(pkg.capabilities),
        JSON.stringify({ text: initial }),
      )
      const { token } = await appsCommand(p, 'appsOpen', { thread, app })

      const append = (text: string, requestId = randomUUID()) =>
        appsCommand(p, 'appsCall', {
          thread,
          token,
          method: 'invoke',
          args: { tool: 'append', input: { text }, requestId },
        })
      const saved = () => p.one('select state,revision from app_installs where app=?', app)
      const key = randomUUID()
      const extra = 'a'.repeat(10000)
      if (withFeed) {
        const before = saved()
        await assert.rejects(append(extra, key), /size limit/)
        assert.deepEqual(saved(), before)
        return
      }
      await append(extra, key)
      await append(extra, key)
      assert.equal(JSON.parse(saved().state).text, initial + extra)
      assert.equal(saved().revision, 1)
      for (let i = 0; i < 5; i++) await append(extra)
      await append('é'.repeat(3628) + 'x')
      const last = saved()
      assert.equal(Buffer.byteLength(last.state), 128000)
      await assert.rejects(append('x'), /size limit/)
      assert.deepEqual(saved(), last)
    },
  )
