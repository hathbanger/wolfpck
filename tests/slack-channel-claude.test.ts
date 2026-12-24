import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Engine } from '../runtime/engine.ts'
import { slackChannelMessage, slackChannelReplies } from '../runtime/slack-channel.ts'
import { Pack } from '../runtime/store.ts'

const channel = {
  id: 'C123',
  app: 'A123',
  bot: 'U123',
  repository: 'example/project',
  councils: [],
  access: 'operator' as const,
}

test(
  'a channel request on Claude Code gets the scoped toolkit, and a notes request gets no tools',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'wolfpack-slack-channel-claude-'))
    const p = new Pack(join(dir, 'packs'), randomUUID(), 'Slack test')
    const saved = {
      HOME: process.env.HOME,
      WOLFPACK_EXPERIMENT_NATIVE_CLAUDE: process.env.WOLFPACK_EXPERIMENT_NATIVE_CLAUDE,
    }
    t.after(() => {
      for (const [key, value] of Object.entries(saved))
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      p.db.close()
      rmSync(dir, { recursive: true, force: true })
    })
    const bin = join(dir, '.local', 'bin'),
      log = join(dir, 'calls')
    mkdirSync(bin, { recursive: true })
    writeFileSync(
      join(bin, 'fake.mjs'),
      `
    import { appendFileSync, readFileSync } from 'node:fs'
    const args = process.argv.slice(2), prompt = readFileSync(0,'utf8')
    appendFileSync(${JSON.stringify(log)},JSON.stringify({args,prompt})+'\\n')
    const packet = args.includes('--json-schema')
    console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,result:'Claude notes answer.',
      ...(packet && {structured_output:{reply:'Claude review complete.',tool:'',arguments:''}})}))`,
    )
    writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec '${process.execPath}' '${join(bin, 'fake.mjs')}' "$@"\n`, {
      mode: 0o700,
    })
    process.env.HOME = dir
    process.env.WOLFPACK_EXPERIMENT_NATIVE_CLAUDE = '0'
    const thread = p.agent('HathBot', 'Fixture', 'H', { provider: 'claude-code', model: 'sonnet' })
    const notes = { id: 'C567', name: 'general-strategy' }
    mkdirSync(join(dir, 'server'))
    writeFileSync(
      join(dir, 'server', 'slack.json'),
      JSON.stringify({ team: 'T123', pack: p.id, thread, channel: { ...channel, notes } }),
      { mode: 0o600 },
    )
    p.event(thread, null, 'owner', 'text', { text: 'PRIVATE-OWNER-CONTEXT' })
    const engine = new Engine(new Set([p]), async () => assert.fail('Claude Code does not use the provider broker'))
    const replies = []
    for (const id of [channel.id, notes.id]) {
      const scope = { team: 'T123', thread, channel: id, root: '120.456', user: 'U234', app: channel.app }
      const origin = slackChannelMessage(p, scope, randomUUID(), 'Review the requested pull request.')!
      const task = p.claim()!
      await engine.run(p, task, new AbortController())
      assert.equal(
        p.one('select state from tasks where id=?', task.id).state,
        'completed',
        JSON.stringify(p.rows("select body from events where task=? and kind='error'", task.id)),
      )
      replies.push(...slackChannelReplies(p, scope, [origin]).map((reply) => reply.text))
    }
    assert.deepEqual(replies, ['Claude review complete.', 'Claude notes answer.'])
    const calls = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    assert.equal(calls.length, 2)
    assert.match(calls[0].prompt, /github.issue_update/)
    for (const { prompt } of calls) assert.doesNotMatch(prompt, /PRIVATE-OWNER-CONTEXT|workspace.edit|computer.run/)
    assert.doesNotMatch(calls[1].prompt, /github.issue_update/)
    for (const { args } of calls) {
      assert.equal(args[args.indexOf('--tools') + 1], '')
      for (const flag of ['--restricted', '--strict-mcp-config']) assert.ok(args.includes(flag), flag)
      assert.ok(!args.includes('--mcp-config'))
    }
    assert.equal(p.one("select count(*) n from segments where json_extract(binding,'$.provider')='claude-code'").n, 2)

    const scope = { team: 'T123', thread, channel: channel.id, root: '121.456', user: 'U234', app: channel.app }
    const origin = slackChannelMessage(p, scope, randomUUID(), 'Review the requested pull request.')!
    const task = p.claim()!
    writeFileSync(
      join(bin, 'claude'),
      `#!/bin/sh\nrm '${join(dir, 'server', 'slack.json')}'\nexec '${process.execPath}' '${join(bin, 'fake.mjs')}' "$@"\n`,
      { mode: 0o700 },
    )
    await engine.run(p, task, new AbortController())
    assert.notEqual(p.one('select state from tasks where id=?', task.id).state, 'completed')
    assert.equal(
      p.rows("select 1 from events where task=? and author=? and kind='text'", task.id, task.owner).length,
      0,
    )
    assert.ok(origin)
  },
)
