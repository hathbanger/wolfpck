import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'

import { launchAgentLabel as label, launchAgent, launchctl, supervisor, supervisorStdout, type Launchctl } from '../profile-fence/supervisor.mts'

export { installedRoot, isLaunchAgentRoot, supervisorStdout } from '../profile-fence/supervisor.mts'

const string = (s: string) => `<string>${s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</string>`

export function requestSupervisedRestart(root: string, pid: number, options = supervisor(), supervisorPid?: number) {
  if (options.platform !== 'darwin' || !options.uid) throw Error('Restart requires a macOS LaunchAgent')
  const job = launchAgent(root, options)
  if (!job || (job.pid !== pid && (supervisorPid === undefined || job.pid !== supervisorPid))) throw Error('No running Wolfpack LaunchAgent matches this root')
  const { service } = job
  if (!options.run(['kill', 'SIGTERM', service]).ok) throw Error('Could not request a supervised restart')
}

type InstallOptions = {
  home?: string
  uid?: number
  platform?: string
  run?: Launchctl
  codexAccountHome?: string
  helper?: string
}

export function installLaunchAgent(root: string, {
  home = homedir(),
  uid = process.getuid?.(),
  platform = process.platform,
  run = launchctl,
  codexAccountHome,
  helper,
}: InstallOptions = {}) {
  if (platform !== 'darwin' || !uid) {
    throw Error('Install requires a signed-in macOS user. Do not run it with sudo.')
  }
  if (codexAccountHome !== undefined && (!isAbsolute(codexAccountHome) || /[\x00-\x1f]/.test(codexAccountHome))) {
    throw Error('Use an absolute directory for --codex-account-home.')
  }
  if (helper !== undefined && (!isAbsolute(helper) || /[\x00-\x1f]/.test(helper))) throw Error('The Wolfpack Server helper needs an absolute path.')
  const domain = `gui/${uid}`
  const service = `${domain}/${label}`
  const agents = join(home, 'Library', 'LaunchAgents')
  const plist = join(agents, `${label}.plist`)
  const logDir = join(root, 'server')
  const stdout = supervisorStdout(root)
  const stderr = join(logDir, 'wolfpackd.stderr.log')
  const node = [process.execPath, join(import.meta.dirname, 'main.ts'), '--root', root]
  const path = `${dirname(process.execPath)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`
  const render = (withHelper: boolean, withCodex: boolean, interactive = true) => {
    const args = withHelper && helper ? [helper, ...node] : node
    const env = `<key>PATH</key>${string(path)}${withCodex && codexAccountHome !== undefined ? `<key>WOLFPACK_CODEX_ACCOUNT_HOME</key>${string(codexAccountHome)}` : ''}`
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key>${string(label)}
  <key>ProgramArguments</key><array>${args.map(string).join('')}</array>
  <key>WorkingDirectory</key>${string(dirname(import.meta.dirname))}
  <key>EnvironmentVariables</key><dict>${env}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>${interactive ? '\n  <key>ProcessType</key><string>Interactive</string>' : ''}
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key>${string(stdout)}
  <key>StandardErrorPath</key>${string(stderr)}
</dict></plist>
`
  }
  const config = render(true, true)
  const legacy = [...new Set([true, false].flatMap((interactive) =>
    [render(true, true, interactive), render(false, true, interactive), render(true, false, interactive), render(false, false, interactive)]))].filter((c) => c !== config)
  let existing: string | undefined
  try { existing = readFileSync(plist, 'utf8') }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
  const upgrading = existing !== undefined && legacy.includes(existing)
  if (existing !== undefined && existing !== config && !upgrading) {
    throw Error(`A different Wolfpack LaunchAgent already exists at ${plist}. Unload and remove it before reinstalling.`)
  }
  const loaded = run(['print', service]).ok
  if (loaded && upgrading) {
    throw Error(`Unload the existing Wolfpack LaunchAgent at ${service} before updating it.`)
  }
  if (loaded && existing === undefined) {
    throw Error(`A Wolfpack LaunchAgent is already loaded at ${service}. Unload it before installing.`)
  }
  if (!loaded) {
    mkdirSync(logDir, { recursive: true, mode: 0o700 })
    mkdirSync(agents, { recursive: true, mode: 0o700 })
    if (existing === undefined) writeFileSync(plist, config, { flag: 'wx', mode: 0o600 })
    if (upgrading) {
      const pendingDir = mkdtempSync(join(agents, '.wolfpack-launch-agent-'))
      const pending = join(pendingDir, label + '.plist')
      try {
        writeFileSync(pending, config, { flag: 'wx', mode: 0o600 })
        if (readFileSync(plist, 'utf8') !== existing)
          throw Error('The existing Wolfpack LaunchAgent changed during installation.')
        renameSync(pending, plist)
      } finally {
        rmSync(pendingDir, { recursive: true, force: true })
      }
    }
    const result = run(['bootstrap', domain, plist])
    if (!result.ok) throw Error(`Could not load ${plist}: ${result.error || 'launchctl bootstrap failed'}`)
  }
  return { service, plist, stdout, stderr }
}
