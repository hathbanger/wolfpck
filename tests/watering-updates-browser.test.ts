import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { runInNewContext } from 'node:vm'
import { participationScript } from '../server/pages/participation.ts'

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

test('the room page keeps one waiting heartbeat and surfaces a decision on the next poll', async () => {
  const elements = new Map<string, Element>()
  const get = (id: string) => {
    if (!elements.has(id)) elements.set(id, new Element())
    return elements.get(id)!
  }
  let now = 0,
    status = 200,
    poll = () => {}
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
  runInNewContext(participationScript, {
    Date: Clock,
    document: {
      hidden: false,
      getElementById: (id: string) => (['wp-start', 'wp-schedule', 'wp-close'].includes(id) ? null : get(id)),
      querySelectorAll: () => [],
      createElement: () => new Element(),
    },
    location: { pathname: '/p/fixture' },
    setInterval: (callback: () => void, delay: number) => {
      assert.equal(delay, 5000)
      poll = callback
      return 1
    },
    clearInterval: () => {
      poll = () => {}
    },
    fetch: async () => ({
      status,
      ok: status === 200,
      json: async () => ({
        wateringHole: [],
        wateringUpdates: structuredClone(updates),
        lead: 'Ash',
        messages: [],
        embeds: [],
      }),
    }),
  })
  const tick = async (ms: number) => {
    now += ms
    poll()
    await setImmediate()
  }
  await setImmediate()
  const activity = get('wp-watering-activity'),
    heartbeat = get('wp-watering-heartbeat'),
    alert = get('wp-watering-decisions')
  assert.equal(activity.children.length, 1)
  const first = activity.children[0]
  for (let i = 0; i < 11; i++) await tick(5000)
  assert.deepEqual(activity.children, [first])
  assert.equal(heartbeat.hidden, true)
  await tick(5000)
  assert.equal(heartbeat.hidden, false)
  assert.match(heartbeat.textContent, /Next progress check by 00:02:00/)
  await tick(5000)
  assert.match(heartbeat.textContent, /00:02:00/)
  updates.decisions.push({ id: 'decision', assignment, text: 'Which fixture should we use?' })
  await tick(5000)
  assert.equal(alert.children.length, 1)
  const decision = alert.children[0]
  assert.match(decision.textContent, /Decision needed: Which fixture should we use\?/)
  assert.equal(heartbeat.hidden, true)
  await tick(5000)
  assert.deepEqual(alert.children, [decision])
  assert.deepEqual(activity.children, [first])
  status = 403
  await tick(5000)
  assert.equal(get('wp-watering-updates').hidden, true)
  assert.deepEqual(alert.children, [])
  assert.deepEqual(activity.children, [])
})
