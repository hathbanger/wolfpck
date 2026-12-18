const { fork } = require('node:child_process')
const { homedir, tmpdir } = require('node:os')
const { join } = require('node:path')

const extensionUrl = 'https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm'
const setupError = message => Object.assign(new Error(message), { code:'X_TAB_SETUP' })
const approvalExpired = () => setupError('Chrome tab sharing expired. Retry and select only the signed-in X tab in the Playwright picker.')

async function attachXTab(signal) {
  signal.throwIfAborted()
  const worker = fork(join(__dirname,'playwright-tab-worker.cjs'),[],{
    execPath:process.execPath, execArgv:[], cwd:tmpdir(),
    env:{ HOME:homedir(), PATH:'/usr/bin:/bin', TMPDIR:tmpdir(), ELECTRON_RUN_AS_NODE:'1' },
    stdio:['ignore','ignore','ignore','ipc'],
  })

  let closing
  function close() {
    // The extension owns the normal Chrome window. Ending the relay releases
    // the shared tab without closing the browser context or signing anyone out.
    if (!closing) closing = new Promise(resolve => {
      if (!worker.pid || worker.exitCode !== null || worker.signalCode !== null) return resolve()
      const timer = setTimeout(() => worker.kill(),1000)
      worker.once('exit',() => {
        clearTimeout(timer)
        resolve()
      })
      if (worker.connected) worker.disconnect()
    })
    return closing
  }

  try {
    const endpoint = await new Promise((resolve,reject) => {
      const finish = (error,value) => {
        clearTimeout(timer)
        signal.removeEventListener('abort',cancel)
        worker.off('message',onMessage)
        worker.off('error',onError)
        worker.off('exit',onExit)
        if (error) reject(error)
        else resolve(value)
      }
      const cancel = () => finish(signal.reason ?? new Error('Tab sharing cancelled.'))
      const onError = () => finish(setupError('Wolfpack could not start Playwright’s tab-sharing connection.'))
      const onExit = () => finish(setupError('Playwright’s tab-sharing connection closed. Try opening the X tab again.'))
      const onMessage = message => {
        if (message?.error === 'missing-extension')
          return finish(setupError('Add Microsoft’s Playwright extension to the Chrome profile signed in to X: '+extensionUrl))
        if (message?.error === 'approval-timeout') return finish(approvalExpired())
        if (typeof message?.endpoint === 'string') return finish(null,message.endpoint)
        finish(setupError('Playwright could not connect. Open your signed-in X tab and allow Wolfpack to share it.'))
      }
      const timer = setTimeout(() => finish(approvalExpired()),65_000)
      signal.addEventListener('abort',cancel,{once:true})
      worker.once('message',onMessage)
      worker.once('error',onError)
      worker.once('exit',onExit)
      if (signal.aborted) cancel()
    })
    signal.throwIfAborted()
    const { chromium } = require('playwright-core')
    const browser = await chromium.connect(endpoint,{timeout:10000})
    signal.throwIfAborted()
    browser.once('disconnected',() => void close())
    const pages = browser.contexts().flatMap(context => context.pages())
    if (pages.length !== 1 || !pages[0].url().startsWith('https://x.com/'))
      throw setupError('Share just the signed-in X tab with Wolfpack in the Playwright extension.')
    return { page:pages[0], context:pages[0].context(), close }
  } catch (error) {
    await close()
    throw error
  }
}

module.exports = { attachXTab }
