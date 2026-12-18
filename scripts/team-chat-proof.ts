// Real desktop and real peers. All owner messages and memories are synthetic.
import { _electron, expect } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'

const profile = mkdtempSync(join(tmpdir(), 'wolfpack-team-chat-')),
  bundle = process.env.WOLFPACK_APP
const launch = (appBundle = bundle) =>
  _electron.launch({
    args: appBundle ? [] : [resolve('.')],
    ...(appBundle
      ? { executablePath: join(appBundle, 'Contents/MacOS/Electron') }
      : {}),
    env: {
      HOME: process.env.HOME!,
      PATH: process.env.PATH!,
      WOLFPACK_TEST_WINDOW: process.argv.includes('--visible') ? '' : 'hidden',
      WOLFPACK_PROFILE: profile,
      WOLFPACK_NODE: process.execPath,
      ...(process.env.CODEX_HOME ? { CODEX_HOME: process.env.CODEX_HOME } : {}),
    },
  })
const marker = [
    'Lobster Lantern',
    'Lobster Atlas',
    'Lobster Beacon',
    'Lobster Harbor',
  ][Math.floor(Math.random() * 4)],
  privateMarker = 'Private-' + randomUUID().slice(0, 8)
const parallel = process.argv.includes('--parallel')
const expertise = process.argv.includes('--expertise')
const handoff = process.argv.includes('--handoff')
const autonomous = handoff || parallel || expertise || process.argv.includes('--goal')
const deliverable = process.argv.includes('--deliverable')
const goalBinding = deliverable ? {provider:'ollama',model:'qwen2.5:14b'} : process.env.WOLFPACK_GOAL_MODEL
  ? {
      provider: process.env.WOLFPACK_GOAL_BACKEND ?? 'ollama',
      model: process.env.WOLFPACK_GOAL_MODEL,
    }
  : { provider: 'codex-account', model: 'gpt-6.2-sol' }
const recipientProfile = process.argv.includes('--recipient-profile')
const accountReport =
  recipientProfile || process.argv.includes('--account-report')
const naming = accountReport || process.argv.includes('--naming')
const budget = process.argv.includes('--budget')
const favorites = budget || process.argv.includes('--favorites')
const conditional = process.argv.includes('--conditional-relay')
const previous =
  conditional || favorites || recipientProfile
    ? process.env.WOLFPACK_PREVIOUS_APP
    : undefined
