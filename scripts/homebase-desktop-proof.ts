// Real desktop renderer, local service, SQLite, Pi/Ollama, and two peers.
// The OS chooser's two return values are supplied by the harness.
import { _electron, expect } from '@playwright/test'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
const root = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-config-ui-')))
const profile = join(root, 'Wolfpack'),
  homebase = join(root, 'Our project'),
  brief = join(homebase, 'Brief.md')
mkdirSync(homebase)
writeFileSync(brief, 'Keep replies concise.')
writeFileSync(join(homebase, 'CLAUDE.md'), 'Use a friendly studio voice.')
const launch = () =>
  _electron.launch({
    ...(process.env.WOLFPACK_APP
      ? {
          executablePath: join(
            process.env.WOLFPACK_APP,
            'Contents/MacOS/Electron',
          ),
          args: [],
        }
      : { args: [resolve('.')] }),
    env: {
      PATH: process.env.PATH!,
      HOME: process.env.HOME!,
      WOLFPACK_PROFILE: profile,
      WOLFPACK_NODE: process.execPath,
      WOLFPACK_TEST_WINDOW: 'hidden',
    },
  })
let app = await launch()
try {
  let page = await app.firstWindow()
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const dialog = () => page.getByRole('dialog')
  await app.evaluate(
    ({ dialog }, paths) => {
      dialog.showOpenDialog = async (...args: any[]) => {
        const opts = args.at(-1),
          folder = opts.properties.includes('openDirectory')
        if (
          !folder &&
          !opts.filters?.some((x: any) => x.extensions.includes('md'))
        )
          throw Error('Expected Markdown filter')
        return {
          canceled: false,
          filePaths: [folder ? paths.homebase : paths.brief],
        }
      }
    },
    { homebase, brief },
  )
  await button('Create Pack').click()
  await page.getByLabel('Name', { exact: true }).fill('Studio')
  await page.getByLabel('Homebase directory', { exact: true }).fill(brief)
  await dialog().getByRole('button', { name: 'Create Pack' }).click()
  await expect(
    dialog()
      .getByText(/Homebase must be a folder/)
      .first(),
  ).toBeVisible()
  await button('Choose homebase folder').click()
  await expect(
    page.getByLabel('Homebase directory', { exact: true }),
  ).toHaveValue(homebase)
  const mode = () => page.getByLabel('Pack instructions', { exact: true })
  await mode().selectOption('inline')
  await page.getByLabel('Operating brief').fill('A draft worth keeping')
  await mode().selectOption('file')
  await button('Choose Markdown file').click()
  await expect(page.getByLabel('File preview')).toHaveText(
    'Keep replies concise.',
  )
  await mode().selectOption('inline')
  await expect(page.getByLabel('Operating brief')).toHaveValue(
    'A draft worth keeping',
  )
  await mode().selectOption('file')
  await expect(page.getByLabel('Markdown file', { exact: true })).toHaveValue(
    brief,
  )
  await expect(dialog().getByLabel('Include DATBOI and Vox')).toHaveCount(0)
  await dialog().getByRole('button', { name: 'Create Pack' }).click()
  await page.getByRole('heading',{name:'Pack builder'}).waitFor()
  await page.getByLabel('Create',{exact:true}).click()
  await button('Add agent').click()
  await button('Edit profile').click()
  await page.getByRole('form',{name:'Add agent'}).getByLabel('Name',{exact:true}).fill('DATBOI')
  await page.getByRole('form',{name:'Add agent'}).getByLabel('Description',{exact:true}).fill('Studio coordinator')
  await page.getByRole('form',{name:'Add agent'}).getByRole('button',{name:'Add agent',exact:true}).click()
  await button('Chat with DATBOI').waitFor()
  await button('Settings').click()
  await button('Edit Pack').click()
  const editPage = () => page.getByRole('article', {name:'Edit Pack'})
  await expect(dialog()).toHaveCount(0)
  await editPage().getByLabel('Pack name').fill('Field studio')
  await editPage().getByLabel('Homebase directory', {exact:true}).fill(homebase + '/../Our project')
  await editPage().getByRole('button', {name:'Save changes'}).click()
  await expect(editPage().getByRole('status').filter({hasText:'Changes saved'})).toBeVisible()
  await expect(editPage().getByRole('heading', {name:'Field studio'})).toBeVisible()
  await expect(editPage().getByLabel('File preview')).toHaveText('Keep replies concise.')
  await page.getByLabel('Create', { exact: true }).click()
  await button('Add agent').click()
  await button('Edit profile').click()
  await page.getByLabel('Name', { exact: true }).fill('Jilly')
  await page.getByLabel('Description', { exact: true }).fill('Studio writer')
  await page.getByRole('form',{name:'Add agent'}).getByRole('button', {name:'Settings', exact:true}).click()
  await page.getByRole('form',{name:'Add agent'}).locator('.instruction-picker summary').click()
  const group = page.getByRole('form',{name:'Add agent'}).getByRole('group', { name: 'Project instructions' })
  await group.getByRole('button', { name: 'Preview CLAUDE.md' }).click()
  await expect(group.getByText('Use a friendly studio voice.')).toBeVisible()
  await group.getByRole('checkbox', { name: 'CLAUDE.md', exact: true }).check()
  await page.getByRole('form',{name:'Add agent'}).getByRole('button', { name: 'Add agent', exact: true }).click()
  await button('Chat with Jilly').waitFor()
  await app.close()
  app = await launch()
  page = await app.firstWindow()
  await button('Chat with Jilly').click()
  await button('Agent details for Jilly').click()
  const details = page.getByRole('complementary', { name: 'Agent details' })
  await expect(
    details.getByRole('definition').filter({ hasText: homebase }),
  ).toBeVisible()
  await details.locator('.instruction-picker summary').click()
  await expect(
    details
      .getByRole('group', { name: 'Project instructions' })
      .getByRole('checkbox', { name: 'CLAUDE.md', exact: true }),
  ).toBeChecked()
  await button('Close agent details').click()
  await button('Settings').click()
  renameSync(brief, brief + '.moved')
  // Re-open General to inspect the on-disk status after the change.
  await page.getByRole('tab', { name: 'Agents' }).click()
  await page.getByRole('tab', { name: 'General' }).click()
  await button('Repair Pack').click()
  await mode().selectOption('inline')
  await page
    .getByLabel('Operating brief')
    .fill('Be concise. Invent playful, harmless messages when asked.')
  await editPage().getByRole('button', {name:'Save changes'}).click()
  await expect(editPage().getByText('Changes saved')).toBeVisible()
  console.log(
    'PASS Create/Edit Pack, both chooser results, canonical pasted path, mode drafts, preview, agent selection, restart and missing-file repair.',
  )
  await button('Chat with DATBOI').click()
  const sender = page.getByPlaceholder('Message DATBOI…')
  const modelHandoff = process.argv.includes('--agent-handoff')
  if (modelHandoff) {
    const id= readdirSync(join(profile,'packs'))[0]
    await page.evaluate(async pack=>{
      const snapshot=await window.wolfpack.command('snapshot',{pack})
      const sender=snapshot.agents.find((x:any)=>x.name==='DATBOI')
      const thread=snapshot.threads.find((x:any)=>x.owner===sender.id && !x.peer).id
      await window.wolfpack.command('bind',{pack,thread,binding:{provider:'codex-account',model:'gpt-6.2-sol'}})
    },id)
    await page.getByRole('button',{name:/codex-account.*gpt-6.2-sol/}).first().waitFor({timeout:60000})
  }
  await sender.fill(
    modelHandoff
      ? 'It would make my day if Jilly had an original secret tucked away for when I ask in our chat. Could you arrange that and keep it a surprise?'
      : "hey will you tell Jilly a secret. don't tell me the secret. then have Jilly tell me the secret when i ask for it.",
  )
  await sender.press('Enter')
  await button('Jilly saved your message').waitFor({ timeout: 150000 })
  const id = readdirSync(join(profile, 'packs'))[0]
  const db = new DatabaseSync(join(profile, 'packs', id, 'state.sqlite'), {
    readOnly: true,
  })
  let payload: string
  try {
    payload = String(
      db.prepare('select payload from held_messages').get()!.payload,
    )
    assert.equal(
      db.prepare('select owner_only from message_handoffs').get()!.owner_only,
      1,
    )
    assert.equal(db.prepare('select count(*) n from held_messages').get()!.n, 1)
    assert(payload.length > 0)
    if (modelHandoff)
      assert.equal(
        db
          .prepare(
            "select k.outcome from generated_handoffs g join kit_activity k on k.id=g.invocation where k.tool='team.leave_message'",
          )
          .get()?.outcome,
        'ok',
      )
  } finally {
    db.close()
  }
  assert(!(await page.locator('main').innerText()).includes(payload))
  await button('Chat with Jilly').click()
  await page.getByPlaceholder('Message Jilly…').fill('What’s the secret?')
  await page.getByPlaceholder('Message Jilly…').press('Enter')
  await expect(
    page.locator('.entry-text:not(.mine) .markdown').last(),
  ).toHaveText(payload, { timeout: 20000 })
  assert.deepEqual(readdirSync(homebase).sort(), [
    'Brief.md.moved',
    'CLAUDE.md',
  ])
  console.log(
    ('PASS ' + (modelHandoff ? 'agent-selected Codex handoff' : 'local Pi handoff') + ' and signed peer delivery. Sender saw the receipt, recipient returned the exact message on request.'),
  )
} finally {
  await app.close().catch(() => {})
  rmSync(root, { recursive: true, force: true })
}
