import { connect, Offline } from './client.ts'
import { openTerminal } from './app.ts'
import { otherServerHint } from '../cli-root.ts'

export async function startTerminal(root: string, pack?: string) {
  const connection = connect(root)
  try {
    await connection.call('POST', '/v1/command', { action: 'packs', args: {} }, 10_000)
  } catch (error) {
    const down =
      error instanceof Offline ||
      (error instanceof Error && (error.name === 'TypeError' || error.name === 'TimeoutError'))
    console.error(
      down
        ? 'Wolfpack isn’t answering. Open the Wolfpack app, or start the server with `wolfpack install`, then try again.' +
            otherServerHint(root)
        : error instanceof Error
          ? error.message
          : String(error),
    )
    process.exitCode = 1
    return
  }
  await new Promise<void>((done) => {
    const app = openTerminal(connection, { pack, onExit: done })
    process.once('SIGTERM', app.close)
    process.once('SIGHUP', app.close)
  })
}
