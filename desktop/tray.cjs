const { Menu, Tray, nativeImage, shell } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

function consoleLink(o) {
  const dir = path.join(o.profile, 'server')
  const { port } = JSON.parse(fs.readFileSync(path.join(dir, 'server.json'), 'utf8'))
  const token = fs.readFileSync(path.join(dir, 'control.token'), 'utf8').trim()
  return `http://localhost:${port}/console/#token=${encodeURIComponent(token)}`
}

function wolfpackTray(o) {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'tray', 'wolfpackTrayTemplate.png'))
  icon.setTemplateImage(true)
  const tray = new Tray(icon)
  tray.setToolTip(o.title)
  const menu = () =>
    Menu.buildFromTemplate([
      { label: o.connected() ? 'Server running' : 'Server starting…', enabled: false },
      { type: 'separator' },
      ...(o.point ? [{ label: 'Point & Chat', click: o.point }] : []),
      { label: `Open ${o.title}`, click: o.show },
      {
        label: 'Open Server Console',
        enabled: o.connected() && o.local(),
        click: () => {
          try {
            void shell.openExternal(consoleLink(o))
          } catch (e) {
            console.warn('Server console unavailable:', e.message)
          }
        },
      },
      { type: 'separator' },
      { label: `Quit ${o.title}`, role: 'quit' },
    ])
  tray.on('click', () => tray.popUpContextMenu(menu()))
  tray.on('right-click', () => tray.popUpContextMenu(menu()))
  return tray
}

// The Wolfpack Server menu bar app owns the wolf when it is installed; the desktop keeps its Dock icon.
function serverMenuInstalled(home = require('node:os').homedir()) {
  return process.platform === 'darwin' && ['/Applications', path.join(home, 'Applications')].some((dir) => fs.existsSync(path.join(dir, 'Wolfpack Server.app')))
}

module.exports = { wolfpackTray, consoleLink, serverMenuInstalled }
