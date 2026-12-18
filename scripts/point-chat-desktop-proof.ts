import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron, expect } from '@playwright/test'
import { chiefChat, setupCommandCenter } from '../runtime/command-center.ts'
import { Pack } from '../runtime/store.ts'

const dir = mkdtempSync(join(tmpdir(), 'wolfpack-point-chat-proof-'))
const helper = resolve('.build/native/desktop-app')
const fixturePath = join(dir, 'Point Chat Fixture')
const evidence = process.env.WOLFPACK_POINT_EVIDENCE
if (evidence) mkdirSync(evidence, { recursive: true })
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
let fixture: ReturnType<typeof spawn> | undefined
try {
  const access = JSON.parse(execFileSync(helper, ['access'], { encoding: 'utf8' }))
  assert.equal(access.allowed, true, 'The native helper needs Accessibility permission')
  assert.equal(access.screenRecording, true, 'The region picker needs Screen Recording permission')
  execFileSync('xcrun', ['swiftc', 'tests/fixtures/point-chat.swift', '-o', fixturePath])
  fixture = spawn(fixturePath, { stdio: ['pipe', 'pipe', 'inherit'] })
  const lines = createInterface({ input: fixture.stdout! })[Symbol.asyncIterator]()
  assert.equal((await lines.next()).value, 'Ready')
  async function front() {
    fixture!.stdin!.write('front\n')
    const line = await lines.next()
    assert(!line.done)
    const [x, y] = line.value.split(' ').map(Number)
    assert(Number.isFinite(x) && Number.isFinite(y))
    await delay(250)
    return [x, y]
  }
  const profile = join(dir, 'profile')
  const base = join(profile, 'packs')
  const p = new Pack(base, randomUUID(), 'Point routing proof')
  const binding = { provider: 'ollama', model: 'fixture' } as const
  const anvil = p.agent('Anvil', 'Engineering', 'A', binding)
  const tally = p.agent('Tally', 'Intake', 'T', binding)
  const remembered = p.one('select owner from threads where id=?', tally).owner
  const chiefPack = setupCommandCenter(base, new Set([p]))
  const chief = chiefChat(chiefPack)!
  const dbPaths = [p, chiefPack].map(pack => join(pack.dir, 'state.sqlite'))
  for (const pack of [p, chiefPack]) {
    pack.run('update pack set paused=1')
    pack.db.close()
  }
  app = await _electron.launch({
    args: [resolve('.')],
    env: { HOME: process.env.HOME!, PATH: process.env.PATH!, WOLFPACK_PROFILE: profile,
      WOLFPACK_NODE: process.execPath, WOLFPACK_TEST_WINDOW: 'hidden' },
  })
  const page = await app.firstWindow()
  await page.evaluate(([pack, member]) => localStorage.setItem('quick-agent:' + pack, member), [p.id, remembered])
  await page.reload()
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  const panel = page.getByRole('region', { name: 'Point & Chat', exact: true })
  const recipient = panel.getByRole('combobox', { name: 'Choose agent' })
  const send = panel.getByRole('button', { name: 'Send', exact: true })
  const attach = page.getByRole('button', { name: 'Attach and chat actions' })
  const read = (index: number, sql: string, value?: string) => {
    const db = new DatabaseSync(dbPaths[index], { readOnly: true })
    try { return value === undefined ? db.prepare(sql).all() : db.prepare(sql).all(value) }
    finally { db.close() }
  }
  const uploadCount = (index: number) => read(index, "select id from events where kind='upload'").length
  function childPid(match: RegExp) {
    for (const row of execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).split('\n')) {
      const [, pid, parent, command] = row.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/) ?? []
      if (Number(parent) === app!.process().pid && command && match.test(command)) return Number(pid)
    }
  }
  const pointProcess = /\/desktop-app point$/
  const regionProcess = /\/usr\/sbin\/screencapture -i -s -x /
  async function start(mode: 'Point & Chat' | 'Select Screen Region…') {
    await attach.click()
    const control = page.getByRole('button', { name: mode, exact: true })
    await expect(control).toBeVisible()
    // Put the dedicated fixture in front without refocusing Electron on dispatch.
    const at = await front()
    await control.evaluate(el => (el as HTMLButtonElement).click())
    await expect.poll(() => Boolean(childPid(mode === 'Point & Chat' ? pointProcess : regionProcess))).toBe(true)
    await delay(500)
    return at
  }
  function input(action: string, coords: number[] = []) {
    execFileSync(fixturePath, [action, ...coords.map(String)])
  }
  async function pointAt(coords: number[]) {
    await expect.poll(async () => {
      const pid = childPid(pointProcess)
      if (!pid) return 'selected'
      try {
        execFileSync(fixturePath, ['ready', ...coords.map(String), String(pid), String(fixture!.pid), String(app!.process().pid)], { stdio: 'pipe' })
      } catch (error) { return String(error) }
      // A nonactivating panel can take the first click to become key. Never
      // retry unless the helper still owns the top window at the fixture point.
      input('select', coords)
      await delay(350)
      return childPid(pointProcess) ? 'Picker still open' : 'selected'
    }).toBe('selected')
  }
  async function confirm(name: string, caption: string, index: number, thread: string, fileName: string) {
    await expect(recipient.locator('option:checked')).toHaveText(name)
    const preview = fileName.endsWith('.txt')
      ? panel.getByText('Fixture key 8', { exact: false })
      : panel.getByRole('img', { name: 'Selected screen region', exact: true })
    await expect(preview).toBeVisible()
    const shown = fileName.endsWith('.png') ? await preview.getAttribute('src') : undefined
    const before = uploadCount(index)
    await panel.getByRole('textbox', { name: 'Quick message' }).fill(caption)
    assert.equal(uploadCount(index), before, 'Draft must not upload before Send')
    if (evidence) await panel.screenshot({ path: join(evidence, `${name.toLowerCase()}-draft.png`) })
    await send.click()
    await expect(composer).toHaveAttribute('data-thread', thread)
    await expect(page.locator('.transcript').getByText(caption, { exact: true })).toBeVisible()
    const rows = read(index, `select u.id,u.thread,t.state,th.owner as member,t.owner,f.bytes,
        json_extract(u.body,'$.files[0].name') as filename
      from events u join events c on c.id=json_extract(u.body,'$.captionEvent')
      join tasks t on t.id=c.task join threads th on th.id=u.thread
      join chat_file_bytes f on f.hash=json_extract(u.body,'$.files[0].hash')
      where u.kind='upload' and t.thread=u.thread and json_extract(c.body,'$.text')=?`, caption)
    assert.equal(rows.length, 1)
    const row = rows[0]
    assert.equal(row.thread, thread)
    assert.equal(row.owner, row.member)
    assert.equal(row.state, 'queued')
    assert.equal(row.filename, fileName)
    const bytes = Buffer.from(row.bytes as Uint8Array)
    if (fileName.endsWith('.txt')) {
      const item = JSON.parse(bytes.toString())
      assert.equal(item.label, 'Fixture key 8')
      assert.equal(item.role, 'AXButton')
    } else {
      assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
      assert.equal('data:image/png;base64,' + bytes.toString('base64'), shown)
    }
    assert.equal(uploadCount(index), before + 1)
    console.log(`PASS ${name}: ${fileName} received once, Pack ${index === 0 ? p.id : chiefPack.id}, thread ${thread}, upload ${row.id}`)
  }

  await page.getByRole('button', { name: 'Chat with Anvil', exact: true }).click()
  await expect(composer).toHaveAttribute('data-thread', anvil)
  await start('Point & Chat')
  // Invoking Point & Chat again cancels the existing native helper.
  await page.evaluate(() => (window as any).wolfpack.command('pointChat'))
  await expect.poll(() => childPid(pointProcess)).toBeUndefined()
  await expect(panel).toHaveCount(0)
  assert.equal(uploadCount(0), 0)

  const at = await start('Point & Chat')
  await page.getByRole('button', { name: 'Chat with Tally', exact: true }).evaluate(el => (el as HTMLElement).click())
  await expect(composer).toHaveAttribute('data-thread', tally)
  await pointAt(at)
  await confirm('Anvil', 'Native selection after navigation', 0, anvil, 'Desktop selection.txt')

  await pointAt(await start('Point & Chat'))
  await expect(panel.getByText('Fixture key 8', { exact: false })).toBeVisible()
  await panel.getByRole('button', { name: 'Close quick agent' }).click()
  await expect(panel).toHaveCount(0)
  assert.equal(uploadCount(0), 1)

  const [x, y] = await start('Select Screen Region…')
  input('drag', [x - 55, y - 28, x + 55, y + 28])
  await expect(recipient.locator('option:checked')).toHaveText('Anvil')
  await recipient.selectOption({ label: 'Tally' })
  await panel.getByRole('button', { name: /Screen selection/ }).first().click()
  await expect(panel.getByRole('img', { name: 'Full selected screen region' })).toBeVisible()
  await confirm('Tally', 'Region with explicit switch', 0, tally, 'Screen selection.png')
  assert.equal(await page.evaluate(pack => localStorage.getItem('quick-agent:' + pack), p.id), remembered)

  // A launch without a contextual thread must not reuse the remembered recipient.
  const globalAt = await front()
  await page.evaluate(() => { void (window as any).wolfpack.command('pointChat') })
  await expect.poll(() => Boolean(childPid(pointProcess))).toBe(true)
  await delay(500)
  await pointAt(globalAt)
  await expect(recipient.locator('option:checked')).toHaveText('Choose an agent')
  await expect(send).toBeDisabled()
  await recipient.selectOption({ label: 'Anvil' })
  assert.equal(await page.evaluate(pack => localStorage.getItem('quick-agent:' + pack), p.id), remembered)
  await panel.getByRole('textbox', { name: 'Quick message' }).press('Escape')
  await expect(panel).toHaveCount(0)
  assert.equal(uploadCount(0), 2)

  await page.getByRole('button', { name: 'Command Center', exact: true }).click()
  await page.getByRole('button', { name: 'Chat with Chief', exact: true }).click()
  await expect(composer).toHaveAttribute('data-thread', chief.thread)
  const chiefAt = await start('Point & Chat')
  const packRail = page.getByRole('navigation', { name: 'Packs', exact: true })
  await packRail.getByRole('button', { name: 'Point routing proof', exact: true }).evaluate(el => (el as HTMLElement).click())
  await expect(composer).toHaveCount(0)
  await pointAt(chiefAt)
  await confirm('Chief', 'Chief native selection', 1, chief.thread, 'Desktop selection.txt')
  assert.equal(read(1, 'select task from chief_requests').length, 1)
  console.log('PASS native cancel, draft close and unbound picker made no deliveries; stored recipient was unchanged')
} finally {
  await app?.close()
  fixture?.kill()
  rmSync(dir, { recursive: true, force: true })
}
