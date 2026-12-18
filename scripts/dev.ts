import { spawn } from 'node:child_process'
import { developmentElectron } from './mac-bundle.ts'

if (process.argv[2] === '--watch') {
  const { watchDevelopment } = await import('./dev-watch.ts')
  watchDevelopment(developmentElectron(), process.argv.slice(3))
} else {
  const child = spawn(developmentElectron(), ['.'], {
    stdio: 'inherit', env: { ...process.env, WOLFPACK_NODE: process.execPath },
  })
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => child.kill(signal))
  child.on('exit', (code, signal) => { process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 1) })
}
