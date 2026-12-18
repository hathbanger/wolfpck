import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { parseArgs } from 'node:util'
import { deploymentDrainMessage } from '../runtime/deployment-maintenance.ts'
import { openTerminalChat, resolveTerminalTarget } from '../runtime/terminal-chat.ts'

const usage = `Usage: node scripts/terminal-chat.ts [--latest] [--wait[=SECONDS]] [--key UUID] [--message-file PATH|-] PROFILE PACK THREAD

  PACK      Pack ID or name.
  THREAD    Personal thread ID, or the agent's name. With several personal chats, pass --latest.
  --wait    After stdin closes, keep following until the reply arrives and the work started here
            settles (default 900 s). Exit 0 with its result, 3 when it waits for you, 4 when the
            message was not confirmed, 5 when it fails, 6 when its delivery is blocked or unverified,
            124 on timeout.
  --key     Send key for the first message, to retry it exactly once after an unconfirmed send.
  --message-file  Send the whole file (or stdin with -) as one message, newlines included and never
            read as a command, instead of one message per input line.`
const { values: flags, positionals } = parseArgs({ args: process.argv.slice(2).map(arg => arg === '--wait' ? '--wait=900' : arg), allowPositionals: true, options: {
  latest: { type: 'boolean', default: false }, wait: { type: 'string' }, key: { type: 'string' }, 'message-file': { type: 'string' }, help: { type: 'boolean', default: false } } })
if (flags.help) { console.log(usage); process.exit(0) }
const waitSeconds = flags.wait === undefined ? undefined : Number(flags.wait)
if (positionals.length !== 3 || waitSeconds !== undefined && !(waitSeconds > 0) ||
  flags.key !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(flags.key)) {
  console.error(usage)
  process.exit(2)
}
const [profile, packArg, threadArg] = positionals
let target: { pack: string, thread: string }
try { target = resolveTerminalTarget(profile, packArg, threadArg, flags.latest) }
catch (error) { console.error((error as Error).message); process.exit(2) }
const { pack, thread } = target
const dir = join(profile, 'mcp')
const grant = openTerminalChat(dir, pack, thread)
process.once('exit', grant.close)
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => process.exit(0))

type Question = { id: string, version: number, question: string, agent: string }
type Task = {id:string;agent?:string;openWork?:number;rootResult?:string|null;rootResultText?:string|null;origin?:string;result?:string|null;resultText?:string|null;pendingInput?:string|null;deliveryState?:string|null;deliveryDetail?:string|null;title:string;state:string;revision:number;appliedRevision:number;updatedAt:number;updatePayload?:{detail?:string}}
type View = { pack: string, agent: string, messages: { seq: number, id?: string, author: string, text: string, turn?: string | null }[], questions: Question[]; tasks?: Task[]; turns?: { id: string, state: string }[] }
type Send = { action: 'send', key: string, text: string }
async function call(input: object) {
  const socketPath = readFileSync(join(dir, 'endpoint'), 'utf8')
  return new Promise<any>((resolve, reject) => {
    const req = request({ socketPath, path: '/chat', method: 'POST',
      headers: { authorization: 'Bearer ' + grant.token, 'content-type': 'application/json' } }, res => {
      let data = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { data += chunk })
      res.on('error', reject)
      res.on('end', () => {
        if (res.statusCode !== 200) { reject(Object.assign(Error(data || 'Wolfpack did not accept this request.'), { status: res.statusCode })); return }
        try { resolve(JSON.parse(data)) } catch (error) { reject(error) }
      })
    })
    req.on('error', reject)
    req.setTimeout(5000, () => req.destroy(Object.assign(Error('Wolfpack timed out.'), { timedOut: true })))
    req.end(JSON.stringify(input))
  })
}

