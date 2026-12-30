import { run as runSeatbelt } from './sandbox/seatbelt.ts'
import { bubblewrapArgs, type LinuxPolicy } from './sandbox/bubblewrap.ts'

export {
  browserCache, commandPolicy, ownProcessesOnly, offlinePolicy, serenaPolicy, formatterPolicy, testPolicy,
  packageTestPolicy, packageFetchPolicy, codexPolicy, codexGuardProofPolicy,
} from './sandbox/seatbelt.ts'
export type { LinuxPolicy } from './sandbox/bubblewrap.ts'

type Command<T> = {
  argv: string[]
  launch: (file: string, args: string[]) => T
  guard?: { file: string; lock: string; timeoutMs: number }
}

export function run<T>(policy: string | LinuxPolicy, command: Command<T>): T {
  if (process.platform === 'darwin' && typeof policy === 'string')
    return runSeatbelt(policy, command)
  if (process.platform === 'linux' && typeof policy === 'object' && policy?.backend === 'bubblewrap') {
    const guard = command.guard
    const args = bubblewrapArgs(policy, command.argv, guard ? 'guard' : 'new')
    if (guard)
      return command.launch(guard.file, ['run', guard.lock, String(guard.timeoutMs), 'bwrap', '--sync-fd', '4', ...args])
    return command.launch('/usr/bin/bwrap', args)
  }
  throw new Error('No sandbox backend can enforce this command policy on this host.')
}
