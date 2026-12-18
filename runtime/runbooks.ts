import { existsSync, statSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { parse, stringify } from 'yaml'
import { z } from 'zod'
import { runbookInput, runbookMeta, scalar, type RunbookInput, type RunbookMeta } from './runbook-schema.ts'
export { inputTypes, runbookInput, runbookMeta, type RunbookInput, type RunbookMeta } from './runbook-schema.ts'
import { gitTouch, tilling, type Touch } from './code-garden.ts'
import { staleSignals } from './library-cleanup.ts'
import { runbookSteps } from './runbook-steps.ts'
import { visitSourceFiles } from './toolkit/sources.ts'

export function splitFrontMatter(raw: string) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw)
  if (!m) return { data: undefined, body: raw, end: 0 }
  try {
    return { data: parse(m[1]) as unknown, body: raw.slice(m[0].length), end: m[0].length }
  } catch (e) {
    return { data: undefined, body: raw.slice(m[0].length), end: m[0].length, error: 'Front matter is not valid YAML: ' + (e instanceof Error ? e.message.split('\n')[0] : String(e)) }
  }
}

const shellVars = new Set(['HOME', 'PATH', 'PWD', 'USER', 'SHELL', 'TMPDIR', 'CI', 'LANG', 'TERM', 'EDITOR', 'NODE_ENV'])
const htmlTags = new Set(['a', 'b', 'i', 'p', 'br', 'hr', 'div', 'span', 'img', 'code', 'pre', 'kbd', 'details', 'summary', 'sup', 'sub', 'table', 'tr', 'td', 'th', 'ul', 'ol', 'li', 'em', 'strong'])
const snake = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase()
function guessType(name: string): RunbookInput['type'] {
  if (/(?:^|_)(?:number|count|port|n|pr|issue|id|minutes|seconds|days)$/.test(name)) return 'number'
  if (/url|link|endpoint/.test(name)) return 'url'
  if (/path|dir|file|folder|root/.test(name)) return 'path'
  if (/version|tag|release/.test(name)) return 'version'
  if (/^(?:is|use|enable|skip|dry)_|_(?:enabled|flag)$/.test(name)) return 'boolean'
  return 'text'
}

