import { existsSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'

const version = '9.15.4'
/** The check runs in the macOS sandbox with the pnpm this computer already has. */
export const noTypedWorkspace =
  process.platform !== 'darwin' || !existsSync(join(userInfo().homedir, '.cache/node/corepack/v1/pnpm', version))

// Stands in for a compiler: every `BAD <name>` in a package's source is one error, and app needs core's build.
const compiler = `import { existsSync, readdirSync, readFileSync } from 'node:fs'
let bad = 0
for (const file of readdirSync('src'))
  readFileSync('src/' + file, 'utf8').split('\\n').forEach((line, i) => {
    const name = /BAD (\\w+)/.exec(line)?.[1]
    if (name) bad++, console.log('src/' + file + '(' + (i + 1) + ',1): error TS2304: Cannot find name ' + name + '.')
  })
if (process.argv[2] && !existsSync(process.argv[2])) throw Error('core was not built')
process.exit(bad ? 2 : 0)
`
const build = `import { mkdirSync, writeFileSync } from 'node:fs'
mkdirSync('dist', { recursive: true }); writeFileSync('dist/index.js', '')
`
const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n'

export const typedWorkspace: Record<string, string> = {
  'package.json': json({ name: 'ledger', private: true, packageManager: 'pnpm@' + version }),
  'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
  'pnpm-lock.yaml': `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  .: {}

  packages/app:
    dependencies:
      '@ledger/core':
        specifier: workspace:*
        version: link:../core

  packages/core: {}
`,
  'compile.mjs': compiler,
  'build.mjs': build,
  'packages/core/package.json': json({
    name: '@ledger/core',
    version: '1.0.0',
    scripts: { build: 'node ../../build.mjs', typecheck: 'node ../../compile.mjs' },
  }),
  'packages/core/src/index.ts': 'export {}\n',
  'packages/app/package.json': json({
    name: '@ledger/app',
    version: '1.0.0',
    scripts: { typecheck: 'node ../../compile.mjs node_modules/@ledger/core/dist/index.js' },
    dependencies: { '@ledger/core': 'workspace:*' },
  }),
  'packages/app/src/index.ts': 'BAD already\n',
  'packages/app/src/notes.md': 'notes\n',
}
