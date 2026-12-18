import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron, expect } from '@playwright/test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Pack } from '../runtime/store.ts'
import { connection } from '../runtime/management.ts'
import {
  startIssueBatch,
  syncIssueBatchLiveMessage,
} from '../runtime/issue-batches.ts'

const profile = mkdtempSync(join(tmpdir(), 'wolfpack-live-desktop-'))
const client = new Client({ name: 'Release desk fixture', version: '1' })
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
try {
  const p = new Pack(join(profile, 'packs'), randomUUID(), 'Live Pack proof')
  const pack = p.id
  const binding = { provider: 'ollama', model: 'fixture' } as const
  const thread = p.agent('Tally', 'Triage', 'T', binding)
  const bolt = p.agent('Bolt', 'Engineering', 'B', binding)
  const olderBuild = p.tx(() => p.message(bolt, 'Earlier issue build'))
  p.run("update tasks set state='completed' where id=?", olderBuild)
  const text =
    'Close all open GitHub issues one at a time with Bolt. Open PRs against main and merge them.'
  const lead = p.tx(() => p.message(thread, text))
  const issue = 'https://github.com/example/wolfpack/issues/55'
  await startIssueBatch(
    p,
    p.tx(() => p.claim())!,
    new AbortController().signal,
    async () => ({
      total: 1,
      next: null,
      repository: 'example/wolfpack',
      configuredRepository: 'example/wolfpack',
      issues: [{ url: issue, title: 'Fix the scroll control' }],
    }),
  )
  const worker = p.one(
    'select worker from issue_batch_items where batch=?',
    lead,
  ).worker
  const author = p.one('select owner from threads where id=?', bolt).owner
  p.run("update tasks set state='completed' where id=?", worker)
  p.event(bolt, worker, author, 'text', {
    text: 'Detailed runner transcript kept for review.',
  })
  p.run(
    'insert into issue_batch_holds values(?,?,?)',
    lead,
    issue,
    'Runner needs a closer look.',
  )
  const legacy=p.agent('Bolt Build 2','Builder','B',binding)
  const legacyAgent=p.one('select owner from threads where id=?',legacy).owner
  p.run('insert into issue_build_members values(?,?,?)',author,2,legacyAgent)
  const closedIssue = 'https://github.com/example/wolfpack/issues/54'
  p.run('insert into issue_batch_items(batch,url,closed_at) values(?,?,?)',lead,closedIssue,Date.now())
  const recoveringIssue = 'https://github.com/example/wolfpack/issues/56'
  p.run('insert into issue_batch_items(batch,url,worker) values(?,?,?)',lead,recoveringIssue,olderBuild)
  p.run('insert into issue_batch_holds values(?,?,?)',lead,recoveringIssue,'Waiting for Tally.')
  const olderRecovery = p.tx(() => p.message(thread,'Review the older fixture'))
  p.run("update tasks set state='blocked' where id=?",olderRecovery)
  p.run('insert into issue_batch_assists values(?,?,?)',lead,recoveringIssue,olderRecovery)
  const tally = p.one('select owner from threads where id=?',thread).owner
  p.event(thread,lead,tally,'text',{text:'GitHub confirmed issue #54 is closed.',issueBatchWin:true})
  syncIssueBatchLiveMessage(p, lead)
  p.run('update pack set paused=1')
  const grant = connection(p, true)
  p.db.close()

  app = await _electron.launch({
    args: [resolve('.')],
    env: {
      HOME: process.env.HOME!,
      PATH: process.env.PATH!,
      WOLFPACK_PROFILE: profile,
      WOLFPACK_NODE: process.execPath,
      WOLFPACK_TEST_WINDOW: 'hidden',
    },
  })
  const page = await app.firstWindow()
  await expect(page.locator('.transcript').getByText('GitHub confirmed issue #54 is closed.', { exact: true })).toBeVisible({ timeout: 22000 })
  const backlog = page.getByRole('region', { name: 'Issue backlog' })
  const reviewButton = backlog.getByRole('button', {
    name: 'Have Tally handle #55',
  })
  await expect(reviewButton).toBeVisible({ timeout: 22000 })
  const parallelButton=backlog.getByRole('button',{name:'Build up to 30 at once'})
  await parallelButton.click()
  await expect(parallelButton).toBeHidden()
  await expect(backlog.getByText('Runner needs a closer look.')).toBeHidden()
  await backlog.locator('summary').click()
  await expect(backlog.getByText('Runner needs a closer look.')).toBeVisible()
  const sentry = backlog.getByRole('checkbox', { name: 'Sentry', exact: true })
  await expect(sentry).not.toBeChecked()
  await sentry.click()
  await expect(sentry).toBeChecked()
  await sentry.click()
  await expect(sentry).not.toBeChecked()
  await reviewButton.click()
  await expect(backlog.getByRole('button',{name:'Triage review #55'})).toBeVisible()
  await expect(page.getByText(/Unblock the stalled work for/).first()).toBeHidden()
  await expect(page.getByRole('button',{name:'Chat with Bolt Build 2',exact:true})).toHaveCount(0)
  await page.getByRole('button',{name:'Chat with Bolt',exact:true}).click()
  const builds=page.getByRole('region',{name:'Builds',exact:true})
  await expect(builds.getByText('0 of 30 building')).toBeVisible()
  await expect(builds.getByText('Runner needs a closer look.')).toBeHidden()
  await builds.locator('summary').click()
  await expect(builds.getByText('Detailed runner transcript kept for review.')).toBeVisible()
  await builds.getByRole('button',{name:'Open Builders'}).click()
  const panel=page.getByRole('complementary',{name:'Builders'})
  const buildRows=panel.getByRole('list',{name:'Issue builds'}).getByRole('listitem')
  await expect(buildRows.first()).toContainText('Issue #55')
  const activityDb=new DatabaseSync(join(profile,'packs',pack,'state.sqlite'))
  try {
    activityDb.prepare("update tasks set state='running' where id=?").run(olderRecovery)
    await expect(buildRows.first()).toContainText('Issue #56')
  } finally {
    activityDb.close()
  }
  await panel.getByRole('button',{name:/Issue #55.*Bolt.*Builder/}).click()
  await expect(panel.getByText('Detailed runner transcript kept for review.')).toBeVisible()
  await panel.getByRole('textbox',{name:'Ask the builder'}).fill('Which checks ran?')
  await panel.getByRole('button',{name:'Send to builder'}).click()
  await expect(panel.getByText('Which checks ran?')).toBeVisible()
  await panel.getByRole('button',{name:'Output',exact:true}).click()
  await expect(panel.getByText('Captured test and command output will appear here.')).toBeVisible()
  const db=new DatabaseSync(join(profile,'packs',pack,'state.sqlite'))
  try {
    db.prepare("insert into issue_build_output(task,at,stream,line) values(?,?,'stdout',?)").run(worker,Date.now(),'fixture: test output arrived')
  } finally {db.close()}
  await expect(panel.getByLabel('Live build output')).toHaveText('fixture: test output arrived')
  await panel.getByRole('button',{name:'Back to builders'}).click()
  await expect(panel.getByRole('button',{name:/Issue #55/})).toBeVisible()
  await page
    .getByRole('button', { name: 'Chat with Keeper', exact: true })
    .click()
  await expect(
    page.getByRole('region', { name: 'Pack operations' }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Review public skills' }),
  ).toBeVisible()
  const widths=await page.evaluate(()=>({
    operations:document.querySelector('.resident-panel')?.getBoundingClientRect().width ?? 0,
    composer:document.querySelector('.composer')?.getBoundingClientRect().width ?? 0,
  }))
  assert(widths.operations>0 && widths.operations<=widths.composer+1)
  const snapshot = await page.evaluate(
    async (id) => (window as any).wolfpack.command('snapshot', { pack: id }),
    pack,
  )
  assert.equal(snapshot.serialIssues[0].slots,30)
  assert(snapshot.removed.some((member:any)=>member.name==='Bolt Build 2'))
  assert.equal(
    snapshot.agents.filter((agent: any) => agent.name === 'Keeper').length,
    1,
  )

  assert(grant.config)
  await client.connect(
    new StdioClientTransport({
      command: grant.config.command,
      args: grant.config.args,
    }),
  )
  async function call(args: Record<string, unknown>) {
    const result = (await client.callTool({
      name: 'wolfpack_live_message',
      arguments: args,
    })) as { content: { text: string }[]; isError?: boolean }
    assert(!result.isError, result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  const body = {
    title: 'Release desk',
    status: 'working',
    summary: 'Running checks.',
  }
  const published = await call({
    action: 'create',
    requestId: randomUUID(),
    app: 'Release desk',
    thread: snapshot.resident.thread,
    body,
  })
  const node = page.locator('[id="' + published.id + '"]')
  await expect(node.getByText('Running checks.')).toBeVisible()
  const original = await node.elementHandle()
  assert(original)
  await call({
    action: 'update',
    requestId: randomUUID(),
    id: published.id,
    expectedRevision: 1,
    body: {
      ...body,
      status: 'succeeded',
      summary: 'The release checks passed.',
    },
  })
  await expect(node.getByText('The release checks passed.')).toBeVisible()
  assert(
    await original.evaluate(
      (element) =>
        element.isConnected && document.getElementById(element.id) === element,
    ),
  )
  assert.equal(await node.count(), 1)
  await expect(node.getByText('Running checks.')).toHaveCount(0)
  console.log(
    'PASS Builders chat and live output, resident adoption, actionable Tally backlog, and one MCP card updated in place',
  )
} finally {
  await client.close()
  await app?.close()
  rmSync(profile, { recursive: true, force: true })
}
