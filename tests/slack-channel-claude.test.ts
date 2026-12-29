import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Engine } from '../runtime/engine.ts'
import { slackChannelMessage, slackChannelReplies } from '../runtime/slack-channel.ts'
import { Pack } from '../runtime/store.ts'
import type { Row } from '../runtime/toolkit/contracts.ts'
import { approved, readPlainly, verdict } from './fixtures/owner-reader.ts'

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

test(
  'a refused Slack review adds one question to the reply, and the owner’s yes reaches the GitHub publisher',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'wolfpack-slack-channel-pr-'))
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
    const bin = join(dir, '.local', 'bin')
    mkdirSync(bin, { recursive: true })
    const call = JSON.stringify({
      action: 'review',
      verdict: 'changes',
      target: 'https://github.com/example/project/pull/42',
      revision: 'a'.repeat(40),
      body: 'Verified findings',
    })
    writeFileSync(
      join(bin, 'fake.mjs'),
      `
    import { existsSync, readFileSync, writeFileSync } from 'node:fs'
    readFileSync(0,'utf8')
    const turn = ${JSON.stringify(join(dir, 'called'))}, first = !existsSync(turn)
    writeFileSync(turn,'')
    console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,result:'Done.',
      structured_output:first ? {reply:'',tool:'github.issue_update',arguments:${JSON.stringify(call)}}
        : {reply:'Done.',tool:'',arguments:''}}))`,
    )
    writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec '${process.execPath}' '${join(bin, 'fake.mjs')}' "$@"\n`, {
      mode: 0o700,
    })
    process.env.HOME = dir
    process.env.WOLFPACK_EXPERIMENT_NATIVE_CLAUDE = '0'
    let posts = 0
    const url = 'https://github.com/example/project/pull/42'
    const pull = {
      html_url: url,
      state: 'open',
      updated_at: '2026-12-17T18:00:00Z',
      title: 'Fixture',
      pull_request: {},
      head: { sha: 'a'.repeat(40) },
      base: { sha: 'b'.repeat(40), ref: 'main' },
    }
    t.mock.method(globalThis, 'fetch', async (input: URL, init: RequestInit) => {
      const path = new URL(input).pathname
      if (path === '/app') return Response.json({ id: 1, slug: 'hathbot-fixture' })
      if (path === '/app/installations/2/access_tokens')
        return Response.json({
          token: 'fixture-token',
          repositories: [{ id: 3, full_name: 'example/project' }],
          permissions: { issues: 'write', pull_requests: 'write' },
        })
      if (init.method !== 'POST') return Response.json(pull)
      posts++
      return Response.json({
        id: 70,
        html_url: url + '#pullrequestreview-70',
        user: { login: 'hathbot-fixture[bot]' },
        state: 'COMMENTED',
        commit_id: pull.head.sha,
      })
    })
    const thread = p.agent('HathBot', 'Fixture', 'H', { provider: 'claude-code', model: 'sonnet' })
    mkdirSync(join(dir, 'server'))
    const github = { appId: 1, installationId: 2, repositoryId: 3, slug: 'hathbot-fixture' }
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    writeFileSync(join(dir, 'server', 'slack-github-app.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }), {
      mode: 0o600,
    })
    writeFileSync(
      join(dir, 'server', 'slack.json'),
      JSON.stringify({ team: 'T123', pack: p.id, thread, channel: { ...channel, github } }),
      { mode: 0o600 },
    )
    const engine = new Engine(new Set([p]), async () => assert.fail('Claude Code does not use the provider broker'))
    const db = new DatabaseSync(join(dir, 'server', 'server.sqlite'))
    db.exec(
      "create table slack_owners(team text primary key,user text not null); insert into slack_owners values('T123','U234')",
    )
    db.close()
    readPlainly(p, (said) => {
      const last = said.at(-1)!
      return last.text === 'yep' && last.asked ? approved('yep') : verdict('unclear')
    })
    // Reading the changes happens before the approval, so this run has already read them.
    const read = (task: Row) =>
      p.run(
        `insert into kit_receipts values(?,?,?,'slack-review-diff/https://github.com/example/project/pull/42','fixture','slack-review-diff',?)`,
        task.owner,
        task.thread,
        task.root,
        JSON.stringify({ head: 'a'.repeat(40), base: 'b'.repeat(40), page: 0, offset: 0 }),
      )
    const refusal = async (text: string) => {
      const root = '130.456'
      rmSync(join(dir, 'called'), { force: true })
      const scope = { team: 'T123', thread, channel: channel.id, root, user: 'U234', app: channel.app }
      slackChannelMessage(p, scope, randomUUID(), text)
      const task = p.claim()!
      read(task)
      await engine.run(p, task, new AbortController())
      assert.equal(p.one('select state from tasks where id=?', task.id).state, 'completed')
      return p
        .rows(
          `select f.detail from toolkit_failures f join kit_activity k on k.id=f.invocation
            where k.root=? and k.tool='github.issue_update'`,
          task.root,
        )
        .map((row) => String(row.detail))
        .join()
    }
    const answer = () =>
      p
        .rows("select body from events where author!='system' and kind='text' order by rowid")
        .map((row) => JSON.parse(row.body))
        .at(-1)
    assert.match(await refusal('take a look at 42'), /adds this question/)
    assert.match(
      answer().text,
      /^Done\.\n\nI could not tell .* Should I post my review on \S+\/pull\/42 at commit aaaaaaaaaaaa\?/,
    )
    assert.equal(posts, 0)
    assert.doesNotMatch(await refusal('yep'), /adds this question/)
    assert.equal(posts, 1)
    assert.equal(answer().text, 'Done.')
  },
)
