// A fake provider. Never load the real CLI or contact the network.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [scenario, ...args] = process.argv.slice(2)
const home = process.env.CODEX_HOME
if (!home || process.env.HOME !== home) process.exit(2)
const file = join(home, 'auth.json')
if (scenario === 'resume') {
  const previous = JSON.parse(readFileSync(file, 'utf8'))
  if (previous.refresh !== 'SYNTHETIC_REFRESH_1') process.exit(3)
  writeFileSync(file, JSON.stringify({ refresh: 'SYNTHETIC_REFRESH_2' }), { mode: 0o600 })
} else {
  if (JSON.stringify(args) !== JSON.stringify(['-c', 'cli_auth_credentials_store="file"', 'login', '--device-auth'])) process.exit(4)
  console.log('https://device.example.invalid/enroll SYNTHETIC_USER_CODE')
  if (scenario === 'cancel') process.exit(130)
  if (scenario === 'error') {
    console.error('SYNTHETIC_PROVIDER_SECRET')
    process.exit(1)
  }
  if (scenario !== 'login') process.exit(5)
  writeFileSync(file, JSON.stringify({ refresh: 'SYNTHETIC_REFRESH_1' }), { flag: 'wx', mode: 0o600 })
}