export function inferInputs(body: string) {
  const found = new Map<string, RunbookInput>()
  const add = (raw: string, context: string) => {
    const name = snake(raw)
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(name) || found.has(name)) return
    found.set(name, { name, type: guessType(name), description: 'Used in: ' + context.trim().replace(/\s+/g, ' ').slice(0, 120), required: true })
  }
  const code: string[] = []
  for (const m of body.matchAll(/```[^\n]*\n([\s\S]*?)```/g)) code.push(...m[1].split('\n'))
  for (const m of body.replace(/```[\s\S]*?```/g, '').matchAll(/`([^`\n]+)`/g)) code.push(m[1])
  for (const line of code) {
    for (const m of line.matchAll(/<([A-Za-z][\w-]{0,39})>/g)) if (!htmlTags.has(m[1].toLowerCase())) add(m[1], line)
    for (const m of line.matchAll(/\{\{\s*([A-Za-z][\w-]{0,39})\s*\}\}/g)) add(m[1], line)
    for (const m of line.matchAll(/\$\{?([A-Z][A-Z0-9_]{1,39})\}?/g)) if (!shellVars.has(m[1])) add(m[1], line)
  }
  return [...found.values()]
}

const notRunbook: [RegExp, string][] = [
  [/(?:^|\/)(?:PRD|SPEC|RFC|ADR)[_-]|_PRD\.md$|(?:^|\/)prd\//i, 'A product or design spec, not a procedure'],
  [/prompt/i, 'A prompt for an agent, not a procedure'],
  [/(?:^|\/)(?:qa|walkthroughs?|notes|journal)\//i, 'A dated record of a past session'],
  [/(?:^|\/)references?\//i, 'Reference material copied from elsewhere'],
  [/(?:^|\/)(?:\.github|templates?)\//i, 'A template'],
  [/(?:^|\/)(?:changelog|license|security|code_of_conduct)\.mdx?$/i, 'Project metadata'],
  [/(?:^|\/)(?:readme|contributing|agents|claude)\.mdx?$/i, 'An entry guide: its procedures belong in dedicated runbooks'],
]
const retiredText = /^\s*(?:>\s*)?(?:\*\*|_)?(?:deprecated|retired|obsolete|superseded)\b/im

export type RunbookHealth = { state: 'ready' | 'needs-inputs' | 'stale' | 'retired'; proofs: string[] }
export type RunbookCard = {
  path: string
  title: string
  summary: string
  declared: boolean
  status: 'active' | 'retired'
  steps: string[]
  inputs: RunbookInput[]
  health: RunbookHealth
  touched?: Touch
  verified?: string
  owner?: string
  issue?: string
}
export type Skipped = { path: string; reason: string }

export function readRunbook(path: string, raw: string, context: { files: Map<string, string>; exists: (path: string) => boolean; isFolder: (path: string) => boolean; touched?: Touch }): RunbookCard | Skipped {
  const front = splitFrontMatter(raw)
  const parsed = front.data === undefined ? undefined : runbookMeta.safeParse(front.data ?? {})
  const meta = parsed?.success ? parsed.data : undefined
  const declared = !!meta && (meta.runbook === true || meta.inputs.length > 0)
  const inFolder = /(?:^|\/)runbooks\//.test(path) && !/(?:^|\/)readme\.mdx?$/i.test(path)
  const steps = runbookSteps(front.body, path)
  if (!declared && !inFolder) {
    const rule = notRunbook.find(([pattern]) => pattern.test(path))
    if (rule) return { path, reason: rule[1] }
    if (!steps.length) return { path, reason: 'No steps to follow' }
    if (front.body.split('\n').length > 300) return { path, reason: 'A long reference guide: split its procedures into runbooks' }
  }
  const issue = front.error ?? (parsed && !parsed.success ? 'Front matter does not match the runbook schema: ' + parsed.error.issues.map((i) => i.path.join('.') + ' ' + i.message).join('; ') : undefined)
  const inputs = meta && meta.inputs.length ? meta.inputs : inferInputs(front.body).slice(0, declared || inFolder ? 30 : 8)
  const heading = /^#\s+(.+)$/m.exec(front.body)?.[1].replace(/[`*]/g, '').trim()
  const paragraph = front.body.split(/\n\s*\n/).map((b) => b.trim()).find((b) => b && !/^(?:#|[-*+]\s|\d+[.)]|```|>|\||<)/.test(b))
  const proofs: string[] = []
  const status = meta?.status ?? 'active'
  if (status === 'retired') proofs.push('Front matter marks it retired.')
  const marker = retiredText.exec(front.body.split('\n').slice(0, 20).join('\n'))
  if (status !== 'retired' && marker) proofs.push(`It opens by calling itself “${marker[0].trim().replace(/[*_>]/g, '').trim()}”.`)
  const docs = new Map([[path, front.body]])
  const stale = staleSignals(docs, context.exists, context.isFolder)
  for (const d of stale.deadReferences) proofs.push(`It points at \`${d.target}\`, which does not exist.`)
  const manifests = [...context.files].filter(([p]) => p === 'package.json' || p.endsWith('/package.json'))
  for (const t of tilling(new Map([...manifests, [path, front.body]])))
    if (t.doc === path && t.kind === 'script') proofs.push(`It runs \`${t.target}\`: ${t.proof}.`)
  if (issue) proofs.push(issue)
  const retired = status === 'retired' || !!marker
  const state: RunbookHealth['state'] = retired ? 'retired' : proofs.length ? 'stale' : inputs.some((i) => i.required && i.default === undefined) ? 'needs-inputs' : 'ready'
  return {
    path,
    title: meta?.title || heading || path.split('/').pop()!.replace(/\.mdx?$/, ''),
    summary: meta?.summary || (paragraph ?? '').replace(/\s+/g, ' ').replace(/[`*]/g, '').slice(0, 220),
    declared,
    status: retired ? 'retired' : 'active',
    steps,
    inputs,
    health: { state, proofs },
    touched: context.touched,
    verified: meta?.verified,
    owner: meta?.owner,
    issue,
  }
}

export async function runbookCatalog(root: string) {
  const home = await fs.realpath(root)
  const files = new Map<string, string>()
  await visitSourceFiles(home, async (f) => {
    const path = relative(home, f).split(sep).join('/')
    if (!/\.mdx?$/i.test(path) && !path.endsWith('package.json')) return
    const stat = await fs.stat(f).catch(() => null)
    if (!stat?.isFile() || stat.size > 262144) return
    files.set(path, await fs.readFile(f, 'utf8'))
  })
  const exists = (path: string) => existsSync(join(home, path))
  const isFolder = (path: string) => {
    try {
      return statSync(join(home, path)).isDirectory()
    } catch {
      return false
    }
  }
  const touch = gitTouch(home)
  const runbooks: RunbookCard[] = []
  const skipped: Skipped[] = []
  for (const [path, raw] of files) {
    if (!/\.mdx?$/i.test(path)) continue
    const card = readRunbook(path, raw, { files, exists, isFolder })
    if ('reason' in card) {
      if (card.reason !== 'No steps to follow') skipped.push(card)
      continue
    }
    card.touched = touch(path)
    runbooks.push(card)
  }
  const order = { ready: 0, 'needs-inputs': 1, stale: 2, retired: 3 }
  runbooks.sort((a, b) => Number(b.declared) - Number(a.declared) || order[a.health.state] - order[b.health.state] || a.title.localeCompare(b.title))
  return { home, runbooks, skipped: skipped.sort((a, b) => a.path.localeCompare(b.path)) }
}

export function inputValues(inputs: RunbookInput[], raw: unknown) {
  const given = z.record(z.string(), scalar).default({}).parse(raw)
  const values: Record<string, string | number | boolean> = {}
  const problems: string[] = []
  for (const input of inputs) {
    const value = given[input.name] ?? input.default
    if (value === undefined || value === '') {
      if (input.required) problems.push(`${input.name} is required`)
      continue
    }
    const text = String(value).trim()
    if (input.type === 'number') {
      if (!/^-?\d+(?:\.\d+)?$/.test(text)) problems.push(`${input.name} must be a number`)
      else values[input.name] = Number(text)
    } else if (input.type === 'boolean') {
      if (!['true', 'false'].includes(text)) problems.push(`${input.name} must be true or false`)
      else values[input.name] = text === 'true'
    } else if (input.type === 'url') {
      if (!/^https?:\/\/\S+$/.test(text)) problems.push(`${input.name} must be an http or https URL`)
      else values[input.name] = text
    } else if (input.type === 'choice') {
      if (!input.options?.includes(text)) problems.push(`${input.name} must be one of ${input.options?.join(', ')}`)
      else values[input.name] = text
    } else if (input.type === 'version') {
      if (!/^v?\d+(?:\.\d+){0,2}(?:[-+][\w.-]+)?$/.test(text)) problems.push(`${input.name} must look like 1.2.3`)
      else values[input.name] = text
    } else if (input.type === 'path') {
      if (text.includes('..') || text.startsWith('/')) problems.push(`${input.name} must be a path inside the homebase`)
      else values[input.name] = text
    } else values[input.name] = text
  }
  if (problems.length) throw Error('Check the runbook inputs: ' + problems.join('; ') + '.')
  return values
}

export function withFrontMatter(raw: string, meta: Partial<RunbookMeta>) {
  const front = splitFrontMatter(raw)
  const base = front.data && typeof front.data === 'object' ? (front.data as Record<string, unknown>) : {}
  const merged: Record<string, unknown> = { ...base, runbook: true }
  for (const [key, value] of Object.entries(meta)) if (value !== undefined && value !== '') merged[key] = value
  const clean = runbookMeta.parse(merged)
  const ordered = Object.fromEntries(
    ['runbook', 'title', 'summary', 'status', 'owner', 'verified', 'inputs']
      .filter((key) => merged[key] !== undefined)
      .map((key) => [key, key === 'inputs' ? clean.inputs.map((i) => Object.fromEntries(Object.entries(i).filter(([, v]) => v !== undefined && v !== ''))) : merged[key]]),
  )
  return '---\n' + stringify(ordered, { lineWidth: 0 }) + '---\n\n' + front.body.replace(/^\s+/, '')
}
