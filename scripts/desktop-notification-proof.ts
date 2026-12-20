// Exercise background delivery and navigation in two disposable Packs. --native
// sends two wolf banners, a missing portrait, and a general test to macOS. Run
// without --native for the independent synthetic routing checks.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { developmentElectron } from './mac-bundle.ts'

const profile = mkdtempSync(join(tmpdir(), 'wolfpack-notifications-'))
function fixture(name: string, agent: string, color: 'jade' | 'coral') {
  const p = new Pack(join(profile, 'packs'), randomUUID(), name)
  const thread = p.agent(agent, 'Desktop engineering', agent[0], { provider: 'ollama', model: 'fixture' })
  const { owner } = p.one('select owner from threads where id=?', thread)
  p.run('update agents set color=? where id=?', color, owner)
  p.event(thread, null, owner, 'text', { text: 'Existing conversation.' })
  p.run('update pack set paused=1')
  const db=p.db
  return { id: p.id, thread, db, owner,
    question(answers?: string[]) {
      return p.tx(()=>{
        const binding={provider:'ollama',model:'fixture'} as const
        const reviewer=p.agent(answers ? 'Scout Two' : 'Scout','QA','S',binding)
        const developer=p.agent(answers ? 'Builder Two' : 'Builder','Engineering','B',binding)
        const lead=p.message(thread,'Verify the release candidate.')
        const row=(id:string)=>p.one('select * from tasks where id=?',id)
        const event=p.one("select id from events where task=? and author='owner'",lead).id
        const scout=p.consult(row(lead),p.one('select owner from threads where id=?',reviewer).owner,event,'Verify the release candidate.','Check the desktop.')
        const rivet=p.consult(row(scout),p.one('select owner from threads where id=?',developer).owner,event,'Identify the build.','Return its revision.')
        p.run("update tasks set state='waiting_for_teammate' where id in (?,?)",lead,scout)
        p.run("update tasks set state='waiting_for_input' where id=?",rivet)
        const question = answers ? 'Which available candidate should Scout test?' : 'Which release candidate should Scout test?'
        const card=p.askOwner(row(rivet), question, answers, 'Scout will run the desktop checks.',
          answers ? '**Both release candidates are available.** The latest one includes the sidebar fix.' : undefined)
        return {card,rivet}
      })
    },
    reply(text: string, author = owner) {
      db.prepare('insert into events values(?,?,null,?,?,?,?)').run(randomUUID(), thread, author, 'text', JSON.stringify({ text }), Date.now())
    },
  }
}
const first = fixture('Desktop team', 'Rivet', 'jade'), other = fixture('Workshop fixture', 'Dexter', 'coral')
const app = await _electron.launch({
  ...(process.env.WOLFPACK_APP ? { executablePath: join(process.env.WOLFPACK_APP, 'Contents/MacOS/Electron'), args: [] } : { executablePath: developmentElectron(), args: [resolve('.')] }),
  env: {
  ...process.env, WOLFPACK_PROFILE: profile, WOLFPACK_NODE: process.execPath,
  WOLFPACK_TEST_WINDOW: 'hidden', WOLFPACK_TEST_NOTIFICATIONS: '1',
} })
try {
  let page = await app.firstWindow()
  await page.evaluate(id => localStorage.setItem('pack', id), first.id)
  await page.reload()
  await expect(page.locator('#pack-toggle')).toHaveAttribute('data-pack', first.id)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  async function settings() {
    await button('Pack menu').click()
    await button('Pack settings').click()
  }
  async function switchPack(name: string, id: string) {
    await button('Command Center').click()
    await page.getByRole('region', {name:'Packs'}).getByRole('button', {name, exact:true}).click()
    await expect(page.locator('#pack-toggle')).toHaveAttribute('data-pack', id)
  }
  if (process.argv.includes('--native')) {
    const prefix = 'wolfpack-' + createHash('sha256').update(profile).digest('hex').slice(0, 16) + '/'
    await app.evaluate(({ Notification }) => {
      const shown: {groupId:string,body:string}[] = []
      const display = Notification.prototype.show
      Object.assign(globalThis, { nativeShown: shown })
      Notification.prototype.show = function () {
        this.once('show', () => shown.push({groupId:this.groupId,body:this.body}))
        display.call(this)
      }
    })
    async function waitForNotice(group: string, body: string) {
      await expect.poll(() => app.evaluate((_, [group, body]) =>
        (globalThis as any).nativeShown.some((n: {groupId:string,body:string}) => n.groupId === group && n.body === body),
        [prefix + group, body]), { timeout: 20000 }).toBe(true)
    }
    await page.locator('#chat-sidebar').getByRole('button', {name:'Chat with Rivet', exact:true}).click()
    other.reply('Native sender check: Dexter.')
    await waitForNotice(other.id + '/' + other.thread, 'Native sender check: Dexter.')
    await switchPack('Workshop fixture', other.id)
    await page.locator('#chat-sidebar').getByRole('button', {name:'Chat with Dexter', exact:true}).click()
    first.reply('Native sender check: Rivet.')
    await waitForNotice(first.id + '/' + first.thread, 'Native sender check: Rivet.')
    // Simulate an unavailable portrait on the same origin after a successful face.
    // active_agents derives portrait_index from rowid - 1; keep the member ID intact.
    const { rowid } = first.db.prepare('select rowid from agents where id=?').get(first.owner)!
    first.db.prepare('update agents set rowid=0 where id=?').run(first.owner)
    try {
      first.reply('Native sender check: missing portrait.')
      await waitForNotice(first.id + '/' + first.thread, 'Native sender check: missing portrait.')
    } finally {
      first.db.prepare('update agents set rowid=? where id=?').run(rowid, first.owner)
    }
    await settings()
    await button('Send test').click()
    await expect(page.getByText('Test notification sent.', { exact: true })).toBeVisible({ timeout: 20000 })
    await waitForNotice('test', 'Your agents can send you desktop notifications.')
    console.log('The native scheduling callbacks confirmed both wolves, the missing portrait case, and the general test. Visually confirm the receiving banners separately.')
    console.log('In a provisioned build, Dexter and Rivet should match their app faces on the left with the small app badge. No banner should contain a right-side wolf attachment. Unprovisioned builds use the app icon.')
    if (process.stdin.isTTY) {
      const { createInterface } = await import('node:readline/promises')
      const prompt = createInterface({ input: process.stdin, output: process.stdout })
      try { await prompt.question('Press Enter after inspecting Notification Center. ') }
      finally { prompt.close() }
    }
    await app.evaluate(async ({ Notification }, prefix) => {
      for (const notice of await Notification.getHistory()) {
        if (notice.id.startsWith(prefix)) Notification.remove(notice.id)
      }
    }, prefix)
  } else {
    await app.evaluate(({ Notification }) => {
      const banners: Electron.Notification[] = []
      Object.assign(globalThis, { banners })
      Notification.prototype.show = function () {
        banners.push(this)
        this.emit('show', {})
      }
    })
    const banners = () => app.evaluate(() => (globalThis as any).banners.map((n: Electron.Notification) => ({ title: n.title, body: n.body })))
    const click = () => app.evaluate(() => (globalThis as any).banners.at(-1).emit('click', {}))
    first.reply('Owner request', 'owner')
    other.reply('**The repair passed.** [See results](https://example.com/result)')
    await expect.poll(banners).toEqual([{ title: 'Dexter · Workshop fixture', body: 'The repair passed. See results' }])
    await click()
    await expect(page.locator('#pack-toggle')).toHaveAttribute('data-pack', other.id)
    await expect(page.locator('.transcript').getByText('The repair passed.', { exact: true })).toBeVisible()
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isFocused() ?? false)).toBe(true)
    other.reply('Follow-up while you are reading.')
    await expect(page.locator('.transcript').getByText('Follow-up while you are reading.', { exact: true })).toBeVisible()
    first.reply('Background reply while reading Dexter.')
    await expect.poll(banners).toEqual([
      { title: 'Dexter · Workshop fixture', body: 'The repair passed. See results' },
      { title: 'Rivet · Desktop team', body: 'Background reply while reading Dexter.' },
    ])
    await settings()
    const toggle = page.getByRole('checkbox', { name: /Notify me about agent messages/ })
    const notificationPreference = () => page.evaluate(() => window.wolfpack.command('desktopNotifications'))
    await expect(toggle).toBeChecked()
    await toggle.uncheck()
    await expect.poll(notificationPreference).toBe(false)
    first.reply('Muted reply')
    // Wait beyond the runtime delivery tick, then make sure the preference survives reload.
    await new Promise(r => setTimeout(r, 2000))
    await page.reload()
    await settings()
    await expect(toggle).not.toBeChecked()
    assert.equal((await banners()).length, 2)
    await toggle.check()
    await expect.poll(notificationPreference).toBe(true)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    first.reply('The build is ready.')
    await expect.poll(banners).toHaveLength(3)
    const reopened = app.waitForEvent('window')
    await click()
    page = await reopened
    await expect(page.locator('#pack-toggle')).toHaveAttribute('data-pack', first.id)
    await expect(page.locator('.transcript').getByText('The build is ready.', { exact: true })).toBeVisible()
    const {card,rivet}=other.question()
    await expect.poll(banners).toHaveLength(4)
    await click()
    await expect(page.locator('#pack-toggle')).toHaveAttribute('data-pack',other.id)
    await expect(page.getByText('Which release candidate should Scout test?',{exact:true})).toBeVisible()
    const handoff = page.getByRole('region', {name: /^Handoff from/})
    await handoff.getByRole('button', {name: 'Reply with a detail'}).click()
    await handoff.getByRole('textbox').fill('Candidate seven')
    await handoff.getByRole('button', {name: 'Not now'}).click()
    assert.equal(other.db.prepare('select state from cards where id=?').get(card)?.state, 'pending')
    await handoff.getByRole('button', {name: 'Reopen question'}).click()
    await expect(handoff.getByRole('textbox')).toHaveValue('Candidate seven')
    await handoff.getByRole('button', {name: 'Send reply'}).click()
    await expect.poll(()=>other.db.prepare('select state from tasks where id=?').get(rivet)?.state).toBe('queued')
    assert.equal(other.db.prepare("select json_extract(answer,'$.answer') answer from cards where id=?").get(card)?.answer,'Candidate seven')
    const choices = ['Test the latest candidate', 'Test the previous candidate']
    const choice = other.question(choices)
    const decision = page.getByRole('region', {name: /^Handoff from/}).filter({hasText:'Which available candidate'})
    await expect(decision.getByText('Both release candidates are available.', {exact:true})).toBeVisible()
    await expect(decision.getByRole('group', {name:'Suggested answers'}).getByRole('button')).toHaveCount(2)
    await decision.getByRole('button', { name: choices[0] }).click()
    await expect.poll(() => other.db.prepare('select state from tasks where id=?').get(choice.rivet)?.state).toBe('queued')
    assert.equal(other.db.prepare("select json_extract(answer,'$.answer') answer from cards where id=?").get(choice.card)?.answer, choices[0])
    console.log('Nested teammate handoffs preserved the typed draft and resumed the originating task after either a reply or one click.')
    console.log('Fresh replies, cross-Pack clicks, focused-chat suppression, saved mute and closed-window activation passed.')
  }
} finally {
  await app.close()
  first.db.close()
  other.db.close()
  rmSync(profile, { recursive: true, force: true })
}
