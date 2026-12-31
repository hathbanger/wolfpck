import { userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { gitSettings, type InnerRepositories } from './git-settings.ts'

type Command<T> = {
  argv: string[]
  launch: (file: string, args: string[]) => T
  guard?: { file: string; lock: string; timeoutMs: number }
}

// Keep process I/O and cancellation with the caller, while applying the same
// Seatbelt invocation to spawns, execFile, and MCP transports.
export function run<T>(policy: string, { argv, launch, guard }: Command<T>): T {
  if (guard) {
    // The native Seatbelt backend (native/codex-guard.c) holds the lock and
    // enforces the deadline. Its argv[4] is the sandbox process's argv[0].
    return launch(guard.file, ['run', guard.lock, String(guard.timeoutMs), 'sandbox-exec', '-p', policy, ...argv])
  }
  return launch('/usr/bin/sandbox-exec', ['-p', policy, ...argv])
}

// Agent and pull request code sees the arguments and environment of its own processes only. Keep this after every allow rule. macOS answers when either kind of rule lets it, so both are needed.
export const ownProcessesOnly =
  '(deny sysctl-read (sysctl-name-prefix "kern.procargs"))(deny process-info*)(allow process-info* (target self) (target same-sandbox))'

const tree = (path: string) => '(subpath ' + JSON.stringify(path) + ')'

// A service that listens on a socket file works with its own rights, not the sandbox's. So a command may connect only to
// those in folders it already has, and to the one macOS looks names up with. The kernel compares the resolved path, so a
// link to another socket stays shut.
export const socketFiles = (...folders: string[]) =>
  '(allow network-outbound (literal "/private/var/run/mDNSResponder") ' + folders.map(tree).join(' ') + ')'

// Other macOS services also work with their own rights. system.sb already allows the ones every program needs. These add
// name lookup, checking certificates, watching files, and Chromium's own helper processes finding their browser.
// Leave out com.apple.sysmond, which pgrep needs: it gives out the arguments of every process.
export const systemServices =
  '(allow mach-lookup (global-name "com.apple.SystemConfiguration.DNSConfiguration") (global-name "com.apple.SystemConfiguration.configd") ' +
  '(global-name "com.apple.TrustEvaluationAgent") (global-name "com.apple.FSEvents") ' +
  '(global-name-regex #"^org[.]chromium[.][^.]+[.]MachPortRendezvousServer[.]"))'

type CommandWorkspace = { root: string; excluded: string[]; readOnly?: boolean; gitDirs?: string[]; inner?: InnerRepositories }

export const browserCache = join(userInfo().homedir, 'Library', 'Caches', 'ms-playwright')

// Node looks for the nearest package.json in every folder above a script, and from 24.21 on it stops when it may not read
// one it finds. Only that exact file opens: the kernel compares the resolved path, so a link to another file stays shut,
// and a folder with this name cannot be listed. Later rules that keep a path out win only over file-read*.
function parentPackages(root: string) {
  const files: string[] = []
  for (let dir = dirname(root); ; dir = dirname(dir)) {
    files.push('(literal ' + JSON.stringify(join(dir, 'package.json')) + ')')
    if (dir === dirname(dir)) return '(allow file-read* (require-all (vnode-type REGULAR-FILE) (require-any ' + files.join(' ') + ')))'
  }
}

export function commandPolicy(
  file: string,
  scratch: string,
  workspace?: CommandWorkspace,
  network = false,
) {
  const root = workspace?.root ?? scratch
  const online = network && !!workspace && !workspace.readOnly
  // Electron sets HOME to the Pack profile. Installed toolchains belong to the OS account.
  const local = userInfo().homedir
  const installs = [
    '/usr/bin',
    '/bin',
    '/usr/libexec',
    '/nix/store',
    '/Library/Developer/CommandLineTools',
    '/Applications/Xcode.app/Contents',
    ...['/opt/homebrew', '/usr/local'].flatMap((prefix) =>
      ['bin', 'opt', 'Cellar', 'lib', 'share'].map((dir) => join(prefix, dir)),
    ),
    ...[
      '.local/bin',
      '.local/share/uv/tools',
      '.local/share/uv/python',
      '.nvm/versions/node',
      '.volta/tools/image',
      '.cargo/bin',
      '.rustup/toolchains',
    ].map((dir) => join(local, dir)),
  ]
  const runtime = installs.map(tree).join(' ')
  return [
    '(version 1)(deny default)(allow syscall*)(allow mach-bootstrap)(import "system.sb")',
    '(allow sysctl-read process-fork)(allow signal (target children) (target self))',
    '(allow ipc-posix-sem (ipc-posix-name-regex #"^/?mp-[a-z0-9_]+$"))',
    '(allow file-read-metadata file-test-existence)',
    '(allow file-read* file-map-executable process-exec ' +
      runtime +
      ' (literal ' +
      JSON.stringify(file) +
      ') ' +
      [root, ...(workspace?.gitDirs ?? []), scratch].map(tree).join(' ') +
      ')',
    ...(workspace ? [parentPackages(root)] : []),
    '(allow file-write* ' + (workspace?.readOnly ? '' : [root, ...(workspace?.gitDirs ?? [])].map(tree).join(' ') + ' ') + tree(scratch) + ')',
    ...(online
      ? [
          '(allow system-socket)(allow network-outbound (remote ip))' + socketFiles(root, ...(workspace.gitDirs ?? []), scratch, browserCache),
          '(allow network-bind network-inbound (local ip "localhost:*") ' + tree(root) + ' ' + tree(scratch) + ')',
          // Git outside the sandbox believes the file monitor that listens in its folder.
          ...['(regex #"/[.]git(/|$)")', ...(workspace.gitDirs ?? []).map(tree)].map(
            (git) => '(deny network-bind network-inbound ' + git + ')(deny file-write* (require-all (vnode-type SOCKET) ' + git + '))',
          ),
          '(allow file-read* (subpath "/private/etc/ssl"))',
          '(allow file-read* file-write* process-exec file-map-executable ' + tree(browserCache) + ')',
          systemServices + '(allow mach-register (global-name-regex #"^org[.]chromium[.]"))(allow signal (target same-sandbox))',
        ]
      : []),
    // AppKit aborts on registration in this headless sandbox. This also covers Playwright child launches.
    '(deny process-exec (regex #"/Electron[.]app/Contents/MacOS/Electron$"))',
    // Agents may create repositories anywhere they can write. Only the workspace's own repository keeps its settings
    // and hooks, because the owner's Git runs those outside the sandbox.
    ...(workspace && !workspace.readOnly ? gitSettings(root, workspace.gitDirs ?? [], workspace.inner) : []),
    '(deny file-read* file-write* network-outbound network-bind network-inbound (regex #"/([.]env([.][^/]*)?|[.]npmrc|[.]netrc|[.]pypirc|[.]git-credentials|[.]ssh|[.]gnupg|[.]aws|credentials[.]json|[^/]*[.](pem|p12|key))(/|$)"))',
    // The rule above hides every .pem file. This one is the Mac's public certificate list, which curl and git need for
    // HTTPS. The kernel compares the resolved path, so a link or a copy elsewhere stays hidden.
    ...(online ? ['(allow file-read* (literal "/private/etc/ssl/cert.pem"))'] : []),
    ...(workspace?.excluded ?? []).map(
      (path) =>
        '(deny file-read* file-write* file-map-executable process-exec network-outbound network-bind network-inbound ' +
        tree(path) +
        ')',
    ),
    ownProcessesOnly,
  ].join('\n')
}

// Refuse network at the OS boundary, including descendants of the OSS scanner.
export const offlinePolicy = '(version 1)(allow default)(deny mach-lookup)(import "system.sb")(deny network*)'

export function serenaPolicy(dir: string, allow: string[]) {
  return '(version 1)(allow default)(deny mach-lookup)(import "system.sb")(allow mach-lookup (global-name "com.apple.FSEvents"))(deny network*)(deny file-read-data)(import "dyld-support.sb")(allow file-read-data (literal "/") ' +
      allow.map((path) => '(subpath ' + JSON.stringify(path) + ')').join(' ') +
      ')(deny file-write*)(allow file-write* (subpath ' +
      JSON.stringify(dir) +
      ') (literal "/dev/null"))' + ownProcessesOnly
}

export function formatterPolicy(node: string, pkg: string) {
  return '(version 1)(deny default)(import "system.sb")(allow sysctl-read)(allow file-read-metadata)'+
    '(allow file-read* (subpath "/System") (subpath "/usr/lib") (literal "/dev/null") (literal "/dev/urandom") (literal '+
    JSON.stringify(node)+') (subpath '+JSON.stringify(pkg)+'))(allow process-exec (literal '+JSON.stringify(node)+'))'+ownProcessesOnly
}

export function testPolicy(node: string, py: string, scratch: string, writable: string, shell = false) {
  const literal = JSON.stringify
  return '(version 1)(deny default)(import "system.sb")(allow process-fork)(allow signal (target self))(allow sysctl-read)(allow file-read-metadata)(allow file-read* (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/Library/Developer") (subpath "/Applications/Xcode.app/Contents/Developer") (literal "/dev/null") (literal "/dev/urandom") (literal ' +
    literal(node) +
    ') (subpath ' +
    literal(scratch) +
    '))(allow process-exec (literal ' +
    literal(node) +
    ') (literal ' +
    literal(py) +
    ') (subpath "/Library/Developer/CommandLineTools/usr/bin") (subpath "/Applications/Xcode.app/Contents/Developer/usr/bin"))' +
    // The same system programs a Jest or Vitest test may start.
    (shell ? '(allow process-exec (subpath "/bin") (subpath "/usr/bin"))(allow file-read* (subpath "/bin") (subpath "/usr/bin"))' : '') +
    '(allow file-read* (subpath ' + literal(writable) + '))(allow file-write* (subpath ' +
    literal(writable) +
    ') (literal "/dev/null"))' + ownProcessesOnly
}

export function packageTestPolicy(node: string, root: string, readable: string[], writable: string[], install: boolean) {
  const quote = JSON.stringify
  return '(version 1)(deny default)(import "system.sb")(allow sysctl-read file-read-metadata process-fork)(allow signal (target self))' +
        '(allow file-read* (literal ' +
        quote(node) +
        ')(literal "/dev/null")(literal "/dev/urandom")(literal "/private/etc/hosts")' +
        readable.map((f) => '(subpath ' + quote(f) + ')').join('') +
        ')' +
        '(allow file-write* (literal "/dev/null")' +
        writable.map((f) => '(subpath ' + quote(f) + ')').join('') +
        ')' +
        '(allow process-exec (literal ' +
        quote(node) +
        ')' +
        (install
          ? ''
          : '(subpath "/bin")(subpath "/usr/bin")(subpath ' +
            quote(root) +
            ')') +
        ')' + ownProcessesOnly
}

// The host's lockfile-only download: the package manager may reach HTTPS and DNS, and run nothing else.
export function packageFetchPolicy(node: string, readable: string[], writable: string[]) {
  return packageTestPolicy(node, '', readable, writable, true) +
    '(allow system-socket)' +
    '(allow mach-lookup (global-name "com.apple.SystemConfiguration.DNSConfiguration")(global-name "com.apple.SystemConfiguration.configd"))' +
    '(allow network-outbound (remote tcp "*:443")(literal "/private/var/run/mDNSResponder"))'
}

export function codexPolicy(profile: string, account?: string) {
  return '(version 1)(allow default)(deny process-fork)(deny file-read-data file-write* (subpath '+JSON.stringify(profile)+'))' +
    (account ? '(allow file-read-data file-write* (subpath '+JSON.stringify(account)+'))' : '')
}

export const codexGuardProofPolicy = '(version 1)(allow default)(deny process-fork)'
