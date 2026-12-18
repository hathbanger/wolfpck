import { z } from 'zod'
import { chiefChat } from './command-center.ts'
import { parseChatFiles, storedIntakeFiles } from './chat-uploads.ts'
import { trackConversationWork } from './conversation-work.ts'
import { intakeMessage } from './intake-links.ts'
import { digest, type Pack } from './store.ts'
import { scrub } from './toolkit/contracts.ts'
import { uploadLimits } from './upload-types.ts'
import { chiefIntakeSourceRef, chiefIntakeRequest } from './chief-intake-wire.ts'

const recovery = z.strictObject({ pack: z.uuid(), key: z.uuid() })
const cancelledKey = (key: string) => 'chief-intake-cancel:' + key

function savedAttempt(center: Pack, pack: string, key: string) {
  const row = center.rows(`select e.thread,e.task,t.root,json_extract(e.body,'$.chiefIntake.binding') binding,
      json_extract(e.body,'$.chiefIntake.sourcePack') sourcePack
    from events e join tasks t on t.id=e.task join chief_requests c on c.task=t.id
    where e.id=? and e.author='owner' and e.kind='text'`,key)[0]
  if (row) {
    if (row.sourcePack !== pack || row.root !== key || !row.task || !row.binding)
      throw Error('This send belongs to a different Chief request.')
    return { status:'accepted' as const, binding:row.binding as string,
      receipt:{ pack:center.id, thread:row.thread as string, task:row.task as string, event:key } }
  }
  const cancelled = center.rows('select result from commands where id=?',cancelledKey(key))[0]
  if (!cancelled) return { status:'pending' as const }
  if (cancelled.result !== pack) throw Error('This send belongs to a different Chief request.')
  return { status:'cancelled' as const }
}

export function chiefIntakeRecovery(center: Pack | undefined, raw: unknown, cancel = false) {
  const {pack,key} = recovery.parse(raw)
  if (!center) throw Error('Chief’s chat is unavailable.')
  const status = () => {
    const saved = savedAttempt(center,pack,key)
    if (saved.status === 'accepted') return { status:saved.status, receipt:saved.receipt }
    if (cancel && saved.status === 'pending') {
      center.run('insert into commands values(?,?)',cancelledKey(key),pack)
      return { status:'cancelled' as const }
    }
    return saved
  }
  return cancel ? center.tx(status) : status()
}

function chiefQuote(project: Pack, ref: z.infer<typeof chiefIntakeSourceRef>['linkedMessage']) {
  const source = intakeMessage(project, ref, true)
  if (source && (scrub(source.text) !== source.text || scrub(source.sender) !== source.sender)) throw Error('This message may contain credentials and cannot be forwarded.')
  return source && { ...source, pack: project.id }
}

const revisionFor = (pack: string, thread: string, quote: ReturnType<typeof chiefQuote>) =>
  digest(JSON.stringify([pack, thread, quote]))

function chiefSelection(project: Pack, input: z.infer<typeof chiefIntakeSourceRef>) {
  if (!input.storedAttachment) return { quote: chiefQuote(project,input.linkedMessage), stored: [] }
  if (input.linkedMessage) throw Error('Select one original item to send to Chief.')
  const stored = storedIntakeFiles(project,input.storedAttachment)
  const text = stored.map(file=>file.name).join(', ')
  if (scrub(text)!==text) throw Error('The selected attachment names may contain credentials.')
  const quote = { ...input.storedAttachment, pack:project.id, sender:'You', kind:'upload',
    text, hashes:stored.map(file=>file.hash) }
  return {quote,stored}
}

export function chiefIntakeOptions(project: Pack, center: Pack | undefined, raw: unknown) {
  const input = chiefIntakeSourceRef.parse(raw)
  if (input.pack !== project.id) throw Error('Open the source Pack before sending to Chief.')
  const chief = chiefChat(center)
  if (!chief) return null
  const { quote } = chiefSelection(project,input)
  return { quote, revision: revisionFor(project.id, String(chief.thread), quote) }
}

