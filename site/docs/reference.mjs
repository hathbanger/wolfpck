import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { commands } from '../../runtime/command-surface.ts'
import { catalog } from '../../runtime/toolkit/contracts.ts'
import { roleFor } from '../../server/roles.ts'

const repo = fileURLToPath(new URL('../../', import.meta.url))
const words = id => id.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase()

export function commandReference() {
  return Object.entries(commands)
    .filter(([, spec]) => spec.surface !== 'internal')
    .map(([action, spec]) => ({
      action,
      words: words(action),
      role: roleFor(action),
      read: spec.read === true,
      route: spec.surface === 'shell' ? 'POST /v1/desktop/command' : 'POST /v1/command',
    }))
    .sort((a, b) => a.action.localeCompare(b.action))
}

export function toolReference() {
  return Object.entries(catalog).map(([id, tool]) => {
    const input = z.toJSONSchema(tool.input, { unrepresentable: 'any', io: 'input' })
    delete input.$schema
    const required = new Set(input.required ?? [])
    return {
      id,
      group: id.split('.')[0],
      permission: tool.permission,
      description: tool.description.replace(/ \(#[\w-]+\)/g, ''),
      arguments: Object.keys(input.properties ?? {}).map(name => ({ name, required: required.has(name) })),
      input,
    }
  }).sort((a, b) => a.id.localeCompare(b.id))
}

const notes = /^(Extensions run|@file|--json|--root|run, snapshot|the same default)/

const plain = {
  pack: 'List Packs, or create one.',
  group: 'List group chats, create one, or post to one.',
}

export function parseCli(help) {
  const sections = ['Server', 'Packs, agents and chats', 'Extensions']
  const entries = []
  let section = -1
  let current
  const body = help.slice(help.indexOf('<command>') + '<command>'.length)
  for (const line of body.split('\n').slice(1)) {
    if (!line.trim()) { section++; current = undefined; continue }
    if (section < 0 || section >= sections.length) continue
    const text = line.trim()
    if (/^ {2}\S/.test(line)) {
      if (notes.test(text)) { current = undefined; continue }
      const [usage, ...rest] = text.split(/\s{2,}|(?<=^ext catalog \[--json\]) |(?<=<file>) (?=[A-Z])/)
      current = { section: sections[section], usage, description: rest.join(' ') }
      entries.push(current)
    } else if (current) {
      if (!current.description && /^[[(]|^--/.test(text)) current.usage += ` ${text}`
      else current.description = `${current.description} ${text}`.trim()
    }
  }
  return entries.map((entry, index) => {
    const verb = entry.usage.split(/[ <[(]/)[0]
    const next = entries[index + 1]
    const shared = next?.usage.startsWith(verb) ? next.description : ''
    const description = entry.description || plain[verb] || shared
    if (!description) throw new Error(`No description for: ${entry.usage}`)
    return { verb, ...entry, description }
  })
}

export function cliReference() {
  const help = execFileSync(process.execPath, ['server/ctl.ts', '--help'], { cwd: repo, encoding: 'utf8' })
  return parseCli(help)
}

export function apiReference() {
  const doc = readFileSync(`${repo}docs/Server.md`, 'utf8')
  const block = doc.slice(doc.indexOf('\n## API'), doc.indexOf('\n### Public metrics'))
  const rows = []
  for (const line of block.split('\n')) {
    const match = line.match(/^\| (`(?:GET|POST|PATCH|DELETE|PUT) .+?) \| (.+) \|$/)
    if (!match) continue
    const routes = [...match[1].matchAll(/`([A-Z]+) ([^`]+)`/g)].map(([, method, path]) => ({ method, path }))
    const purpose = match[2].replace(/\\\|/g, '|').replace(/\[([^\]]+)\]\(#[^)]+\)/g, '$1')
    rows.push({ routes, purpose, console: routes.some(route => route.path.startsWith('/v1/console')) })
  }
  return rows
}
