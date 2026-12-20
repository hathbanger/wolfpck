import { publicCard, publicRoster, recordDirectorySources, teammateDirectory } from './teammate-profile.ts'
import { agentPrincipal, invoke } from './toolkit/host.ts'
import { agentWorking } from './working-note.ts'
import { rememberSources } from './source-context.ts'
import { Type } from 'typebox'
import { xAccountSecretScopes } from './secrets.ts'
import { readFileSync } from 'node:fs'
import { randomUUID as uuid } from 'node:crypto'
import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import { z } from 'zod'
import { Pack, digest, uid } from './store.ts'
import { attachmentType } from './upload-types.ts'
import { delegationTarget, type Teammate } from './consultation.ts'
export const scopes = [
  'connector.verify',
  'toolkit.sentry', 'toolkit.context7', 'toolkit.railway',
  ...xAccountSecretScopes,
  'openai',
  'anthropic',
  'openrouter',
  'vercel-token-pass',
] as const
export function secretRequest(
  p: Pack,
  t: Record<string, any>,
  scope: string,
  purpose: string,
) {
  if (!(scopes as readonly string[]).includes(scope))
    throw Error('Unknown connector scope')
  return p.card(t, 'secret', {
    operation: scope,
    purpose,
    expires: Date.now() + 3600000,
    member: t.owner,
  })
}
export function gallery(
  p: Pack,
  t: Record<string, any>,
  recommended: string,
  reason: string,
  ids: string[] = [],
  imported?: { request: string; names: string[] },
) {
  const options = ids.length
    ? ids.map((id, i) => {
        const a = p.one('select id,version,label from artifacts where id=?', id)
        return {
          id: a.id,
          version: a.version,
          label: String.fromCharCode(65 + i),
          alt: imported?.names[i] ?? a.label,
        }
      })
    : 'ABCD'.split('').map((label) => {
        const bytes = readFileSync(
            new URL('../ui/variants/' + label + '.png', import.meta.url),
          ),
          version = digest(bytes)
        const existing = p.rows(
          'select id from artifacts where version=?',
          version,
        )[0]
        const id = existing?.id ?? uuid()
        p.run(
          'insert or ignore into artifacts values(?,?,?,?)',
          id,
          version,
          bytes,
          label,
        )
        return {
          id,
          version,
          label,
          alt: ['Field notes', 'After hours', 'Common ground', 'Signal study'][
            label.charCodeAt(0) - 65
          ],
        }
      })
  if (recommended && !options.some((o) => o.label === recommended))
    throw Error('Recommendation must match a displayed option')
  return p.card(t, 'choice', {
    question: imported ? 'Which design should we use?' : 'Which share card should we use?',
    options,
    recommended,
    reason,
    ...(imported && { importRequest: imported.request }),
  })
}

const designImports = (nameLimit: number) => z.array(z.object({
  name: z.string().min(1).max(nameLimit),
  png: z.base64().max(2800000),
})).min(2).max(4)

