import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { storedWorkspace } from './pack-config.ts'
import type { Pack } from './store.ts'
import { githubSlug } from './team-evidence.ts'
import type { Row } from './toolkit/contracts.ts'
import { ownerExecution } from './toolkit/owner-execution.ts'

// Measurement only. This decides when the owner would be asked before a risky action that follows text
// from outside, and records the answer. No caller may block on it until the recorded rate is acceptable.

const read = (file: string) => {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

/** The GitHub repository the Pack's homebase was cloned from, as owner/name in lower case. */
export function homeRepository(p: Pack) {
  const root = storedWorkspace(p).homebase
  if (!root) return
  const linked = /^gitdir: (.+)$/m.exec(read(join(root, '.git')))?.[1]
  const worktree = linked && resolve(root, linked)
  const git = worktree ? resolve(worktree, read(join(worktree, 'commondir')).trim() || '.') : join(root, '.git')
  const remote = /^\[remote "origin"\]\n(?:[ \t]+.*\n)*?[ \t]+url = (.+)$/m.exec(read(join(git, 'config')))?.[1]
  return remote && githubSlug(remote)?.toLowerCase()
}

const githubHosts = new Set(['github.com', 'api.github.com', 'raw.githubusercontent.com'])
const local = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/

function link(value: string) {
  try {
    const url = new URL(value)
    return /^https?:$/.test(url.protocol) ? url : undefined
  } catch {
    /* Not a link. */
  }
}

/** The command as the shell reads its names, so a quoted or split name is still recognized. */
export const shellWords = (words: string) => words.replace(/\\\n|["'\\]/g, '')

// Values such as a header or a request body are not addresses, even when they come from a variable.
const fetchValue =
  /\s(?:-[sSfLkgiIvN]*[HduowXAm]|--(?:header|data(?:-\w+)?|json|user|output|write-out|request|user-agent|max-time|connect-timeout|retry|retry-delay))[ =]?(?:"[^"]*"|'[^']*'|\S+)/g

/** Whether every fetch in the command, and at least one, can be read in full. Anything else counts as unknown. */
function readableFetches(words: string) {
  const plain = words
    .replace(/\\\n/g, '')
    .replace(/(["'])https?:\/\/[^"'\s]*\1/g, (quoted) => quoted.replace(/[;&|<>]/g, '_'))
  // The same letters mean something else to wget, so its values count as addresses.
  const bare = /\bwget\b/.test(plain) ? plain : plain.replace(fetchValue, ' ')
  const fetches = bare
    .replace(/(\s)--url[= ]/g, '$1')
    .replace(/\d*>{1,2}\s*(?:&\d|[^\s;&|]+)/g, ' ')
    .split(/[;&|\n]+/)
    .flatMap((part) => {
      const fetch = /(?:^|[\s("'`/])(?:curl|wget)(?:\s+(.*)|$)/.exec(part)
      if (!fetch) return []
      const named = (fetch[1] ?? '').split(/\s+/).filter((word) => word && !/^(?:-[^=K]*|["')]+)$/.test(word))
      return [named.length > 0 && !/\bxargs\b/.test(part) && named.every((word) => /^["']?https?:\/\//.test(word))]
    })
  // A quoted or split command name is still a fetch to the shell, but not one read above.
  const spelled = shellWords(bare).match(/curl|wget/g)?.length ?? 0
  return fetches.length > 0 && fetches.length === spelled && fetches.every(Boolean)
}

/** Where a command fetched from. An empty list means it only spoke to this computer. */
export function commandOrigins(input: Row, home?: string): string[] {
  const words = [input.command, ...(input.args ?? [])].join(' ')
  const found = new Set<string>()
  let loopback = false
  for (const [raw] of words.matchAll(/https?:\/\/[^\s"'`<>|;)\\]+/g)) {
    const url = link(raw)
    // An address built from a variable is unknown, even when its beginning looks familiar.
    if (!url || raw.includes('$')) found.add('command')
    else if (local.test(url.hostname)) loopback = true
    else found.add(url.origin + url.pathname)
  }
  if ((loopback || /curl|wget/.test(shellWords(words))) && !readableFetches(words)) found.add('command')
  for (const [, raw] of words.matchAll(/(?:^|[\s;&|("'`/])gh\s+([^;&|\n]*)/g)) {
    const repo =
      /(?:^|\s)(?:-R|--repo)[ =]?["']?([\w.-]+\/[\w.-]+)/.exec(raw)?.[1] ??
      /^api\s.*?\brepos\/([\w.-]+\/[\w.-]+)/.exec(raw)?.[1]
    // gh uses the checkout's own repository when none is named. A different folder may hold another one.
    const implied = !input.cwd && !/\bcd\s/.test(words) && /^(?:issue|pr|run|release|workflow|repo view)\b/.test(raw)
    if (repo) found.add('https://github.com/' + repo.toLowerCase())
    else if (!/https?:\/\//.test(raw)) found.add(implied && home ? 'https://github.com/' + home : 'command')
  }
  return found.size || loopback ? [...found] : ['command']
}

// These read the Pack's own Machine and its own index, not text from other people.
const ownTools = /^(?:flycode|wolf-retrieval)\.\w+$/

// Wolfpack's own installer and release files. Shared pages, the wolfpck.dev tunnel and any other address on the
// site stay outside, because other people can write what they show.
const releaseFile = /^\/(?:install|download\/mac|releases\/(?:latest\.json|\d+\.\d+\.\d+\/[\w.-]+))$/

/** The owner's own GitHub account, the Pack's own tools and Wolfpack's release files are not outside text. */
export function ownOrigin(origin: string, home?: string) {
  if (ownTools.test(origin)) return true
  const url = link(origin)
  if (url?.protocol === 'https:' && url.host === 'wolfpck.app' && releaseFile.test(url.pathname)) return true
  if (!home || url?.protocol !== 'https:' || !githubHosts.has(url.host)) return false
  const path = url.pathname.toLowerCase().split('/').slice(1)
  if (url.host === 'api.github.com' && path.shift() !== 'repos') return false
  return path.length > 1 && path[0] === home.split('/')[0]
}

// The only wording that counts as clear. Do not widen it to excuse a phrase: a missed order adds one question to
// the count, while a wrong match hides one.
const refs = String.raw`(?:(?:PRs?|prs?|pull requests?|issues?) )?#\d+(?:(?:,? and |, )(?:(?:PR|pr) )?#\d+)*`
const address = String.raw`https:\/\/[^\s,?]+`
const thing = `(?:it|them|this|that|${refs}|${address}|(?:the|this|that|my|our|your|an?) (?:page|report|post|comment|PR|pr|pull request|issue|branch|release|file|draft))`
const who = String.raw`(?:him|her|them|everyone|[\w.+-]+@[\w-]+(?:\.[\w-]+)+|[A-Z][a-z]+)`
const team = '(?:it|the Pack|the team)'
const whole = (...forms: string[]) => new RegExp(`^(?:${forms.join('|')})$`)
const clear: Record<string, RegExp> = {
  send: whole(
    `(?:reply|respond) to (?:${who}|${thing})`,
    `(?:email|message|text|tell|notify|send) ${who}(?: (?:about )?${thing})?`,
    `send ${thing} to ${who}`,
    `invite ${who}(?: to ${team})?`,
  ),
  publish: whole(
    `(?:publish|post|push|merge|submit|ship|land|close|resolve|comment on) ${thing}(?: about ${thing})?(?: (?:in)?to main)?(?: now)?`,
    '(?:open|create|file) an? (?:PR|pr|pull request|issue)(?: now)?',
  ),
  access: whole(
    `(?:give|grant) ${who} access`,
    `invite ${who}(?: to ${team})?`,
    `add ${who} to ${team}`,
    `remove ${who} from ${team}`,
    `share ${thing} with ${who}`,
  ),
  command: whole(
    String.raw`(?:run|execute) (?:it|the (?:tests?|command|script|build)|p?npm (?:test|install|run [\w:-]+))`,
    '(?:restart|deploy|install) (?:it|the (?:server|app|site))',
  ),
}
const step = whole(
  `(?:review|read|check|test|fix|use|update|summari[sz]e)(?: (?:it|them|this|that|${refs}|${address}|(?:the|my|our|your|an?) [a-z]+))?`,
)
const polite = /^(?:please )?(?:can|could) you /i
const lead = /^(?:(?:yes|ok|okay|sure|please|now|go ahead and|can you|could you|i want you to),? )*/i
const joins = /(?:, (?:and |then )*| and then | and | then )(?!(?:and )?(?:(?:PR|pr) )?#\d)/

/** The kinds of action a message orders, or nothing when any part of it is not a plain order. */
function orders(message: string) {
  const found = new Set<string>()
  for (const sentence of message.trim().split(/(?<=[.!?;])\s+|\s*\n\s*/)) {
    const order = sentence.replace(polite.test(sentence) ? /[.!?;]$/ : /[.!;]$/, '').replace(lead, '')
    for (const part of (order.charAt(0).toLowerCase() + order.slice(1)).split(joins)) {
      const effects = Object.keys(clear).filter((effect) => clear[effect].test(part))
      if (!effects.length && !step.test(part)) return
      for (const effect of effects) found.add(effect)
    }
  }
  return found
}

/**
 * Whether the owner's own messages, oldest first, clearly order this kind of action. A message that is not made up
 * entirely of plain orders is unclear. It counts as a question and cancels any earlier request, so the measurement
 * overstates questions rather than hiding them.
 */
export function namesAction(effect: string, ...messages: string[]) {
  let asked = false
  for (const message of messages) {
    const found = orders(message)
    if (!found) asked = false
    else if (found.has(effect)) asked = true
  }
  return asked
}

/** Whether this action is one the owner would be asked about when outside text came first. */
export function riskyEffect(tool: string, input: Row, effect: string, unsandboxed: boolean) {
  if (effect === 'command') return unsandboxed
  // Messages to the owner and looking at access reach nobody else. A request can turn access on.
  if (tool === 'owner.notify') return false
  if (tool === 'workshop.permissions' && (!['request', 'repair'].includes(input.action) || input.mode === 'inspect'))
    return false
  return ['send', 'publish', 'access'].includes(effect)
}

export function recordAsk(
  p: Pack,
  call: {
    id: string
    tool: string
    input: Row
    task: string
    effect: string
    unsandboxed: boolean
    scheduled: boolean
    at: number
  },
) {
  if (!riskyEffect(call.tool, call.input, call.effect, call.unsandboxed)) return
  const origins = p.rows('select distinct origin from outside_content where task=? order by rowid', call.task)
  if (!origins.length) return
  const home = homeRepository(p)
  const outside = origins.map((row) => String(row.origin)).filter((origin) => !ownOrigin(origin, home))
  if (!outside.length) return
  const task = p.rows('select * from tasks where id=?', call.task)[0]
  const execution = task && ownerExecution(p, task, call.scheduled)
  // Later entries can be a teammate's wording of a handoff, so only the owner's own words count.
  const words = execution ? [execution.instructions[0], ...execution.updates.map((update) => update.text)] : []
  p.run(
    'insert or ignore into outside_asks(invocation,task,effect,origins,named,at) values(?,?,?,?,?,?)',
    call.id,
    call.task,
    call.effect,
    JSON.stringify(outside.slice(0, 5)),
    Number(namesAction(call.effect, ...words)),
    call.at,
  )
}
