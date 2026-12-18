import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Pack } from '../runtime/store.ts'
import { startManagement, connection } from '../runtime/management.ts'
import { request } from 'node:http'
test('a stdio MCP client can recruit exactly once into its authorized Pack and loses access at disconnect', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-mcp-'))),
    base = join(root, 'packs')
  const p = new Pack(base, randomUUID(), 'North'),
    other = new Pack(base, randomUUID(), 'South')
  const host = startManagement(base, new Set([p, other]), async () => {}),
    client = new Client({ name: 'test', version: '1' })
  try {
    await once(host, 'listening')
    assert.equal(connection(p).enabled, false)
    const cfg = connection(p, true).config!
    await client.connect(new StdioClientTransport({ ...cfg, stderr: 'ignore' }))
    const catalog = (await client.listTools()).tools
    for (const name of ['wolfpack_team_builder', 'wolfpack_routine']) {
      const schema = catalog.find((t) => t.name === name)!.inputSchema
      assert.ok(schema.properties?.action)
      assert.equal(schema.oneOf, undefined)
    }
    const call = async (name: string, args: Record<string, unknown>) =>
      client.callTool({ name, arguments: args })
    const spec = {
      requestId: randomUUID(),
      name: 'Scout',
      role: 'Investigate outages.',
      specialties: 'Evidence gathering',
      ownership: 'Triage',
      binding: { provider: 'ollama', model: 'test' },
    }
    const first = await call('wolfpack_create_agent', spec)
    assert(!first.isError, JSON.stringify(first.content))
    const repeated = await call('wolfpack_create_agent', spec)
    assert.deepEqual(repeated.content, first.content)
    assert(
      (await call('wolfpack_create_agent', { ...spec, role: 'Different' }))
        .isError,
    )
    assert(
      (await call('wolfpack_create_agent', { ...spec, pack: other.id }))
        .isError,
    )
    const member = p.one("select id from active_agents where name='Scout'").id
    const scheduled = await call('wolfpack_routine', {
      action: 'configure',
      routine: 'github-issue-triage',
      member,
      clock: '09:05',
      zone: 'UTC',
      weekdays: true,
    })
    assert.ok(!scheduled.isError, JSON.stringify(scheduled.content))
    assert.equal(
      p.one("select member from routines where id='github-issue-triage'")
        .member,
      member,
    )
    assert.equal(
      p.rows("select id from routines where id='sentry-pr-triage'").length,
      0,
    )
    assert.ok(
      (
        await call('wolfpack_routine', {
          action: 'pause',
          routine: 'unsupported',
        })
      ).isError,
    )
    const grant = JSON.parse(readFileSync(cfg.args.at(-1)!, 'utf8'))
    const status = await new Promise<number>((ok, fail) => {
      const req = request(
        {
          socketPath: readFileSync(grant.endpoint, 'utf8'),
          path: '/manage',
          method: 'POST',
          headers: { authorization: 'Bearer ' + grant.token },
        },
        (res) => {
          res.resume()
          ok(res.statusCode!)
        },
      )
      req.on('error', fail)
      req.end(
        JSON.stringify({ pack: other.id, tool: 'wolfpack_pack', input: {} }),
      )
    })
    assert.equal(status, 403)
    assert.equal(other.one('select count(*) n from agents').n, 0)
    connection(p, false)
    assert((await call('wolfpack_pack', {})).isError)
  } finally {
    await client.close()
    host.close()
    p.db.close()
    other.db.close()
    rmSync(root, { recursive: true, force: true })
  }
})
