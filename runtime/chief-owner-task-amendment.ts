import { z } from 'zod'
import { applyTaskAmendment } from './conversation-work.ts'
import { chiefAssignmentOrigin } from './command-center.ts'
import type { Pack } from './store.ts'
import { KitError, readOnlyEffects, scrub, type Principal, type Row } from './toolkit/contracts.ts'

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
const target = `task (${uuid}) in (?:the )?pack (${uuid})`
const prefix = '^(?:Chief,\\s*)?(?:please\\s+)?'
const instruction = new RegExp(`${prefix}(continue|steer) ${target} with (?:this|the following) instruction: ([\\s\\S]+)$`, 'iu')
const correction = new RegExp(`${prefix}correct (?:the )?result (${uuid}) of ${target} with (?:this|the following) correction: ([\\s\\S]+)$`, 'iu')
const identity = z.strictObject({ pack: z.uuid(), task: z.uuid() })
const find = identity.partial().extend({ action: z.literal('find_task') })
const apply = identity.extend({
  action: z.literal('amend_task'), root: z.uuid(), thread: z.uuid(), member: z.uuid(),
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER - 1),
})
const delivery = new RegExp(`${prefix}(?:deliver|send|apply|attach) ([^\\r\\n]+?) to (?:the )?(?:original|existing) ([^\\r\\n.!?]+?) (?:assignments|tasks)\\.?(?:\\s+(?:Your previous watch conditions (?:are )?now satisfied;\\s+)?((?:recover/resume|recover or resume|resume) only (?:their|these) existing tasks)(?: if needed)?(?:, not duplicate)?\\.?)?$`, 'iu')
const reference = new RegExp(`^(?:task )?(${uuid}|[0-9a-f]{8,12})$`, 'iu')
const words = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const binding = identity.extend({ root:z.uuid(), thread:z.uuid(), member:z.uuid(), state:z.string(), revision:z.number().int().positive(),
  mode:z.enum(['steer','continue','artifact']) })
type Binding = z.infer<typeof binding>

// Parse a positive, self-contained instruction in ordinary chat. The recipient
// selectors and payload both come from the owner event, never tool arguments.
function instructionFrom(text: string) {
  const update = instruction.exec(text)
  if (update) {
    const mode = update[1].toLowerCase() === 'continue' ? 'continue' : 'steer'
    return { mode, task: update[2].toLowerCase(), pack: update[3].toLowerCase(), text: update[4] } as const
  }
  const fix = correction.exec(text)
  if (fix) return { mode: 'artifact', artifact: fix[1].toLowerCase(), task: fix[2].toLowerCase(), pack: fix[3].toLowerCase(), text: fix[4] } as const
  const natural = delivery.exec(text.trim())
  if (!natural) return
  const selectors = natural[2].split(/\s*,\s*(?:and\s+)?|\s+and\s+/iu).map(s => s.trim())
  if (selectors.length > 10 || selectors.some(s => !/^[\p{L}\p{N}][\p{L}\p{N} -]{0,119}$/u.test(s) || /\b(?:or|except|not|all|any|each)\b/iu.test(s))) return
  const mayResume = Boolean(natural[3])
  return { mode:'delivery', selectors, text:natural[1], mayResume } as const
}

const eligible = `select t.id task,t.root,t.thread,t.owner member,t.state,w.revision,w.request,a.name,e.id origin,e.author originAuthor
    from conversation_work w join tasks t on t.id=w.task and t.thread=w.thread
    join events e on e.id=w.origin and e.task=t.id and e.thread=t.thread
    join app_threads h on h.id=t.thread and h.owner=t.owner and h.peer is null
    join active_agents a on a.id=t.owner
    where t.parent is null and e.author in ('owner','system') and e.kind='text'
      and not exists(select 1 from groups g where g.id=t.thread)
      and not exists(select 1 from slack_conversations s where s.thread=t.thread)
      and not exists(select 1 from telegram_owner_chats s where s.thread=t.thread)
      and not exists(select 1 from hidden_messages x where x.event=e.id)`

function resolveTargets(packs: readonly Pack[], instruction: NonNullable<ReturnType<typeof instructionFrom>>) {
  const resolved: Binding[] = []
  const selectedPacks = instruction.mode === 'delivery' ? packs : packs.filter(p => p.id === instruction.pack)
  const rows = selectedPacks.flatMap(p => (instruction.mode === 'delivery' ? p.rows(eligible) :
    p.rows(`${eligible} and t.id=?`,instruction.task)).map(row => ({...row,pack:p.id}) as Row))
  const names = instruction.mode === 'delivery' ? [...new Set(packs.flatMap(p => p.rows('select name from active_agents')
    .map(row => words(String(row.name))).filter(Boolean)))].sort((a,b) => b.length-a.length) : []
  const selectors = instruction.mode === 'delivery' ? instruction.selectors : [instruction.task]
  for (const selector of selectors) {
    const ref = reference.exec(selector)?.[1].toLowerCase()
    const label = words(selector)
    const name = names.find(n => label === n || label.startsWith(n+' '))
    const description = name ? label.slice(name.length).trim() : label
    const matches = rows.filter(row => ref ? String(row.task).startsWith(ref) : Boolean(description) &&
      (!name || words(String(row.name)) === name) && (` ${words(String(row.request))} `).includes(` ${description} `))
      .filter(row => row.originAuthor === 'owner' || chiefAssignmentOrigin(selectedPacks.find(p => p.id === row.pack)!,row.task)?.event === row.origin)
    if (matches.length !== 1) return
    const row = matches[0]
    const mode = instruction.mode === 'delivery' ? (instruction.mayResume && ['completed','blocked','interrupted'].includes(row.state) ? 'continue' : 'steer') : instruction.mode
    const target = binding.parse({pack:row.pack,task:row.task,root:row.root,thread:row.thread,member:row.member,state:row.state,revision:row.revision,mode})
    if (resolved.some(r => r.pack === target.pack && r.task === target.task)) return
    resolved.push(target)
  }
  return resolved
}

