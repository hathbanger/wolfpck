import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const view = readFileSync(new URL('../ios/WolfpackApp/Sources/ClearTheDeckView.swift', import.meta.url), 'utf8')

// Guards SwiftUI wiring; layout and touch handling still need an iPhone or Simulator.
test('deck feedback and Undo are laid out between the header and both deck states', () => {
  assert.match(view, /header\s+VStack\(spacing: 0\) \{ toastView \}\s+\.clipped\(\)\s+if queue\.isEmpty \{\s+ScrollView \{ done\.padding\(16\) \}\s+\} else \{\s+stack/)
  assert.doesNotMatch(view, /\.overlay[^\n]*toastView/)
  const feedback = view.slice(view.indexOf('private var toastView:'), view.indexOf('private var done:'))
  assert.match(feedback, /Button\("Undo"\) \{ Task \{ await undo\(item\) \} \}/)
  assert.match(feedback, /\.transition\(\.move\(edge: \.top\)/)
  const undo = view.slice(view.indexOf('private func undo('), view.indexOf('private func restore('))
  assert.match(undo, /client\.deckRestore[\s\S]*queue\.insert\(item, at: 0\)/)
})

test('left swipe uses Drop for every card while only resumable non-question cards can swipe right', () => {
  assert.match(view, /item\.kind != \.question && item\.question == nil && item\.canResume != false/)
  assert.match(view, /let allowsResume = canResume\(item\)/)
  assert.match(view, /\.simultaneousGesture\(!busy \? swipe\(item, allowsResume: allowsResume\) : nil\)/)
  const gesture = view.slice(view.indexOf('private func swipe('), view.indexOf('private func settle('))
  assert.match(gesture, /offset = allowsResume \? value\.translation\.width : min\(0, value\.translation\.width\)/)
  assert.match(gesture, /if allowsResume && \(moved > 110 \|\| \(moved > 40 && flung > 180\)\) \{\s+commits \+= 1\s+Task \{ await resume\(item\) \}/)
  assert.match(gesture, /else if moved < -110 \|\| \(moved < -40 && flung < -180\) \{\s+commits \+= 1\s+Task \{ await drop\(item\) \}\s+\} else \{\s+settle\(\)/)
  assert.doesNotMatch(gesture, /\bsend\(/)
  assert.match(view, /TextField\("Your answer", text: \$answer/)
  assert.match(view, /Task \{ await send\(item, question: question\) \}/)
})

test('a deck card puts the decision and its exact choices before optional task history', () => {
  const card = view.slice(view.indexOf('private func card('), view.indexOf('private func cardHeader('))
  assert.ok(card.includes('headline(item.question?.text ?? item.reason)'))
  const send = card.indexOf('choice: choice.answer')
  const display = card.indexOf('Text(choice.answer)')
  const history = card.indexOf('DisclosureGroup("Task details")')
  assert.ok(send >= 0 && send < display && display < history)
  assert.ok(card.includes('.accessibilityIdentifier("deck-card-" + item.root)'))
})

test('the deck sizes its scroll region to the measured content and shows only one interactive card', () => {
  const stack = view.slice(view.indexOf('private var stack:'), view.indexOf('private func canResume('))
  assert.match(stack, /ZStack\(alignment: \.top\)/)
  assert.match(stack, /ForEach\(Array\(queue\.prefix\(1\)\)/)
  const card = view.slice(view.indexOf('private func card('), view.indexOf('private func cardHeader('))
  assert.match(card, /\.onGeometryChange\(for: CGFloat\.self\) \{ \$0\.size\.height \} action: \{ contentHeight = \$0 \}/)
  assert.match(card, /\.frame\(maxHeight: contentHeight \?\? \.infinity\)[\s\S]*?actions\(item\)/)
})
