import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { defaultPackColor } from '../runtime/pack-colors.ts'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { publishNativeLiveMessage } from '../runtime/live-messages.ts'
import { Pack } from '../runtime/store.ts'

// Run against an Electron renderer built from this checkout. Only synthetic data and a paused disposable Pack.
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-work-updates-'))
const baseline = process.argv.includes('--baseline')
const capture = process.env.WOLFPACK_OPERATOR_CAPTURE
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
try {
  const id = Array.from({ length: 200 }, () => randomUUID()).find((id) => defaultPackColor(id) === 'sky')!
  const p = new Pack(join(profile, 'packs'), id, 'Conversation proof')
  const pack = p.id
  p.run('update pack set paused=1')
  const binding = { provider: 'ollama', model: 'fixture' } as const
  const thread = p.agent('Ada', 'Desktop fixture', 'A', binding)
  const other = p.agent('Bea', 'Desktop fixture', 'B', binding)
  const agent = p.one('select owner,binding from threads where id=?', thread)
  const owner = (text: string) => p.event(thread, null, 'owner', 'text', { text })
  owner('Can we keep the onboarding copy friendly?')
  p.event(thread, null, agent.owner, 'text', { text: 'Yes. I’ll keep it short and plain.' })
  function work(text: string, label: string) {
    p.operatorSend = label
    const task = p.tx(() => p.message(thread, text))
    p.operatorSend = undefined
    trackConversationWork(p, thread, task, text)
    return task
  }
  const names = ['Release desk', 'Build desk', 'Andrew']
  const queued = Array.from({ length: 9 }, (_, i) => work(`Check fixture ${i + 1}`, names[i % names.length]))
  p.run(`insert into chat_routines(id,member,thread,request_task,instruction,every_minutes,occurrences,first_at,stopped)
      values(?,?,?,?,?,15,1,?,1)`, randomUUID(), agent.owner, thread, queued[1], 'Verify the packaging checklist', Date.now())
  const failure = p.event(thread, null, 'owner', 'text', { text: 'Read the release log', lane: 'operator', operator: 'Build desk' })
  p.run(`insert into conversation_turns(id,thread,member,options,state,queued) values(?,?,?,'{}','failed',?)`, failure, thread, agent.owner, Date.now())
  p.event(thread, null, agent.owner, 'error', { text: 'Fixture reply stopped before returning a result.', conversationTurn: failure })

  const complete = work('Check the attached checklist', 'Andrew')
  const result = p.event(thread, complete, agent.owner, 'text', { text: 'Checklist verification completed.', lane: 'operator', operator: 'Andrew' })
  p.run("update tasks set state='completed' where id=?", complete)
  p.event(thread, null, 'owner', 'text', { text: 'Thanks. We can keep the onboarding copy as written.',
    quote: { id: result, author: agent.owner, text: 'Checklist verification completed.' } })
  const question = p.message(thread, 'Review the next milestone')
  p.run("update tasks set state='waiting_for_input' where id=?", question)
  p.askOwner(p.one('select * from tasks where id=?', question), 'Which milestone should we show?', ['June', 'July'])
  const water = work('Check the latest release notes','Release desk')
  p.run("update events set body=json_set(body,'$.wateringHole',1) where task=? and author='owner'",water)
  p.event(thread,water,agent.owner,'text',{text:'Release notes ready.',lane:'operator',operator:'Release desk'})
  p.event(thread,water,'system','text',{text:'Check release notes again.',wateringHole:1,operator:'Release desk',taskAmendment:true})
  const final=p.event(thread,water,agent.owner,'text',{text:'Release notes reviewed again.',lane:'operator',operator:'Release desk'})
  p.run("update tasks set state='completed' where id=?",water)
  function assigned(from: 'Gauge'|'Chief', instruction: string, answer: string) {
    const root=randomUUID()
    p.run('insert into roots(id,objective) values(?,?)',root,instruction)
    const task=p.task(root,agent.owner,thread,instruction,'completed')
    const origin=p.event(thread,task,'system','text',{
      text:'Assignment from '+from+'\n\n'+instruction,
      ...(from==='Chief'?{chiefAssignment:root}:{alphaAssignment:{id:root}}),
    })
    if(from==='Gauge') {
      p.event(thread,task,agent.owner,'text',{text:'The release notes are ready for you.',ownerNotify:'done'})
      p.event(thread,null,'owner','text',{text:'Keep my copy.',quote:{id:final,author:agent.owner,text:'Release notes reviewed again.'}})
      publishNativeLiveMessage(p,'work-proof/'+root,thread,agent.owner,'Verification',
        {title:'Private receipt for Gauge',summary:'Assignment verified.',status:'succeeded'},origin)
    }
    const id=p.event(thread,task,agent.owner,'text',{text:answer,executionRevision:1})
    trackConversationWork(p,thread,task,instruction,origin)
    if(from==='Chief') {
      p.run("insert into pages(token,member,task,title,body,published) values(?,?,?,?,?,?)",
        randomUUID(),agent.owner,task,'Review evidence for Chief','Review details',Date.now())
      p.event(thread,task,'owner','text',{text:'Paste the full report here.',selectedResult:id})
      p.event(thread,task,agent.owner,'text',{text:'Both citations match the review.',selectedResult:id,defaultView:'full'})
    }
    return id
  }
  const gauge=assigned('Gauge','Verify the release log','The receipt matches the log.')
  assigned('Chief','Review the failed proposal','Citations checked.')
  p.event(thread,null,'owner','text',{text:'Which version should I try?',quote:{id:gauge,author:agent.owner,text:'The receipt matches the log.'}})
  p.event(thread,null,agent.owner,'text',{text:'Try the preview build.',chiefOwnerReport:complete,chiefAssignment:randomUUID()})
  const group = randomUUID()
  p.run('insert into threads(id,owner,binding) values(?,?,?)', group, agent.owner, agent.binding)
  p.run('insert into groups values(?,?)', group, JSON.stringify([agent.owner, p.one('select owner from threads where id=?', other).owner]))
  p.run('insert into group_titles(thread,title,initial_title) values(?,?,?)', group, 'Release room', 'Release room')
  p.event(group, null, 'owner', 'text', { text: 'This is still the release room.' })
  p.event(group, null, 'owner', 'text', { text: 'Group update A', lane: 'operator', operator: 'Release desk' })
  p.event(group, null, 'owner', 'text', { text: 'Group update B', lane: 'operator', operator: 'Build desk' })
  p.db.close()

  app = await _electron.launch({
    args: [resolve('.')],
    env: { HOME: process.env.HOME!, PATH: process.env.PATH!, WOLFPACK_PROFILE: profile,
      WOLFPACK_TEST_WINDOW: 'hidden', WOLFPACK_DEV_RENDERER: resolve('dist'), WOLFPACK_NODE: process.execPath },
    timeout: 15_000,
  })
  app.process().stderr?.on('data', data => process.stderr.write(data))
  const page = await app.firstWindow()
  page.on('pageerror', error => console.error(error))
  page.setDefaultTimeout(15_000)
  await page.setViewportSize({width:1380,height:940})
  const shot=async(suffix='')=>{
    if(!capture) return
    await page.mouse.move(20,300)
    await page.waitForTimeout(500)
    await page.screenshot({path:capture+suffix+'.png',animations:'disabled'})
  }
  await page.locator('[data-pack-choice][aria-label="Conversation proof"]').click()
  await page.getByRole('button', { name: 'Chat with Ada', exact: true }).first().click().catch(async error => {
    console.error(await page.locator('body').innerText())
    throw error
  })
  const chat = page.locator('.transcript')
  await expect(chat.getByText('Can we keep the onboarding copy friendly?', { exact: true })).toBeVisible()
  await expect(chat.getByText('Yes. I’ll keep it short and plain.', { exact: true })).toBeVisible()
  await expect(chat.getByText('Thanks. We can keep the onboarding copy as written.', { exact: true })).toBeVisible()
  await expect(chat.getByText('Which milestone should we show?', { exact: true })).toBeVisible()
  const folds = chat.locator('.operator-lane button')
  const retry = chat.getByRole('button', { name: 'Retry conversation' })
  if (baseline) {
    assert.ok(await folds.count() >= 9, 'Base should show a wall of separate updates')
    await expect(retry).toBeVisible()
    await expect(chat.getByRole('button', { name: /Check-in scheduled/ })).toBeVisible()
  } else {
    await expect(folds).toHaveCount(1)
    await expect(folds).toHaveText(/Work updates · \d+ updates · 9 queued · 1 failed · 1 completed/)
    await expect(folds).toHaveAttribute('aria-expanded', 'false')
    await expect(chat.getByText('Check fixture 2', { exact: true })).toBeHidden()
    await expect(retry).toBeHidden()
    await expect(chat.getByRole('button', { name: /Check-in scheduled/ })).toBeHidden()
  }
  const summaryRows = await folds.count()
  await shot()
  if (!baseline) {
    const assignments=chat.getByRole('region',{name:'Pack work assignments'})
    const packSummary=assignments.locator('.wh-summary')
    await expect(packSummary).toContainText('2 assignments')
    const continuation = chat.locator(':scope > .mine').filter({hasText:'Paste the full report here.'})
    await expect(continuation).toBeVisible()
    await expect(continuation.locator('.by')).toBeHidden()
    await expect(chat.locator(':scope > .entry-text:not(.mine)').getByText('Both citations match the review.',{exact:true})).toBeVisible()
    await expect(chat.getByText('The receipt matches the log.',{exact:true}).filter({visible:true})).toHaveCount(1) // quote only
    await expect(chat.getByText('Citations checked.',{exact:true})).toHaveCount(0)
    await expect(chat.getByText('The release notes are ready for you.',{exact:true})).toBeVisible()
    await expect(chat.getByText('Review evidence for Chief')).toHaveCount(0)
    await expect(chat.getByText('Private receipt for Gauge',{exact:true})).toHaveCount(0)
    const personal=chat.locator(':scope > .entry-text:not(.mine) > .markdown').filter({hasText:'Try the preview build.'})
    await expect(personal).toBeVisible()
    expect(await personal.evaluate(el=>{
      const style=getComputedStyle(el)
      return style.backgroundColor!=='rgba(0, 0, 0, 0)' && parseFloat(style.borderTopLeftRadius)>0 && parseFloat(style.paddingLeft)>0
    })).toBe(true)
    await chat.locator('.sent-quote').last().click()
    await expect(packSummary).toHaveAttribute('aria-expanded','true')
    await expect(assignments.locator(`article[data-completed-reply]:has(> span[id="${gauge}"])`)).toBeFocused()
    await expect(assignments).toContainText('Private receipt for Gauge')
    await expect(packSummary).toBeInViewport({ratio:0.98})
    await assignments.getByRole('button',{name:/From Chief/}).click()
    await expect(assignments).toContainText('Citations checked.')
    await expect(assignments).toContainText('Assignment from Chief')
    await expect(assignments).toContainText('Review evidence for Chief')
    await shot('-pack')
    await page.setViewportSize({width:620,height:680})
    await page.emulateMedia({colorScheme:'dark'})
    await expect(packSummary).toBeInViewport({ratio:0.98})
    expect(await chat.locator('.wh-activity, .wh-list, .wh-summary').evaluateAll(nodes=>
      nodes.every(el=>el.scrollWidth<=el.clientWidth+1))).toBe(true)
    expect(await chat.evaluate(el=>el.querySelector('.wh-activity')!.clientHeight/el.clientHeight)).toBeLessThan(0.7)
    await shot('-narrow')
    expect(await chat.locator('.wh-activity').evaluate(el=>el.scrollHeight<=el.clientHeight+1)).toBe(true)
    await page.setViewportSize({width:1380,height:940})
    await page.emulateMedia({colorScheme:'light'})
    await packSummary.click()
    const drawer=chat.getByRole('region',{name:'Watering Hole assignments'})
    const summary=drawer.locator('.wh-summary')
    await expect(summary).toContainText('1 assignment')
    await expect(summary).toHaveAttribute('aria-expanded','false')
    await expect(chat.getByText('Check release notes again.',{exact:true})).toHaveCount(0)
    await summary.click()
    await drawer.locator('.wh-job').click()
    await expect(drawer).toContainText('Check release notes again.')
    await expect(drawer).toContainText('Release notes reviewed again.')
    if(capture)await page.screenshot({path:capture+'-watering.png'})
    await summary.click()
    await chat.locator('.sent-quote').nth(1).click()
    await expect(summary).toHaveAttribute('aria-expanded','true')
    // Completed replies expose the event ID on a hidden anchor. The visible
    // article containing that exact reply is the keyboard target.
    const assignmentReply = drawer.locator(`article[data-completed-reply]:has(> span[id="${final}"])`)
    await expect(assignmentReply).toBeFocused()
    await expect(assignmentReply).toContainText('Release notes reviewed again.')
    await summary.click()
    await chat.locator('.sent-quote').first().click()
    await expect(folds).toHaveAttribute('aria-expanded', 'true')
    await expect(chat.locator(`article[data-completed-reply]:has(> span[id="${result}"])`)).toBeFocused()
    await expect(chat.locator('article p').getByText('Checklist verification completed.', { exact: true })).toBeVisible()
    await expect(chat.getByText('Operator: Build desk').first()).toBeVisible()
    await expect(retry).toBeVisible()
    await expect(chat.getByRole('button', { name: /Check-in scheduled/ })).toBeVisible()
    await expect(chat.locator('.conversation-task .task-activity-current').first()).toBeVisible()
    if (capture) await page.screenshot({ path: `${capture}-expanded.png` })
    await folds.click()
    await expect(retry).toBeHidden()
    // The genuine decision is still a usable owner card, not part of the fold.
    await expect(chat.getByRole('button', { name: 'June', exact: true })).toBeEnabled()
    await page.getByText('Release room', { exact: true }).first().click()
    await expect(chat.getByText('This is still the release room.', { exact: true })).toBeVisible()
    await expect(chat.locator('.operator-lane button')).toHaveText(['Release desk · 1 update', 'Build desk · 1 update'])
  }
  console.log(JSON.stringify({ baseline, summaryRows, humanMessages: 3, ownerDecision: true, exactResultLink: !baseline, groupUnchanged: !baseline }))
} finally {
  await app?.close().catch(() => {})
  rmSync(profile, { recursive: true, force: true })
}
