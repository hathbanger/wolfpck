import { z } from 'zod'
import { scrub } from './toolkit/contracts.ts'

export const seatLimits = { name: 60, lens: 60, brief: 600, role: 4000, memory: 8000, notes: 6000, profile: 360, file: 60000 }

const memorySections = [
  'Private notes',
  'Checklist',
  'Lines',
  'Evidence standard',
  'Never',
  'Prep playbook',
  'Handoff',
  'Routing and escalation',
  'Relationship to other seats',
  'Calibration',
]

const field = (label: string, max: number) =>
  z
    .string()
    .trim()
    .min(1, `${label} is empty.`)
    .max(max, `${label} is over ${max} characters. Trim it and load the file again.`)

const seatShape = z.object({
  name: field('seat', seatLimits.name),
  represents: field('represents', 200),
  lens: field('lens', seatLimits.lens),
  relationship: z.string().trim().max(120),
  brief: field('The Brief section', seatLimits.brief),
  role: field('The Role section', seatLimits.role),
  profile: z.object({
    description: z.string().trim().max(seatLimits.profile, `Teammate profile description is over ${seatLimits.profile} characters.`),
    ownership: z.string().trim().max(seatLimits.profile, `Teammate profile ownership is over ${seatLimits.profile} characters.`),
    dayToDay: z.string().trim().max(seatLimits.profile, `Teammate profile day to day is over ${seatLimits.profile} characters.`),
    specialties: z.string().trim().max(seatLimits.profile, `Teammate profile specialties is over ${seatLimits.profile} characters.`),
  }),
  memory: z.string(),
  omitted: z.array(z.string()),
})

export type Seat = z.infer<typeof seatShape>

function frontmatter(text: string) {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  if (!m) throw Error('The seat file must start with a --- frontmatter block.')
  const meta: Record<string, string> = {}
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_]+):\s*(.*)$/.exec(line)
    if (kv) meta[kv[1]] = kv[2].trim().replace(/^(["'])(.*)\1$/, '$2')
  }
  return { meta, body: text.slice(m[0].length) }
}

function sections(body: string) {
  const out = new Map<string, string>()
  let current = '',
    fenced = false,
    lines: string[] = []
  const flush = () => current && out.set(current.toLowerCase(), lines.join('\n').trim())
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced
    const heading = !fenced && /^##\s+(.+?)\s*$/.exec(line)
    if (heading) {
      flush()
      current = heading[1].replace(/\s*\(.*\)$/, '').trim()
      lines = []
    } else lines.push(line)
  }
  flush()
  return out
}

const section = (all: Map<string, string>, name: string) =>
  [...all].find(([k]) => k === name.toLowerCase() || k.startsWith(name.toLowerCase() + ' '))?.[1] ?? ''

function profile(text: string) {
  const pick = (label: string) =>
    new RegExp(`^\\s*[-*]\\s*\\*\\*${label}:?\\*\\*:?\\s*(.*)$`, 'im').exec(text)?.[1].trim() ?? ''
  return {
    description: pick('Description'),
    ownership: pick('Ownership'),
    dayToDay: pick('Day to day'),
    specialties: pick('Specialties'),
  }
}

function memoryFrom(all: Map<string, string>, name: string, represents: string) {
  const header = `Council seat file for ${name}, delegate of ${represents}.`
  let memory = header
  const omitted: string[] = []
  for (const title of memorySections) {
    const text = section(all, title)
    if (!text) continue
    const block = `\n\n## ${title}\n${text}`
    if (memory.length + block.length <= seatLimits.memory) memory += block
    else omitted.push(title)
  }
  return { memory, omitted }
}

export function parseSeat(markdown: string): Seat {
  if (markdown.length > seatLimits.file) throw Error('The seat file is over 60,000 characters.')
  if (scrub(markdown) !== markdown) throw Error('The seat file contains credential-like text. Remove it and load the file again.')
  const { meta, body } = frontmatter(markdown)
  if (meta.approved_by_person !== 'true')
    throw Error('The person has not approved this seat file. They set approved_by_person: true after reading it.')
  const all = sections(body)
  const notes = section(all, 'Private notes')
  if (notes.length > seatLimits.notes)
    throw Error(`The Private notes section is over ${seatLimits.notes} characters. Trim it and load the file again.`)
  const name = meta.seat ?? ''
  const represents = meta.represents ?? ''
  return seatShape.parse({
    name,
    represents,
    lens: meta.lens ?? '',
    relationship: meta.relationship ?? '',
    brief: section(all, 'Brief'),
    role: section(all, 'Role'),
    profile: profile(section(all, 'Teammate profile')),
    ...memoryFrom(all, name, represents),
  })
}

export function seatProblems(markdown: string) {
  try {
    const seat = parseSeat(markdown)
    return { ok: true as const, seat }
  } catch (e) {
    const problems =
      e instanceof z.ZodError ? e.issues.map((i) => i.message) : [e instanceof Error ? e.message : String(e)]
    return { ok: false as const, problems }
  }
}
