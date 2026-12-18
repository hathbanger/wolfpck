const { Notification, WebContentsView, nativeImage } = require('electron')
const { createHash, randomUUID } = require('node:crypto')

const chiefRoute = ({ pack, thread }) => createHash('sha256').update(pack + '/' + thread).digest('hex')

function desktopNotifications(profile, preferences, open, isViewing, renderer) {
  const prefix = 'wolfpack-' + createHash('sha256').update(profile).digest('hex').slice(0, 16) + '/'
  let enabled = preferences.notifications
  const active = new Map()

  // This view has no preload or Pack state. It works with the chat window closed.
  let faceView, loaded
  async function faceIcon(sender) {
    if (!faceView || faceView.webContents.isDestroyed()) {
      faceView = new WebContentsView({ webPreferences: { sandbox: true, nodeIntegration: false } })
      const view = faceView
      loaded = view.webContents.loadFile(require('node:path').join(renderer, 'notification-face.html'))
      loaded.catch(() => { if (!view.webContents.isDestroyed()) view.webContents.close() })
    }
    await loaded
    const png = await faceView.webContents.executeJavaScript(`window.notificationFace(${JSON.stringify(sender)})`)
    const icon = nativeImage.createFromDataURL(png)
    // An empty NativeImage is truthy but cannot become a macOS attachment.
    return icon.isEmpty() ? undefined : icon
  }
  function bind(notice) {
    const [pack, thread] = notice.groupId.slice(prefix.length).split('/')
    active.set(notice.id, notice)
    notice.once('click', () => {
      active.delete(notice.id)
      open(pack === 'owner-reply' ? { chiefRoute: thread } : pack && thread ? { pack, thread } : null)
    })
    notice.once('close', () => active.delete(notice.id))
    notice.once('failed', () => active.delete(notice.id))
  }
  function show(message, icon) {
    const notice = new Notification({
      title: message.title, body: message.body, silent: true,
      ...(icon && { icon }),
      id: prefix + message.event,
      groupId: prefix + (message.privateReply ? 'owner-reply/' + chiefRoute(message)
        : message.pack ? message.pack + '/' + message.thread : 'test'),
    })
    bind(notice)
    return notice
  }
  return {
    preference(value) {
      if (typeof value === 'boolean' && value !== enabled) {
        preferences.notifications = value
        enabled = value
      }
      return enabled
    },
    async deliver(message) {
      if (!enabled || !Notification.isSupported() || active.has(prefix + message.event) || isViewing(message)) return
      let icon
      if (process.platform === 'darwin' && message.sender) {
        try { icon = await faceIcon(message.sender) }
        catch (error) { console.warn('Notification face unavailable:', error.message) }
        if (!enabled || active.has(prefix + message.event) || isViewing(message)) return
      }
      const notice = show(message, icon)
      notice.once('failed', (_event, error) => console.warn('Desktop notification failed:', error))
      notice.show()
    },
    async restore() {
      if (process.platform !== 'darwin' || !Notification.isSupported()) return
      for (const notice of await Notification.getHistory()) {
        if (notice.id.startsWith(prefix) && notice.groupId.startsWith(prefix) && !active.has(notice.id)) bind(notice)
      }
    },
    async test() {
      if (!enabled || !Notification.isSupported()) throw Error('Desktop notifications are unavailable.')
      const notice = show({ title: 'Wolfpack', body: 'Your agents can send you desktop notifications.', event: randomUUID() })
      await new Promise((resolve, reject) => {
        const hint = 'Check Allow Notifications for Wolfpack in macOS System Settings. Development builds may appear as Electron.'
        const timer = setTimeout(() => reject(Error(hint)), 15000)
        notice.once('show', () => { clearTimeout(timer); resolve() })
        notice.once('failed', () => { clearTimeout(timer); reject(Error(hint)) })
        notice.show()
      })
    },
  }
}
module.exports = { desktopNotifications, chiefRoute }
