// Only literal Playwright journeys cross the test-runner boundary. Compile to host
// operations; never import repository test modules, fixtures or global config hooks.
import ts from 'typescript-compiler'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Pack } from '../../store.ts'
import { KitError, deny, type Principal, type Row } from '../contracts.ts'
import { mountedRoot, safeFile, safeJson } from '../sources.ts'
import { config } from './settings.ts'
import { cleanEnv, digest, homeSource, pathGranted, scratch } from './local.ts'

const req = createRequire(import.meta.url),
  suite = req.resolve('@playwright/test'),
  cli = req.resolve('@playwright/test/cli')
function unsupported(): never {
  throw new KitError(
    'setup_required',
    'Use a focused Playwright spec with one test, literal page navigation, role-based fill/click and text assertions. Run custom fixtures, hooks and dynamic configurations in the project test environment.',
  )
}
function literal(n: ts.Node | undefined): any {
  if (!n) unsupported()
  if (ts.isStringLiteral(n)) return n.text
  if (ts.isNumericLiteral(n)) return Number(n.text)
  if (
    n.kind === ts.SyntaxKind.TrueKeyword ||
    n.kind === ts.SyntaxKind.FalseKeyword
  )
    return n.kind === ts.SyntaxKind.TrueKeyword
  if (ts.isObjectLiteralExpression(n)) {
    const out: Row = Object.create(null)
    for (const prop of n.properties) {
      if (
        !ts.isPropertyAssignment(prop) ||
        (!ts.isIdentifier(prop.name) && !ts.isStringLiteral(prop.name))
      )
        unsupported()
      out[prop.name.text] = literal(prop.initializer)
    }
    return out
  }
  unsupported()
}
function namedExpression(node: ts.Node, name: string): boolean {
  if (ts.isIdentifier(node)) return node.text === name
  return (
    ts.isPropertyAccessExpression(node) &&
    !node.questionDotToken &&
    ts.isIdentifier(node.expression) &&
    node.expression.text + '.' + node.name.text === name
  )
}
function call(n: ts.Node | undefined, name: string) {
  if (!n || !ts.isCallExpression(n) || !namedExpression(n.expression, name))
    unsupported()
  return n.arguments
}
function locator(n: ts.Node) {
  const [role, options] = call(n, 'page.getByRole'),
    r = literal(role),
    opts = options ? literal(options) : {}
  if (
    !['button', 'textbox', 'status', 'heading', 'alert'].includes(r) ||
    Object.keys(opts).some((k) => !['name', 'exact'].includes(k)) ||
    (opts.name !== undefined && typeof opts.name !== 'string')
  )
    unsupported()
  if (opts.exact !== undefined && typeof opts.exact !== 'boolean') unsupported()
  return { role: r, label: opts.name, exact: opts.exact ?? false }
}
function statements(text: string, file: string, names: string[]) {
  const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  if (
    (ast as unknown as { parseDiagnostics: unknown[] }).parseDiagnostics?.length
  )
    unsupported()
  const imports = ast.statements.filter(ts.isImportDeclaration)
  if (imports.length !== 1) unsupported()
  const imp = imports[0],
    named = imp.importClause?.namedBindings
  if (
    !ts.isStringLiteral(imp.moduleSpecifier) ||
    imp.moduleSpecifier.text !== '@playwright/test' ||
    imp.importClause?.name ||
    !named ||
    !ts.isNamedImports(named) ||
    named.elements.some((el) => el.propertyName) ||
    named.elements
      .map((el) => el.name.text)
      .sort()
      .join(',') !== [...names].sort().join(',')
  )
    unsupported()
  return ast.statements.filter((s) => !ts.isImportDeclaration(s))
}
export function parseJourney(text: string, origin: string) {
  const items = statements(text, 'spec.ts', ['test', 'expect'])
  if (items.length !== 1 || !ts.isExpressionStatement(items[0])) unsupported()
  const [heading, body] = call(items[0].expression, 'test')
  const title = literal(heading)
  if (
    typeof title !== 'string' ||
    !body ||
    !ts.isArrowFunction(body) ||
    !ts.isBlock(body.body)
  )
    unsupported()
  const params = body.parameters
  if (
    params.length !== 1 ||
    params[0].initializer ||
    !ts.isObjectBindingPattern(params[0].name) ||
    params[0].name.elements.length !== 1 ||
    params[0].name.elements[0].getText() !== 'page'
  )
    unsupported()
  const steps: Row[] = []
  for (const line of body.body.statements) {
    if (
      !ts.isExpressionStatement(line) ||
      !ts.isAwaitExpression(line.expression)
    )
      unsupported()
    const op = line.expression.expression
    if (
      !ts.isCallExpression(op) ||
      !ts.isPropertyAccessExpression(op.expression)
    )
      unsupported()
    const method = op.expression.name.text,
      receiver = op.expression.expression,
      args = op.arguments
    if (
      method === 'goto' &&
      receiver.getText() === 'page' &&
      args.length === 1
    ) {
      const path = literal(args[0]),
        url = new URL(path, origin)
      if (
        typeof path !== 'string' ||
        url.origin !== origin ||
        url.search ||
        url.hash ||
        url.username ||
        url.password
      )
        deny()
      steps.push({ action: 'goto', path: url.href })
    } else if (
      method === 'reload' &&
      receiver.getText() === 'page' &&
      !args.length
    )
      steps.push({ action: 'reload' })
    else if (
      (method === 'click' && !args.length) ||
      (method === 'fill' && args.length === 1)
    ) {
      const target = locator(receiver)
      if (
        (method === 'click' && target.role !== 'button') ||
        (method === 'fill' && target.role !== 'textbox')
      )
        unsupported()
      const value = method === 'fill' ? literal(args[0]) : undefined
      if (
        value !== undefined &&
        (typeof value !== 'string' || value.length > 200)
      )
        unsupported()
      steps.push({ action: method, ...target, value })
    } else if (
      ['toHaveText', 'toContainText'].includes(method) &&
      args.length === 1
    ) {
      const value = literal(args[0])
      if (typeof value !== 'string') unsupported()
      steps.push({
        action: method,
        ...locator(call(receiver, 'expect')[0]),
        value,
      })
    } else unsupported()
  }
  if (
    steps[0]?.action !== 'goto' ||
    steps.length > 30 ||
    !steps.some((s) => s.action.startsWith('to'))
  )
    unsupported()
  return { title, steps }
}
async function execute(dir: string, signal: AbortSignal) {
  signal.throwIfAborted()
  return new Promise<number>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        cli,
        'test',
        '--config',
        'config.cjs',
        '--reporter',
        'json',
        '--workers=1',
        '--retries=0',
      ],
      {
        cwd: dir,
        env: {
          ...cleanEnv(dir),
          PLAYWRIGHT_JSON_OUTPUT_FILE: join(dir, 'report.json'),
        },
        detached: true,
        stdio: 'ignore',
      },
    )
    const stop = () => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL')
      } catch {}
    }
    signal.addEventListener('abort', stop, { once: true })
    child.once('error', (e) => {
      signal.removeEventListener('abort', stop)
      reject(e)
    })
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop)
      if (signal.aborted) reject(signal.reason)
      else resolve(code ?? 1)
    })
  })
}
export async function runSpec(
  p: Pack,
  c: Principal,
  path: string,
  origin: string,
  interact: boolean,
  exe: string,
  signal: AbortSignal,
  onDestinations?: (paths: string[]) => void,
) {
  const source = homeSource(p, c),
    root = await mountedRoot(p, source),
    opts = config(p, 'browser.verify')
  if (
    !/\.(spec|test)\.[jt]s$/.test(path) ||
    !pathGranted(p, c, root, path, opts.excluded)
  )
    deny()
  if (
    !p.rows(
      'select 1 from kit_files where source=? and path=?',
      source.id,
      path,
    ).length
  )
    deny()
  const get = (file: string) => safeFile(root, join(root, file))
  // A different dependency version or custom config must not silently run under
  // the managed preset. All project configuration is inspected only as data.
  if (!pathGranted(p, c, root, 'package.json', opts.excluded)) deny()
  const metadata = await safeJson(root, join(root, 'package.json'), 256 * 1024)
  if (
    !metadata.devDependencies?.['@playwright/test'] &&
    !metadata.dependencies?.['@playwright/test']
  )
    throw new KitError(
      'setup_required',
      'Add @playwright/test to this project before running a maintained spec.',
    )
  const version =
    (
      pathGranted(p, c, root, 'package-lock.json', opts.excluded) &&
      (await safeJson(
        root,
        join(root, 'package-lock.json'),
        16 * 1024 * 1024,
      ).catch(() => null))
    )?.packages?.['node_modules/@playwright/test']?.version ??
    metadata.devDependencies?.['@playwright/test'] ??
    metadata.dependencies?.['@playwright/test']
  if (version !== '1.65.1')
    throw new KitError(
      'setup_required',
      'This managed runner requires project @playwright/test 1.65.1. Use the project runner for other versions.',
    )
  const configs = p.rows(
    "select path from kit_files where source=? and path in ('playwright.config.ts','playwright.config.js','playwright.config.mjs','playwright.config.cjs')",
    source.id,
  )
  let settings: Row = {},
    configHash: string | null = null
  if (configs.length) {
    if (
      configs.length !== 1 ||
      !pathGranted(p, c, root, configs[0].path, opts.excluded)
    )
      unsupported()
    const cfg = (await get(configs[0].path)).body
    const nodes = statements(cfg, 'config.ts', ['defineConfig'])
    if (nodes.length !== 1 || !ts.isExportAssignment(nodes[0])) unsupported()
    settings = literal(call(nodes[0].expression, 'defineConfig')[0])
    if (
      Object.keys(settings).some(
        (k) => !['testDir', 'use', 'timeout'].includes(k),
      ) ||
      Object.keys(settings.use ?? {}).some(
        (k) => !['baseURL', 'browserName', 'viewport'].includes(k),
      )
    )
      unsupported()
    if (
      settings.timeout !== undefined &&
      (!Number.isInteger(settings.timeout) || settings.timeout < 1)
    )
      unsupported()
    const v = settings.use?.viewport
    if (
      v !== undefined &&
      (!v ||
        !['width', 'height'].every(
          (k) => Number.isInteger(v[k]) && v[k] >= 1 && v[k] <= 3840,
        ))
    )
      unsupported()
    if (
      (settings.use?.browserName && settings.use.browserName !== 'chromium') ||
      (settings.use?.baseURL && settings.use.baseURL !== origin)
    )
      unsupported()
    if (
      settings.testDir &&
      !path.startsWith(
        String(settings.testDir).replace(/^\.\//, '').replace(/\/$/, '') + '/',
      ) &&
      settings.testDir !== '.'
    )
      unsupported()
    configHash = digest(cfg)
  }
  const spec = (await get(path)).body,
    plan = parseJourney(spec, origin)
  if (
    !interact &&
    plan.steps.some((s) => s.action === 'click' || s.action === 'fill')
  )
    deny()
  onDestinations?.(
    plan.steps
      .filter((s) => s.action === 'goto')
      .map((s) => new URL(s.path).pathname),
  )
  const dir = await scratch()
  try {
    const policy = fileURLToPath(
      new URL('./preview-policy.cjs', import.meta.url),
    )
    await fs.writeFile(
      join(dir, 'config.cjs'),
      'module.exports=' +
        JSON.stringify({
          testDir: '.',
          timeout: Math.min(
            Number(settings.timeout) || 30000,
            opts.timeout * 1000,
          ),
          use: {
            serviceWorkers: 'block',
            acceptDownloads: false,
            permissions: [],
            viewport: settings.use?.viewport ?? { width: 1040, height: 700 },
            launchOptions: {
              executablePath: exe,
              chromiumSandbox: true,
              args: [
                '--disable-quic',
                '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
              ],
            },
          },
        }),
    )
    await fs.writeFile(
      join(dir, 'journey.spec.cjs'),
      `
const {test,expect}=require(${JSON.stringify(suite)});
const {restrictPreview}=require(${JSON.stringify(policy)});
test(${JSON.stringify(plan.title)},async({page,context})=>{
  let acting=false;
  await restrictPreview(context,${JSON.stringify(origin)},()=>acting && ${interact});
  context.on('page',p=>{if(p!==page)p.close().catch(()=>{})});
  for(const step of ${JSON.stringify(plan.steps)}){
    if(step.action==='goto')await page.goto(step.path);
    else if(step.action==='reload')await page.reload();
    else {
      const el=page.getByRole(step.role,{name:step.label,exact:step.exact});
      if(step.action==='click'){acting=true;await el.click();}
      else if(step.action==='fill'){
        if(!await el.evaluate(e=>e instanceof HTMLTextAreaElement || e instanceof HTMLInputElement && ['text','search'].includes(e.type)))throw Error('Choose a plain text field.');
        acting=true;await el.fill(step.value);
      }else await expect(el)[step.action](step.value);
    }
  }
});`,
    )
    const exitCode = await execute(dir, signal)
    const report = await fs
      .readFile(join(dir, 'report.json'), 'utf8')
      .then((s) => JSON.parse(s))
      .catch(() => null)
    if (!report?.stats)
      throw new KitError(
        'failed',
        'Playwright Test produced no report. Check the pinned installation.',
      )
    return {
      test: plan.title,
      path,
      source: source.id,
      revision: source.revision,
      specHash: digest(spec),
      configHash,
      version,
      executable: exe,
      exitCode,
      passed: exitCode === 0 && report.stats.expected === 1,
      assertions: plan.steps.filter((s) => s.action.startsWith('to')).length,
      durationMs: report.stats.duration,
      command:
        'playwright test --config config.cjs --reporter json --workers=1 --retries=0',
      environment: origin,
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}
