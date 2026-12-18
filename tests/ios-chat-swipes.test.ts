import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (file: string) => readFileSync(new URL(`../ios/${file}`, import.meta.url), 'utf8')
const chat = read('WolfpackUI/Sources/WolfpackUI/WolfpackChat.swift')
const panel = read('WolfpackUI/Sources/WolfpackUI/WolfpackPanel.swift')
const legacy = read('WolfpackUI/Sources/WolfpackUI/LegacyChatPan.swift')
const root = read('WolfpackApp/Sources/WolfpackRootView.swift')
const reader = read('WolfpackUI/Sources/WolfpackUI/ChatMessageReader.swift')

// Guards the source wiring. Touch arbitration still needs an iPhone or Simulator.
test('compact chat routes an inward right-edge drag straight to the Pack picker', () => {
  assert.match(chat, /canSwipeToPack: Bool \{ sizeClass == \.compact && actions\.choosePack != nil \}/)
  assert.match(chat, /simultaneousGesture\(packEdgeSwipe, including: canSwipeToPack && !ChatSwipe\.usesLegacyPan \? \.all : \.subviews\)/)
  const swipe = chat.slice(chat.indexOf('private var packEdgeSwipe:'), chat.indexOf('private func face('))
  assert.match(swipe, /startsAtRight\(value\.startLocation\.x, width: chatWidth\)/)
  assert.match(swipe, /isHorizontal\(-value\.translation\.width, vertical: value\.translation\.height\)/)
  assert.match(swipe, /-value\.translation\.width >= ChatSwipe\.edgeCommitDistance/)
  assert.match(swipe, /let choosePack = actions\.choosePack else \{ return \}[\s\S]*?choosePack\(\)/)
  assert.doesNotMatch(swipe, /showsMembers|predictedEnd/)
  assert.match(root, /choosePack: showingChatPreview \? nil : openGlobalMenu/)
})

test('a message drag, menu, and reader all quote the same message in the unsent draft', () => {
  const message = chat.slice(chat.indexOf('private func replyable('), chat.indexOf('private func reactionChips('))
  assert.match(reader, /quote = \.init\(id: entry\.id,[^\n]*text: text\)/)
  assert.match(message, /let message = ChatMessageReader\.Message\(entry: entry, text: text,/)
  assert.match(message, /let prepare = \{ prepareReply\(to: message\.quote\) \}/)
  assert.match(message, /private func prepareReply\(to quote: WolfpackChatEntry\.Quote\) \{\s*guard canSend else \{ return \}\s*composerDraft\.quote = quote\s*composerFocused = true\s*\}/)
  assert.match(message, /ReplyGesture\(enabled: canSend,[\s\S]*?swipeRight: sizeClass == \.compact && !usesTranscriptSwipes,\s*start: usesTranscriptSwipes \? \.transcriptReply[\s\S]*?reply: prepare/)
  assert.match(chat, /case \.message\(let message, let react\):[\s\S]*?let quote = message\.quote[\s\S]*?menuButton\("Reply"[^\n]*prepareReply\(to: quote\)/)
  assert.match(chat, /ChatMessageReader\(message: message, palette: palette, reply: canSend && message\.canReply \? \{\s*openContent = nil\s*prepareReply\(to: message\.quote\)/)
  const swipe = chat.slice(chat.indexOf('private struct ReplyGesture:'), chat.indexOf('private struct TeammateDraft:'))
  assert.match(swipe, /coordinateSpace: \.named\(ChatSwipe\.space\)/)
  assert.match(swipe, /start\.contains\(value\.startLocation\.x, width: chatWidth\)/)
  assert.match(swipe, /swipeRight \? value\.translation\.width : -value\.translation\.width/)
  assert.match(swipe, /threshold: CGFloat = 52/)
  assert.match(swipe, /distance >= Self\.threshold \{ reply\(\) \}/)
  assert.match(chat, /iconButton\("Cancel reply"[^\n]*\{ composerDraft\.quote = nil \}/)
})

test('compact wolf chat opens the drawer from the transcript only, after actual horizontal travel', () => {
  assert.match(chat, /usesTranscriptSwipes: Bool \{ sizeClass == \.compact && group == nil \}/)
  const transcript = chat.slice(chat.indexOf('private func transcript('), chat.indexOf('private func openSearch('))
  assert.match(transcript, /LegacyChatPan\(enabled: usesTranscriptSwipes && !switcherPresented\.wrappedValue,\s*start: \.transcriptMenu, movesRight: true,[\s\S]*?distance >= ChatSwipe\.edgeCommitDistance \{ switcherPresented\.wrappedValue = true \}/)
  assert.match(chat, /openingReveal: usesTranscriptSwipes \? transcriptMenuReveal : nil/)
  assert.match(panel, /opensFromScreenEdge: Bool \{ edgeSwipe && openingReveal == nil \}/)
  const opening = panel.slice(panel.indexOf('private var openingSwipe:'), panel.indexOf('private var closingSwipe:'))
  assert.match(opening, /opensFromEdge\(value\) && value\.translation\.width >= ChatSwipe\.edgeCommitDistance/)
  assert.match(opening, /startsAtLeft\(value\.startLocation\.x\)/)
  assert.match(opening, /isHorizontal\(value\.translation\.width, vertical: value\.translation\.height\)/)
  assert.doesNotMatch(opening, /predictedEnd/)
})

test('panels without a screen-edge opener still allow their child controls to handle gestures', () => {
  assert.match(panel, /simultaneousGesture\(openingSwipe, including: opensFromScreenEdge && !ChatSwipe\.usesLegacyPan \? \.all : \.subviews\)/)
  assert.match(panel, /simultaneousGesture\(closingSwipe, including: edgeSwipe && !ChatSwipe\.usesLegacyPan \? \.all : \.subviews\)/)
})

test('UIKit checks origin and horizontal travel without restricting long-press', () => {
  assert.match(legacy, /gestureRecognizerShouldBegin[\s\S]*?ChatSwipe\.isHorizontal/)
  assert.match(legacy, /enabled && !covered/)
  assert.match(panel, /transformEnvironment\(\\\.chatGesturesCovered\) \{ \$0 = \$0 \|\| isPresented \}/)
  assert.match(legacy, /cancelsTouchesInView = false/)
  assert.match(chat, /LegacyChatPan\(enabled: canSwipeToPack && ChatSwipe\.usesLegacyPan,\s*start: \.trailing/)
  assert.match(chat, /LegacyChatPan\(enabled: ChatSwipe\.usesLegacyPan, start: start,\s*movesRight: swipeRight,[^\n]*\n\s*held: showActions/)
  assert.match(legacy, /case \.transcriptMenu: ChatSwipe\.startsInMenuHalf\(x, width: width\)/)
  assert.match(legacy, /case \.transcriptReply: ChatSwipe\.startsInReplyHalf\(x, width: width\)/)
  assert.match(legacy, /if gestureRecognizer === longPress \{ return attachment\.held != nil \}/)
  assert.match(legacy, /origin = touch\.location\(in: window\)/)
  assert.match(legacy, /let movement = \(point\.x - origin\.x\) \* attachment\.sign/)
})
