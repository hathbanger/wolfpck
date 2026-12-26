import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (file: string) => readFileSync(new URL('../ios/' + file, import.meta.url), 'utf8')
const card = read('WolfpackUI/Sources/WolfpackUI/QuestionCard.swift')
const root = read('WolfpackApp/Sources/WolfpackRootView.swift')
const presentation = read('WolfpackKit/Sources/WolfpackKit/PackOwnerQuestion.swift')

// Wiring checks: Dynamic Type, VoiceOver and the slow/failing request need the native app.
test('the question precedes optional context and vertically wrapping controls; free text is visible by default', () => {
  assert.match(card, /Label\(resolution[\s\S]*?Text\(linked\(question\.text\)\)[\s\S]*?if let context = question\.context[\s\S]*?answerControls/)
  assert.match(card, /if showsDraft \|\| question\.packMessageBody \|\| question\.answers\.isEmpty/)
  assert.match(card, /Text\(title\)[\s\S]*?\.fixedSize\(horizontal: false, vertical: true\)/)
  assert.match(card, /configuration\.isPressed/)
})

test('only the activated action shows pending feedback, and retry reuses the captured request', () => {
  assert.match(card, /let pending = inFlight\?\.action == action/)
  assert.match(card, /if pending \{\s+ProgressView\(\)/)
  assert.match(card, /guard inFlight == nil, resolution == nil else \{ return \}\s+inFlight = request[\s\S]*?Task \{/)
  assert.match(card, /failure = \(request, error\.localizedDescription\)/)
  assert.match(card, /Button\("Retry"\) \{ perform\(failure\.request\) \}/)
  assert.doesNotMatch(card, /detail\("Saving…"\)/)
})

test('answered state comes from the matching submitted card, not from local button state', () => {
  const submit = root.slice(root.indexOf('private func answerQuestion('), root.indexOf('private func stopQuestion('))
  assert.match(submit, /answerQuestion\(card: question\.id, version: question\.version, answer: answer, pack: pack\)/)
  assert.match(submit, /answerInput\(pack: pack, card: card, version: version, answer: answer\)/)
  assert.match(submit, /refresh\(pack, force: true\)[\s\S]*?\$0\["id"\]\?\.string == card && \$0\["state"\]\?\.string == "submitted"[\s\S]*?guard recorded == answer/)
  assert.match(card, /question\.recordedAnswer != nil \{ return "Answer recorded" \}/)
  assert.doesNotMatch(card, /"Answer sent"/)
  assert.match(presentation, /case "submitted":\s+\/\/[^\n]+\n\s+guard let answer = card\["answer"\]\?\["answer"\]\?\.string, !answer\.isEmpty else \{ return nil \}\s+self = \.answered\(answer\)/)
})
