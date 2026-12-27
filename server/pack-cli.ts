import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { runtimeCommands, shellCommands } from '../runtime/command-surface.ts'
import { roleFor } from './roles.ts'
import {
  command, excerpt, operatorFlag, output, packView, readValue, resolveAgent, resolvePack, resolveThread, summarizeAgents,
  type AgentFlags, type Call,
} from './agents-cli.ts'

export type PackFlags = AgentFlags & {
  arg?: string[]
  'json-args'?: string
  only?: string
  history?: string
  homebase?: string
  members?: string
  title?: string
  group?: string
  wait?: boolean
  now?: boolean
  note?: boolean
  to?: string
  watch?: boolean
  timeout?: string
  kind?: string
  search?: string
  limit?: string
  before?: string
  root?: string
}

export type Client = { call: Call; events: (signal: AbortSignal) => Promise<Response> }

type Task = {
  id: string; title: string; displayTitle?: string; state: string; agent?: string; origin?: string; revision: number; appliedRevision: number; updatedAt: number
  openWork?: number; result?: string | null; resultText?: string | null; rootResult?: string | null; rootResultText?: string | null
  pendingInput?: string | null; deliveryState?: string | null; deliveryDetail?: string | null; updatePayload?: { detail?: string }
}
type Message = { seq: number; id?: string; author: string; text: string; turn?: string | null; ownerPage?: string }
type Question = { id: string; version: number; question: string; agent: string }
type ChatView = { pack: string; agent: string; messages: Message[]; questions: Question[]; tasks: Task[]; turns: { id: string; state: string }[] }

const settled = ['completed', 'failed', 'blocked', 'cancelled', 'interrupted', 'stopped']
const failed = ['failed', 'cancelled', 'interrupted', 'stopped']
export const exitCodes = { done: 0, waiting: 3, failed: 5, undelivered: 6, timeout: 124 } as const

function seconds(value: string | undefined, fallback: number) {
  if (value === undefined) return fallback
  const n = Number(value)
  if (!(n > 0)) throw Error('--timeout must be a positive number of seconds.')
  return n
}

const restarting = (error: unknown) =>
  error instanceof Error && (['TypeError', 'TimeoutError'].includes(error.name) || error.message === 'wolfpackd is restarting')

// The post is saved under its request ID, so asking again after a restart finds the same one.
async function postToRoom(call: Call, pack: string, expected: string | undefined, operation: object) {
  const deadline = Date.now() + 180_000
  for (;;) {
    let pause = 3000
    try {
      const result = await command(call, 'wateringHole', { pack, expected, operation }, 60_000)
      const post = result.messages.find((m: { request: string }) => m.request === result.request)
      if (post?.state !== 'waiting' || Date.now() > deadline)
        return { ...result, messages: post ? [post] : [], earlier: result.messages.length - (post ? 1 : 0) }
    } catch (error) {
      if (!restarting(error) || Date.now() > deadline) throw error
      pause = 2000
    }
    await new Promise(done => setTimeout(done, pause))
  }
}

const updating = (error: unknown) =>
  restarting(error) || (error instanceof Error && error.message.startsWith('The server is finishing active work for an update'))

// A repeated request ID returns the first receipt, so waiting out an update cannot start the work twice.
async function deliverAssignment(call: Call, pack: string, expected: string | undefined, operation: object) {
  const deadline = Date.now() + 900_000
  let told = false
  for (;;) {
    try {
      return await command(call, 'wateringHole', { pack, expected, operation }, 60_000)
    } catch (error) {
      if (!updating(error) || Date.now() > deadline) throw error
      if (!told) console.error('Waiting for the server update to finish. Your message will be sent then.')
      told = true
    }
    await new Promise(done => setTimeout(done, 3000))
  }
}

type Assignment = {
  task: string; state: string; reply: string | null; openWork: number
  followUps?: { request: string; state: 'waiting' | 'failed'; error?: string }[]
}