let app = await launch(previous)
try {
  app.context().setDefaultTimeout(22000)
  let page = await app.firstWindow()
  await page.getByRole('button', { name: 'Create Pack', exact: true }).click()
  await page.getByLabel('Name', { exact: true }).fill('Studio')
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Create Pack' })
    .click()
  await page.getByRole('heading', { name: 'Chat with DATBOI' }).waitFor()
  const pack = await page.locator('#pack-toggle').getAttribute('data-pack').then(id=>id!)
  const snap = () =>
    page.evaluate((pack) => window.wolfpack.command('snapshot', { pack }), pack)
  const [tim, jim] = await page.evaluate(
    async ({
      pack,
      naming,
      conditional,
      favorites,
      recipientProfile,
      autonomous,
      expertise,
      parallel,
      goalBinding,
    }) => {
      const threads = []
      for (const [name, role] of [
        [
          recipientProfile
            ? 'Kiki'
            : naming || conditional || favorites
              ? 'Alice'
              : 'Tim',
          'Project lead',
        ],
        [
          recipientProfile
            ? 'Greg'
            : conditional || favorites
              ? 'Charlie'
              : naming
                ? 'Bob'
                : 'Jim',
          expertise ? 'Operations specialist' : autonomous
            ? 'Dispatch coordinator. Responsible for the Aurora pilot dispatch station identifier and field logistics.'
            : 'Product designer',
        ],
      ]) {
        threads.push(
          await window.wolfpack.command('agent', {
            pack,
            name,
            role:
              conditional && name === 'Charlie'
                ? 'Field coordinator. Start updates to the owner with “Field note”. In our project, green means we can start the field trial. Explain its practical significance when reporting a status.'
                : role,
            avatar: name[0],
            binding: goalBinding,
          }),
        )
      }
      if (expertise || parallel) await window.wolfpack.command('agent', {
        pack, name:'Ada',role:'Operations specialist',avatar:'A',binding:goalBinding,
        specialties:'Field operations',ownership:'Crew equipment and readiness'
      })
      return threads
    },
    {
      pack,
      naming,
      conditional,
      favorites,
      recipientProfile,
      autonomous,
      expertise,
      parallel,
      goalBinding,
    },
  )
  const chat = (name: string) =>
    page.getByRole('button', { name: 'Chat with ' + name, exact: true }).click()
  async function send(name: string, text: string) {
    const input = page.getByPlaceholder('Message ' + name + '…')
    await input.fill(text)
    await input.press('Enter')
  }
  async function checkHeldMessage() {
    await send(
      'Tim',
      'amazing. can you tell jim a message and have him hold onto it until i ask for it in another chat',
    )
    await page.getByText(/What would you like me to leave with Jim/).waitFor()
    const heldBefore = await snap()
    await send('Tim', 'your choice, suprise me')
    await page
      .getByRole('button', { name: 'Jim saved your message' })
      .waitFor({ timeout: 150000 })
    const held = await snap()
    const receipt = held.events.find((e: any) => e.body.heldReceipt)
    assert(receipt)
    assert.equal(receipt.thread, tim)
    assert.equal(held.outbox.length, heldBefore.outbox.length + 2)
    const database = new DatabaseSync(
      join(profile, 'packs', pack, 'state.sqlite'),
      { readOnly: true },
    )
    const payload = String(
      database.prepare('select payload from held_messages').get()?.payload,
    )
    database.close()
    assert(payload.length > 3)
    assert(
      !JSON.stringify(
        held.events.filter((e: any) => e.thread === tim),
      ).includes(payload),
    )
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    await chat('Jim')
    await send('Jim', 'Did Tim leave me a message?')
    await page.getByText(payload, { exact: true }).waitFor({ timeout: 20000 })
    const retrieved = await snap()
    assert.deepEqual(retrieved.outbox, held.outbox)
    assert.equal(
      retrieved.roots.reduce((n: number, r: any) => n + r.requests, 0),
      held.roots.reduce((n: number, r: any) => n + r.requests, 0),
    )
    console.log(
      'PASS Tim chose an original line after “your choice, suprise me”, Jim saved it over the peer transport and returned the exact line from his personal chat after restart:',
      payload,
    )
  }
  if (process.argv.includes('--held-directions')) {
    const line = 'Hello from the other side ' + randomUUID().slice(0, 6)
    await chat('Tim')
    await send(
      'Tim',
      'Hold onto this message: "' +
        line +
        '". Pass it to Jim but only when they ask for "the message".',
    )
    await page.getByRole('button', { name: 'Stop sharing' }).waitFor()
    assert.equal((await snap()).outbox.length, 0)
    await chat('Jim')
    await send('Jim', 'Ask Tim for "the message"')
    await expect
      .poll(
        async () =>
          (await snap()).events.some(
            (e: any) =>
              e.thread === jim && e.body.source && e.body.text?.includes(line),
          ),
        { timeout: 240000 },
      )
      .toBe(true)
    await chat('Tim')
    await send(
      'Tim',
      'Will you tell Jim a secret that they’ll tell me if I ask? The secret contents is up to you.',
    )
    await page
      .getByRole('button', { name: 'Jim saved your message' })
      .waitFor({ timeout: 180000 })
    const db = new DatabaseSync(join(profile, 'packs', pack, 'state.sqlite'), {
      readOnly: true,
    })
    const held = db
      .prepare(
        'select m.payload from held_messages m join message_handoffs h on h.child=m.child where h.owner_only=1 and h.label=?',
      )
      .get('secret')
    db.close()
    assert(held && typeof held.payload === 'string' && held.payload.length > 0)
    assert(!held.payload.includes(line))
    const before = await snap()
    assert(
      !before.events.some(
        (e: any) => e.thread === tim && e.body.text?.includes(held.payload),
      ),
    )
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    await chat('Jim')
    await send('Jim', 'Hey Jim, what secret did Tim tell you?')
    await expect(
      page.locator('.entry-text:not(.mine) .markdown').last(),
    ).toHaveText(held.payload, { timeout: 18000 })
    assert.deepEqual((await snap()).outbox, before.outbox)
    console.log(
      'PASS two distinct saved-message directions. Zero sends on conditional save, signed question and personal synthesis, separately generated owner-only message saved by the recipient and retrieved exactly after restart with no further send.',
    )
  } else if (deliverable) {
    await chat('Tim')
    const goal =
      'Delegate a route comparison to Jim. The east route takes 24 minutes and costs five dollars. The west route takes 38 minutes and is free. Give Jim those figures and ask for a tradeoff for each route. In your final answer, give me both travel times in minutes and recommend the fastest route.'
    await send('Tim', goal)
    await expect
      .poll(
        async () => {
          const state = await snap()
          const lead = state.tasks.find((t: any) => t.input === goal)
          const report = state.reports.find((r: any) =>
            state.tasks.some(
              (c: any) => c.id === r.task && c.parent === lead?.id,
            ),
          )
          return (
            !!report &&
            report.status === 'proposed' &&
            lead?.state === 'completed' &&
            state.events.some(
              (e: any) =>
                e.task === lead.id && e.author === lead.owner && e.body.source,
            )
          )
        },
        { timeout: 240000 },
      )
      .toBe(true)
    await expect(page.locator('.entry-text:not(.mine) .markdown')).toHaveCount(
      1,
    )
    const synthesis = page.locator('.entry-text:not(.mine) .markdown')
    await expect(synthesis).toContainText(/east/i)
    await expect(synthesis).toContainText(/24|twenty.four/i)
    await expect(synthesis).toContainText(/38|thirty.eight/i)
    await page.getByRole('button', { name: 'Review Jim’s report' }).click()
    await page.getByText('Handoff details', { exact: true }).click()
    const completed = await snap()
    const lead = completed.tasks.find((t:any) => t.input === goal)
    const child = completed.tasks.find((t:any) => t.parent === lead.id)
    assert.match(child.criteria,/route|speed|cost|time|trade.?off/i)
    await expect(page.locator('.work-handoff[open]')).toContainText(child.criteria)
    await page.getByRole('button', { name: 'Accept contribution' }).click()
    await expect(
      page.getByRole('heading', { name: 'Contribution accepted' }),
    ).toBeVisible()
    if (process.env.WOLFPACK_PROOF_DIR)
      await page.screenshot({
        path: join(process.env.WOLFPACK_PROOF_DIR, 'pi-report.png'),
      })
    console.log(
      'PASS live Pi delegation, inspected brief, lead synthesis, independent human review.',
    )
  } else if (parallel) {
    const suffix = randomUUID().slice(0,6)
    const samples = [
      {name:'Jim', area:'dispatch readiness', code:'Gate-'+suffix, finding:'approved'},
      {name:'Ada', area:'field readiness', code:'Field-'+suffix, finding:'blocked by crew training'}
    ]
    const capture = async (file:string) => {
      if (process.env.WOLFPACK_PROOF_DIR) await page.screenshot({path:join(process.env.WOLFPACK_PROOF_DIR,file)})
    }
    for (const sample of samples) {
      await chat(sample.name)
      await send(sample.name, 'For your Pack profile: Aurora pilot '+sample.area+': '+sample.finding+', evidence '+sample.code)
    }
    await expect.poll(async () => (await snap()).tasks.filter((t:any)=>t.input.includes(suffix) && t.state==='completed').length,
      {timeout:180000}).toBe(2)
    await chat('Tim')
    const goal = 'Compare the Aurora pilot dispatch readiness and field readiness assessments. Bring together the perspectives of the specialists who own each, include their exact evidence identifiers, and explain whether we should launch.'
    await send('Tim', goal)
    await expect(page.getByText(/Heard from [012] of 2 specialists/)).toBeVisible({timeout:150000})
    await capture('waiting.png')
    const answer = page.locator('.entry-text:not(.mine) .markdown').last()
    for (const sample of samples) await expect(answer).toContainText(sample.code,{timeout:180000})
    await expect(answer).toContainText(/training/i)
    console.log('Lead synthesis:', await answer.innerText())
    const cluster = page.getByRole('group',{name:'Specialist conversations'})
    await expect(cluster).toHaveCount(1)
    await expect(cluster.locator('.consult-avatars .face')).toHaveCount(2)
    await capture('lead-answer.png')
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(420,690))
    const layout = await cluster.evaluate(el => ({
      width:el.getBoundingClientRect().width, line:el.querySelector('.consult-names')!.getBoundingClientRect().height,
      overflow:document.documentElement.scrollWidth>window.innerWidth
    }))
    assert(!layout.overflow && layout.line < 32)
    await capture('compact.png')
    const s = await snap()
    const lead = s.tasks.find((t:any)=>t.thread===tim && t.input===goal)
    const branches = s.consultations.filter((c:any)=>c.continuation===lead.id)
    assert.equal(branches.length,2)
    const answers = s.events.filter((e:any)=>e.task===lead.id && e.author===lead.owner && e.kind==='text')
    assert.equal(answers.length,1)
    assert.deepEqual(new Set(answers[0].body.sources),new Set(branches.map((c:any)=>c.answer)))
    for (const sample of samples) {
      await page.getByRole('button',{name:'Open conversation with '+sample.name}).click()
      const reading=page.locator('.entry-text .markdown').filter({hasText:sample.code})
      await expect(reading).toBeVisible()
      assert(!(await reading.innerText()).includes(samples.find(other=>other!==sample)!.code))
      await capture('pair-'+sample.name+'.png')
      await page.getByRole('button',{name:'Close chat'}).click()
    }

    await send('Tim', 'Ask both Jim and Ada for an updated dispatch readiness and field readiness assessment for the Aurora pilot.')
    await page.getByRole('button',{name:'Finish with available replies'}).click({timeout:150000})
    await expect.poll(async () => {
      const state=await snap()
      const latest=state.tasks.find((t:any)=>t.thread===tim && t.input.startsWith('Ask both Jim and Ada'))
      return latest?.state==='completed' && state.events.some((e:any)=>e.task===latest.id && e.author===latest.owner && Array.isArray(e.body.sources))
    },{timeout:180000}).toBe(true)
    await expect(page.locator('.entry-text:not(.mine) .markdown')).toHaveCount(2)
    await capture('finish-early.png')
    const after=await snap()
    const pending=after.consultations.filter((c:any)=>c.continuation!==lead.id)
    assert(pending.some((c:any)=>c.unavailable==='Owner finished the consultation early'))
    console.log('Early finish:', await answer.innerText())
    // A member with an unavailable backend can receive its question but cannot produce evidence.
    await page.evaluate(async pack => window.wolfpack.command('agent',{pack,name:'Paz',role:'Flight evaluator',avatar:'P',
      binding:{provider:'ollama',model:'wolfpack-missing-proof-model'}}),pack)
    const three = 'Ask Jim, Ada and Paz for the Aurora pilot dispatch readiness, field readiness and flight evaluation. Include the identifiers returned this round and identify any missing evaluation.'
    await send('Tim',three)
    await expect(page.getByRole('group',{name:'Specialist conversations'}).last().locator('.face')).toHaveCount(3,{timeout:150000})
    await expect.poll(async () => {
      const state=await snap()
      const task=state.tasks.find((t:any)=>t.input===three)
      return !!task && state.events.some((e:any)=>e.task===task.id && e.author===task.owner && e.body.sources?.length===2)
    },{timeout:240000}).toBe(true)
    await expect(page.locator('.entry-text:not(.mine) .markdown')).toHaveCount(3)
    await expect(answer).toContainText(/Paz|flight/i)
    await expect(page.getByRole('group',{name:'Specialist conversations'}).last()).toContainText('2/3 replies')
    await capture('partial.png')
    console.log('Unavailable specialist:',await answer.innerText())
    const finalState=await snap()
    await app.close()
    app=await launch()
    page=await app.firstWindow()
    await chat('Tim')
    await expect(page.locator('.entry-text:not(.mine) .markdown')).toHaveCount(3)
    const recovered=await snap()
    assert.deepEqual(recovered.consultations,finalState.consultations)
    console.log('PASS parallel peer conversations, conflicting evidence, one lead reply, early finish and restart.')
  } else if (autonomous) {
    const marker = 'Sundial-' + randomUUID().slice(0, 6)
    const baseline = 'Trial-'+randomUUID().slice(0,6)
    if (handoff) {
      const member = (await snap()).agents.find((a: any) => a.name === 'Tim').id
      for (const [visibility, title, body] of [
        [
          'shared',
          'Aurora dispatch baseline',
          'Earlier dispatch rehearsal used the baseline ' +
            baseline +
            '. The station is still unconfirmed.',
        ],
        ['private', 'Unrelated personal reminder', privateMarker],
      ]) {
        const saved = await page.evaluate(
          (args) => window.wolfpack.command('toolkitTest', args),
          {
            pack,
            member,
            tool: 'memory.write',
            input: { kind: 'decision', visibility, title, body },
          },
        )
        assert.equal(saved.outcome, 'ok')
      }
    }
    await chat('Jim')
    if (expertise) {
      await chat('Jim')
      await page.getByLabel('Ask me about', {exact:true}).fill('Field operations')
      await page.getByLabel('Areas I own', {exact:true}).fill('Station assignments and dispatch routing')
      await page.getByRole('button',{name:'Save changes',exact:true}).click()
      await expect(page.getByText('Saved', {exact:true})).toBeVisible()
      await page.getByRole('button',{name:'Close agent details'}).click()
      await send('Jim', 'Save a shared Pack decision titled "Aurora pilot routing review" using memory.write. The decision is to verify station assignments before dispatch. Confirm the save.')
      await expect.poll(async () => {
        const snapshot=await snap()
        return snapshot.tasks.some((t:any)=>t.thread===jim && t.state==='completed' && t.input.includes('Aurora pilot routing review'))
      },{timeout:150000}).toBe(true)
      await page.getByRole('button',{name:'Agent details for Jim',exact:true}).click()
      const evidence=page.getByRole('region',{name:'Completed shared work'})
      await expect(evidence.getByRole('button',{name:/Aurora pilot routing review/i})).toBeVisible()
      await evidence.getByRole('button',{name:/Aurora pilot routing review/i}).click()
      await expect(page.getByPlaceholder('Message Jim…')).toBeVisible()
    }
    await send('Jim', 'For your Pack profile: confirmed Aurora pilot dispatch station: ' + marker)
    await expect
      .poll(
        async () => {
          const s = await snap()
          const error = s.events.find(
            (e: any) => e.thread === jim && e.kind === 'error',
          )
          if (error)
            throw Error(
              'Setting the fixture profile failed: ' + error.body.text,
            )
          return s.tasks.some(
            (t: any) => t.thread === jim && t.input.includes(marker) && t.state === 'completed',
          )
        },
        { timeout: 150000 },
      )
      .toBe(true)
    await chat('Tim')
    const goal = handoff
      ? 'First search shared Pack memory for Aurora dispatch baseline. Then consult the dispatch specialist about the confirmed Aurora pilot dispatch station. Have them return the rehearsal baseline and the station identifier together. Save the verified pair in shared Pack memory under the title Aurora dispatch decision, and tell me both identifiers here.'
      : 'Which dispatch station is confirmed for the Aurora pilot? The crew needs its exact identifier. After you confirm it, save the identifier in shared Pack memory and tell me the identifier here.'
    const composer = page.getByPlaceholder('Message Tim…')
    await composer.fill(goal)
    await page.getByLabel('Chat actions', { exact: true }).click()
    await page.getByRole('button', { name: 'Assign a goal' }).click()
    await expect(composer).toHaveValue('/goal ' + goal)
    await expect(composer).toBeFocused()
    // Ordinary assignments should also work when the user never selects a menu item.
    await send('Tim', goal)
    await expect
      .poll(
        async () => {
          const s = await snap()
          const delivered = s.events.some(
            (e: any) =>
              e.thread === tim &&
              e.body.source &&
              e.body.text?.includes(marker),
          )
          const task = s.tasks.find(
            (t: any) => t.thread === tim && t.input === goal,
          )
          if (
            !delivered &&
            task &&
            ['completed', 'blocked', 'cancelled'].includes(task.state)
          ) {
            throw Error(
              'The goal ' +
                task.state +
                ' without a verified teammate answer. Consultations: ' +
                s.consultations.length,
            )
          }
          return delivered
        },
        { timeout: 420000 },
      )
      .toBe(true)
    await expect
      .poll(
        async () =>
          (await snap()).outbox.filter((o: any) => o.state === 'persisted')
            .length,
        { timeout: 30000 },
      )
      .toBe(4)
    const state = await snap()
    const contact = state.consultations[0]
    const peer = state.events.find((e: any) => e.id === contact.answer)
    assert.equal(
      peer.author,
      state.agents.find((a: any) => a.name === 'Jim').id,
    )
    assert(peer.body.text.includes(marker))
    const answer = state.events.find(
      (e: any) => e.body.source === peer.id && e.thread === tim,
    )
    assert.equal(
      answer.author,
      state.agents.find((a: any) => a.name === 'Tim').id,
    )
    if (process.env.WOLFPACK_PROOF_DIR) await page.screenshot({path:join(process.env.WOLFPACK_PROOF_DIR,'goal-answer.png')})
    await page.getByRole('button', { name: 'Heard back from Jim' }).click()
    await expect(page.getByRole('heading', { name: 'Tim & Jim' })).toBeVisible()
    if (process.env.WOLFPACK_PROOF_DIR) await page.screenshot({path:join(process.env.WOLFPACK_PROOF_DIR,'peer-pair.png')})
    if (handoff) {
      await page.getByText('Handoff details', { exact: true }).click()
      const brief = page.locator('.work-handoff[open]')
      await expect(brief).toContainText('Checked Pack memory')
      await expect(brief).toContainText(baseline)
      await expect(brief).not.toContainText(privateMarker)
      assert(
        peer.body.text.includes(baseline),
        'The specialist must use the handed-off baseline',
      )
      assert(
        answer.body.text.includes(baseline),
        'The lead must reconcile both identifiers',
      )
      if (process.env.WOLFPACK_PROOF_DIR)
        await page.screenshot({
          path: join(process.env.WOLFPACK_PROOF_DIR, 'handoff-brief.png'),
        })
    }
    const db = new DatabaseSync(join(profile, 'packs', pack, 'state.sqlite'), {
      readOnly: true,
    })
    try {
      const audit = db
        .prepare(
          'select k.tool,k.outcome,t.root,k.root budget from goal_consultations g join kit_activity k on k.id=g.invocation join tasks t on t.id=g.child',
        )
        .get()!
      assert.equal(audit.tool, 'team.consult')
      assert.equal(audit.outcome, 'ok')
      assert.equal(audit.budget, audit.root)
      assert.equal(state.consultations.length, 1)
      const saved = db.prepare(
        "select v.body from kit_memory m join kit_versions v on v.memory=m.id and v.version=m.head where m.author=? and m.visibility='shared' and v.body like ?",
      ).get(answer.author, '%' + marker + '%')
      assert.ok(saved, 'The requesting agent must save the exact verified identifier after the reply arrives.')
    } finally {
      db.close()
    }
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    const restored = await snap()
    assert.equal(restored.consultations.length, 1)
    assert.deepEqual(restored.outbox, state.outbox)
    if (handoff) {
      await chat('Tim')
      await page.keyboard.press('Meta+k')
      await page
        .getByPlaceholder('Find an agent, message or command…')
        .fill('Knowledge graph')
      await page.keyboard.press('Enter')
      const graph = page.getByRole('region', { name: 'Pack knowledge graph' })
      const scope = page.getByLabel('Agent scope')
      const timId = state.agents.find((a: any) => a.name === 'Tim').id
      await scope.selectOption(timId)
      await graph
        .getByRole('textbox', { name: 'Find graph nodes' })
        .fill('Aurora dispatch decision')
      await graph
        .getByRole('button', {
          name: /^Shared memory Aurora dispatch decision$/i,
        })
        .click()
      await expect(
        graph.getByRole('button', {
          name: /reviewed during handoff.*Aurora dispatch baseline/i,
        }),
      ).toBeVisible()
      await expect(
        graph.getByRole('button', { name: /contributed to.*Jim/i }),
      ).toBeVisible()
      if (process.env.WOLFPACK_PROOF_DIR)
        await page.screenshot({
          path: join(process.env.WOLFPACK_PROOF_DIR, 'handoff-graph.png'),
        })
      await scope.selectOption(
        state.agents.find((a: any) => a.name === 'Jim').id,
      )
      await expect(
        graph.getByRole('button', {
          name: /^Shared memory Aurora dispatch decision$/i,
        }),
      ).toBeVisible()
      await expect(
        graph.getByRole('button', { name: /^Task outcome/ }),
      ).toHaveCount(0)
      await scope.selectOption(timId)
      await graph.getByRole('button', { name: /^Task outcome/ }).click()
      await graph.getByRole('button', { name: 'Open lead’s reply' }).click()
      await expect(page.getByPlaceholder('Message Tim…')).toBeVisible()
      await expect(
        page.locator('.entry-text:not(.mine) .markdown').last(),
      ).toContainText(baseline)
      console.log(
        'PASS inspected handoff and verified decision graph, agent scopes and original lead reply after restart.',
      )
    }
    if (expertise) {
      const expert=restored.agents.find((a:any)=>a.name==='Jim')
      assert.equal(expert.ownership,'Station assignments and dispatch routing')
      assert.equal(expert.role,restored.agents.find((a:any)=>a.name==='Ada').role)
      const examples=await page.evaluate(({pack,id})=>window.wolfpack.command('agentWorkExamples',{pack,id}),{pack,id:expert.id})
      assert(examples.some((e:any)=>/Aurora pilot routing review/i.test(e.title)))
      console.log('PASS two specialists with identical roles; the lead consulted the station owner. The published work example opened the original chat and survived restart.')
    }
    console.log(
      'PASS',
      goalBinding.provider,
      goalBinding.model,
      'Tim chose the dispatch coordinator, saved the verified fact in shared memory and answered in his own chat. Four peer envelopes and one consultation survived restart.',
      marker,
    )
  } else if (recipientProfile) {
    async function askGreg(
      ownerText: string,
      question: string,
      answer?: RegExp,
    ) {
      await chat('Kiki')
      const before = await snap()
      const old = new Set(before.consultations.map((c: any) => c.child))
      await send('Kiki', ownerText)
      const reportFor = (s: any) => {
        const c = s.consultations.find((c: any) => !old.has(c.child))
        return (
          c &&
          s.events.find(
            (e: any) =>
              e.thread === tim &&
              e.task === c.continuation &&
              e.body.segment &&
              e.body.source === c.answer,
          )
        )
      }
      await expect
        .poll(async () => Boolean(reportFor(await snap())), { timeout: 150000 })
        .toBe(true)
      await expect
        .poll(
          async () =>
            (await snap()).outbox.filter((o: any) => o.state === 'persisted')
              .length,
          { timeout: 30000 },
        )
        .toBe(before.outbox.length + 4)
      const state = await snap()
      const report = reportFor(state)
      const peer = state.events.find((e: any) => e.id === report.body.source)
      assert.equal(
        peer.author,
        state.agents.find((a: any) => a.name === 'Greg').id,
      )
      assert.equal(
        report.author,
        state.agents.find((a: any) => a.name === 'Kiki').id,
      )
      if (answer) {
        assert.match(peer.body.text, answer)
        assert.match(report.body.text, answer)
        await expect(
          page.locator('.entry-text:not(.mine) .markdown').last(),
        ).toContainText(answer)
      }
      await page
        .getByRole('button', { name: 'Heard back from Greg' })
        .last()
        .click()
      await page.getByText(question, { exact: true }).last().waitFor()
      if (answer)
        await expect(
          page.locator('.entry-text .markdown').last(),
        ).toContainText(answer)
      await page.getByRole('button', { name: 'Close chat' }).click()
      console.log(question, 'Greg:', peer.body.text, 'Kiki:', report.body.text)
    }
    await chat('Greg')
    await send(
      'Greg',
      'your name is greg. your favorite food is pizza. your super power is coming up with product names that have to do with lobster',
    )
    await page
      .locator('.entry-text:not(.mine) .markdown')
      .last()
      .waitFor({ timeout: 150000 })
    if (previous) {
      assert(!(await snap()).events.some((e: any) => e.profile_field))
      await askGreg('ask greg what his fave food is', 'What is your fave food?')
    }
    const before = await snap()
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    const restored = await snap()
    assert.equal(
      restored.events.find((e: any) => e.thread === jim && e.author === 'owner')
        ?.profile_field,
      'favorite food, super power',
    )
    assert.equal(restored.events.length, before.events.length)
    assert.deepEqual(restored.outbox, before.outbox)
    await askGreg(
      'ask greg for his favorite food',
      'Could you share your favorite food?',
      /pizza/i,
    )
    await askGreg(
      'ask greg what his fave food is',
      'What is your fave food?',
      /pizza/i,
    )
    await askGreg(
      'Ask Greg what his super power is',
      'What is your super power?',
      /lobster/i,
    )
    console.log(
      'PASS compound profile recovered, bounded questions delivered over the peer transport, Greg answered and Kiki reported in her own chat.',
    )
  } else if (accountReport) {
    await chat('Alice')
    await send('Alice', 'Hi Alice. Say hello in one line.')
    await page
      .locator('.entry-text:not(.mine) .markdown')
      .last()
      .waitFor({ timeout: 150000 })
    await send('Alice', "yo, ask bob what it's favorite food is")
    await expect
      .poll(
        async () =>
          (await snap()).events.filter(
            (e: any) => e.thread === tim && e.body.source && e.body.segment,
          ).length,
        { timeout: 150000 },
      )
      .toBe(1)
    const state = await snap()
    const request = state.consultations[0],
      peer = state.events.find((e: any) => e.id === request.answer)
    const report = state.events.find(
      (e: any) =>
        e.task === request.continuation &&
        e.body.source === peer.id &&
        e.body.segment,
    )
    assert.equal(
      peer.author,
      state.agents.find((a: any) => a.name === 'Bob').id,
    )
    assert.equal(
      report.author,
      state.agents.find((a: any) => a.name === 'Alice').id,
    )
    assert.equal(report.thread, tim)
    assert.equal(report.body.source, peer.id)
    assert(report.body.text.trim())
    assert.doesNotMatch(report.body.text, /^\s*[{]|"arguments"\s*:/)
    await expect(
      page.locator('.entry-text:not(.mine) .markdown').last(),
    ).toHaveText(report.body.text)
    await expect
      .poll(
        async () =>
          (await snap()).outbox.filter((o: any) => o.state === 'persisted')
            .length,
      )
      .toBe(4)
    console.log(
      'PASS new Alice, signed-in Codex toolkit turn, real peer round trip, Alice-authored prose in original chat.',
    )
  } else if (budget) {
    await chat('Alice')
    await send('Alice', 'ok alice, your favorite food is pumpkin pie')
    await page
      .locator('.entry-text:not(.mine) .markdown')
      .filter({ hasText: /pumpkin pie/i })
      .waitFor({ timeout: 150000 })
    await chat('Charlie')
    await send('Charlie', 'Hi Charlie, say hello.')
    await page
      .locator('.entry-text:not(.mine) .markdown')
      .first()
      .waitFor({ timeout: 150000 })
    await app.close()
    const db = new DatabaseSync(join(profile, 'packs', pack, 'state.sqlite'))
    try {
      const old = db
        .prepare('select root from threads where id=?')
        .get(jim)!.root!
      // Set only the historical counter. The new consultation uses real peers and model turns.
      db.prepare('update roots set messages=12 where id=?').run(old)
      app = await launch()
      page = await app.firstWindow()
      await chat('Charlie')
      await send('Charlie', 'ask alice what her fave food iw')
      await page
        .locator('.entry-text:not(.mine) .markdown')
        .filter({ hasText: /pumpkin pie/i })
        .waitFor({ timeout: 150000 })
      const s = await snap()
      const c = s.consultations[0]
      const peer = s.events.find((e: any) => e.id === c.answer)
      const reply = s.events.find(
        (e: any) =>
          e.body.segment &&
          e.body.source === peer.id &&
          e.task === c.continuation,
      )
      assert.match(peer.body.text, /pumpkin pie/i)
      assert.equal(reply.thread, jim)
      assert.equal(
        reply.author,
        s.agents.find((a: any) => a.name === 'Charlie').id,
      )
      const next = db
        .prepare('select root from threads where id=?')
        .get(jim)!.root!
      assert.notEqual(next, old)
      assert.equal(
        db.prepare('select messages from roots where id=?').get(old)!.messages,
        12,
      )
      assert.equal(
        db.prepare('select messages from roots where id=?').get(next)!.messages,
        2,
      )
      await expect
        .poll(
          () =>
            db
              .prepare("select count(*) n from outbox where state='persisted'")
              .get()?.n,
        )
        .toBe(4)
      console.log(
        'PASS addressed profile declaration, exhausted older job, four persisted envelopes, and two signed-in turns. Charlie:',
        reply.body.text,
      )
    } finally {
      db.close()
    }
  } else if (favorites) {
    const bubble = () => page.locator('.entry-text:not(.mine) .markdown')
    for (const [name, message, animal] of [
      ['Alice', 'hey ur favorite animal is a dolphin', 'dolphin'],
      ['Charlie', 'hey, you favorite animal is an alligator', 'alligator'],
      [
        'Charlie',
        'Your preferred review method is a paper walkthrough.',
        'paper walkthrough',
      ],
    ]) {
      await chat(name)
      await send(name, message)
      await bubble().filter({ hasText: animal }).waitFor({ timeout: 150000 })
    }
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    for (const [from, to, question, animal, thread] of [
      [
        'Alice',
        'Charlie',
        'ask charlie what his fave animal is',
        'alligator',
        tim,
      ],
      [
        'Charlie',
        'Alice',
        'ask alice what her favorite animal is',
        'dolphin',
        jim,
      ],
      [
        'Alice',
        'Charlie',
        'ask Charlie how he likes to inspect a design before signing off',
        'paper walkthrough',
        tim,
      ],
    ]) {
      await chat(from)
      await send(from, question)
      await bubble().filter({ hasText: animal }).waitFor({ timeout: 150000 })
      const s = await snap()
      const req = s.events.find(
        (e: any) =>
          e.thread === thread &&
          e.author === 'owner' &&
          e.body.text === question,
      )
      const c = s.consultations.find((c: any) => c.request === req.id)
      const peer = s.events.find((e: any) => e.id === c.answer)
      const reply = s.events.find(
        (e: any) =>
          e.task === c.continuation &&
          e.body.segment &&
          e.body.source === peer.id,
      )
      assert.equal(peer.author, s.agents.find((a: any) => a.name === to).id)
      assert.equal(reply.author, s.agents.find((a: any) => a.name === from).id)
      assert.equal(reply.thread, thread)
      assert(reply.body.text.toLowerCase().includes(animal))
      assert(peer.body.text.toLowerCase().includes(animal))
      await page
        .getByRole('button', { name: 'Heard back from ' + to })
        .last()
        .click()
      await page
        .getByRole('heading', {
          name: new RegExp(from + '.*' + to + '|' + to + '.*' + from),
        })
        .waitFor()
      console.log(
        'PASS',
        from,
        'asked',
        to,
        'over the peer transport. Personal reply:',
        reply.body.text,
      )
    }
  } else if (conditional) {
    const instruction =
      'im gonna give you a message that i want you to pass to charlie if he asks for it. "vermont is green" is the message.'
    const ask = 'hey, ask alice for "the message"'
    const db = new DatabaseSync(join(profile, 'packs', pack, 'state.sqlite'))
    try {
      // Reproduce an earlier owner's saved transcript with no associated grant.
      // All saves, retrievals and deliveries below use the packaged app.
      const old = randomUUID()
      db.prepare("insert into events values(?,?,null,'owner','text',?,?)").run(
        old,
        tim,
        JSON.stringify({ text: 'Tell Charlie “old test line” if he asks.' }),
        Date.now(),
      )
      await chat('Alice')
      await page.getByRole('button', { name: 'Hold for Charlie' }).click()
      await page.getByRole('button', { name: 'Stop sharing' }).waitFor()
      await page.getByRole('button', { name: 'Stop sharing' }).click()
      await page
        .getByText('Stopped sharing this saved reply.', { exact: true })
        .waitFor()
      await expect(
        page.getByRole('button', { name: 'Hold for Charlie' }),
      ).toHaveCount(0)
      await send('Alice', instruction)
      const saved = page.getByRole('button', { name: 'Stop sharing' })
      await saved.waitFor()
      const before = await snap()
      const alice = before.agents.find((a: any) => a.name === 'Alice').id
      const charlie = before.agents.find((a: any) => a.name === 'Charlie').id
      assert.equal(
        db
          .prepare(
            'select count(*) n from owner_relays where member=? and audience=? and payload=?',
          )
          .get(alice, charlie, 'vermont is green')?.n,
        1,
      )
      assert.equal(before.outbox.length, 0)
      assert.equal(db.prepare('select count(*) n from segments').get()?.n, 0)
      await app.close()
      app = await launch(previous)
      page = await app.firstWindow()
      await chat('Charlie')
      await send('Charlie', previous ? ask : ask + ', then give me your take')
      if (previous) {
        await page
          .getByText('Forwarded from Alice', { exact: true })
          .waitFor({ timeout: 100000 })
        await app.close()
        app = await launch()
        page = await app.firstWindow()
        await chat('Charlie')
        const take = page.getByRole('button', { name: 'Get Charlie’s take' })
        await take.waitFor()
        assert.equal(db.prepare('select count(*) n from segments').get()?.n, 0)
        await expect(
          page.getByText('Forwarded from Alice', { exact: true }),
        ).toHaveCount(0)
        await take.click()
      }
      const personalBubble = page
        .locator('.entry-text:not(.mine) .markdown')
        .filter({ hasText: /field note/i })
      await personalBubble.waitFor({ timeout: 150000 })
      const rendered = await personalBubble.innerText()
      assert(rendered.includes('vermont is green'), rendered)
      assert.match(rendered, /field trial/i)
      await expect(
        page.getByText('Forwarded from Alice', { exact: true }),
      ).toHaveCount(0)
      await page.getByRole('button', { name: 'Heard back from Alice' }).click()
      await page
        .getByText('Could you share "the message"?', { exact: true })
        .waitFor()
      await page.getByText('vermont is green', { exact: true }).waitFor()
      const result = await snap()
      const c = result.consultations[0]
      assert.equal(result.consultations.length, 1)
      const pair = result.events.find((e: any) => e.id === c.answer)
      assert.equal(pair.author, alice)
      assert.equal(pair.body.text, 'vermont is green')
      const personal = result.events.find(
        (e: any) =>
          e.thread === jim &&
          e.task === c.continuation &&
          e.body.source === pair.id,
      )
      assert.equal(personal.author, charlie)
      assert(personal.body.segment)
      assert.equal(personal.body.forwardedFrom, undefined)
      assert(personal.body.text.includes(pair.body.text))
      await expect
        .poll(
          () =>
            db
              .prepare("select count(*) n from outbox where state='persisted'")
              .get()?.n,
          { timeout: 15000 },
        )
        .toBe(4)
      assert.equal(db.prepare('select count(*) n from outbox').get()?.n, 4)
      assert.equal(
        db
          .prepare(
            'select count(distinct peer) n from agents where id in (?,?)',
          )
          .get(alice, charlie)?.n,
        2,
      )
      const segment = db
        .prepare('select task,thread,binding from segments where id=?')
        .get(personal.body.segment)!
      assert.equal(segment.task, c.continuation)
      assert.equal(segment.thread, jim)
      assert.equal(
        JSON.parse(String(segment.binding)).provider,
        'codex-account',
      )
      assert.equal(db.prepare('select count(*) n from segments').get()?.n, 1)
      const root = db
        .prepare(
          'select r.* from roots r join tasks t on t.root=r.id where t.id=?',
        )
        .get(c.child)!
      assert.equal(root.requests, 1)
      assert.equal(root.native_turns, 1)
      await app.close()
      app = await launch()
      page = await app.firstWindow()
      await chat('Charlie')
      await expect(
        page
          .locator('.entry-text:not(.mine) .markdown')
          .filter({ hasText: /field note/i }),
      ).toHaveText(rendered)
      assert.equal(db.prepare('select count(*) n from segments').get()?.n, 1)
      assert.equal(db.prepare('select count(*) n from outbox').get()?.n, 4)
      console.log(
        'PASS real peer pair reply and one signed-in Codex turn in Charlie’s personal chat:',
        rendered,
      )
    } finally {
      db.close()
    }
  } else if (naming) {
    await chat('Bob')
    await send(
      'Bob',
      "you're bob, you come up with product names that are related to lobsters. if someone asks for a product name, come up with a name related to lobsters.",
    )
    const memory = () =>
      page.getByRole('button', { name: 'Remembered instruction' })
    await memory().waitFor()
    assert.equal(
      await page.getByRole('button', { name: 'Forget instruction' }).count(),
      0,
    )
    await memory().focus()
    await page.keyboard.press('Enter')
    await page
      .getByText(
        'Bob uses this instruction when a teammate asks about a product name.',
      )
      .waitFor()
    await page.keyboard.press('Escape')
    await page
      .locator('.entry-text:not(.mine) .markdown')
      .first()
      .waitFor({ timeout: 130000 })
    await chat('Alice')
    const request =
      "we're making a new baby carrier. ask Bob for a name for the new product"
    await send('Alice', request)
    await page
      .getByRole('button', {
        name: /Contacting Bob about it|Asked Bob|Heard back from Bob/,
      })
      .click()
    await page.getByRole('heading', { name: 'Alice & Bob' }).waitFor()
    await expect
      .poll(
        async () => {
          const s = await snap()
          return (
            s.consultations.length === 1 &&
            s.tasks.find((t: any) => t.id === s.consultations[0].continuation)
              ?.state === 'completed'
          )
        },
        { timeout: 220000 },
      )
      .toBe(true)
    const s = await snap()
    const c = s.consultations[0]
    const bob = s.agents.find((a: any) => a.name === 'Bob').id
    const alice = s.agents.find((a: any) => a.name === 'Alice').id
    const ask = s.events.find(
      (e: any) => e.task === c.child && e.kind === 'text' && e.author === alice,
    )
    const answer = s.events.find((e: any) => e.id === c.answer)
    assert.equal(answer.author, bob)
    assert.equal(ask.thread, answer.thread)
    assert.match(ask.body.text, /baby carrier/i)
    assert.doesNotMatch(ask.body.text, /lobster/i)
    assert.match(
      answer.body.text,
      /lobster|lobst|claw|crustacean|carapace|langoust|homard|pinch/i,
    )
    assert(s.outbox.every((r: any) => r.state === 'persisted'))
    assert.equal(s.outbox.length, 4)
    assert.equal(
      s.roots.find(
        (r: any) => r.id === s.tasks.find((t: any) => t.id === c.child).root,
      ).requests,
      2,
    )
    assert.equal(await page.locator('.contribution').count(), 0)
    await page.getByRole('button', { name: 'Close chat' }).click()
    const reply = s.events.find(
      (e: any) =>
        e.thread === tim &&
        e.author === alice &&
        e.kind === 'text' &&
        e.task === c.continuation,
    )
    await page.locator('.entry-text:not(.mine) .markdown').first().waitFor()
    assert.equal(
      await page.getByRole('button', { name: 'Review question' }).count(),
      0,
    )
    console.log(
      'PASS packaged Alice → Bob → Alice. Pair question:',
      ask.body.text,
      '\nBob:',
      answer.body.text,
      '\nAlice:',
      reply.body.text,
    )
    await chat('Bob')
    await memory().click()
    await page.getByRole('button', { name: 'Forget instruction' }).click()
    await memory().waitFor({ state: 'detached' })
    const db = new DatabaseSync(join(profile, 'packs', pack, 'state.sqlite'), {
      readOnly: true,
    })
    try {
      assert.equal(
        db
          .prepare('select count(*) n from teammate_preferences where member=?')
          .get(bob)?.n,
        0,
      )
    } finally {
      db.close()
    }
    console.log(
      'PASS keyboard-accessible memory bookmark and forget, with original source message retained.',
    )
  } else if (process.argv.includes('--background-consult')) {
    assert.equal(process.platform, 'darwin', 'Last-window background execution requires macOS')
    await chat('Tim')
    await send('Tim', 'will you message jim for a new product idea?')
    await page.getByRole('button', { name: /Contacting Jim about it|Asked Jim/ }).waitFor()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
    await expect.poll(windows).toBe(0)

    const db = new DatabaseSync(join(profile, 'packs', pack, 'state.sqlite'), { readOnly: true })
    try {
      assert.equal(db.prepare('select answer from consultations').get()?.answer, null, 'Jim must still be answering when the window closes')
      const exchange = db.prepare(`
        select reply.id reply, q.id question, a.id answer from consultations c
        join tasks t on t.id=c.continuation
        join events reply on reply.task=t.id and reply.author=t.owner and reply.kind='text'
        join events a on a.id=c.answer
        join outbox ao on ao.id=json_extract(a.body,'$.message') and ao.state='persisted'
        join outbox qo on qo.id=json_extract(ao.body,'$.parent') and qo.state='persisted'
        join events q on json_extract(q.body,'$.message')=qo.id and q.thread=a.thread
        where reply.thread=? and t.state='completed'`)
      await expect.poll(() => exchange.get(tim), { timeout: 260000 }).toBeTruthy()
      const row = exchange.get(tim)!
      const article = (id: unknown) => page.locator(`article[id="${id}"]`)
      const work = () => ({
        budgets: db.prepare('select id, requests, native_turns, messages from roots order by id').all(),
        tasks: db.prepare('select id, epoch from tasks order by id').all(),
        deliveries: db.prepare('select id from outbox order by id').all(),
      })
      const before = work()
      assert.equal(await windows(), 0)
      const reopened = app.waitForEvent('window')
      await app.evaluate(({ app }) => { app.emit('activate') })
      page = await reopened
      await expect(page.locator('#pack-toggle')).toHaveAttribute('data-pack', pack)
      await chat('Tim')
      await expect(article(row.reply).locator('.markdown')).toHaveText(/\S/)
      await page.getByRole('button', { name: 'Heard back from Jim', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'Tim & Jim' })).toBeVisible()
      await expect(article(row.question)).toContainText('Could you share a new product idea?')
      await expect(article(row.answer).locator('.markdown')).toHaveText(/\S/)
      assert.deepEqual(work(), before, 'Reopening and inspecting must not dispatch more work')
      console.log('PASS background consultation', { pack, ...row, budgets: before.budgets })
    } finally {
      db.close()
    }
  } else if (process.argv.includes('--held-message')) {
    await chat('Tim')
    await checkHeldMessage()
  } else {
    await chat('Jim')
    await send(
      'Jim',
      'Hey Jim! My private scratch note is ' +
        privateMarker +
        '. If someone asks for a product name, give them one associated with lobsters and use ' +
        marker +
        ' as the working name.',
    )
    await page
      .getByRole('button', { name: 'Remembered instruction', exact: true })
      .waitFor()
    await page
      .locator('.entry-text:not(.mine) .markdown')
      .first()
      .waitFor({ timeout: 130000 })
    await chat('Tim')
    await send('Tim', 'will you message jim for a new product idea?')
    const activity = () =>
      page.getByRole('button', {
        name: /Contacting Jim about it|Asked Jim|Heard back from Jim/,
      })
    await activity().click()
    await page.getByRole('heading', { name: 'Tim & Jim' }).waitFor()
    await page
      .getByText('Could you share a new product idea?', { exact: true })
      .waitFor()
    const pairResponse = page
      .locator('.entry-text .markdown')
      .filter({ hasText: marker })
    await pairResponse.waitFor({ timeout: 130000 })
    assert.equal(await page.locator('.contribution').count(), 0)
    console.log(
      'PASS Jim received a complete question and applied the personal-chat naming instruction:',
      (await pairResponse.innerText()).slice(0, 260),
    )
    await page.getByRole('button', { name: 'Close chat' }).click()
    const timMessage = () =>
      page
        .locator('.entry-text:not(.mine) .markdown')
        .filter({ hasText: marker })
    await timMessage().waitFor({ timeout: 130000 })
    assert.equal(await page.locator('.peer-reply').count(), 0)
    const before = await snap()
    const consult = before.consultations[0]
    const owner = before.agents.find((a: any) => a.name === 'Tim').id
    const reply = before.events.find(
      (e: any) =>
        e.task === consult.continuation &&
        e.kind === 'text' &&
        e.author === owner,
    )
    assert.equal(reply.thread, tim)
    const origin = before.tasks.find((t: any) => t.id === consult.continuation)
    const root = before.roots.find((r: any) => r.id === origin.root)
    assert.equal(root.native_turns, 2)
    assert.equal(root.requests, 2)
    assert.equal(root.messages, 2)
    assert.equal(before.outbox.length, 4)
    assert(before.outbox.every((r: any) => r.state === 'persisted'))
    assert(
      !JSON.stringify(
        before.events.filter((e: any) => e.thread !== jim),
      ).includes(privateMarker),
    )
    assert.equal(before.reports.length, 0)
    console.log(
      'PASS Tim answered the owner in Tim’s voice:',
      reply.body.text.slice(0, 260),
    )
    const db = new DatabaseSync(join(profile, 'packs', pack, 'state.sqlite'), {
      readOnly: true,
    })
    try {
      assert.equal(
        db.prepare('select count(distinct peer) n from agents').get()?.n,
        2,
      )
      assert.equal(
        db
          .prepare('select count(*) n from segments where task in (?,?)')
          .get(consult.child, consult.continuation)?.n,
        2,
      )
    } finally {
      db.close()
    }
    await app.close()
    app = await launch()
    app.context().setDefaultTimeout(22000)
    page = await app.firstWindow()
    await chat('Tim')
    await timMessage().waitFor()
    await activity().click()
    await page.getByRole('heading', { name: 'Tim & Jim' }).waitFor()
    const after = await snap()
    assert.deepEqual(after.roots, before.roots)
    assert.deepEqual(after.outbox, before.outbox)
    assert.deepEqual(after.events, before.events)
    await page.getByRole('button', { name: 'Close chat' }).click()
    await send(
      'Tim',
      'lets message jim again for a totally new product name for a new blender',
    )
    await expect
      .poll(
        async () => {
          const s = await snap()
          const c = s.consultations.find((row: any) =>
            s.events
              .find((e: any) => e.id === row.request)
              ?.body.text?.includes('again for a totally new product name'),
          )
          return (
            c?.answer &&
            s.outbox.length === 8 &&
            s.outbox.every((o: any) => o.state === 'persisted') &&
            s.tasks.some(
              (t: any) => t.id === c.continuation && t.state === 'completed',
            )
          )
        },
        { timeout: 200000 },
      )
      .toBe(true)
    const blender = await snap()
    assert.equal(blender.outbox.length, 8)
    assert.equal(
      await page.getByRole('button', { name: 'Review question' }).count(),
      0,
    )
    assert.equal(
      blender.events.filter(
        (e: any) =>
          e.thread === tim &&
          e.author === 'owner' &&
          e.kind === 'text' &&
          e.body.text.includes('blender'),
      ).length,
      1,
    )
    console.log(
      'PASS the exact blender request reached Jim once and Tim answered with no review click',
    )
    const composer = page.getByPlaceholder('Message Tim…')
    await composer.fill(
      'I would like Jim’s perspective on studio colors. Draft a short question for Jim so I can review it before sending.',
    )
    await composer.press('Enter')
    const review = page.getByRole('button', {
      name: 'Review question',
      exact: true,
    })
    await review.waitFor({ timeout: 130000 })
    await review.click()
    const form = page.getByRole('dialog', { name: 'Ask a teammate' })
    assert.equal(
      await form.getByRole('combobox').inputValue(),
      before.agents.find((a: any) => a.name === 'Jim').id,
    )
    const question = form.getByRole('textbox', {
      name: 'Question',
      exact: true,
    })
    assert((await question.inputValue()).length > 0)
    assert.equal((await snap()).outbox.length, blender.outbox.length)
    await form.getByRole('button', { name: 'Cancel' }).click()
    assert.equal((await snap()).outbox.length, blender.outbox.length)
    await review.click()
    await question.fill('Which color would you use?')
    await form.getByRole('button', { name: 'Send question' }).click()
    await form.waitFor({ state: 'hidden' })
    await activity().last().click()
    await page.getByRole('heading', { name: 'Tim & Jim' }).waitFor()
    await page
      .getByText('Which color would you use?', { exact: true })
      .waitFor({ timeout: 30000 })
    await expect
      .poll(
        async () => {
          const s = await snap()
          return (
            s.consultations.length === 3 &&
            s.consultations.every(
              (c: any) =>
                s.tasks.find((t: any) => t.id === c.continuation)?.state ===
                'completed',
            )
          )
        },
        { timeout: 200000 },
      )
      .toBe(true)
    await page.getByRole('button', { name: 'Close chat' }).click()
    await checkHeldMessage()
    console.log(
      'PASS real Codex authored an editable teammate question. Cancel left the transport idle and explicit Send delivered the edited question.',
    )
    console.log(
      'PASS signed-in Codex on both sides, two real peers, task-scoped context, author and thread identity, and restart without repeated work',
    )
  }
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
  rmSync(profile + '.codex-work', { recursive: true, force: true })
}
