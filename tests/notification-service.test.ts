import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

test('native notification source donates sender only and fails closed on changed alert or route',()=>{
  const source=readFileSync(new URL('../ios/NotificationService/NotificationService.swift',import.meta.url),'utf8')
  const intent=source.match(/let intent = INSendMessageIntent\([^]*?\)\n/)?.[0]
  assert.ok(intent)
  for (const field of ['recipients','content','speakableGroupName','conversationIdentifier','serviceName','attachments']) {
    assert.match(intent,new RegExp(`\\b${field}: nil\\b`))
  }
  assert.match(intent,/sender: sender/)
  assert.match(source,/displayName: original\.title, image: image/)
  assert.doesNotMatch(source,/displayName: (?:id|original\.body)/)
  assert.match(source,/route\["kind"\].*\["answer", "report"\]/)
  for (const field of ['title','subtitle','body','threadIdentifier','sound','badge','categoryIdentifier','targetContentIdentifier']) {
    assert.ok(source.includes(`updated.${field} == original.${field}`))
  }
  assert.ok(source.includes('(updated.userInfo["wolfpack"] as? [String: String]) == route'))
  assert.ok(source.includes('updated.attachments.isEmpty'))
  assert.doesNotMatch(source,/UNNotificationAttachment/)
})
