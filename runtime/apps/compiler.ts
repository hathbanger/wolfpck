import ts from 'typescript-compiler'
import { QuickJS } from 'quickjs-wasi'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

const name = z.string().regex(/^[a-z][a-z0-9_]{0,47}$/)
export const capabilities = [
  'watches',
  'github',
  'sentry',
  'gallery',
  'state',
  'tasks',
] as const
export const manifest = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{1,47}$/),
  title: z.string().trim().min(1).max(80),
  description: z.string().max(400),
  api: z.literal(1),
  capabilities: z.array(z.enum(capabilities)).max(6),
  watchItems: z.enum(['all','pull_requests']).optional(),
  stateSchema: z.record(z.string(), z.unknown()),
  initialState: z.record(z.string(), z.unknown()),
  ui: z.string().min(1).max(40000),
  tools: z
    .array(
      z.strictObject({
        name,
        description: z.string().min(1).max(300),
        visibility: z.enum(['both', 'app', 'agent']),
        reads: z.array(z.enum(capabilities)).max(6).optional(),
        writes: z.boolean(),
        input: z.record(z.string(), z.unknown()),
        output: z.record(z.string(), z.unknown()),
        code: z.string().min(1).max(10000),
      }),
    )
    .max(24),
  fixtures: z.array(z.record(z.string(), z.unknown())).max(30),
  tests: z
    .array(
      z.strictObject({
        tool: name,
        input: z.record(z.string(), z.unknown()),
        expected: z.unknown(),
      }),
    )
    .min(1)
    .max(40),
  migrate: z.string().max(5000).optional(),
})
export type Package = z.infer<typeof manifest>
type Obj = Record<string, any>
export function hash(value: string) {
  return createHash('sha256').update(value).digest('hex')
}
export function bounded(value: unknown, limit = 192000) {
  const json = JSON.stringify(value)
  if (typeof json !== 'string' || Buffer.byteLength(json) > limit)
    throw Error('App value exceeds its size limit.')
  return json
}
// Deliberately small JSON Schema dialect. No remote refs, code generation or user regexes.
export function checkSchema(s: Obj, depth = 0) {
  if (
    !s ||
    typeof s !== 'object' ||
    depth > 12 ||
    ![
      'string',
      'number',
      'integer',
      'boolean',
      'array',
      'object',
      'null',
    ].includes(s.type)
  )
    throw Error('Invalid app schema type or nesting.')
  for (const k of Object.keys(s))
    if (
      ![
        'type',
        'properties',
        'required',
        'items',
        'additionalProperties',
        'enum',
        'description',
      ].includes(k)
    )
      throw Error('Unsupported schema keyword ' + k)
  if (
    s.enum &&
    (!Array.isArray(s.enum) ||
      s.enum.length > 60 ||
      s.enum.some((x: unknown) => typeof x === 'object'))
  )
    throw Error('Invalid schema enum.')
  if (s.type === 'array') {
    checkSchema(s.items, depth + 1)
  }
  if (s.type === 'object') {
    if (
      s.properties &&
      (typeof s.properties !== 'object' || Array.isArray(s.properties))
    )
      throw Error('Invalid object properties.')
    for (const [k, v] of Object.entries(s.properties || {})) {
      if (['__proto__', 'constructor', 'prototype'].includes(k))
        throw Error('Invalid property.')
      checkSchema(v as Obj, depth + 1)
    }
    if (
      s.required &&
      (!Array.isArray(s.required) ||
        s.required.some((k: string) => !Object.hasOwn(s.properties || {}, k)))
    )
      throw Error('Invalid required property.')
    if (
      s.additionalProperties !== undefined &&
      typeof s.additionalProperties !== 'boolean'
    )
      throw Error('Unsupported additionalProperties.')
  }
}
export function validate(s: Obj, v: any, path = 'value') {
  const invalid = () => {
    throw Error(path + ' does not match its ' + s.type + ' schema.')
  }
  if (s.enum && !s.enum.includes(v)) invalid()
  if (s.type === 'object') {
    if (!v || typeof v !== 'object' || Array.isArray(v)) invalid()
    for (const k of s.required || []) if (!Object.hasOwn(v, k)) invalid()
    for (const [k, x] of Object.entries(v)) {
      if (Object.hasOwn(s.properties || {}, k))
        validate(s.properties[k], x, path + '.' + k)
      else if (s.additionalProperties !== true) invalid()
    }
  } else if (s.type === 'array') {
    if (!Array.isArray(v) || v.length > 2500) invalid()
    for (const item of v) validate(s.items, item, path + '[]')
  } else if (
    s.type === 'null'
      ? v !== null
      : s.type === 'integer'
        ? !Number.isSafeInteger(v)
        : typeof v !== s.type
  )
    invalid()
}
const wasm = WebAssembly.compile(
  readFileSync(new URL(import.meta.resolve('quickjs-wasi/quickjs.wasm'))),
)
export async function isolated(
  source: string,
  signal?: AbortSignal,
  memory = 12,
) {
  signal?.throwIfAborted()
  const module = await wasm
  const end = performance.now() + 550
  const vm = await QuickJS.create({
    wasm: module,
    wasi: () => ({ fd_write: () => 8 }),
    memoryLimit: memory * 1024 * 1024,
    maxStackSize: 512 * 1024,
    interruptHandler: () => performance.now() > end || !!signal?.aborted,
  })
  try {
    const output = vm.evalCode(source).consume((h) => h.toString())
    if (output.length > 192000) throw Error('App result is too large.')
    return JSON.parse(output)
  } finally {
    vm.dispose()
  }
}
function compile(source: string, ui = false) {
  const file = ts.createSourceFile(
    ui ? 'View.tsx' : 'handler.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
    ui ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )
  const visit = (node: ts.Node) => {
    if (
      ts.isImportDeclaration(node) ||
      ts.isImportEqualsDeclaration(node) ||
      ts.isExportDeclaration(node) ||
      node.kind === ts.SyntaxKind.ImportKeyword
    )
      throw Error(
        'Use the provided React and app SDK. External package imports are unavailable.',
      )
    ts.forEachChild(node, visit)
  }
  visit(file)
  const result = ts.transpileModule(source, {
    fileName: file.fileName,
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.None,
      jsx: ts.JsxEmit.React,
    },
  })
  if (result.diagnostics?.length)
    throw Error(
      ts.flattenDiagnosticMessageText(result.diagnostics[0].messageText, ' '),
    )
  return result.outputText
}
export async function execute(
  code: string,
  ctx: unknown,
  input: unknown,
  signal?: AbortSignal,
) {
  return isolated(
    `"use strict";(function(){${code};return JSON.stringify(handle(${bounded(ctx)},${bounded(input, 24000)}))})()`,
    signal,
  )
}
let serverReact = ''
function reactForPreview() {
  if (serverReact) return serverReact
  const load = (pkg: string, file: string) =>
    readFileSync(
      join(
        dirname(fileURLToPath(import.meta.resolve(pkg + '/package.json'))),
        'cjs',
        file,
      ),
      'utf8',
    )
  const module = (key: string, code: string) =>
    `var ${key}=(function(){var exports={};var module={exports};${code};return module.exports})()`
  serverReact =
    module('React', load('react', 'react.production.js')) +
    ';function require(name){if(name==="react")return React;if(name==="react-dom")return DOM;throw Error(name)};' +
    module('DOM', load('react-dom', 'react-dom.production.js')) +
    ';' +
    module(
      'Server',
      load('react-dom', 'react-dom-server-legacy.browser.production.js'),
    )
  return serverReact
}
export async function build(raw: unknown, signal?: AbortSignal) {
  bounded(raw)
  const pkg = manifest.parse(raw)
  checkSchema(pkg.stateSchema)
  validate(pkg.stateSchema, pkg.initialState, 'initial state')
  const compiled: Record<string, string> = Object.create(null)
  for (const tool of pkg.tools) {
    if (Object.hasOwn(compiled, tool.name))
      throw Error('Duplicate tool ' + tool.name)
    if (tool.writes && !pkg.capabilities.includes('state'))
      throw Error('State-writing tools require the state capability.')
    if (tool.reads?.some((cap) => !pkg.capabilities.includes(cap)))
      throw Error('Tool uses an undeclared app capability.')
    checkSchema(tool.input)
    checkSchema(tool.output)
    compiled[tool.name] = compile(tool.code)
    if (
      !(await isolated(
        '(function(){' +
          compiled[tool.name] +
          ';return JSON.stringify(typeof handle==="function")})()',
        signal,
      ))
    )
      throw Error('Missing handle function in ' + tool.name)
  }
  for (const test of pkg.tests) {
    const tool = pkg.tools.find((t) => t.name === test.tool)
    if (!tool) throw Error('Unknown test tool ' + test.tool)
    validate(tool.input, test.input)
    const r = await execute(
      compiled[tool.name],
      { state: pkg.initialState, records: pkg.fixtures },
      test.input,
      signal,
    )
    validate(tool.output, r.value)
    if (r.state !== undefined) {
      if (!tool.writes) throw Error('Read tool proposed a write.')
      validate(pkg.stateSchema, r.state)
    }
    if (JSON.stringify(r.value) !== JSON.stringify(test.expected))
      throw Error('Behavior test failed for ' + tool.name)
  }
  if (pkg.migrate) compiled.$migrate = compile(pkg.migrate)
  const bundle =
    'globalThis.WolfpackComponent=(function(){' +
    compile(pkg.ui, true) +
    ';return View})()'
  // Use the same React version and component for the build preview and the live frame.
  const context = {
    records: pkg.fixtures,
    status: ['Preview · fixture data'],
    jobs: [],
    tools: pkg.tools.map((t) => t.name),
    preferences: {},
    preview: true,
  }
  const render = (records: Package['fixtures']) => isolated(
    reactForPreview() +
      ';' +
      bundle +
      ';JSON.stringify(Server.renderToStaticMarkup(React.createElement(WolfpackComponent,{...' +
      bounded({...context, records}) +
      ',invoke:()=>{},select:()=>{},savePreferences:()=>{}})))',
    signal,
    24,
  )
  const preview = await render(pkg.fixtures)
  const emptyPreview = pkg.fixtures.length ? await render([]) : preview
  for (const [label, html] of [['fixture', preview], ['empty', emptyPreview]]) {
    if (typeof html !== 'string' || !html.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '').replace(/<[^>]*>/g, '').trim() && !/<(?:img|input)\b/i.test(html))
      throw Error('The ' + label + ' preview has no visible content. Show the empty state and how to get started.')
    if (/<a\b[^>]*\shref="(?!#)[^"]+"/i.test(html))
      throw Error('App links cannot navigate out of the panel. Use select(record.id) for Open inline and Open source.')
  }
  return {
    pkg,
    bundle,
    compiled,
    preview,
    emptyPreview,
    version: hash(bounded({ pkg, bundle, compiled })).slice(0, 24),
  }
}
