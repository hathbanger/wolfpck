import { formatterPolicy, run } from '../sandbox.ts'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import * as prettier from 'prettier-runtime'
import ignore from 'ignore'
import { parse as parseYaml } from 'yaml'
import { editablePath } from './github-repository.ts'
import { confinedText, editableFileLimit, safeFile, safeJson } from './sources.ts'
import { failure, KitError, scrub, type Row } from './contracts.ts'

const unsupported = (reason: string) => new KitError('setup_required', reason)
const sources = /\.(?:[cm]?[jt]sx?|s?css|json5?|ya?ml)$/i
const options = new Set(['semi','singleQuote','tabWidth','useTabs','trailingComma','printWidth',
  'bracketSpacing','bracketSameLine','arrowParens','endOfLine','quoteProps','jsxSingleQuote',
  'singleAttributePerLine','proseWrap','htmlWhitespaceSensitivity','embeddedLanguageFormatting',
  'objectWrap','experimentalTernaries','experimentalOperatorPosition'])

export const formattingWouldReveal = ' would reveal protected text. Send the lines CI names as edits instead, and leave the protected value as it is. No extra permission is needed.'

// The formatter never shows a file to the agent, so one that names a credential is safe to format.
// Refuse only when moving code would leave text readable that is hidden today, such as a
// one-line conditional split into separate words. Layout characters are ignored on both sides.
export function hidesTheSameText(before: string, after: string) {
  if (before === scrub(before) && after === scrub(after)) return true
  const readable = (body: string) => scrub(body).replace(/[\s"'`()[\]{},;|&\\]/g,'').toLowerCase()
  return readable(before) === readable(after)
}

async function exists(path: string) {
  return fs.lstat(path).then(() => true, (err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return false
    throw err
  })
}

async function formatterVersion(work: string) {
  const manifest = await safeJson(work, join(work, 'package.json'), 1024 * 1024)
  let version = manifest.devDependencies?.prettier ?? manifest.dependencies?.prettier
  if (await exists(join(work, 'pnpm-lock.yaml'))) {
    const lock = await safeFile(work, join(work, 'pnpm-lock.yaml'), 4 * 1024 * 1024)
    const root = parseYaml(lock.body)?.importers?.['.']
    version = root?.devDependencies?.prettier?.version ?? root?.dependencies?.prettier?.version
  } else if (await exists(join(work, 'package-lock.json'))) {
    const lock = await safeJson(work, join(work, 'package-lock.json'), 4 * 1024 * 1024)
    version = lock.packages?.['node_modules/prettier']?.version
  }
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version))
    throw unsupported('The repository lockfile or manifest must identify its exact Prettier version.')
  return version
}

const exec = promisify(execFile)
async function formatter(version: string, homebase: string | undefined, signal: AbortSignal) {
  if (version === prettier.version) return prettier.format
  const unavailable = unsupported('Prettier '+version+' is required. A matching installation in the approved Homebase is unavailable.')
  if (!homebase || process.platform !== 'darwin') throw unavailable
  const modules = join(homebase,'node_modules')
  const pkg = await fs.realpath(join(modules,'prettier')).catch(() => '')
  if (!pkg.startsWith(modules+'/') || (await fs.realpath(modules).catch(() => ''))!==modules) throw unavailable
  const metadata = await safeJson(pkg,join(pkg,'package.json'),65536)
  if (metadata.name!=='prettier' || metadata.version!==version) throw unavailable
  const node = await fs.realpath(process.execPath)
  // The installed formatter can read its package and receive one source file on stdin.
  // It has no access to the checkout, credentials, network, or writable files.
  const policy = formatterPolicy(node, pkg)
  const script = "const p=require(process.argv[1]);let input='';process.stdin.setEncoding('utf8');process.stdin.on('data',s=>input+=s);process.stdin.on('end',async()=>{const {body,settings}=JSON.parse(input);process.stdout.write(await p.format(body,settings))})"
  return async (body: string,settings: prettier.Options) => {
    const request = run(policy, {
      argv: [node, '-e', script, pkg],
      launch: (command, args) => exec(command, args, {
        cwd:'/',env:{PATH:'/usr/bin:/bin',ELECTRON_RUN_AS_NODE:'1'},signal,timeout:10000,maxBuffer:1024*1024,
      }),
    })
    request.child.stdin?.on('error',()=>{})
    request.child.stdin?.end(JSON.stringify({body,settings}))
    try { return (await request).stdout } catch {
      signal.throwIfAborted()
      throw unsupported('The isolated Homebase formatter could not format '+settings.filepath+' with Prettier '+version+'.')
    }
  }
}