export function assignmentOutcome(view: Assignment, request?: string): { code: number; text?: string } | undefined {
  const followUp = view.followUps?.find(item => item.request === request)
  if (followUp?.state === 'failed') return { code: exitCodes.undelivered, text: 'Your follow-up was not delivered: ' + followUp.error }
  if (view.followUps?.some(item => item.state === 'waiting')) return
  if (['waiting_for_input', 'waiting_for_approval'].includes(view.state))
    return { code: exitCodes.waiting, text: `Waiting for an answer on ${view.task}. Run wolfpackctl answer.` }
  if (view.openWork || !settled.includes(view.state)) return
  if (view.state !== 'completed') return { code: exitCodes.failed, text: `The assignment ended ${view.state}.` }
  return view.reply ? { code: exitCodes.done } : { code: exitCodes.failed, text: 'The assignment completed without a reply.' }
}

async function waitForAssignment(call: Call, pack: string, flags: PackFlags, task: string, request?: string) {
  const limit = seconds(flags.timeout, 900), deadline = Date.now() + limit * 1000
  let view: Assignment | undefined
  while (Date.now() < deadline) {
    try {
      view = await command(call, 'wateringHole', { pack, expected: flags.agent, operation: { action: 'read', task } }, 60_000) as Assignment
    } catch (error) {
      if (!restarting(error)) throw error
    }
    const outcome = view && assignmentOutcome(view, request)
    if (outcome) {
      output(flags, { ...view, ...outcome }, [outcome.text, view!.reply].filter(Boolean).join('\n'))
      return outcome.code
    }
    await new Promise(done => setTimeout(done, 2000))
  }
  output(flags, { ...view, task, code: exitCodes.timeout }, `Still working on ${task} after ${limit} s. Nothing was cancelled; run watering-hole read ${task} --wait to keep following it.`)
  return exitCodes.timeout
}

export function parseArgPairs(pairs: string[] = []) {
  const args: Record<string, unknown> = {}
  for (const pair of pairs) {
    const at = pair.indexOf('=')
    if (at < 1) throw Error(`--arg ${pair}: use key=value.`)
    const raw = readValue(pair.slice(at + 1), 'arg') ?? ''
    let value: unknown = raw
    try { value = JSON.parse(raw) } catch {}
    args[pair.slice(0, at)] = value
  }
  return args
}

function jsonArgs(value: string | undefined) {
  if (value === undefined) return {}
  const text = value === '-' ? readFileSync(0, 'utf8') : value.startsWith('@') ? readValue(value, 'json-args')! : value
  const parsed = JSON.parse(text)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('--json-args must be a JSON object.')
  return parsed as Record<string, unknown>
}

async function packContext(call: Call, flags: PackFlags, resolve = async () => resolvePack(await command(call, 'packs', {}), flags.pack)) {
  const pack = await resolve()
  const snapshot = await packView(call, pack.id)
  return { pack, snapshot, agents: summarizeAgents(snapshot) }
}

function changes(client: Client, pack: string) {
  const controller = new AbortController()
  let wake: (() => void) | undefined
  let live = false
  void (async () => {
    try {
      const res = await client.events(controller.signal)
      if (!res.ok || !res.body) return
      live = true
      let buffer = ''
      for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
        buffer += chunk
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          if (!line.startsWith('data:')) continue
          try {
            const event = JSON.parse(line.slice(5))
            if (event.type === 'changed' && event.pack === pack) wake?.()
          } catch {}
        }
      }
    } catch {} finally { live = false }
  })()
  return {
    next: (ms: number) => new Promise<void>(done => {
      const timer = setTimeout(() => { wake = undefined; done() }, live ? ms : Math.min(ms, 1000))
      wake = () => { clearTimeout(timer); wake = undefined; done() }
    }),
    close: () => controller.abort(),
  }
}

