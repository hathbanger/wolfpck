import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

// Exercise the desktop entry point without a macOS notification service.
function fixture(available = true, prepareGate?: Promise<void>) {
  const shown: { title: string; id: string; groupId: string; icon?: object }[] = []
  const prepared: { id: string; group: string; sender: string; name: string; color: string }[] = []
  const discarded: string[] = []
  const communication = {
    available: () => available,
    prepare: async (id: string, group: string, sender: string, name: string, color: string) => {
      prepared.push({ id, group, sender, name, color })
      await prepareGate
      return true
    },
    discard: (id: string) => { discarded.push(id) },
  }
  let selected = ''
  let rendered = 0
  class Notification extends EventEmitter {
    id: string
    groupId: string
    static isSupported = () => true
    options: (typeof shown)[number]
    constructor(options: (typeof shown)[number]) {
      super()
      this.options = options
      this.id = options.id
      this.groupId = options.groupId
    }
    show() { shown.push(this.options); this.emit('show') }
  }
  class WebContentsView {
    webContents = {
      isDestroyed: () => false,
      loadFile: async () => {},
      executeJavaScript: async (script: string) => {
        rendered++
        const { color } = JSON.parse(script.slice('window.notificationFace('.length, -1))
        return color
      },
    }
  }
  const nativeImage = { createFromDataURL: (color: string) => ({ color, isEmpty: () => !color, toPNG: () => color }) }
  const module = { exports: {} as { desktopNotifications: Function } }
  const require = createRequire(import.meta.url)
  runInNewContext(readFileSync(new URL('../desktop/notifications.cjs', import.meta.url), 'utf8'), {
    module,
    require: (name: string) => name === 'electron' ? { Notification, WebContentsView, nativeImage } : name.endsWith('notification-communication.node') ? communication : require(name),
    process: { platform: 'darwin' }, console, setTimeout, clearTimeout,
  })
  const notices = module.exports.desktopNotifications('/fixture', { notifications: true }, () => {},
    (message: { thread: string }) => message.thread === selected, '/renderer')
  return { notices, shown, prepared, discarded, select: (thread: string) => { selected = thread }, renders: () => rendered }
}

test('notifications render the event sender, not the selected chat, and the general test has no face', async () => {
  const { notices, shown, prepared, select, renders } = fixture()
  const rivet = { pack: 'pack', thread: 'rivet', event: '1', title: 'Same name', body: 'Rivet reply', sender: { member: 'rivet-id', name: 'Rivet', portrait_index: 0, color: 'jade' } }
  const dexter = { pack: 'pack', thread: 'dexter', event: '2', title: 'Same name', body: 'Dexter reply', sender: { member: 'dexter-id', name: 'Dexter', portrait_index: 1, color: 'coral' } }
  select(rivet.thread)
  await notices.deliver(rivet)
  await notices.deliver(dexter)
  select(dexter.thread)
  await notices.deliver(rivet)
  await notices.test()
  assert.deepEqual(prepared.map(n => [n.sender, n.color, n.name]), [
    ['pack/dexter-id', 'coral', 'Dexter'], ['pack/rivet-id', 'jade', 'Rivet'],
  ])
  assert.deepEqual(prepared.map(n => n.id), shown.slice(0, 2).map(n => n.id))
  assert.deepEqual(prepared.map(n => n.group), shown.slice(0, 2).map(n => n.groupId))
  assert.equal(renders(), 2)
  assert.equal(shown.every(n => !Object.hasOwn(n, 'icon')), true)
})

test('an empty face image keeps the native app icon instead of passing a broken attachment', async () => {
  const { notices, shown, prepared } = fixture()
  await notices.deliver({ pack: 'pack', thread: 'rivet', title: 'Rivet', event: '1', sender: { name: 'Rivet', portrait_index: 0, color: '' } })
  assert.equal(shown.length, 1)
  assert.equal(prepared.length, 0)
  assert.equal(Object.hasOwn(shown[0], 'icon'), false)
})

test('a missing or invalid sender portrait never borrows a wolf face', async () => {
  const { notices, shown, prepared, renders, select } = fixture()
  select('other wolf')
  await notices.deliver({ pack: 'pack', thread: 'vox', title: 'Vox', body: 'Reply', event: '1', sender: { name: 'Vox', portrait_index: 1, color: 'jade' } })
  await notices.deliver({ pack: 'pack', thread: 'vox', title: 'Vox', body: 'Reply', event: '2', sender: { name: 'Vox', color: 'jade' } })
  await notices.deliver({ pack: 'pack', thread: 'vox', title: 'Vox', body: 'Reply', event: '3', sender: { name: 'Vox', portrait_index: null, color: 'jade' } })
  await notices.deliver({ pack: 'pack', thread: 'vox', title: 'Vox', body: 'Reply', event: '4', sender: { name: 'Vox', portrait_index: -1, color: 'jade' } })
  assert.deepEqual(shown.map(n => Object.hasOwn(n, 'icon')), [false, false, false, false])
  assert.equal(renders(), 1)
  assert.equal(prepared.length, 1)
})

test('unprovisioned builds deliver the normal banner without a right-side attachment', async () => {
  const { notices, shown, prepared, renders } = fixture(false)
  await notices.deliver({ pack: 'pack', thread: 'rivet', event: '1', title: 'Rivet', body: 'Reply', sender: { member: 'rivet-id', name: 'Rivet', portrait_index: 0, color: 'jade' } })
  assert.equal(shown.length, 1)
  assert.equal(Object.hasOwn(shown[0], 'icon'), false)
  assert.equal(prepared.length, 0)
  assert.equal(renders(), 0)
})

test('a pending donation cannot deliver after notifications are muted or send a duplicate', async () => {
  let complete!: () => void
  const gate = new Promise<void>(resolve => { complete = resolve })
  const { notices, shown, prepared, discarded } = fixture(true, gate)
  const message = { pack: 'pack', thread: 'rivet', event: '1', title: 'Rivet', body: 'Private reply', sender: { member: 'rivet-id', name: 'Rivet', portrait_index: 0, color: 'jade' } }
  const first = notices.deliver(message)
  await Promise.resolve()
  const duplicate = notices.deliver(message)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(prepared.length, 1)
  notices.preference(false)
  complete()
  await Promise.all([first, duplicate])
  assert.equal(shown.length, 0)
  assert.deepEqual(discarded, [prepared[0].id])
  assert.equal(Object.hasOwn(prepared[0], 'body'), false)
})