export function chiefIntake(project: Pack, center: Pack | undefined, raw: unknown) {
  const input = chiefIntakeRequest.parse(raw)
  if (input.pack !== project.id) throw Error('Open the source Pack before sending to Chief.')
  const { key, linkedMessage, storedAttachment } = input
  const text = input.text || (linkedMessage ? 'Review this forwarded message and tell me what follow-up it needs.'
    : 'Review the attached material and tell me what follow-up it needs.')
  if (scrub(text) !== text) throw Error('Remove credentials from the instruction before sending.')
  const added = input.files === undefined ? [] : parseChatFiles(input.files)
  if (!input.text && !linkedMessage && !storedAttachment && !added.length) throw Error('Add a message or attachment for Chief.')
  const fileManifest = (batch: typeof added) => batch.map(({ name, type, size, hash }) => ({ name, type, size, hash }))
  const binding = digest(JSON.stringify([project.id, linkedMessage, storedAttachment, input.revision, text, fileManifest(added)]))
  if (!center) throw Error('Set up Chief in Command Center.')
  const destination = center
  return destination.tx(() => {
    const saved = savedAttempt(destination,project.id,key)
    if (saved.status === 'accepted') {
      if (saved.binding !== binding) throw Error('This send belongs to a different Chief request.')
      return saved.receipt
    }
    if (saved.status === 'cancelled') throw Error('This forward was discarded.')
    const chief = chiefChat(destination)
    if (!chief) throw Error('Set up Chief in Command Center.')
    const {quote,stored} = chiefSelection(project,input)
    if (revisionFor(project.id,String(chief.thread),quote) !== input.revision)
      throw Error('The original message or Chief’s chat changed. Reopen Send to agent to review it again.')
    const batch = [...stored,...added]
    if (batch.length > uploadLimits.count || batch.reduce((total,file)=>total+file.size,0) > uploadLimits.total)
      throw Error('The selected files exceed the attachment limit.')
    const files = fileManifest(batch)
    const { thread, member } = chief
    destination.run('insert into roots(id,objective) values(?,?)', key, text)
    const task = destination.task(key, member, thread, text)
    destination.run('insert into chief_requests values(?)', task)
    const event = destination.event(thread, task, 'owner', 'text', {
      text, quote, chiefIntake: { sourcePack: project.id, binding },
    }, key)
    if (files.length) {
      for (const file of batch)
        destination.run('insert or ignore into chat_file_bytes values(?,?)', file.hash, file.raw)
      destination.event(thread, task, 'owner', 'upload', { files, captionEvent: event })
    }
    trackConversationWork(destination, thread, task, text, event)
    return { pack: destination.id, thread: String(thread), task, event }
  })
}

export function chiefIntakeSource(center: Pack | undefined, projects: readonly Pack[], raw: unknown) {
  const { event } = z.strictObject({ event: z.uuid() }).parse(raw)
  const chief = chiefChat(center)
  if (!center || !chief) throw Error('Chief’s chat is unavailable.')
  const row = center.rows(`select json_extract(e.body,'$.quote') quote from events e
    join chief_requests c on c.task=e.task where e.id=? and e.thread=? and e.author='owner' and e.kind='text'
    and json_type(e.body,'$.chiefIntake')='object' and not exists(select 1 from hidden_messages x where x.event=e.id)`,
    event, chief.thread)[0]
  const quote = row?.quote && JSON.parse(row.quote)
  const project = quote && projects.find(pack => pack.id === quote.pack)
  if (!project) throw Error('The original message is unavailable.')
  try {
    const ref = { thread:quote.thread,event:quote.event }
    if (quote.kind==='upload') storedIntakeFiles(project,ref)
    else intakeMessage(project,ref,true)
  }
  catch { throw Error('The original message is unavailable.') }
  return { pack: project.id, thread: String(quote.thread), event: String(quote.event) }
}
