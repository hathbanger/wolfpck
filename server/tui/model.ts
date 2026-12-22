import type { PackHistoryPage, PackSnapshot } from '../../runtime/pack-snapshot.ts'

export type Activity = 'needs-you' | 'working' | 'waiting' | 'idle'
export type Conversation = {
  thread: string
  member?: string
  name: string
  kind: 'agent' | 'group'
  detail: string
  model: string
  color: string | null
  activity: Activity
  doing: string
}
export type Waiting = {
  kind: 'question' | 'approval' | 'app'
  id: string
  version: number
  thread: string
  agent: string
  text: string
  detail: string
  answers: string[]
  assignment: boolean
}
export type Line = {
  id: string
  author: 'you' | 'agent' | 'system' | 'operator'
  name: string
  text: string
  at: number
  error: boolean
}
export type Work = {
  id: string
  thread: string
  agent: string
  title: string
  state: string
  doing: string
  since: number
}
type View = Pick<
  PackSnapshot,
  | 'agents'
  | 'threads'
  | 'groups'
  | 'tasks'
  | 'cards'
  | 'operations'
  | 'conversationWork'
  | 'conversationTurns'
  | 'sidebarOrder'
>

const settled = new Set(['completed', 'failed', 'blocked', 'cancelled', 'interrupted', 'stopped'])
const onHold = new Set(['waiting_for_event', 'waiting_for_teammate'])
const needsYou = new Set(['waiting_for_input', 'waiting_for_user', 'waiting_for_approval'])

export const oneLine = (text: string, width = 200) => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > width ? line.slice(0, width - 1) + '…' : line
}

export const shortModel = (model: string) => model.split('/').at(-1)!

const nameOf = (view: View, id: string) => view.agents.find((a) => a.id === id)?.name ?? 'Agent'

const activityOf = (states: string[]): Activity =>
  states.some((s) => needsYou.has(s))
    ? 'needs-you'
    : states.some((s) => !settled.has(s) && !onHold.has(s))
      ? 'working'
      : states.some((s) => onHold.has(s))
        ? 'waiting'
        : 'idle'

export function work(view: View): Work[] {
  return view.conversationWork
    .filter((w) => !settled.has(w.state))
    .map((w) => ({
      id: w.id,
      thread: w.thread,
      agent: w.agent ?? nameOf(view, w.owner),
      title: oneLine(w.displayTitle ?? w.title, 90),
      state: w.state.replaceAll('_', ' '),
      doing: oneLine([w.thought, w.activeTool].filter(Boolean).join(' · '), 120),
      since: w.updatedAt,
    }))
}

export function conversations(view: View): Conversation[] {
  const groups = new Set(view.groups.map((g) => g.id))
  const current = work(view)
  const states = (thread: string, owner?: string) => [
    ...view.conversationWork.filter((w) => w.thread === thread).map((w) => w.state),
    ...view.conversationTurns.filter((t) => t.thread === thread).map((t) => t.state),
    ...view.tasks.filter((t) => t.owner === owner).map((t) => t.state),
  ]
  const order = new Map(view.sidebarOrder.map((id, i) => [id, i]))
  const agents = view.agents
    .map((agent, i) => ({ agent, rank: order.get(agent.id) ?? view.sidebarOrder.length + i }))
    .sort((a, b) => a.rank - b.rank)
    .flatMap(({ agent }): Conversation[] => {
      const thread = view.threads.find((t) => t.owner === agent.id && !t.peer && !t.surface && !groups.has(t.id))
      if (!thread) return []
      const binding = JSON.parse(agent.binding) as { model: string; effort?: string }
      const mine = current.find((w) => w.thread === thread.id)
      return [
        {
          thread: thread.id,
          member: agent.id,
          name: agent.name,
          kind: 'agent',
          detail: oneLine(agent.role, 90),
          model: [shortModel(binding.model), binding.effort].filter(Boolean).join(' '),
          color: agent.color,
          activity: activityOf(states(thread.id, agent.id)),
          doing: mine ? mine.doing || mine.title : '',
        },
      ]
    })
  return [
    ...agents,
    ...view.groups.map((group): Conversation => {
      const members = (JSON.parse(group.members) as string[]).map((id) => nameOf(view, id)).join(', ')
      const mine = current.find((w) => w.thread === group.id)
      return {
        thread: group.id,
        name: group.title || members,
        kind: 'group',
        detail: members,
        model: '',
        color: null,
        activity: activityOf(states(group.id)),
        doing: mine ? mine.doing || mine.title : '',
      }
    }),
  ]
}

