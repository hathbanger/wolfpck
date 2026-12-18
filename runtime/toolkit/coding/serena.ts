import { run, serenaPolicy } from '../../sandbox.ts'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { userInfo } from 'node:os'
import { KitError, scrub, type Row } from '../contracts.ts'
import {
  cleanEnv,
  managed,
  materialize,
  scratch,
  type Snapshot,
} from './local.ts'

const ops = {
  overview: ['get_symbols_overview', 'relative_path'],
  find: ['find_symbol', 'name_path_pattern', 'relative_path', 'include_body'],
  references: ['find_referencing_symbols', 'name_path', 'relative_path'],
  preview: ['replace_symbol_body', 'relative_path', 'name_path', 'body'],
} as const
type Action = keyof typeof ops
type Service = {
  client: Client
  dir: string
  project: string
  revision: string
  timer?: NodeJS.Timeout
}
const services = new Map<string, Service>(),
  busy = new Set<string>()
async function close(key: string, s: Service) {
  if (services.get(key) === s) services.delete(key)
  clearTimeout(s.timer)
  try {
    await s.client.close()
  } finally {
    await fs.rm(s.dir, { recursive: true, force: true })
  }
}
export function retireSerena(pack: string, member?: string) {
  const pending: Promise<void>[] = []
  for (const [key, s] of services)
    if (key.startsWith(pack + '/') && (!member || key.split('/')[2] === member))
      pending.push(close(key, s))
  return Promise.allSettled(pending)
}
async function start(exe: string, s: Snapshot, signal: AbortSignal) {
  if (process.platform !== 'darwin')
    throw new KitError(
      'setup_required',
      'Governed Serena currently requires the macOS desktop host.',
    )
  const modules = join(managed, 'node_modules')
  if (
    !(await fs.access(join(modules, '.bin/typescript-language-server')).then(
      () => true,
      () => false,
    ))
  )
    throw new KitError(
      'setup_required',
      'Install the pinned TypeScript language service using the Coding tools setup command.',
    )
  for (const [name, pin] of [
    ['typescript', '5.9.3'],
    ['typescript-language-server', '5.1.3'],
  ]) {
    const pkg = await fs
      .readFile(join(modules, name, 'package.json'), 'utf8')
      .catch(() => '{}')
    if (JSON.parse(pkg).version !== pin)
      throw new KitError(
        'setup_required',
        'Install the pinned ' +
          name +
          ' ' +
          pin +
          ' in the Wolfpack tools directory.',
      )
  }
  const dir = await scratch(),
    project = join(dir, 'project'),
    home = join(dir, 'home')
  const client = new Client({ name: 'wolfpack-coding', version: '1' })
  try {
    await fs.mkdir(join(project, '.serena'), { recursive: true })
    const ls = join(
      home,
      'language_servers/static/TypeScriptLanguageServer/ts-lsp',
    )
    await fs.mkdir(ls, { recursive: true })
    await fs.symlink(modules, join(ls, 'node_modules'))
    await materialize(project, s.files)
    await fs.writeFile(
      join(project, '.serena/project.yml'),
      'project_name: wolfpack\nlanguages: [typescript]\n',
    )
    await fs.writeFile(
      join(project, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'ESNext',
          moduleResolution: 'Bundler',
          module: 'ESNext',
          jsx: 'preserve',
          allowJs: true,
          noEmit: true,
          types: [],
        },
        include: ['**/*'],
      }),
    )
    const environment = dirname(dirname(exe))
    if (
      !(await fs.stat(join(environment, 'pyvenv.cfg')).then(
        (st) => st.isFile(),
        () => false,
      ))
    )
      throw new KitError(
        'setup_required',
        'Choose the pinned Serena executable installed inside its own Python environment.',
      )
    const allow = [
      dir,
      managed,
      environment,
      join(userInfo().homedir, '.local/share/uv/python'),
      '/opt/homebrew',
      '/usr',
      '/bin',
      '/System',
      '/Library/Apple',
      '/Library/Developer',
      '/dev',
      '/private/etc/ssl',
      '/private/var/db/timezone',
    ]
    const policy = serenaPolicy(dir, allow)
    const transport = run(policy, {
      argv: [
        exe,
        'start-mcp-server',
        '--transport',
        'stdio',
        '--project',
        project,
        '--agent-interface',
        'tools',
        '--enable-web-dashboard',
        'false',
        '--enable-gui-log-window',
        'false',
        '--open-web-dashboard',
        'false',
        '--log-level',
        'ERROR',
      ],
      launch: (command, args) => new StdioClientTransport({
        command,
        args,
        cwd: project,
        env: { ...cleanEnv(dir), SERENA_HOME: home },
        stderr: 'ignore',
      }),
    })
    await client.connect(transport, { signal })
    const tools = (await client.listTools(undefined, { signal })).tools
    if (
      client.getServerVersion()?.version !== '2.1.0' ||
      !Object.values(ops).every(([name, ...fields]) =>
        fields.every((f) =>
          Object.hasOwn(
            tools.find((t) => t.name === name)?.inputSchema.properties ?? {},
            f,
          ),
        ),
      )
    )
      throw new KitError(
        'setup_required',
        'The Serena structured MCP schema differs from the supported release.',
      )
    return { client, dir, project, revision: s.revision } as Service
  } catch (e) {
    await client.close().catch(() => {})
    await fs.rm(dir, { recursive: true, force: true })
    if (e instanceof KitError) throw e
    throw new KitError(
      'setup_required',
      'Serena could not start its scoped language service. Check installation and pinned TypeScript dependencies.',
    )
  }
}
export async function serena(
  key: string,
  exe: string,
  s: Snapshot,
  a: Row,
  signal: AbortSignal,
) {
  if (!s.files.has(a.path))
    throw new KitError(
      'failed',
      'Choose an indexed TypeScript or TSX source file within the inspected scope.',
    )
  if (a.action !== 'overview' && !a.symbol)
    throw new KitError('failed', 'Supply the exact symbol name or name path.')
  if (a.action === 'preview' && !a.replacement)
    throw new KitError('failed', 'Supply the complete replacement definition.')
  const scope = key.slice(0, key.lastIndexOf('/') + 1)
  if ([...busy].some((k) => k.startsWith(scope)))
    throw new KitError(
      'limited',
      'A symbol operation is using this worktree. Retry when it finishes.',
    )
  busy.add(key)
  let service = services.get(key)
  try {
    for (const [k, old] of services)
      if (k !== key && k.startsWith(scope)) await close(k, old)
    if (!service && services.size >= 8) {
      const idle = [...services].find(([k]) => !busy.has(k))
      if (!idle)
        throw new KitError('limited', 'All scoped symbol services are busy.')
      await close(...idle)
    }
    if (service && service.revision !== s.revision) {
      await close(key, service)
      service = undefined
    }
    if (!service) {
      service = await start(exe, s, signal)
      services.set(key, service)
    }
    clearTimeout(service.timer)
    const name = ops[a.action as Action][0]
    const args: Row = { relative_path: a.path }
    if (a.action === 'find')
      Object.assign(args, {
        name_path_pattern: a.symbol,
        include_body: true,
        max_matches: 20,
      })
    if (['references', 'preview'].includes(a.action)) args.name_path = a.symbol
    if (a.action === 'preview') args.body = a.replacement
    else args.max_answer_chars = 12000
    const r = await service.client.callTool(
      { name, arguments: args },
      undefined,
      { signal, timeout: 90000 },
    )
    const text = String(
      (r.structuredContent as Row)?.result ??
        (r.content as Row[])?.find((v) => v.type === 'text')?.text ??
        '',
    )
    if (
      r.isError ||
      /^Error|^The answer is too long|Error executing/i.test(text)
    )
      throw new KitError(
        'failed',
        'Serena could not resolve this operation. Check the symbol path and narrow its scope.',
      )
    let symbols: unknown
    try {
      symbols = JSON.parse(scrub(text).slice(0, 16000))
    } catch {
      symbols = scrub(text).slice(0, 12000)
    }
    const after =
      a.action === 'preview'
        ? await fs.readFile(join(service.project, a.path), 'utf8')
        : undefined
    signal.throwIfAborted()
    return { operation: name, symbols, after }
  } catch (e) {
    if (service) await close(key, service)
    service = undefined
    throw e
  } finally {
    if (service) {
      if (a.action === 'preview' || signal.aborted) await close(key, service)
      else
        service.timer = setTimeout(() => {
          void close(key, service!).catch(() => {})
        }, 120000).unref()
    }
    busy.delete(key)
  }
}
