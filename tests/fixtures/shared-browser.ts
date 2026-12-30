import { globSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { browserCache } from '../../runtime/sandbox.ts'

export const playwrightCore = dirname(createRequire(import.meta.url).resolve('playwright-core/package.json'))
const read = (file: string) => JSON.parse(readFileSync(join(playwrightCore, file), 'utf8'))
const shell = read('browsers.json').browsers.find(({ name }: { name: string }) => name === 'chromium-headless-shell')

// Only the build this Playwright asks for. An older one can crash in the command sandbox for reasons of its own.
const build = 'chromium_headless_shell-' + shell.revision
export const headlessShell: string | undefined = globSync(
  join(browserCache, build, '*', '{chrome-headless-shell,headless_shell}'),
)[0]

const missing =
  `${build} is not in ${browserCache}. Run: ` +
  `PLAYWRIGHT_SKIP_BROWSER_GC=1 npx playwright-core@${read('package.json').version} install chromium-headless-shell`

/** CI has to say that the browser is gone, instead of passing without the test. */
export const withoutBrowser = !headlessShell && !process.env.CI ? missing : false
export function needBrowser() {
  if (!headlessShell) throw Error(missing)
  return headlessShell
}
