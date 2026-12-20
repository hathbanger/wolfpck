import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { steerConversationWork, trackConversationWork } from '../runtime/conversation-work.ts'
import { Pack } from '../runtime/store.ts'

const read = (path: string) => readFileSync(new URL('../ios/' + path, import.meta.url), 'utf8')
const rootView = read('WolfpackApp/Sources/WolfpackRootView.swift')
const chat = read('WolfpackUI/Sources/WolfpackUI/WolfpackChat.swift')

test('only the explicit Add instruction send marks its persisted owner message', () => {
  const root = mkdtempSync(join(tmpdir(), 'wp-added-instruction-'))
  const pack = new Pack(root, randomUUID(), 'Instruction Pack')
  try {
    const thread = pack.agent('Ada', 'test', 'A', { provider: 'ollama', model: 'fixture' })
    pack.message(thread, 'Start working.')
    const task = pack.claim()!.id
    trackConversationWork(pack, thread, task, 'Start working.')
    const text = 'Use the compact version.'
    const ordinary = pack.event(thread, task, 'owner', 'text', { text })
    steerConversationWork(pack, thread, task, text, ordinary)
    steerConversationWork(pack, thread, task, text)

    const messages = pack.rows("select id,body from events where thread=? and task=? and author='owner' and kind='text' order by rowid", thread, task)
    assert.deepEqual(messages.map(row => JSON.parse(row.body)), [
      { text: 'Start working.' }, { text }, { text, addedInstruction: true },
    ])
    assert.deepEqual(pack.rows('select event from conversation_instructions where task=? order by revision', task).map(row => row.event),
      [ordinary, messages[2].id])
  } finally {
    pack.db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

// Source wiring only; validate visual contrast, row geometry, and motion in the native Simulator.
test('the chat styles a tagged owner message without changing its message type', () => {
  assert.match(rootView, /if event\.isOwner \{\s+rows\.append\(\.init\(id: event\.id, content: \.owner\(text\),[\s\S]*?isAddedInstruction: event\.body\["addedInstruction"\]\?\.bool == true/)
  assert.match(chat, /let instruction = mine && entry\.isAddedInstruction/)
  assert.match(chat, /if instruction \{\s+Label \{\s+Text\("Added instruction"\)/)
  assert.match(chat, /if instruction \{ shell\.strokeBorder\(palette\.accent\) \}/)
})

test('standalone activity reserves receipt space, while grouped work shows only actual acknowledgements', () => {
  const activity = chat.slice(chat.indexOf('private func taskActivity('), chat.indexOf('private func byline('))
  assert.match(activity, /ActivityLine\(progress: progress, palette: palette\)[\s\S]+if showsReceipt && \(progress\.instructionTarget != nil \|\| progress\.instructionStatus != nil\) \{\s+instructionReceipt\(progress\.instructionStatus/)
  assert.match(activity, /instructionChip\(\.saved, palette: palette\)\.hidden\(\)\.accessibilityHidden\(true\)\s+instructionChip\(\.pickedUp, palette: palette\)\.hidden\(\)\.accessibilityHidden\(true\)/)
  assert.match(activity, /\.overlay\(alignment: \.leading\) \{\s+if let status \{ instructionChip\(status, palette: palette\) \}/)
  const label = chat.slice(chat.indexOf('private func workItemLabel('), chat.indexOf('private var transcriptHorizontalInset'))
  assert.match(label, /if let status = progress\.instructionStatus \{\s+instructionChip\(status, palette: palette\)/)
  assert.doesNotMatch(label, /instructionReceipt/)
  assert.match(activity, /\.transaction \{\s+\$0\.animation = nil\s+\$0\.disablesAnimations = true/)
})