export function waiting(view: View): Waiting[] {
  const tasks = new Map(view.tasks.map((t) => [t.id, t]))
  const open = (id: string) => {
    const task = tasks.get(id)
    return task && !settled.has(task.state) ? task : undefined
  }
  const cards = view.cards.flatMap((card): Waiting[] => {
    const task = open(card.task)
    if (card.state !== 'pending' || !task) return []
    const scope = card.scope as Record<string, unknown>
    const text = String(scope.question ?? scope.title ?? scope.label ?? 'This needs you in the app.')
    const answers = Array.isArray(scope.answers) ? scope.answers.filter((a): a is string => typeof a === 'string') : []
    return [
      {
        kind: card.kind === 'input' ? 'question' : 'app',
        id: card.id,
        version: card.version,
        thread: typeof scope.originThread === 'string' ? scope.originThread : task.thread,
        agent: typeof scope.askedBy === 'string' ? scope.askedBy : nameOf(view, task.owner),
        text,
        detail: typeof scope.nextStep === 'string' ? scope.nextStep : '',
        answers,
        assignment: false,
      },
    ]
  })
  const approvals = view.operations.flatMap((op): Waiting[] => {
    const task = open(op.task)
    if (op.state !== 'pending' || !task) return []
    const args = op.args as Record<string, unknown>
    const detail =
      op.kind === 'team.assignment'
        ? [args.question, args.criteria && `Done when: ${args.criteria}`, `To: ${nameOf(view, String(args.member))}`]
            .filter(Boolean)
            .join('\n')
        : Object.entries(args)
            .map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
            .join('\n')
    const inApp = op.kind === 'coding.edit' || op.kind === 'note.edit' || detail.length > 4000
    return [
      {
        kind: inApp ? 'app' : 'approval',
        id: op.id,
        version: 0,
        thread: task.thread,
        agent: nameOf(view, task.owner),
        text: op.kind === 'team.assignment' ? 'Hand off this work?' : `Allow ${op.kind.replaceAll('.', ' ')}?`,
        detail: inApp ? '' : detail,
        answers: [],
        assignment: op.kind === 'team.assignment',
      },
    ]
  })
  return [...cards, ...approvals]
}

export function lines(page: Pick<PackHistoryPage, 'events'>, agents: { id: string; name: string }[]): Line[] {
  const names = new Map(agents.map((a) => [a.id, a.name]))
  return page.events.flatMap((event): Line[] => {
    if (event.hidden || !['text', 'outcome', 'error', 'card'].includes(event.kind)) return []
    const body = event.body as Record<string, unknown>
    const text = typeof body.text === 'string' ? body.text.trim() : ''
    if (!text) return []
    const operator = event.author === 'owner' && body.lane === 'operator'
    const author = operator
      ? 'operator'
      : event.author === 'owner'
        ? 'you'
        : event.author === 'system'
          ? 'system'
          : 'agent'
    const name = operator
      ? String(body.operator ?? 'Operator')
      : author === 'you'
        ? 'You'
        : author === 'system'
          ? 'Wolfpack'
          : (names.get(event.author) ?? 'Agent')
    return [{ id: event.id, author, name, text, at: event.at, error: event.kind === 'error' }]
  })
}

export function find<T extends { name: string }>(items: T[], wanted: string): T | undefined {
  const name = wanted.trim().replace(/^@/, '').toLowerCase()
  if (!name) return undefined
  const exact = items.find((i) => i.name.toLowerCase() === name)
  const starting = items.filter((i) => i.name.toLowerCase().startsWith(name))
  return exact ?? (starting.length === 1 ? starting[0] : undefined)
}

export const commands = [
  { name: 'agent', description: 'See the team, or switch to an agent or group', argumentHint: '[name]' },
  { name: 'pack', description: 'Switch Pack', argumentHint: '[name]' },
  { name: 'inbox', description: 'Answer what is waiting for you' },
  { name: 'tasks', description: 'List running work, and stop any of it' },
  { name: 'steer', description: 'Redirect the work running in this chat', argumentHint: '<instruction>' },
  { name: 'stop', description: 'Stop the work running in this chat' },
  { name: 'new-agent', description: 'Add an agent to this Pack', argumentHint: '<name> <role>' },
  { name: 'new-pack', description: 'Create a Pack', argumentHint: '<name> [folder]' },
  { name: 'pause', description: 'Pause this Pack and stop its work' },
  { name: 'resume', description: 'Resume this Pack' },
  { name: 'help', description: 'Commands and keys' },
  { name: 'quit', description: 'Leave. Agents keep working' },
] as const
export type CommandName = (typeof commands)[number]['name']
export type Input =
  | { type: 'command'; name: CommandName; rest: string }
  | { type: 'switch'; to: string }
  | { type: 'unknown'; name: string }
  | { type: 'message'; text: string }

const serverCommands = new Set(['goal', 'note', 'amend', 'delegate-public-issue'])

export function parseInput(raw: string, people: { name: string }[]): Input {
  const text = raw.trim()
  if (/^@\S+$/.test(text)) {
    const match = find(people, text)
    if (match) return { type: 'switch', to: match.name }
  }
  const slash = /^\/([a-z][a-z-]*)(?:\s+([\s\S]*))?$/i.exec(text)
  if (!slash) return { type: 'message', text }
  const name = slash[1].toLowerCase()
  const command = commands.find((c) => c.name === name)
  if (command) return { type: 'command', name: command.name, rest: slash[2]?.trim() ?? '' }
  return serverCommands.has(name) ? { type: 'message', text } : { type: 'unknown', name }
}
