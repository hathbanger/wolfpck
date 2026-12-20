import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync, watch, type FSWatcher } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

type Change = 'native' | 'renderer' | 'frame' | 'host'

export function watchDevelopment(electron: string, args: string[]) {
  const root = resolve(import.meta.dirname, '..')
  const profile = resolve(process.env.WOLFPACK_PROFILE ?? join(homedir(), 'Library', 'Application Support', 'wolfpack-dev-live'))
  mkdirSync(profile, { recursive: true, mode: 0o700 })
  const renderer = mkdtempSync(join(profile, 'renderer-'))
  const env = {
    ...process.env,
    WOLFPACK_NODE: process.execPath,
    WOLFPACK_PROFILE: profile,
    WOLFPACK_DEV_RENDERER: renderer,
  }
  const watchers: FSWatcher[] = []
  const pending = new Set<Change>()
  const runtimeChecks = new Set(['runtime/service.ts', 'server/main.ts', 'server/daemon.ts'])
  let app: ChildProcess | undefined
  let build: ChildProcess | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let rebuilding = false
  let restarting = false
  let stopping = false

  async function stopApp() {
    const child = app
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, 'exit')
    child.kill('SIGTERM')
    const force = setTimeout(() => child.kill('SIGKILL'), 5000)
    try { await exited } finally { clearTimeout(force) }
  }

  async function stop() {
    if (stopping) return
    stopping = true
    clearTimeout(timer)
    watchers.forEach(watcher => watcher.close())
    const builder = build
    if (builder) {
      const closed = once(builder, 'close')
      builder.kill('SIGTERM')
      await closed
    }
    await stopApp()
    rmSync(renderer, { recursive: true, force: true })
  }

  function launch() {
    const child = spawn(electron, ['.', ...args], { cwd: root, env, stdio: 'inherit' })
    app = child
    child.once('error', error => {
      console.error('Wolfpack development window could not open.', error)
      process.exitCode = 1
      void stop()
    })
    child.once('exit', code => {
      if (app === child) app = undefined
      if (restarting || stopping) return
      process.exitCode = code ?? 0
      void stop()
    })
  }

  async function node(...args: string[]) {
    const child = spawn(process.execPath, args, { cwd: root, env, stdio: 'inherit' })
    build = child
    try {
      const [code] = await once(child, 'close')
      if (code !== 0) throw Error(args[0] + ' exited with status ' + code)
    } finally {
      build = undefined
    }
  }

  async function rebuild() {
    if (rebuilding || stopping) return
    rebuilding = true
    try {
      while (pending.size && !stopping) {
        const changes = new Set(pending)
        pending.clear()
        try {
          if (changes.has('host')) {
            const files = [...runtimeChecks]
            runtimeChecks.clear()
            for (const file of files) if (existsSync(join(root,file))) await node('--check',file)
          }
          if (changes.has('native')) {
            for (const script of ['scripts/build-codex-guard.mjs', 'scripts/build-vault.mjs', 'scripts/build-desktop-app.mjs']) {
              if (existsSync(join(root, script))) await node(script)
              if (stopping) return
            }
          }
          if (changes.has('renderer')) {
            await node('node_modules/vite/bin/vite.js', 'build', '--outDir', renderer, '--emptyOutDir=false', '--logLevel', 'warn')
          }
          if (stopping) return
          if (changes.has('frame')) await node('scripts/build-app-frame.mjs', renderer)
          if (stopping) return
          if (!app || changes.has('host')) {
            restarting = true
            try { await stopApp() } finally { restarting = false }
            if (!stopping) launch()
            console.log('Wolfpack Dev opened using ' + profile)
          } else {
            app.kill('SIGUSR2')
            console.log('Wolfpack Dev reloaded the renderer')
          }
        } catch (error) {
          if (stopping) return
          console.error('Wolfpack Dev is waiting for the next source change.', error)
          const changedDuringBuild = pending.size > 0
          for (const change of changes) pending.add(change)
          if (!changedDuringBuild) return
        }
      }
    } finally {
      rebuilding = false
    }
  }

  function schedule(...changes: Change[]) {
    changes.forEach(change => pending.add(change))
    clearTimeout(timer)
    timer = setTimeout(() => void rebuild(), 200)
  }
  function observe(directory: string, changes: Change[], includes?: Set<string>) {
    if (!existsSync(join(root, directory))) return
    watchers.push(watch(join(root, directory), { recursive: !includes }, (_, file) => {
      if (includes && file && !includes.has(file)) return
      if ((directory==='runtime' || directory==='server') && file?.endsWith('.ts')) runtimeChecks.add(join(directory,file))
      schedule(...changes)
    }))
  }

  observe('ui', ['renderer'])
  observe('desktop', ['host'])
  observe('runtime', ['host', 'frame', 'renderer'])
  observe('server', ['host'])
  observe('docs', ['host'])
  observe('native', ['native', 'host'])
  observe('scripts', ['renderer', 'frame'], new Set(['build-app-frame.mjs', 'game-icons.ts']))
  observe('.', ['renderer'], new Set(['index.html', 'vite.config.ts']))
  observe('.', ['renderer', 'host'], new Set(['package.json']))
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void stop())
  schedule('native', 'renderer', 'frame', 'host')
}
