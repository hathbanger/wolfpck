const zoomSizes = { small: 0.9, default: 1.06, large: 1.15, 'extra-large': 1.3 }
const order = Object.keys(zoomSizes)
const minimum = [420, 440]

function stepZoom(size, by) {
  const next = order.indexOf(size) + by
  return order[Math.max(0, Math.min(order.length - 1, next))]
}

function applyZoom(win, size) {
  const factor = zoomSizes[size]
  win.webContents.setZoomFactor(factor)
  // Keep the narrowest layout as wide in page units, and the native window buttons centred in the scaled title bar.
  const [width, height] = minimum.map((value) => Math.round(value * Math.max(1, factor)))
  win.setMinimumSize(width, height)
  const [currentWidth, currentHeight] = win.getSize()
  if (currentWidth < width || currentHeight < height)
    win.setSize(Math.max(currentWidth, width), Math.max(currentHeight, height))
  if (process.platform === 'darwin') win.setWindowButtonPosition({ x: 12, y: Math.round(23.5 * factor - 8.5) })
}

function zoomMenu(menu, { Menu, MenuItem }, change) {
  const next = new Menu()
  for (const item of menu?.items ?? []) {
    if (item.role?.toLowerCase() !== 'viewmenu') {
      next.append(item)
      continue
    }
    next.append(
      new MenuItem({
        label: 'View',
        submenu: [
          { role: 'reload' },
          { role: 'forceReload' },
          { type: 'separator' },
          {
            id: 'zoom-default',
            label: 'Default Size',
            accelerator: 'CommandOrControl+0',
            click: () => change(() => 'default'),
          },
          {
            id: 'zoom-larger',
            label: 'Larger',
            accelerator: 'CommandOrControl+Plus',
            click: () => change((size) => stepZoom(size, 1)),
          },
          {
            label: 'Larger',
            accelerator: 'CommandOrControl+=',
            visible: false,
            acceleratorWorksWhenHidden: true,
            click: () => change((size) => stepZoom(size, 1)),
          },
          {
            id: 'zoom-smaller',
            label: 'Smaller',
            accelerator: 'CommandOrControl+-',
            click: () => change((size) => stepZoom(size, -1)),
          },
          { type: 'separator' },
          { role: 'togglefullscreen' },
        ],
      }),
    )
  }
  return next
}

module.exports = { zoomSizes, stepZoom, applyZoom, zoomMenu }