async function directoryOptions(work: string, dir: string) {
  const entries = await fs.readdir(dir)
  const configs = entries.filter(n => /^(?:\.prettierrc(?:\.|$)|prettier\.config\.)/.test(n))
  if (entries.includes('.editorconfig') || configs.length > 1 || configs.some(n => !['.prettierrc','.prettierrc.json'].includes(n)))
    throw unsupported('This project uses a formatter configuration outside the built-in JSON formatter.')
  let config = entries.includes('package.json') ? (await safeJson(work, join(dir,'package.json'), 1024 * 1024)).prettier : undefined
  if (configs.length) {
    if (config !== undefined) throw unsupported('Multiple Prettier configurations apply in one directory.')
    config = await safeJson(work, join(dir,configs[0]), 65536)
  }
  if (config === undefined) return
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
      !Object.entries(config).every(([key,value]) => options.has(key) && ['number','boolean','string'].includes(typeof value)))
    throw unsupported('This Prettier configuration requires unsupported options or plugins.')
  return config as prettier.Options
}

// Explicit repairs are limited to provider-confirmed PR files.
export async function formatPrFiles(work: string, files: Row[], requested: string[], signal: AbortSignal, homebase?: string, reviewed?: ReadonlySet<string>) {
  const changed = new Set(files.filter(f => ['added','modified','renamed','copied'].includes(f.status)).map(f => f.filename as string))
  const paths = [...new Set(requested.length ? requested : [...changed].filter(p => sources.test(p)))]
  if (paths.length > 32) throw new KitError('limited','Choose up to 32 changed files named by the failed format step.')
  if (!paths.length) throw new KitError('failed','The PR contains no supported source files to format.')
  for (const path of paths) {
    if (!changed.has(path) || !sources.test(path)) throw new KitError('denied','Choose a supported file changed by this PR.')
  }
  return formatPaths(work,paths,signal,homebase,false,reviewed)
}

// Isolated Git disables checkout hooks. Apply the repository's declared changed-file
// formatting policy to the proposed edits (including new files) before staging them.
export async function formatEditedFiles(work: string, paths: string[], signal: AbortSignal, homebase?: string, reviewed?: ReadonlySet<string>) {
  const candidates = [...new Set(paths.filter(path => sources.test(path)))]
  if (!candidates.length || !await exists(join(work,'package.json'))) return []
  const manifest = await safeJson(work,join(work,'package.json'),1024 * 1024)
  if (!manifest.scripts?.['format:check:changed'] || !(manifest.devDependencies?.prettier || manifest.dependencies?.prettier)) return []
  return (await formatPaths(work,candidates,signal,homebase,true,reviewed)).checks
}

async function formatPaths(work: string, paths: string[], signal: AbortSignal, homebase: string | undefined, automatic: boolean, reviewed?: ReadonlySet<string>) {
  const ignores: ReturnType<typeof ignore>[] = []
  for (const name of ['.gitignore','.prettierignore']) {
    if (await exists(join(work,name))) ignores.push(ignore().add((await safeFile(work,join(work,name))).body))
  }
  const included = paths.filter(path => !ignores.some(rule => rule.ignores(path))).map(path => editablePath(path,reviewed))
  if (!included.length) {
    if (automatic) return {paths:[],checks:[]}
    throw new KitError('failed','All selected PR files are ignored by the project formatter.')
  }
  const checks: string[] = []
  const inputs = new Map<string,string>()
  for (const path of included) {
    signal.throwIfAborted()
    const file = join(work,path)
    const {body:raw} = await confinedText(work,file,editableFileLimit)
    inputs.set(path,raw)
  }
  signal.throwIfAborted()
  const version = await formatterVersion(work)
  const format = await formatter(version,homebase,signal)
  const configs = new Map<string, prettier.Options | undefined>()
  const edits = new Map<string,string>()
  const checked: string[] = []
  for (const [path,raw] of inputs) {
    signal.throwIfAborted()
    const file = join(work,path)
    let config: prettier.Options | undefined
    for (let dir=dirname(file); ; dir=dirname(dir)) {
      if (!configs.has(dir)) configs.set(dir,await directoryOptions(work,dir))
      config ??= configs.get(dir)
      if (dir===work) break
    }
    const settings = {...config, filepath:path}
    const formatted = await format(raw,settings).catch(err => {
      signal.throwIfAborted()
      if (err instanceof KitError) throw err
      throw new KitError('failed','Prettier could not parse '+path+'.')
    })
    if (formatted !== raw) {
      if (version!==prettier.version && (await prettier.format(raw,settings)) !== (await prettier.format(formatted,settings)))
        throw new KitError('failed','The installed formatter changed more than the verified formatting of '+path+'.')
      if (await format(formatted,settings) !== formatted) throw new KitError('failed','Prettier could not verify '+path+'.')
      if (!hidesTheSameText(raw,formatted)) {
        if (!automatic) throw failure('pr-format-protected-text','Formatting '+path+formattingWouldReveal,'conflict')
        checks.push('Formatting left to repository CI for '+path+' because it would reveal protected text.')
        continue
      }
      edits.set(file,formatted)
    }
    checked.push(path)
  }
  signal.throwIfAborted()
  for (const [file,body] of edits) await fs.writeFile(file,body)
  if (checked.length) checks.push('Prettier '+version+' verified '+checked.length+' changed file(s).')
  return {paths:[...edits.keys()].map(file => file.slice(work.length+1)),checks}
}
