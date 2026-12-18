import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute } from 'node:path'

// Only for a trusted, exclusively staged tree, with no host sockets, special
// files, nested mounts or protected files. Do not pass a live Pack homebase:
// mount namespaces cannot express Seatbelt's path-pattern denies.
export type LinuxPolicy = {
  backend: 'bubblewrap'
  workspace: string
  access: 'read-only' | 'write'
  network: 'offline' | 'online'
}

export function bubblewrapArgs(policy: LinuxPolicy, argv: string[], session: 'new' | 'guard' = 'new'): string[] {
  if ((policy.access !== 'read-only' && policy.access !== 'write') ||
      (policy.network !== 'offline' && policy.network !== 'online') ||
      !isAbsolute(policy.workspace) || !argv[0])
    throw new Error('Invalid Bubblewrap command policy.')
  const root = realpathSync(policy.workspace)
  if (root === '/' || !lstatSync(root).isDirectory())
    throw new Error('Bubblewrap requires a staged workspace directory.')

  return [
    '--unshare-all', '--unshare-user', '--disable-userns', '--die-with-parent',
    ...(session === 'new' ? ['--new-session'] : []),
    ...(policy.network === 'online' ? ['--share-net'] : []),
    '--clearenv',
    '--setenv', 'PATH', '/usr/local/bin:/usr/bin:/bin',
    '--setenv', 'HOME', '/nonexistent',
    '--setenv', 'TMPDIR', '/workspace',
    '--setenv', 'LANG', 'C.UTF-8',
    '--setenv', 'PYTHONDONTWRITEBYTECODE', '1',
    '--proc', '/proc', '--dev', '/dev',
    ...['/usr', '/bin', '/lib', '/lib64'].flatMap((path) => ['--ro-bind-try', path, path]),
    '--ro-bind-try', '/etc/ld.so.cache', '/etc/ld.so.cache',
    ...(policy.network === 'online' ? ['/etc/resolv.conf', '/etc/hosts', '/etc/nsswitch.conf']
      .flatMap((path) => ['--ro-bind-try', path, path]) : []),
    policy.access === 'write' ? '--bind' : '--ro-bind', root, '/workspace',
    '--chdir', '/workspace', '--remount-ro', '/', '--', ...argv,
  ]
}
