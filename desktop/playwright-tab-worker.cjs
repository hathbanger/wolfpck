const { tools } = require('playwright-core/lib/coreBundle')

const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

let browser
let closing = false
async function close() {
  if (closing) return
  closing = true
  await browser?.close().catch(() => {})
  process.exit(0)
}
process.once('disconnect', () => void close())

async function attach() {
  // The desktop launches this worker with a clean environment. Chrome presents
  // Playwright’s own picker, and the owner selects the tab to share.
  // An explicit executable lets Chrome open its own extension picker without
  // Playwright inspecting the Mac owner's protected Chrome profile directory.
  const cli = { extension:true, background:true, browser:'chrome', cdpTimeout:60_000,
    ...(process.platform === 'darwin' && { executablePath:macChrome }),
  }
  const config = await tools.resolveCLIConfigForMCP(cli,{})
  const result = await tools.createBrowserWithInfo(config,{clientName:'Wolfpack X',cwd:process.cwd()},cli,{title:'Wolfpack X'})
  browser = result.browser
  if (result.ownership !== 'attached') throw Error('Expected an attached browser.')
  if (!process.connected) return close()
  process.send({ endpoint:result.endpoint })
}
void attach().catch(error => {
  if (process.connected) {
    const message = error?.message ?? ''
    const reason = /Playwright Extension not found/i.test(message) ? 'missing-extension'
      : /Playwright extension did not connect within/i.test(message) ? 'approval-timeout'
      : 'attach-failed'
    process.send({ error:reason })
  } else void close()
})
