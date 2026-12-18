import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type Anthropic from '@anthropic-ai/sdk'
import { seatProblems } from '../../runtime/council-seat-file.ts'
import type { Setup } from './planner.ts'

export type Line = { role: 'person' | 'interviewer'; text: string; at: number }
export type Interview = {
  id: string
  name: string
  created: number
  setup?: Setup
  plan?: string
  messages: Anthropic.Beta.BetaMessageParam[]
  transcript: Line[]
  seat?: { file: string; at: number }
  usage: { input: number; output: number }
}
export type InterviewStore = ReturnType<typeof interviewStore>

const idPattern = /^[a-f0-9]{48}$/
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'seat'

export function interviewStore(root: string) {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const cache = new Map<string, Interview>()
  const folder = (id: string) => join(root, id)
  const save = (i: Interview) => writeFileSync(join(folder(i.id), 'state.json'), JSON.stringify(i, null, 2), { mode: 0o600 })

  function get(id: string) {
    if (!idPattern.test(id)) return undefined
    const hit = cache.get(id)
    if (hit) return hit
    const file = join(folder(id), 'state.json')
    if (!existsSync(file)) return undefined
    const i = JSON.parse(readFileSync(file, 'utf8')) as Interview
    cache.set(id, i)
    return i
  }

  return {
    get,
    save,
    create(name: string, setup?: Setup, plan?: string) {
      const clean = name.trim().slice(0, 80)
      if (!clean) throw Error('Give the person a name')
      const i: Interview = { id: randomBytes(24).toString('hex'), name: clean, created: Date.now(), ...(setup && { setup }), ...(plan && { plan }), messages: [], transcript: [], usage: { input: 0, output: 0 } }
      mkdirSync(folder(i.id), { recursive: true, mode: 0o700 })
      save(i)
      cache.set(i.id, i)
      return i
    },
    list() {
      return readdirSync(root)
        .map(get)
        .filter((i): i is Interview => !!i)
        .sort((a, b) => a.created - b.created)
    },
    saveSeat(i: Interview, markdown: unknown) {
      if (typeof markdown !== 'string' || !markdown.trim())
        return { ok: false as const, problems: ['The markdown field was missing or empty. Send the complete file.'] }
      const check = seatProblems(markdown)
      if (!check.ok) return check
      const file = join(folder(i.id), `council-seat-${slug(check.seat.name)}.md`)
      writeFileSync(file, markdown, { mode: 0o600 })
      i.seat = { file, at: Date.now() }
      return { ok: true as const, seat: check.seat, file }
    },
  }
}
