// Install only this evaluator. The live server and its deployment checkout stay untouched.
import { copyFileSync, existsSync, mkdirSync, unlinkSync, writeFileSync, realpathSync, readFileSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'

const { values } = parseArgs({ options: { packs: { type: 'string' }, remove: { type: 'boolean' } } })
if (process.platform !== 'darwin') throw Error('Use run.ts directly on this platform.')
const label = 'com.wolfpack.repair-eval'
const home = join(homedir(), '.wolfpack/harness-eval/rsi')
const local = join(home, 'worker')
const plist = join(homedir(), 'Library/LaunchAgents', label + '.plist')
const domain = 'gui/' + process.getuid!()
const service = domain + '/' + label
process.umask(0o077)

const xml = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const entry = join(local, 'scripts/rsi/run.ts')
const installed = existsSync(plist)
if (installed && !readFileSync(plist, 'utf8').includes('<string>' + xml(entry) + '</string>'))
  throw Error('A different job already uses this label.')
const loaded = spawnSync('launchctl', ['print', service], { stdio: 'ignore' }).status === 0
if (loaded && !installed) throw Error('A different service is loaded.')
if (values.remove) {
  if (loaded) execFileSync('launchctl', ['bootout', service])
  if (installed) unlinkSync(plist)
  console.log('Evaluator stopped. Local reports retained in', home)
} else {
  if (!values.packs) throw Error('Supply --packs with the directory containing the Pack folders.')
  const packs = realpathSync(values.packs)
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const files = [
    'scripts/rsi/run.ts',
    'scripts/rsi/render.ts',
    'scripts/rsi/dashboard.css',
    'scripts/rsi/evaluate.ts',
    'scripts/rsi/session-signals.ts',
    'scripts/rsi/reply-outcomes.ts',
    'runtime/reply-samples.ts',
    'runtime/reply-verdicts.ts',
    'runtime/source-context.ts',
    'runtime/allowance-notice.ts',
    'scripts/rsi/ledger.ts',
    'runtime/apps/repair-learning.ts',
    'runtime/apps/repair-outcomes.ts',
  ]
  for (const file of files) if (!existsSync(join(root, file))) throw Error('Missing ' + file)
  const config = `<?xml version="1.0" encoding="UTF-8"?>
  <plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array>${[process.execPath, entry, '--packs', packs, '--out', home].map((a) => '<string>' + xml(a) + '</string>').join('')}</array>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>900</integer>
  <key>Nice</key><integer>5</integer>
  <key>LowPriorityIO</key><true/>
  <key>StandardOutPath</key><string>${xml(join(home, 'runs.log'))}</string>
  <key>StandardErrorPath</key><string>${xml(join(home, 'errors.log'))}</string>
  </dict></plist>`
  if (loaded) execFileSync('launchctl', ['bootout', service])
  for (const file of files) {
    mkdirSync(resolve(local, file, '..'), { recursive: true, mode: 0o700 })
    copyFileSync(join(root, file), join(local, file))
  }
  writeFileSync(join(local, 'package.json'), '{"type":"module"}\n', { mode: 0o600 })
  mkdirSync(resolve(plist, '..'), { recursive: true })
  writeFileSync(plist, config, { mode: 0o600 })
  execFileSync('plutil', ['-lint', plist])
  execFileSync('launchctl', ['bootstrap', domain, plist])
  console.log('Scheduled every 15 minutes while signed in.', join(home, 'index.html'))
}
