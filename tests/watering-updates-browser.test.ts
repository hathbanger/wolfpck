import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { wateringUpdatesScript } from '../server/pages/room.ts'

class Element {
  textContent = ''
  hidden = true
  children: Element[] = []
  dataset: Record<string, string> = {}
  parent?: Element
  addEventListener() {}
  querySelector() {
    return new Element()
  }
  replaceChildren() {
    this.children = []
  }
  insertBefore(child: Element, before: Element | null) {
    child.remove()
    child.parent = this
    this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, child)
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((node) => node !== this)
    this.parent = undefined
  }
}

test('the room page keeps one waiting heartbeat and surfaces a decision on the next poll', () => {
  const elements = new Map<string, Element>()
  const get = (id: string) => {
    if (!elements.has(id)) elements.set(id, new Element())
    return elements.get(id)!
  }
  let now = 0
  class Clock extends Date {
    static now() {
      return now
    }
    toLocaleTimeString() {
      return this.toISOString().slice(11, 19)
    }
  }
  const assignment = 'Fixture assignment'
  const updates = {
    active: 1,
    activity: [{ id: 'start', assignment, text: 'Started work' }],
    decisions: [] as { id: string; assignment: string; text: string }[],
  }
  const make = (_tag: string, text: string) => Object.assign(new Element(), { textContent: text })
  const draw = runInNewContext(`${wateringUpdatesScript};wateringUpdates(byId, make)`, {
    Date: Clock,
    byId: (id: string) => get('wp-' + id),
    make,
  })
  const poll = () => draw(structuredClone(updates))
  const tick = (ms: number) => {
    now += ms
    poll()
  }
  poll()
  const activity = get('wp-watering-activity'),
    heartbeat = get('wp-watering-heartbeat'),
    alert = get('wp-watering-decisions')
  assert.equal(activity.children.length, 1)
  const first = activity.children[0]
  for (let i = 0; i < 11; i++) tick(5000)
  assert.deepEqual(activity.children, [first])
  assert.equal(heartbeat.hidden, true)
  tick(5000)
  assert.equal(heartbeat.hidden, false)
  assert.match(heartbeat.textContent, /Next progress check by 00:02:00/)
  tick(5000)
  assert.match(heartbeat.textContent, /00:02:00/)
  updates.decisions.push({ id: 'decision', assignment, text: 'Which fixture should we use?' })
  tick(5000)
  assert.equal(alert.children.length, 1)
  const decision = alert.children[0]
  assert.match(decision.textContent, /Decision needed: Which fixture should we use\?/)
  assert.equal(heartbeat.hidden, true)
  tick(5000)
  assert.deepEqual(alert.children, [decision])
  assert.deepEqual(activity.children, [first])
  draw(undefined)
  assert.equal(get('wp-watering-updates').hidden, true)
  assert.deepEqual(alert.children, [])
  assert.deepEqual(activity.children, [])
})
