import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path: string) => readFileSync(new URL('../ios/' + path, import.meta.url), 'utf8')
const root = read('WolfpackApp/Sources/WolfpackRootView.swift')
const chat = read('WolfpackUI/Sources/WolfpackUI/WolfpackChat.swift')
const activity = read('WolfpackUI/Sources/WolfpackUI/ActivityLine.swift')

// Source wiring only; receipt order and transitions still need a native Simulator run.
test('A delivery receipt uses task-scoped state and appends only below a correlated visible reply', () => {
  assert.match(root, /let consultation = event\.task\.flatMap \{ consultations\[\$0\] \}/)
  assert.match(root, /if answer != nil \{\s+state = \.replied/)
  assert.match(root, /consultation\?\["unavailable"\][^\n]+\{\s+state = \.ended/)
  assert.match(root, /consultation != nil && [^\n]+\.contains\(taskState \?\? ""\) \{\s+state = \.waiting/)
  assert.match(root, /Set\(event\.body\["sources"\]\?\.array\?\.compactMap\(\\\.string\) \?\? \[\]\)/)
  assert.match(root, /if let source = event\.body\["source"\]\?\.string \{ sources\.insert\(source\) \}/)
  assert.match(root, /repliesByAnswer\[answer\]\?\.first\(where:/)
  assert.match(root, /if let forwardedFrom = reply\.body\["forwardedFrom"\]\?\.string \{ return forwardedFrom == peerID \}/)
  assert.match(root, /reply\.task != nil && reply\.task == consultation\?\["continuation"\]\?\.string/)
  assert.match(root, /WolfpackChatEntry\(id: event\.id, content: \.teammates\(\[peer\], state: state\)/)
  assert.match(root, /receiptsByReply\[reply\.id, default: \[\]\]\.append\(receipt\)\s+\} else \{\s+contacts\[event\.id\] = receipt/)
  assert.match(root, /content: \.reply\(author, text\)[^\n]+\s+rows\.append\(contentsOf: receiptsByReply\[event\.id, default: \[\]\]\)/)
})

test('direct chats render current-agent activity after committed messages, outbox sends, and receipts', () => {
  assert.match(root, /entries: timeline\.entries\(inGroup: group != nil\) \+ outgoingEntries\(/)
  const ordering = chat.slice(chat.indexOf('private var transcriptEntries:'), chat.indexOf('private func transcript('))
  assert.match(ordering, /guard group == nil else \{ return entries \}/)
  assert.match(ordering, /for entry in entries \{\s+switch entry\.content \{\s+case \.task\(let author, _\), \.preparing\(let author, _\):\s+if author\.id == member\.id \{\s+live\.append\(entry\)\s+\} else \{\s+history\.append\(entry\)\s+\}\s+default:\s+history\.append\(entry\)[\s\S]*?return history \+ live/)
  const transcript = chat.slice(chat.indexOf('private func transcript('), chat.indexOf('private func openSearch('))
  assert.match(transcript, /let entries = transcriptEntries[\s\S]*?ForEach\(entries\)[\s\S]*?row\(entry, palette: palette, showsReplyActions: entry\.id == latestReply\)[\s\S]*?\.id\("chat-bottom"\)/)
  assert.match(chat, /case \.task\(let member, let progress\):\s+taskActivity\(member, progress: progress, taskID: entry\.id,/)
})

test('The delivery receipt animates only while waiting and settles with a check, respecting Reduce Motion', () => {
  assert.match(chat, /if state == \.waiting \{\s+WolfpackLoadingDots\(palette: palette\)[\s\S]+?else if state == \.replied \{\s+Image\(systemName: "checkmark"\)/)
  assert.match(chat, /animation\(reduceMotion \? nil : .*value: state\)/)
  assert.match(activity, /if scenePhase == \.active && !reduceMotion \{\s+dots\(active: nil\)\s+\.phaseAnimator/)
})
