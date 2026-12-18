import { test, expect } from '@playwright/test'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

test('saved fixture name survives full navigation', async ({ page }, info) => {
  const html = readFileSync(
    join(process.cwd(), 'tests/fixtures/coding/form.html'),
  )
  info.annotations.push({
    type: 'fixture-sha256',
    description: createHash('sha256').update(html).digest('hex'),
  })
  const server = createServer((_req, res) =>
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(html),
  )
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  try {
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw Error('No preview port')
    await page.goto('http://127.0.0.1:' + addr.port)
    await page.getByRole('textbox', { name: 'Name' }).fill('Isolated Pack')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.reload()
    await expect(page.locator('output')).toHaveText('Isolated Pack')
  } finally {
    server.closeAllConnections()
    server.close()
  }
})
