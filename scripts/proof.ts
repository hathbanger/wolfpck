import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const here = import.meta.dirname
const suffix = /-proof(\.test)?\.ts$/
const proofs = readdirSync(here).filter((file) => suffix.test(file)).sort()
const label = (file: string) => file.replace(suffix, '')
const aliases: Record<string, string> = JSON.parse(readFileSync(join(here, '../package.json'), 'utf8')).scripts

const [name, ...rest] = process.argv.slice(2)
if (!name || name === '--list') {
  for (const file of proofs) console.log(label(file))
  process.exit(0)
}
const file = proofs.find((candidate) => label(candidate) === name)
if (!file) {
  console.error(`No proof named ${name}. Run "npm run proof" to list them.`)
  process.exit(1)
}
const flags = new Set<string>(rest.filter((arg) => arg === '--peer' || arg === '--no-build'))
const args = rest.filter((arg) => !flags.has(arg))
const run = (command: string, commandArgs: string[]) => {
  const result = spawnSync(command, commandArgs, { stdio: 'inherit' })
  if (result.status !== 0) process.exit(result.status ?? 1)
}
const alias = Object.keys(aliases).find((key) => key.startsWith('proof:') && aliases[key].includes(`scripts/${file}`) && !aliases[key].includes('npm run proof:'))
if (alias && !flags.size) run('npm', ['run', alias, '--', ...args])
else {
  if (flags.has('--peer')) run('npm', ['run', 'peer'])
  if (!flags.has('--no-build')) run('npm', ['run', 'build'])
  run(process.execPath, file.endsWith('.test.ts') ? ['--test', join(here, file), ...args] : [join(here, file), ...args])
}
