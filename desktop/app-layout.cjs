// Measure the same static React previews the builder saw. Authored scripts and navigation stay disabled.
const { BrowserWindow, session } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
let isolatedSession, css
async function measure(views, baseStyles) {
  for (const [index, html] of views.entries()) {
    const frame = document.createElement('iframe')
    frame.setAttribute('sandbox', 'allow-same-origin')
    frame.style.border = '0'
    frame.style.height = '680px'
    const loaded = new Promise((resolve) => {
      frame.onload = resolve
    })
    frame.srcdoc =
      "<!doctype html><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'\"><body></body>"
    document.body.append(frame)
    await loaded
    const doc = frame.contentDocument
    const style = doc.createElement('style')
    style.textContent = baseStyles
    doc.head.append(style)
    const content = doc.createElement('template')
    content.innerHTML = html
    content.content
      .querySelectorAll('base,script,meta,iframe,object,embed,link')
      .forEach((el) => el.remove())
    doc.body.append(content.content)
    for (const width of [320, 640]) {
      frame.style.width = width + 'px'
      if (
        doc.documentElement.scrollWidth >
        doc.documentElement.clientWidth + 1
      ) {
        return {
          problem:
            'The ' +
            (index ? 'empty' : 'fixture') +
            ' panel overflows at ' +
            width +
            'px. Wrap or constrain wide content and rebuild.',
        }
      }
      for (const el of doc.querySelectorAll(
        'button,input:not([type=hidden]),select,textarea',
      )) {
        if (!el.getClientRects().length) continue
        const labelled = (el.getAttribute('aria-labelledby') || '')
          .split(/\s+/)
          .some((id) => doc.getElementById(id)?.textContent.trim())
        if (
          !el.innerText.trim() &&
          !el.getAttribute('aria-label')?.trim() &&
          !el.title &&
          !el.placeholder &&
          !Array.from(el.labels || []).some((label) =>
            label.textContent.trim(),
          ) &&
          !labelled
        )
          return {
            problem:
              'A visible ' +
              el.tagName.toLowerCase() +
              ' has no accessible name. Give it a label before pinning.',
          }
      }
    }
    frame.remove()
  }
  return { ok: true }
}
exports.inspectAppLayout = async (views, signal) => {
  if (
    !Array.isArray(views) ||
    views.length !== 2 ||
    views.some((v) => typeof v !== 'string' || v.length > 192000)
  )
    throw Error('Invalid preview')
  if (!isolatedSession) {
    isolatedSession = session.fromPartition('app-layout', { cache: false })
    isolatedSession.setPermissionRequestHandler((_w, _p, reply) => reply(false))
    isolatedSession.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*', 'file://*/*'] },
      (_d, reply) => reply({ cancel: true }),
    )
    css = ['frame-base.css', 'issue-queue.css']
      .map((name) =>
        fs.readFileSync(path.join(__dirname, '../runtime/apps', name), 'utf8'),
      )
      .join('\n')
  }
  const win = new BrowserWindow({
    show: false,
    width: 820,
    height: 800,
    webPreferences: {
      session: isolatedSession,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  const close = () => {
    if (!win.isDestroyed()) win.destroy()
  }
  const timer = setTimeout(close, 10000)
  signal.addEventListener('abort', close, { once: true })
  try {
    signal.throwIfAborted()
    await win.loadURL('about:blank')
    return await win.webContents.executeJavaScript(
      '(' +
        measure.toString() +
        ')(' +
        JSON.stringify(views) +
        ',' +
        JSON.stringify(css) +
        ')',
    )
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', close)
    close()
  }
}
