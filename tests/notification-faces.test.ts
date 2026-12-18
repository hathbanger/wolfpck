import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

// Exercise the desktop entry point without a macOS notification service.
function fixture() {
  const shown: { title: string; id: string; groupId: string; icon?: object }[] = []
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
  const nativeImage = { createFromDataURL: (color: string) => ({ color, isEmpty: () => !color }) }
  const module = { exports: {} as { desktopNotifications: Function } }
  const require = createRequire(import.meta.url)
  runInNewContext(readFileSync(new URL('../desktop/notifications.cjs', import.meta.url), 'utf8'), {
    module,
    require: (name: string) => name === 'electron' ? { Notification, WebContentsView, nativeImage } : require(name),
    process: { platform: 'darwin' }, console, setTimeout, clearTimeout,
  })
  const notices = module.exports.desktopNotifications('/fixture', { notifications: true }, () => {},
    (message: { thread: string }) => message.thread === selected, '/renderer')
  return { notices, shown, select: (thread: string) => { selected = thread }, renders: () => rendered }
}

test('notifications render the event sender, not the selected chat, and the general test has no face', async () => {
  const { notices, shown, select, renders } = fixture()
  const rivet = { pack: 'pack', thread: 'rivet', event: '1', title: 'Rivet', sender: { color: 'jade' } }
  const dexter = { pack: 'pack', thread: 'dexter', event: '2', title: 'Dexter', sender: { color: 'coral' } }
  select(rivet.thread)
  await notices.deliver(rivet)
  await notices.deliver(dexter)
  select(dexter.thread)
  await notices.deliver(rivet)
  await notices.test()
  assert.deepEqual(shown.map(n => [n.title, (n.icon as { color: string } | undefined)?.color]), [
    ['Dexter', 'coral'], ['Rivet', 'jade'], ['Wolfpack', undefined],
  ])
  assert.equal(renders(), 2)
  assert.equal(Object.hasOwn(shown[2], 'icon'), false)
})

test('an empty face image keeps the native app icon instead of passing a broken attachment', async () => {
  const { notices, shown } = fixture()
  await notices.deliver({ title: 'Rivet', event: '1', sender: { color: '' } })
  assert.equal(shown.length, 1)
  assert.equal(Object.hasOwn(shown[0], 'icon'), false)
})
