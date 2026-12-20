import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path: string) => readFileSync(new URL('../ios/' + path, import.meta.url), 'utf8')
const root = read('WolfpackApp/Sources/WolfpackRootView.swift')
const chat = read('WolfpackUI/Sources/WolfpackUI/WolfpackChat.swift')
const activity = read('WolfpackUI/Sources/WolfpackUI/ActivityLine.swift')
const deck = read('WolfpackUI/Sources/WolfpackUI/AssignmentDeck.swift')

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
  assert.match(root, /content: \.reply\(author, text\)[\s\S]*?rows\.append\(contentsOf: receiptsByReply\[event\.id, default: \[\]\]\)/)
})

test('personal chat keeps conversation order, groups work, and reveals an exact linked event', () => {
  assert.match(root, /entries: timeline\.entries\(inGroup: group != nil\) \+ outgoingEntries\(/)
  assert.match(root, /personalWork: group == nil \? timeline\.personalWork : nil/)
  assert.match(root, /PersonalChatProvenance\.ownsActivity\(request, task: task, origin:/)
  const ordering = chat.slice(chat.indexOf('private var transcriptEntries:'), chat.indexOf('private func workSummary('))
  assert.match(ordering, /guard personalWork != nil else \{ return entries \}/)
  assert.match(ordering, /entries\.filter \{ !\$0\.quietWork \|\| \$0\.id == target \}/)
  const transcript = chat.slice(chat.indexOf('private func transcript('), chat.indexOf('private func openSearch('))
  assert.match(transcript, /let entries = transcriptEntries[\s\S]*?ForEach\(entries\b[\s\S]*?row\(entry, palette: palette\b[\s\S]*?\.id\("chat-bottom"\)/)
  assert.match(chat, /AssignmentCard\(item: item, question: question\(for: item\)[\s\S]*?recover: actions\.recover[\s\S]*?open: destination\.map[\s\S]*?searchLocation = \.init\(entry: destination\)[\s\S]*?addInstructionControl\(progress: progress, taskID: item\.taskID, palette: palette\)/)
  assert.match(deck, /if let instructionControl \{ instructionControl \}/)
  assert.match(deck, /if case \.failure\(let failure\) = item\.failure\?\.content/)
  assert.match(deck, /if let recovery = failure\?\.recovery, let recover[\s\S]*?try await recover\(recovery\)/)
  assert.match(root, /PersonalChatProvenance\.groupsReplyRecovery/)
  assert.match(chat, /else if returnsToWork \{\s+transcriptReturnButton\("Back to assignments",[\s\S]*?expandsWork = true/)
  assert.match(chat, /recoveryCount == 1 \? "1 needs attention"/)
  assert.match(root, /origin: event.body\["conversationTurn"\]/)
})

test('personal chat places the current activity below the correlated acknowledgement', () => {
  assert.match(root, /PersonalChatProvenance\.activityAnchor\(for: request,\s+acknowledgement: acknowledgments\[request\.id\], member: member\.id\)/)
  assert.match(root, /activity\[anchor\] = \.init\(id: id, content: \.task\(member, progress\)\)/)
  assert.match(root, /activity\[anchor\] = \.init\(id: "preparing-" \+ request\.id/)
})

test('The delivery receipt animates only while waiting and settles with a check, respecting Reduce Motion', () => {
  assert.match(chat, /if state == \.waiting \{\s+WolfpackLoadingDots\(palette: palette\)[\s\S]+?else if state == \.replied \{\s+Image\(systemName: "checkmark"\)/)
  assert.match(chat, /animation\(reduceMotion \? nil : .*value: state\)/)
  assert.match(activity, /if scenePhase == \.active && !reduceMotion \{\s+dots\(active: nil\)\s+\.phaseAnimator/)
})