// Plain chat text cannot emit terminal commands or set Rex status.
function printable(text: string) {
  return text.replace(/[\p{Cc}\p{Cf}]/gu, ch => ch === '\n' || ch === '\t' ? ch : '')
}
const messageFile = flags['message-file']
let messageText: string | undefined
try { messageText = messageFile === undefined ? undefined : readFileSync(messageFile === '-' ? 0 : messageFile, 'utf8') }
catch (error) { console.error('Cannot read --message-file: ' + (error as Error).message); process.exit(2) }
const terminal = createInterface({input: process.stdin, output: process.stdout, prompt: '> '})
const input: AsyncIterator<string> = messageText === undefined ? terminal[Symbol.asyncIterator]() : (async function* () { yield messageText })()
function show(text: string) {
  if (process.stdout.isTTY) process.stdout.write('\r\x1b[2K')
  console.log(printable(text))
  if (process.stdout.isTTY) terminal.prompt(true)
}
function rexStatus(state: 'idle' | 'blocked', message: string) {
  if (process.env.REX_BLOCK && process.stdout.isTTY) process.stdout.write(
    '\x1b]7501;app=wolfpack:state=' + state + (state === 'blocked' ? ':kind=question' : '') +
    ':msg=' + Buffer.from(printable(message).replace(/\s+/g,' ').slice(0,200)).toString('base64') + '\x07')
}

const help = 'Type a message and press Return. /tasks lists work. /steer ID instruction, /cancel ID, /answer ID answer, /quit.'
let cursor: number | undefined
let pending: Question[] = []
let tasks: Task[] = []
function taskLine(task:Task) {
  return task.id.slice(0,8)+' · '+task.title+' · '+task.state.replaceAll('_',' ') +
    (task.revision>1 ? task.revision>task.appliedRevision ? ' · instruction pending' : ' · instruction applied' : '') +
    (task.updatePayload?.detail ? ' · '+task.updatePayload.detail : '')
}
let disconnected = false
let readAt = 0
let reading: Promise<void> | undefined
let view: View | undefined
let tracked: string | undefined
const shown = new Set<string>()
let trackedKey: string | undefined
async function read() {
  try {
    const latest: View = await call({ action: 'read', after: cursor })
    view = latest
    readAt = Date.now()
    const first = cursor === undefined
    if (first) show(latest.pack + ' · ' + latest.agent + ' · ' + thread.slice(0, 8) + '\n' + help)
    if (disconnected) show('Connected to Wolfpack.')
    disconnected = false
    cursor ??= 0
    for (const message of latest.messages) {
      show((message.author === 'owner' ? 'You' : message.author) + ': ' + message.text)
      if (message.id) shown.add(message.id)
      cursor = message.seq
    }
    for (const q of latest.questions) {
      if (!pending.some(old => old.id === q.id && old.version === q.version))
        show(q.agent + ' asks: ' + q.question + '\nReply with /answer ' + q.id.slice(0,8) + ' your answer')
    }
    if (first || pending[0]?.id !== latest.questions[0]?.id) {
      const q = latest.questions[0]
      rexStatus(q ? 'blocked' : 'idle', q ? q.agent + ': ' + q.question : 'Chat with ' + latest.agent)
    }
    pending = latest.questions
    for (const task of latest.tasks ?? [])
      if (!tasks.some(old=>old.id===task.id && old.updatedAt===task.updatedAt && old.state===task.state))
        show(taskLine(task))
    tasks = latest.tasks ?? []
  } catch (error) {
    if (!disconnected) show('Waiting for Wolfpack. ' + (error as Error).message)
    disconnected = true
  }
}
function refresh() { return reading ??= read().finally(() => { reading = undefined }) }
await refresh()
// Piped commands refer to tasks and questions from the chat, so wait for one successful read first.
const firstReadBy = Date.now() + Math.min(waitSeconds ?? 60, 60) * 1000
while (!process.stdin.isTTY && !view && Date.now() < firstReadBy) {
  await new Promise(done => setTimeout(done, 2000))
  await refresh()
}
let failures = 0
if (!process.stdin.isTTY && !view) { show('Wolfpack did not respond, so no piped input was processed.'); failures++ }
const timer = setInterval(() => { void refresh() }, 1250)
let unconfirmed: Send | undefined
let firstKey = flags.key
let rejected = false
// The send answers with the accepted ID, or for a teammate handoff with that ID and the lead task this chat tracks.
function track(accepted: unknown, key: string) {
  const id = typeof accepted === 'string' ? accepted : (accepted as { task?: unknown } | null)?.task
  if (typeof id === 'string') { tracked = id; trackedKey = key }
}
// Timeouts, a closed socket and a drain hold are transient: the same key can be sent again.
const transient = (error: unknown) => !(error as { status?: number }).status || (error as Error).message === deploymentDrainMessage
const uncertain = (error: unknown, what: string) => (error as { timedOut?: boolean }).timedOut
  ? 'Wolfpack did not answer in time. The ' + what + ' may still have been applied: check /tasks once Wolfpack responds before repeating it.'
  : (error as Error).message