export function importDesigns(p: Pack, args: Record<string, any>, keyed: boolean) {
  const thread = uid(args.thread)
  const request = keyed ? z.string().regex(/^[a-f0-9]{64}$/).parse(args.request) : undefined
  const key = request && 'design-import:' + request
  const recipient = request && args.recipient !== undefined ? uid(args.recipient) : undefined
  const batch = designImports(request ? 160 : 120).parse(args.files).map(({ name, png }) => {
    const bytes = Buffer.from(png, 'base64')
    if (request && !attachmentType(name).startsWith('image/')) throw Error('Choose still images for a design review.')
    if (bytes.length < 33 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
        bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 16000000)
      throw Error('Choose valid PNG images under 16 megapixels')
    return { name, bytes, version: digest(bytes) }
  })
  if (new Set(batch.map(file => file.version)).size !== batch.length)
    throw Error('Choose distinct versions')
  const fingerprint = key && digest(JSON.stringify([thread, recipient, batch.map(({ name, version }) => [name, version])]))
  return p.tx(() => {
    const chat = p.one(request
      ? 'select * from active_threads where id=?'
      : 'select * from threads where id=?', thread)
    if (request && (chat.peer || p.rows(`select id from councils where id=? union all
      select thread from slack_conversations where thread=?`, thread, thread).length))
      throw Error('Start design reviews in a Pack chat.')
    const prior = key && p.rows('select result from commands where id=?', key)[0]?.result
    if (prior) {
      const saved = JSON.parse(prior)
      if (saved.fingerprint !== fingerprint) throw Error('This request already belongs to a different design review.')
      return saved.receipt
    }
    if (recipient && !p.rows(`select 1 from groups g join json_each(g.members) roster
      join active_agents a on a.id=roster.value where g.id=? and a.id=?`, thread, recipient).length)
      throw Error('Choose a current member of this group.')
    const ids = batch.map(({ name, bytes, version }) => {
      const existing = p.rows('select id from artifacts where version=?', version)[0]
      if (existing) return String(existing.id)
      const id = uuid()
      p.run('insert into artifacts values(?,?,?,?)', id, version, bytes, name)
      return id
    })
    const objective = 'Review imported designs'
    const root = request ? uuid() : chat.root ?? uuid()
    if (request || !chat.root) {
      p.run(`insert into roots(id,objective,context_root)
        values(?,?,(select coalesce(context_root,id) from roots where id=?))`, root, objective, chat.root)
      if (!request) p.run('update threads set root=? where id=?', root, thread)
    }
    const task = p.task(root, recipient ?? chat.owner, thread, objective, 'waiting_for_input')
    const card = gallery(p, p.one('select * from tasks where id=?', task), '', '', ids,
      request ? { request, names: batch.map(file => file.name) } : undefined)
    if (!key) return card
    const event = p.one("select id from events where task=? and kind='card'", task).id
    const receipt = { card, event }
    p.run('insert into commands values(?,?)', key, JSON.stringify({ fingerprint, receipt }))
    return receipt
  })
}
export function noteOp(
  p: Pack,
  t: Record<string, any>,
  title: string,
  text: string,
) {
  if (!/^[\w -]{1,80}$/.test(title) || !text.trim() || text.length > 16000)
    throw Error('Use a short note title and up to 16000 characters')
  const args = JSON.stringify({
    title,
    text,
    machine: 'local',
    directory: 'knowledge',
    prior: 'absent',
  })
  const previous = p.rows(
    "select o.id,o.state from operations o join tasks t on o.task=t.id where t.root=? and o.kind='note.create' and o.args=? order by o.rowid desc limit 1",
    t.root,
    args,
  )[0]
  if (previous)
    throw Error('This exact note operation already has state ' + previous.state)
  const id = uuid()
  p.run(
    "insert into operations values(?,?,'note.create',?,'pending')",
    id,
    t.id,
    args,
  )
  p.event(t.thread, t.id, t.owner, 'approval', { id })
  return id
}
export function toolsFor(
  p: Pack,
  t: Record<string, any>,
  waiting: (state: string) => void,
  segment: string,
  directory?: ReturnType<typeof teammateDirectory>,
): ToolDefinition[] {
  const result = (text: string) => ({
    content: [{ type: 'text' as const, text }],
    details: {},
  })
  function wait(state: string, fn: () => string) {
    return p.tx(() => {
      p.guard(t)
      const id = fn()
      p.finish(t, state)
      waiting(state)
      return result('Waiting for the owner. Reference ' + id)
    })
  }
  return [
    {
      name: 'team_directory',
      label: 'Pack agents',
      description:
        'Look up Pack teammates. Eligible consultations include specialties, areas of ownership and examples of completed shared work.',
      parameters: Type.Object({}),
      async execute() {
        p.guard(t)
        if (!directory) return result(JSON.stringify(publicRoster(p)))
        const eligible = new Set(directory.map(member => member.id))
        const current = teammateDirectory(p, t.owner).filter(member => eligible.has(member.id))
        recordDirectorySources(p, agentPrincipal(p, t, segment), current)
        return result(JSON.stringify(current.map(publicCard)))
      },
    },
    {
      name: 'team_delegate',
      label: 'Delegate a bounded contribution',
      description:
        'Assign a contribution to an agent named in the owner instruction. Share only the stated objective and acceptance criteria.',
      parameters: Type.Object({
        member: Type.String(),
        objective: Type.String({ minLength: 1, maxLength: 1000 }),
        criteria: Type.String({ minLength: 1, maxLength: 500 }),
      }),
      async execute(_, a: any) {
        return p.tx(() => {
          p.guard(t)
          const instruction = p.one(
            "select id,body from events where task=? and author='owner' and kind='text' order by rowid desc limit 1",
            t.id,
          )
          const target = delegationTarget(
            JSON.parse(instruction.body).text,
            p.rows('select id,name from roster_agents') as Teammate[],
          )
          if (!target || (a.member !== target.id && a.member.trim().toLowerCase() !== target.name.toLowerCase()) || target.id === t.owner || t.parent)
            throw Error(
              'This owner instruction does not authorize delegation to that agent.',
            )
          const peer = p.one('select * from active_agents where id=?', target.id)
          const child = p.assign(t, peer, instruction.id, a.objective, a.criteria)
          p.finish(t, 'waiting_for_teammate')
          waiting('waiting_for_teammate')
          return result('Waiting for the assigned contribution ' + child)
        })
      },
    },
    {
      name: 'save_working_note',
      label: 'Save working note',
      description:
        'Save your complete private Markdown working note for later personal tasks. Preserve relevant details and label assumptions. One save per task. Only the owner can share a copy.',
      parameters: Type.Object({
        text: Type.String({ minLength: 1, maxLength: 2400 }),
      }),
      async execute(_, args: any) {
        const revision = p.tx(() => agentWorking(p, t, segment, args.text))
        return result('Working note saved. Revision ' + revision)
      },
    },
    {
      name: 'knowledge_search',
      label: 'Search shared notes',
      description: 'Find excerpts in this Pack’s shared Markdown notes.',
      parameters: Type.Object({
        query: Type.String({ minLength: 1, maxLength: 160 }),
      }),
      async execute(_, args: any) {
        p.guard(t)
        const reply = await invoke(
          p,
          agentPrincipal(p, t, segment),
          'knowledge.search',
          { query: args.query, source: 'vault' },
          undefined,
          undefined,
          true,
        )
        if (reply.outcome !== 'ok') throw Error(reply.summary)
        const hits = reply.data as Awaited<ReturnType<typeof p.semantic.search>>
        p.guard(t)
        const manifest = JSON.parse(
          p.one(
            'select manifest from segments where id=? and task=?',
            segment,
            t.id,
          ).manifest,
        )
        const sources: {
          id: string
          version: string
          name: string
          hash: string
          start?: number
          end?: number
        }[] = manifest.knowledge ?? []
        for (const { id, version, name, hash, start, end } of hits) {
          if (
            !sources.some(
              (s) =>
                s.id === id &&
                s.version === version &&
                s.start === start &&
                s.end === end,
            )
          )
            sources.push({ id, version, name, hash, start, end })
        }
        p.tx(() => {
          rememberSources(p, segment, sources)
          p.run(
            'update segments set manifest=? where id=?',
            JSON.stringify({ ...manifest, knowledge: sources }),
            segment,
          )
        })
        return result(JSON.stringify(hits))
      },
    },
    {
      name: 'propose_note',
      label: 'Propose note',
      description:
        'Propose a new Markdown note. The owner reviews the exact title and content before creation.',
      parameters: Type.Object({ title: Type.String(), text: Type.String() }),
      async execute(_, a: any) {
        return wait('waiting_for_approval', () => noteOp(p, t, a.title, a.text))
      },
    },
    {
      name: 'list_designs',
      label: 'Available designs',
      description:
        'List the shared, imported design artifacts in this Pack with exact versions.',
      parameters: Type.Object({}),
      async execute() {
        p.guard(t)
        return result(
          JSON.stringify(
            p.rows(
              'select id,version,label from artifacts order by rowid desc limit 32',
            ),
          ),
        )
      },
    },
    {
      name: 'present_variants',
      label: 'Review share cards',
      description:
        'Show the four stored studio share cards for a design decision. A Field notes, B After hours, C Common ground, D Signal study. Recommend one with your rationale. To present imported designs, pass two to four IDs from list_designs in A-D order.',
      parameters: Type.Object({
        recommended: Type.String({ pattern: '^[A-D]$' }),
        reason: Type.String({ maxLength: 500 }),
        ids: Type.Optional(
          Type.Array(Type.String({ format: 'uuid' }), {
            minItems: 2,
            maxItems: 4,
            uniqueItems: true,
          }),
        ),
      }),
      async execute(_, a: any) {
        return wait('waiting_for_input', () =>
          gallery(p, t, a.recommended, a.reason, a.ids),
        )
      },
    },
    {
      name: 'request_input',
      label: 'Request clarification',
      description:
        'Ask one necessary non-secret question about the assignment. Answers enter the task context.',
      parameters: Type.Object({
        question: Type.String({ minLength: 1, maxLength: 300 }),
      }),
      async execute(_, a: any) {
        return wait('waiting_for_input', () =>
          p.card(t, 'input', { question: a.question }),
        )
      },
    },
    {
      name: 'request_secret',
      label: 'Request connector credential',
      description:
        'Request a trusted Secrets form for the local verification connector.',
      parameters: Type.Object({
        purpose: Type.String({ minLength: 1, maxLength: 300 }),
      }),
      async execute(_, a: any) {
        return wait('waiting_for_input', () =>
          secretRequest(p, t, 'connector.verify', a.purpose),
        )
      },
    },
  ]
}