// A long reply is stored in chat as a link to the owner's Page. Outside agents cannot click it.
const pageLink = /\[Open the full (?:result on your Wolfpack Page|report on Wolfpack Pages)\]\((?:#owner-page\/([\da-f]{48})|[^)\s]+)\)\.$/
const unverifiedPublic = 'Full public publication could not be verified.'
const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

async function readReplyPage(call: Call, pack: string, root: string | undefined, text: unknown, page?: unknown) {
  if (typeof text !== 'string') return
  const link = pageLink.exec(text)
  const id = typeof page === 'string' ? page : link?.[1]
  if (!link || !id) return
  try {
    const saved = await command(call, 'ownerPageRead', { pack, id })
    const print = [shellQuote(process.execPath), shellQuote(fileURLToPath(new URL('./ctl.ts', import.meta.url))),
      ...(root ? ['--root', shellQuote(root)] : []), 'run', 'ownerPageRead', '--pack', pack, '--arg', 'id=' + id].join(' ')
    const warning = text.startsWith(unverifiedPublic) ? unverifiedPublic + '\n\n' : ''
    return { id, text: warning + String(saved.result), command: print }
  } catch (error) {
    console.error(`Could not read the Page for a reply: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export function chatOutcome(id: string, view: ChatView): { code: number; text?: string; settle?: boolean } | undefined {
  const task = view.tasks.find(t => t.id === id || t.origin === id)
  if (task) {
    if (task.state === 'waiting_for_user' || task.pendingInput)
      return { code: exitCodes.waiting, text: `Waiting for your answer on ${task.id}. Run wolfpackctl answer.` }
    if (failed.includes(task.state) || (task.state === 'blocked' && !((task.openWork ?? 0) > 0)))
      return { code: exitCodes.failed, text: `The request ended ${task.state.replaceAll('_', ' ')}: ${task.displayTitle ?? task.title}` }
    if (task.state !== 'completed' || task.deliveryState === 'waiting' || (task.openWork ?? 0) > 0) return
    if (task.deliveryState === 'blocked' || task.deliveryState === 'unverified')
      return { code: exitCodes.undelivered, text: `The work finished but its delivery is ${task.deliveryState}${task.deliveryDetail ? ': ' + task.deliveryDetail : '.'}` }
    const text = task.rootResult ? task.rootResultText : task.resultText
    if (!(task.rootResult ?? task.result)) return { code: exitCodes.failed, text: `The request completed without a result: ${task.displayTitle ?? task.title}` }
    return { code: exitCodes.done, text: text ?? undefined }
  }
  const turn = view.turns.find(t => t.id === id)
  if (!turn || turn.state === 'queued' || turn.state === 'running') return
  if (failed.includes(turn.state)) return { code: exitCodes.failed, text: `The reply ${turn.state}.` }
  if (turn.state === 'completed') return { code: exitCodes.done, settle: true }
}

async function chatRead(call: Call, pack: string, thread: string, after?: number): Promise<ChatView> {
  return command(call, 'personalChat', { pack, thread, operation: { action: 'read', ...(after !== undefined && { after }) } })
}

const taskLine = (t: Task) => `${t.id}  ${t.state.replaceAll('_', ' ').padEnd(20)}  ${t.agent ?? ''}${t.agent ? '  ' : ''}${excerpt(t.displayTitle ?? t.title, 70)}` +
  (t.revision > t.appliedRevision ? '  (instruction pending)' : '') + (t.updatePayload?.detail ? '  ' + excerpt(t.updatePayload.detail, 60) : '')

// The Workshop is left out of the Pack list, but the server takes personal chats for it.
async function resolveChatPack(call: Call, ref: string | undefined) {
  const packs = await command(call, 'packs', {})
  try {
    return resolvePack(packs, ref)
  } catch (error) {
    const { id } = await command(call, 'workshopInfo', {})
    if (!id) throw error
    return resolvePack([...packs, { id, name: 'Workshop' }], ref)
  }
}

async function runChat(client: Client, flags: PackFlags) {
  const { call } = client
  const pack = await resolveChatPack(call, flags.pack)
  const agents = summarizeAgents(await packView(call, pack.id))
  const thread = resolveThread(agents, flags)
  const text = readValue(flags.text, 'text')
  if (!text?.trim()) throw Error('chat needs --text.')
  const before = await chatRead(call, pack.id, thread)
  const cursor = before.messages.at(-1)?.seq ?? 0
  const key = flags.request ?? randomUUID()
  const accepted = await command(call, 'personalChat', { pack: pack.id, thread, operation: { action: 'send', key, text, ...(flags.as !== undefined && { as: operatorFlag(flags) }) } })
  const tracked: string = typeof accepted === 'string' ? accepted : accepted.task
  if (!flags.wait) {
    output(flags, { pack: pack.id, thread, key, accepted: tracked }, `Sent to ${before.agent} (${thread}). Tracking ${tracked}.`)
    return 0
  }
  const deadline = Date.now() + seconds(flags.timeout, 900) * 1000
  const stream = changes(client, pack.id)
  try {
    let quiet = 0
    let view: ChatView | undefined
    while (Date.now() < deadline) {
      try { view = await chatRead(call, pack.id, thread, cursor) } catch {}
      const result = view && chatOutcome(tracked, view)
      if (result && !(result.settle && ++quiet < 3)) {
        const replies = view!.messages.filter(m => m.author !== 'owner' && m.author !== 'operator')
        const pages: { id: string; command: string }[] = []
        const expanded = new Map<string, string>()
        const expand = async (text: string, ownerPage?: string) => {
          const page = await readReplyPage(call, pack.id, flags.root, text, ownerPage)
          if (!page) return
          expanded.set(text, page.text)
          pages.push({ id: page.id, command: page.command })
          return page.text
        }
        for (const message of replies) message.text = (await expand(message.text, message.ownerPage)) ?? message.text
        let reply: string | null | undefined = result.text === undefined ? undefined : expanded.get(result.text)
        if (reply === undefined && result.code === exitCodes.done && result.text !== undefined) reply = await expand(result.text)
        reply ??= result.text ?? replies.at(-1)?.text ?? null
        const task = view!.tasks.find(t => t.id === tracked || t.origin === tracked)?.id ?? null
        output(flags, { pack: pack.id, thread, key, accepted: tracked, task, code: result.code, reply, messages: view!.messages, questions: view!.questions, ...(pages.length && { pages }) },
          result.code === exitCodes.done ? reply ?? '' : `${result.text}${replies.length ? '\n' + replies.map(m => `${m.author}: ${m.text}`).join('\n') : ''}`)
        // stderr keeps stdout to the reply itself.
        if (!flags.json) for (const page of pages) console.error(`This reply is also a Page. Print it with: ${page.command}`)
        return result.code
      }
      if (!result) quiet = 0
      await stream.next(result ? 400 : 1500)
    }
    output(flags, { pack: pack.id, thread, key, accepted: tracked, code: exitCodes.timeout, reply: null, messages: view?.messages ?? [] },
      `Still working after ${seconds(flags.timeout, 900)} s. Nothing was cancelled; run wolfpackctl tasks --watch to keep following it.`)
    return exitCodes.timeout
  } finally { stream.close() }
}

async function runAnswer(call: Call, argv: string[], flags: PackFlags) {
  const { pack, agents } = await packContext(call, flags, () => resolveChatPack(call, flags.pack))
  const thread = resolveThread(agents, flags)
  const view = await chatRead(call, pack.id, thread)
  if (argv.length !== 1) {
    output(flags, view.questions, view.questions.length ? view.questions.map(q => `${q.id.slice(0, 8)}  ${q.agent}: ${q.question}`).join('\n') : 'No questions are waiting.')
    return 0
  }
  const matches = view.questions.filter(q => q.id.startsWith(argv[0]))
  if (matches.length !== 1) throw Error(`No single waiting question matches ${argv[0]}. Run wolfpackctl answer without an id to list them.`)
  const text = readValue(flags.text, 'text')
  if (!text?.trim()) throw Error('answer needs --text.')
  const result = await command(call, 'personalChat', { pack: pack.id, thread, operation: { action: 'answer', id: matches[0].id, version: matches[0].version, text } })
  output(flags, { pack: pack.id, thread, question: matches[0].id, result }, 'Answer delivered.')
  return 0
}

async function runTasks(client: Client, argv: string[], flags: PackFlags) {
  const { call } = client
  const { pack, agents } = await packContext(call, flags)
  const thread = resolveThread(agents, flags)
  const [sub, ref, ...extra] = argv
  const control = async (operation: Record<string, unknown>) =>
    (await call('POST', '/v1/desktop/command', { action: 'ownerTasks', args: { pack: pack.id, thread, operation } }, 30_000)).result
  if (sub === 'steer' && ref && !extra.length) {
    const text = readValue(flags.text, 'text')
    if (!text?.trim()) throw Error('tasks steer needs --text.')
    const result = await control({ action: 'steer', ref, text, as: operatorFlag(flags), ...(flags.request && { request: flags.request }) })
    const unconfirmed = result.status === 'unconfirmed'
    output(flags, { pack: pack.id, thread, ...result }, unconfirmed
      ? `Delivery to ${result.task} is unconfirmed. Check the original task before sending a different instruction.`
      : result.status === 'received' ? `Active turn ${result.turn} received the instruction for ${result.task}.` : `Steered ${result.task}.`)
    return unconfirmed ? exitCodes.undelivered : 0
  }
  if (sub === 'cancel' && ref && !extra.length) {
    const matches = (await chatRead(call, pack.id, thread)).tasks.filter(t => t.id.startsWith(ref))
    if (matches.length !== 1) throw Error('No single chat task matches that reference.')
    const result = await command(call, 'personalChat', { pack: pack.id, thread, operation: { action: 'cancel', id: matches[0].id } })
    output(flags, { pack: pack.id, thread, task: matches[0].id, result }, `Cancelling ${matches[0].id}.`)
    return 0
  }
  if (sub !== undefined) throw Error('Usage: wolfpackctl tasks [cancel|steer <id> [--as <label>]] --pack <id|name> (--agent <name> | --thread <id>) [--watch [--timeout <s>]]')
  const readTasks = (): Promise<{ tasks: Task[] }> => control({ action: 'list' })
  const view = await readTasks()
  if (!flags.watch) {
    output(flags, view.tasks, view.tasks.length ? view.tasks.map(taskLine).join('\n') : 'No tasks in this chat.')
    return 0
  }
  const deadline = Date.now() + seconds(flags.timeout, 900) * 1000
  const seen = new Map<string, string>()
  const stream = changes(client, pack.id)
  try {
    let current = view
    while (true) {
      for (const t of current.tasks) {
        const stamp = `${t.state}:${t.updatedAt}`
        if (seen.get(t.id) === stamp) continue
        seen.set(t.id, stamp)
        console.log(flags.json ? JSON.stringify(t) : taskLine(t))
      }
      if (current.tasks.every(t => settled.includes(t.state))) return 0
      if (Date.now() >= deadline) return exitCodes.timeout
      await stream.next(1500)
      try { current = await readTasks() } catch {}
    }
  } finally { stream.close() }
}

async function runGroup(call: Call, argv: string[], flags: PackFlags) {
  const [sub, ...extra] = argv
  const usage = 'Usage: wolfpackctl group list|create|message --pack <id|name> …'
  if (extra.length) throw Error(usage)
  const { pack, snapshot } = await packContext(call, flags)
  const members = new Map<string, string>(snapshot.agents.map((a: { id: string; name: string }) => [a.id, a.name]))
  const groups = (snapshot.groups ?? []).map((g: { id: string; members: string; title: string }) => ({
    id: g.id, title: g.title ?? '', members: (JSON.parse(g.members) as string[]).map(id => members.get(id) ?? id),
  }))
  if (sub === 'list') {
    output(flags, groups, groups.length ? groups.map((g: { id: string; title: string; members: string[] }) => `${g.id}  ${(g.title || '(untitled)').padEnd(24)}  ${g.members.join(', ')}`).join('\n') : 'No groups.')
    return 0
  }
  if (sub === 'create') {
    const names = (flags.members ?? '').split(',').map(n => n.trim()).filter(Boolean)
    if (names.length < 2) throw Error('group create needs --members <name,name[,…]>.')
    const ids = names.map(n => resolveAgent(snapshot.agents as { id: string; name: string }[], n).id)
    const thread = await command(call, 'group', { pack: pack.id, members: ids, request: flags.request ?? randomUUID(), ...(flags.title && { title: flags.title }) })
    output(flags, { pack: pack.id, thread, members: names, title: flags.title ?? '' }, thread)
    return 0
  }
  if (sub === 'message') {
    if (!flags.group) throw Error('group message needs --group <title|id>.')
    const wanted = flags.group.trim().toLowerCase()
    const matches = groups.filter((g: { id: string; title: string }) => g.id === wanted || g.title.toLowerCase() === wanted)
    if (matches.length !== 1) throw Error(`No single group matches "${flags.group}". Run wolfpackctl group list.`)
    const text = readValue(flags.text, 'text')
    if (!text?.trim()) throw Error('group message needs --text.')
    const key = flags.request ?? randomUUID()
    const result = await command(call, 'message', { pack: pack.id, thread: matches[0].id, key, text, connectedOwner: true })
    output(flags, { pack: pack.id, thread: matches[0].id, key, result }, `Sent to ${matches[0].title || matches[0].id}.`)
    return 0
  }
  throw Error(usage)
}

async function runWorkshop(call: Call, argv: string[], flags: PackFlags) {
  const [sub = 'info'] = argv
  if (sub === 'info') {
    const info = await command(call, 'workshopInfo', {})
    output(flags, info, info.id ? `Workshop ${info.id}\n  thread   ${info.thread}\n  checkout ${info.checkout || '-'}` : 'No Workshop. Run wolfpackctl workshop create.')
    return 0
  }
  if (sub === 'create') {
    const id = await command(call, 'workshopCreate', { ...(flags.homebase && { homebase: flags.homebase }) }, 180_000)
    output(flags, { id }, id)
    return 0
  }
  if (sub === 'state') {
    const info = await command(call, 'workshopInfo', {})
    if (!info.id) throw Error('No Workshop. Run wolfpackctl workshop create.')
    const state = await command(call, 'workshopState', { pack: info.id, thread: info.thread })
    console.log(JSON.stringify(state, null, flags.json ? 0 : 2))
    return 0
  }
  if (sub === 'feed') {
    const info = await command(call, 'workshopInfo', {})
    if (!info.id) throw Error('No Workshop. Run wolfpackctl workshop create.')
    const feed = await command(call, 'workshopCrewFeed', {
      pack: info.id, thread: info.thread,
      ...(flags.kind && { kind: flags.kind }),
      ...(flags.search && { q: flags.search }),
      ...(flags.limit && { limit: Number(flags.limit) }),
      ...(flags.before && { before: Number(flags.before) }),
      ...(argv[1] && { team: argv.slice(1).join(' ') }),
    })
    output(flags, feed, [
      ...feed.items.map((item: { at: number; title: string; what: string; pack: string; agent?: string }) =>
        `${new Date(item.at).toLocaleString()}  ${item.title}\n  ${item.what}\n  ${item.agent ? `For ${item.agent} in ${item.pack}` : item.pack}`),
      feed.next ? `More: wolfpackctl workshop feed --before ${feed.next}` : '',
    ].filter(Boolean).join('\n'))
    return 0
  }
  throw Error('Usage: wolfpackctl workshop [info|create [--homebase <dir>]|state|feed [<pack name>] [--kind <kind>] [--search <text>] [--limit <n>] [--before <ms>]]')
}

export function actionList() {
  const all = new Set([...runtimeCommands, ...shellCommands])
  return [...all].sort().map(action => ({ action, role: roleFor(action), route: runtimeCommands.has(action) ? 'command' : 'desktop' }))
}

export async function runPackCommand(client: Client, name: string, argv: string[], flags: PackFlags): Promise<number> {
  const { call } = client
  if (name === 'actions') {
    const rows = actionList()
    output(flags, rows, rows.map(r => `${r.action.padEnd(32)} ${r.role.padEnd(8)} ${r.route}`).join('\n'))
    return 0
  }
  if (name === 'run') {
    const [action, ...extra] = argv
    if (!action || extra.length) throw Error('Usage: wolfpackctl run <action> [--pack <id|name>] [--arg key=value]… [--json-args <json|@file|->]')
    const args = { ...jsonArgs(flags['json-args']), ...parseArgPairs(flags.arg) }
    if (flags.pack) args.pack = resolvePack(await command(call, 'packs', {}), flags.pack).id
    const desktop = shellCommands.has(action) && !runtimeCommands.has(action)
    const { result } = await call('POST', desktop ? '/v1/desktop/command' : '/v1/command', { action, args }, seconds(flags.timeout, 180) * 1000)
    console.log(JSON.stringify(result ?? null, null, flags.json ? 0 : 2))
    return 0
  }
  if (name === 'snapshot') {
    const history = flags.history ?? 'window'
    if (!['window', 'list', 'full'].includes(history)) throw Error('--history must be window, list or full.')
    const pack = resolvePack(await command(call, 'packs', {}), flags.pack)
    const snapshot = await command(call, 'snapshot', { pack: pack.id, history })
    const keys = flags.only?.split(',').map(k => k.trim()).filter(Boolean)
    const view = keys ? Object.fromEntries(keys.map(k => [k, snapshot[k]])) : snapshot
    for (const event of view.events ?? []) {
      if (event.author === 'owner') continue
      const page = await readReplyPage(call, pack.id, flags.root, event.body?.text, event.body?.ownerPage)
      if (page) event.body = { ...event.body, text: page.text, pageCommand: page.command }
    }
    console.log(JSON.stringify(view, null, flags.json ? 0 : 2))
    return 0
  }
  if (name === 'pack') {
    const [sub, ...extra] = argv
    if (sub === 'list' && !extra.length) {
      const packs = await command(call, 'packs', {})
      output(flags, packs.map((p: { id: string; name: string; paused: number }) => ({ id: p.id, name: p.name, paused: !!p.paused })),
        packs.length ? packs.map((p: { id: string; name: string; paused: number }) => `${p.id}  ${p.name}${p.paused ? '  (paused)' : ''}`).join('\n') : 'No Packs.')
      return 0
    }
    if (sub === 'create' && !extra.length) {
      if (!flags.name?.trim()) throw Error('pack create needs --name.')
      const request = flags.request ?? randomUUID()
      const id = await command(call, 'createPack', { name: flags.name.trim(), request, ...(flags.homebase && { workspace: { homebase: flags.homebase } }) }, 180_000)
      output(flags, { id, name: flags.name.trim(), request }, id)
      return 0
    }
    throw Error('Usage: wolfpackctl pack list | pack create --name <n> [--homebase <dir>] [--request <uuid>]')
  }
  if (name === 'watering-hole') {
    const [action,ref,...extra]=argv
    if (extra.length || !['open','status','close','read','say','consult','send','start','share'].includes(action) ||
        (['open','status','say'].includes(action) && ref) || (['close','consult','start','share'].includes(action) && !ref) || (flags.to && !(action==='start' || action==='send' && !ref)) || (flags.note && (action!=='send' || !ref || flags.now)))
      throw Error('Use watering-hole open, status, close <page>, read [task], say --text <message>, consult <pack> --text <message>, send [task] --text <message>, start <post> --text <request>, or share <task>. Use --to <agent> with a new send or start, and --note with send <task> without --now')
    const packs=await command(call,'packs',{})
    const pack=resolvePack(packs,flags.pack)
    const operation=action==='send' || action==='say' || action==='consult' || action==='start'
      ? {action,...(action==='consult' ? {pack:resolvePack(packs,ref).id}  : action==='start' ? {post:ref} : {...(ref && {task:ref}),...(flags.now && {now:true}),...(flags.note && {note:true})}),...(flags.to && {to:flags.to}),as:operatorFlag(flags),text:readValue(flags.text,'text'),key:flags.request ?? randomUUID()}
      : action==='close' ? {action,page:ref} : (action==='read' || action==='share') && ref ? {action,task:ref} : {action}
    const result=action==='say' || action==='consult' ? await postToRoom(call,pack.id,flags.agent,operation)
      : action==='send' || action==='start' ? await deliverAssignment(call,pack.id,flags.agent,operation)
      : await command(call,'wateringHole',{pack:pack.id,expected:flags.agent,operation},60000)
    const assignment=['send','start','read'].includes(action) ? result.task as string|undefined : undefined
    if (assignment && result.ahead) console.error(`${result.agent} has ${result.ahead} ${result.ahead===1 ? 'job' : 'jobs'} to finish first.${action==='read' ? '' : ' To start sooner, cancel this one and send it to a teammate with --to <agent>.'}`)
    if (flags.wait && assignment) return waitForAssignment(call,pack.id,flags,assignment,action==='read' ? undefined : result.request)
    console.log(JSON.stringify(result,null,flags.json ? 0 : 2))
    return 0
  }
  if (name === 'chat') {
    if (argv.length) throw Error('Usage: wolfpackctl chat --pack <id|name> (--agent <name> | --thread <id>) --text <text|@file> [--as <label>] [--wait] [--timeout <s>] [--request <uuid>]')
    return runChat(client, flags)
  }
  if (name === 'answer') return runAnswer(call, argv, flags)
  if (name === 'tasks') return runTasks(client, argv, flags)
  if (name === 'trace') {
    if (argv.length !== 1) throw Error('Usage: wolfpackctl trace <task id> --pack <id|name>')
    const pack = resolvePack(await command(call, 'packs', {}), flags.pack)
    const trace = await command(call, 'taskTrace', { pack: pack.id, task: argv[0] })
    const snapshot = await command(call, 'snapshot', { pack: pack.id, history: 'full' }, 60_000)
    const owner = snapshot.tasks?.find((t: { id: string }) => t.id === argv[0])?.owner
    const last = snapshot.events?.findLast((e: { task: string; author: string; kind: string; body?: { text?: unknown } }) =>
      e.task === argv[0] && e.kind === 'text' && (owner ? e.author === owner : !['owner', 'system'].includes(e.author)) && typeof e.body?.text === 'string')
    const page = last && await readReplyPage(call, pack.id, flags.root, last.body.text, last.body.ownerPage)
    console.log(JSON.stringify({ ...trace, ...(last && { reply: page?.text ?? last.body.text }), ...(page && { pageCommand: page.command }) }, null, flags.json ? 0 : 2))
    return 0
  }
  if (name === 'group') return runGroup(call, argv, flags)
  if (name === 'workshop') return runWorkshop(call, argv, flags)
  throw Error(`Unknown command: ${name}`)
}
