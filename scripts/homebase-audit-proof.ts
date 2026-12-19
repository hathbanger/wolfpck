import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron, expect } from '@playwright/test'
import { saveOwnerInput } from '../runtime/owner-inputs.ts'
import { Pack } from '../runtime/store.ts'
import { createWorkshop } from '../runtime/workshop/workspace.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-auditor-proof-')))
const profile = join(root, 'profile')
const base = join(profile, 'packs')
const checkout = join(root, 'wolfpack-checkout')
const homebase = join(root, 'product-homebase')
mkdirSync(join(checkout, 'runtime'), {recursive:true})
writeFileSync(join(checkout, 'AGENTS.md'), '# Workshop fixture')
writeFileSync(join(checkout, 'runtime/store.ts'), '')
writeFileSync(join(checkout, 'package.json'), '{"name":"wolfpack-desktop"}')
mkdirSync(homebase)
writeFileSync(join(homebase, 'package-lock.json'), '{}')
writeFileSync(join(homebase, 'pnpm-lock.yaml'), 'lockfileVersion: "9.0"')
const source = new Pack(base, randomUUID(), 'Product fixture')
const thread = source.agent('Scout', 'Product engineer', 'S', {provider:'ollama',model:'fixture'})
source.run('update pack_workspace set homebase=?', homebase)
saveOwnerInput(source, {key:'draft:' + thread, value:'Existing draft.'})
const workshop = createWorkshop(base, new Set([source]), checkout)
source.db.close()
workshop.db.close()
const installed = process.env.WOLFPACK_APP
const launch = () => _electron.launch({
  ...(installed ? {executablePath:join(installed, 'Contents/MacOS/Electron'),args:[]} : {args:[resolve('.')]}),
  env: { HOME:process.env.HOME!,PATH:process.env.PATH!,WOLFPACK_PROFILE:profile,WOLFPACK_NODE:process.execPath,WOLFPACK_TEST_WINDOW:'hidden' },
})
let app = await launch()
try {
  let page = await app.firstWindow()
  await page.setViewportSize({width:1100,height:780})
  const button = (name: string) => page.getByRole('button', {name,exact:true})
  const report = () => page.getByRole('region', {name:'Homebase audit results',exact:true})
  const composer = () => page.getByRole('textbox', {name:'Message',exact:true})
  await button('Workshop').click()
  await button('Chat with Sweep').click()
  await expect(button('Chat with Sweep')).toHaveClass(/selected/)
  await expect(report().getByText('1 opportunity', {exact:true})).toBeVisible()
  await expect(report().getByText('Clear', {exact:true})).toBeVisible()
  await expect(composer()).toHaveAttribute('placeholder','Message Sweep…')
  const sidebar = page.getByRole('complementary', {name:'Homebase audit',exact:true})
  await expect(sidebar).toBeVisible()
  const sourceDb = new DatabaseSync(join(base, source.id, 'state.sqlite'))
  try {
    sourceDb.prepare('update pack set name=?').run('Renamed product fixture')
    await expect(report().getByRole('heading', {name:'Renamed product fixture',exact:true})).toBeVisible({timeout:5000})
    sourceDb.prepare('update pack set name=?').run('Product fixture')
    await expect(report().getByRole('heading', {name:'Product fixture',exact:true})).toBeVisible({timeout:5000})
  } finally {
    sourceDb.close()
  }
  const [chatBox, auditBox] = await Promise.all([composer().boundingBox(), sidebar.boundingBox()])
  assert(chatBox && auditBox && chatBox.x + chatBox.width <= auditBox.x)
  const transcript = page.locator('.transcript')
  await expect(transcript.getByText(/2 of 2 homebases checked.*1 cleanup opportunity/)).toBeVisible({timeout:15000})
  await button('Close homebase audit').click()
  await expect(sidebar).toHaveCount(0)
  await expect(composer()).toBeVisible()
  await transcript.getByRole('button', {name:'Open homebase audit',exact:true}).click()
  await expect(sidebar).toBeVisible()
  await button('Chat with Sweep').click({button:'right'})
  const agentMenu = page.getByRole('menu', {name:'Sweep',exact:true})
  await expect(agentMenu).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(agentMenu).toHaveCount(0)
  await button('Review findings for Product fixture').click()
  await expect(report().getByText('package-lock.json, pnpm-lock.yaml')).toBeVisible()
  await page.getByRole('combobox', {name:'Cleanup reviewer for Product fixture'}).selectOption(thread)
  await button('Prepare cleanup draft').click()
  await expect(composer()).toHaveValue(/^Existing draft\.\n\nReview these homebase cleanup opportunities/)
  assert.equal(await page.getByText('Overlapping package lockfiles', {exact:true}).count(), 0)
  await expect.poll(() => page.evaluate(async ({id, thread}) => {
    const data = await window.wolfpack.command('snapshot', {pack:id})
    const input = await window.wolfpack.command('ownerInputState', {pack:id})
    return {sent:data.events.filter((e:{thread:string}) => e.thread === thread).length,drafted:input.values['draft:' + thread]?.includes('pnpm-lock.yaml')}
  }, {id:source.id,thread})).toEqual({sent:0,drafted:true})

  await app.close()
  app = await launch()
  page = await app.firstWindow()
  await button('Workshop').click()
  await button('Chat with Sweep').click()
  await expect(report().getByText('1 opportunity', {exact:true})).toBeVisible()
  mkdirSync(join(homebase, 'coverage'))
  await button('Scan now').click()
  await expect(report().getByText('2 opportunities', {exact:true})).toBeVisible()
  await expect(page.locator('.transcript').getByText(/2 of 2 homebases checked.*2 cleanup opportunities/)).toBeVisible()
  await page.setViewportSize({width:480,height:730})
  await button('Review findings for Product fixture').click()
  await expect(button('Prepare cleanup draft')).toBeVisible()
  // Introduce a real local registry only after the baseline and restart checks.
  const git = (...args:string[]) => execFileSync('git', ['-C',homebase,...args], {encoding:'utf8'})
  git('init','-b','main'); git('add','package-lock.json','pnpm-lock.yaml')
  git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','-m','fixture')
  git('update-ref','refs/remotes/origin/main','HEAD')
  git('worktree','add','-b','retained',join(homebase,'retained'))
  const refs = git('show-ref'); const registry = git('worktree','list','--porcelain','-z')
  await button('Scan now').click()
  await expect(report().getByRole('heading', {name:'Registered Git worktrees'})).toBeVisible()
  await expect(report().getByText(/2 registered; 2 shown;.*clean, merged into local origin\/main/)).toBeVisible()
  await expect(report().getByText(/No deletion is authorized/)).toBeVisible()
  assert.equal(git('show-ref'),refs); assert.equal(git('worktree','list','--porcelain','-z'),registry)
  console.log('Passed automatic Workshop audit, docked chat and side app, chat receipts and reopen, unsent draft, restart, rescanning, and narrow layout.')
} finally {
  await app.close()
  rmSync(root, {recursive:true,force:true})
}