try {
  for (let next = failures ? { done: true as const, value: undefined } : await input.next(); !next.done; next = await input.next()) {
    const text = next.value.trim()
    const literal = messageText !== undefined
    if (!text) continue
    if (!literal && text === '/quit') break
    if (!literal && text === '/help') { show(help); continue }
    try {
      if (!literal && text==='/tasks') {
        show((tasks.length ? tasks.map(taskLine).join('\n') : 'No tasks in this chat.') +
          (disconnected ? '\n(as of ' + (readAt ? new Date(readAt).toLocaleTimeString() : 'never') + '; Wolfpack is not responding)' : ''))
      } else if (!literal && /^\/(?:steer|cancel)\b/.test(text)) {
        const [,action,ref,instruction] = text.match(/^\/(steer|cancel)\s+(\S+)(?:\s+([\s\S]+))?$/) ?? []
        const matches = ref ? tasks.filter(task=>task.id.startsWith(ref)) : []
        if (matches.length!==1 || action==='steer' && !instruction) throw Error('Use /steer ID instruction or /cancel ID with a task from /tasks.')
        try { await call({action,id:matches[0].id,...(action==='steer' && {text:instruction})}) }
        catch (error) { throw Error(uncertain(error, action === 'steer' ? 'instruction' : 'cancellation')) }
      } else if (!literal && text.startsWith('/answer ')) {
        const [, ref, answer] = text.match(/^\/answer\s+(\S+)\s+([\s\S]+)/) ?? []
        const matches = ref ? pending.filter(q => q.id.startsWith(ref)) : []
        if (matches.length !== 1 || !answer) throw Error('Use /answer with the displayed question ID and your answer.')
        const {id,version} = matches[0]
        try { await call({action:'answer', id, version, text:answer}) }
        catch (error) { throw Error(uncertain(error, 'answer')) }
        show('Answer delivered.')
      } else {
        if (!literal && text === '/retry' && !unconfirmed) throw Error('There is no unconfirmed message.')
        if (literal || text !== '/retry') {
          if (text.length > 16000) throw Error('Messages can contain up to 16000 characters.')
          unconfirmed = {action:'send', key:firstKey ?? randomUUID(), text}
          firstKey = undefined
        }
        rejected = false
        const accepted = await call(unconfirmed!).catch(error => { rejected = !transient(error); throw error })
        track(accepted, unconfirmed!.key)
        unconfirmed = undefined
      }
    } catch (error) {
      if (!unconfirmed) failures++
      show((error as Error).message + (unconfirmed ? '\nUse /retry to resend the same message once Wolfpack is available' +
        (process.stdin.isTTY ? '.' : waitSeconds !== undefined && !rejected ? '; --wait will resend key ' + unconfirmed.key + ' until it is confirmed.' : ', or rerun with --key ' + unconfirmed.key + '.') : ''))
    }
    await refresh()
  }
  if (waitSeconds !== undefined) process.exitCode = await follow(waitSeconds * 1000)
  else if (!process.stdin.isTTY && unconfirmed) process.exitCode = 4
  if (!process.exitCode && failures && !process.stdin.isTTY) process.exitCode = 1
} finally { clearInterval(timer); terminal.close(); grant.close() }

