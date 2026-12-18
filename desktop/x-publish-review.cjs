const { BrowserWindow, nativeTheme } = require('electron')

const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\r', '&#13;')
const confirmUrl = 'https://wolfpack.invalid/confirm'
const cancelUrl = 'https://wolfpack.invalid/cancel'

function reviewXPublication(parent, { recipient, text, signal }) {
  const title = 'Publish on X'
  if (signal.aborted) return Promise.resolve(false)
  const review = new BrowserWindow({
    parent, modal: true, show: false, width: 560, height: 480,
    minWidth: 420, minHeight: 320, title,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#241f27' : '#faf7f0',
    webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true },
  })
  const html = `<!doctype html><html lang="en"><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action https://wolfpack.invalid">
  <title>${escape(title)}</title>
  <style>
    :root{color-scheme:light dark;font:14px -apple-system,BlinkMacSystemFont,sans-serif}
    *{box-sizing:border-box}
    body{margin:0;height:100dvh;padding:22px;display:grid;grid-template-rows:auto minmax(0,1fr) auto;gap:14px;
      background:light-dark(#faf7f0,#241f27);color:light-dark(#30251c,#f4eaf5)}
    h1{font-size:21px;margin:0 0 4px;line-height:1.25}
    p{margin:0;overflow-wrap:anywhere;opacity:.72}
    pre{margin:0;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;padding:14px;border:1px solid
      light-dark(#d5c7b5,#514457);border-radius:11px;background:light-dark(#fffdfa,#302738);font:inherit;line-height:1.48}
    footer{display:flex;justify-content:flex-end;gap:8px}
    button{font:inherit;border:1px solid light-dark(#d5c7b5,#665471);padding:8px 15px;border-radius:20px;
      background:transparent;color:inherit;cursor:pointer}
    .primary{background:light-dark(#38291c,#e7c8f2);color:light-dark(#fff9ee,#2e2133);border-color:transparent;font-weight:600}
  </style>
  <header><h1>${escape(title)}</h1><p>${escape(recipient)}</p></header>
  <pre tabindex="0" aria-label="Message preview"><span>${escape(text)}</span></pre>
  <footer>
    <form action="${cancelUrl}"><button type="submit">Cancel</button></form>
    <form action="${confirmUrl}"><button class="primary" type="submit">Publish</button></form>
  </footer></html>`
  return new Promise(resolve => {
    let done = false
    const finish = approved => {
      if (done) return
      done = true
      signal.removeEventListener('abort', cancel)
      resolve(approved)
      if (!review.isDestroyed()) review.destroy()
    }
    const cancel = () => finish(false)
    signal.addEventListener('abort', cancel, { once: true })
    review.once('closed', cancel)
    review.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    review.webContents.on('will-navigate', (event, url) => {
      event.preventDefault()
      if (url === confirmUrl || url === confirmUrl + '?') finish(true)
      if (url === cancelUrl || url === cancelUrl + '?') cancel()
    })
    review.webContents.on('before-input-event', (_event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') cancel()
    })
    review.once('ready-to-show', () => review.show())
    void review.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(cancel)
  })
}

module.exports = { reviewXPublication }