export function applyChiefOwnerTaskAmendment(center: Pack, c: Principal, packs: ReadonlySet<Pack>, lead: string, input: Row, checkOnly = false) {
  const denied = (message: string): never => { throw new KitError('denied', message, 'context') }
  c.guard()
  if (c.actor !== 'agent' || !c.chiefStaff || readOnlyEffects(c) || c.scheduled || c.connectedSend || c.externalConversation ||
    center.rows("select 1 from kit_disabled where tool='chief.staff' union all select 1 from kit_denials where member=? and resource='chief.staff'",c.member).length)
    denied('This Chief turn cannot access original owner task amendments.')
  const source = center.rows(`select e.id, json_extract(e.body,'$.text') text
    from conversation_work w join tasks t on t.id=w.task and t.thread=w.thread
    join roots r on r.id=t.root join events e on e.id=w.origin and e.task=t.id and e.thread=t.thread
    join active_threads h on h.id=t.thread and h.owner=t.owner and h.peer is null
    join active_agents a on a.id=t.owner
    where t.id=? and t.thread=? and t.owner=? and t.root=? and t.parent is null
      and t.state='running' and r.cancelled=0 and w.cancel_requested is null and w.revision=1
      and e.author='owner' and e.kind='text' and json_type(e.body,'$.chiefDirectOwnerAmendment')='true'
      and not exists(select 1 from hidden_messages x where x.event=e.id)`,lead,c.session,c.member,c.root)[0]
  if (!source || typeof source.text !== 'string') return denied('Use the current authenticated owner instruction in Chief’s native personal chat.')
  const authorized = instructionFrom(source.text)
  if (!authorized || !authorized.text.trim() || authorized.text.length > 8000 || scrub(source.text) !== source.text)
    return denied('The current owner message must explicitly identify the existing work and the literal amendment without credentials.')
  const parsed = (input.action === 'find_task' ? find : apply).safeParse(input)
  if (!parsed.success) throw new KitError('failed','Discover the owner-named tasks first. To amend, supply only the returned Pack, task, root, thread, member and revision.')
  const args = parsed.data
  if (args.action === 'find_task' && Boolean(args.pack) !== Boolean(args.task))
    throw new KitError('failed','Omit both IDs to discover the owner-named tasks, or provide both to look up one exact task.')
  const destinations = [...packs].filter(p => p !== center)
  const current = resolveTargets(destinations,authorized)
  if (!current) return denied('An owner-named original task is unavailable or ambiguous. Use an unambiguous work description or task ID/prefix.')
  const journal = center.rows(`select json_extract(body,'$.targets') targets from events
    where task=? and thread=? and author='system' and kind='chief_amendment_targets'
      and json_extract(body,'$.origin')=?`,lead,c.session,source.id)[0]
  const bound = journal ? z.array(binding).parse(JSON.parse(journal.targets)) : current
  const same = (a: Binding,b: Binding) => a.pack===b.pack && a.task===b.task && a.root===b.root && a.thread===b.thread && a.member===b.member
  if (bound.length !== current.length || bound.some((b,i) => !same(b,current[i])))
    return denied('The owner’s discovered destinations have changed. Nothing was rebound.')
  const work = args.task ? bound.find(b => b.pack===args.pack && b.task===args.task) : undefined
  if (args.task && !work) return denied('This target is not authorized by the current owner instruction.')
  if (args.action === 'find_task') {
    if (!checkOnly && !journal) center.tx(() => center.event(c.session,lead,'system','chief_amendment_targets',{origin:source.id,targets:bound}))
    const describe = ({pack,task,root,thread,member,revision,state}: Binding) => ({pack,task,root,thread,member,revision,state})
    return work ? describe(work) : {tasks:bound.map(describe)}
  }
  if (!journal || !work) return denied('Discover the owner-named original tasks before amending.')
  if (args.root !== work.root || args.thread !== work.thread || args.member !== work.member)
    return denied('The original task root, thread or recipient does not match.')
  if (args.revision !== work.revision)
    throw new KitError('failed','The amendment revision is stale. Nothing changed.')
  if (checkOnly) return
  const receiver = destinations.find(p => p.id === work.pack)!
  const mode = authorized.mode === 'artifact' ? {mode:'artifact',artifact:authorized.artifact} as const :
    {mode:work.mode === 'continue' ? 'continue' : 'steer'} as const
  const receipt = receiver.tx(() => applyTaskAmendment(receiver,{
    ...mode, text:authorized.text, task: args.task, thread: args.thread, member: args.member, revision: args.revision,
    origin:{ pack:center.id, thread:c.session, task:lead, event:source.id },
  }))
  return { pack:receiver.id, task:args.task, root:args.root, thread:args.thread, member:args.member, ...receipt }
}