// Piped use: stdin has closed, so follow the exact request this session sent last.
// Its accepted ID is a tracked task, or a foreground turn that may start one.
function outcome(id: string, v: View): { code: number, text?: string, settle?: boolean } | undefined {
  const failed = ['failed', 'cancelled', 'interrupted', 'stopped']
  const task = v.tasks?.find(task => task.id === id || task.origin === id)
  if (task) {
    if (task.state === 'waiting_for_user' || task.pendingInput)
      return { code: 3, text: 'Waiting for your answer on ' + task.id.slice(0, 8) + '. Reply interactively with /answer ID your answer.' }
    if (failed.includes(task.state)) return { code: 5, text: 'The request ended ' + task.state.replaceAll('_', ' ') + ': ' + taskLine(task) }
    if (task.state !== 'completed' || task.deliveryState === 'waiting' || (task.openWork ?? 0) > 0) return
    if (task.deliveryState === 'blocked' || task.deliveryState === 'unverified')
      return { code: 6, text: 'The work finished but its delivery is ' + task.deliveryState + (task.deliveryDetail ? ': ' + task.deliveryDetail : '.') }
    const result = task.rootResult ?? task.result
    const text = task.rootResult ? task.rootResultText : task.resultText
    if (!result) return { code: 5, text: 'The request completed without a result: ' + taskLine(task) }
    if (shown.has(result)) return { code: 0 }
    return { code: 0, text: text ? task.agent + ': ' + text : 'Result recorded as event ' + result + '.' }
  }
  const turn = v.turns?.find(turn => turn.id === id)
  if (!turn || turn.state === 'queued' || turn.state === 'running') return
  if (failed.includes(turn.state)) return { code: 5, text: 'The reply ' + turn.state + '.' }
  if (turn.state === 'completed') return { code: 0, settle: true }
}
async function follow(budget: number) {
  const deadline = Date.now() + budget
  // Wolfpack accepts a key once, so resending the same key while it is unreachable cannot start a second request.
  for (let attempt = 0; unconfirmed && !rejected && Date.now() < deadline; attempt++) {
    await new Promise(done => setTimeout(done, Math.min(60_000, 5000 * 2 ** attempt, Math.max(0, deadline - Date.now()))))
    try {
      const accepted = await call(unconfirmed)
      track(accepted, unconfirmed.key)
      show('Wolfpack confirmed the message as ' + (tracked ?? '').slice(0, 8) + '.')
      unconfirmed = undefined
    } catch (error) {
      if (!transient(error)) { show((error as Error).message); break }
    }
  }
  if (unconfirmed) { show('The last message was not confirmed. Rerun with --key ' + unconfirmed.key + ' to send it exactly once.'); return 4 }
  if (tracked === undefined) return 0
  let quiet = 0
  while (Date.now() < deadline) {
    await refresh()
    const result = !disconnected && view ? outcome(tracked, view) : undefined
    if (result && !(result.settle && ++quiet < 3)) {
      if (result.text) show(result.text)
      return result.code
    }
    if (!result) quiet = 0
    await new Promise(done => setTimeout(done, 1250))
  }
  show('Still working after ' + budget / 1000 + ' s' + (disconnected ? ' (Wolfpack is not responding)' : '') +
    (view && !view.turns && !view.tasks?.some(task => task.id === tracked || task.origin === tracked) ? '; this Wolfpack does not report reply progress' : '') +
    '. Nothing was cancelled; send the same message again with --key ' + trackedKey + ' --wait to keep following it.')
  return 124
}
