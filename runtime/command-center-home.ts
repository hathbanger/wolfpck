import { deckState } from './deck.ts'
import { defaultAgentColor } from './agent-colors.ts'
import { cachedGithubLinkStates } from './github-link-states.ts'
import { workshopAlphaThread } from './workshop/alpha.ts'
import { routineTitles } from './routine-kinds.ts'
import { dashboardOutcomes } from './pack-outcomes.ts'
import { scrub } from './toolkit/contracts.ts'
import type { Pack } from './store.ts'

const label = (value: string) => scrub(value).replace(/\s+/g,' ').trim().slice(0,160)

/** A list row shows plain words, so drop the marks that only make sense in a rendered message. */
const plain = (value: string) => value
  .replace(/^\s*(?:```.*|\|?[\s:|-]*-{3}[\s:|-]*)$/gmu,'')
  .replace(/^\s*(?:#{1,6}|>|[-*+](?: \[[ x]\])?|\d+\.)\s+/gimu,'')
  .replace(/!?\[([^\]\n]*)\]\([^)\s]*\)/gu,'$1')
  .replace(/^\s*\||\|\s*$/gmu,'').replace(/\s\|\s/gu,' · ')
  .replace(/(\*\*|__|~~|`)(?=\S)([^\n]*?\S)\1/gu,'$2')

const recentChatLimit = 5

function recentChats(p: Pack, destination: {pack: string; packName: string}, excludedThread: string | null = null, limit = recentChatLimit, incomingOnly = false) {
  return p.rows(`select h.id thread, e.at, e.kind, e.author, e.body,
    g.id is not null isGroup, a.id avatarKey, a.color, a.glasses, a.portrait_index portraitIndex, a.name agentName, sender.name senderName,
    json_extract(caption.body,'$.text') caption,
    coalesce(nullif(n.title,''), (select group_concat(member.name, ', ' order by roster.key)
      from json_each(g.members) roster join roster_agents member on member.id=roster.value), a.name) title
    from app_threads h join roster_agents a on a.id=h.owner left join groups g on g.id=h.id
    left join group_titles n on n.thread=g.id
    join events e on e.rowid=(select rowid from events candidate where candidate.thread=h.id
      and (candidate.kind='text' and trim(json_extract(candidate.body,'$.text'))!=''
        or candidate.kind='upload' and exists(
          select 1 from json_each(candidate.body,'$.files') file
          where json_extract(file.value,'$.hash') is not null and json_extract(file.value,'$.name')!=''))
      and (candidate.author='owner' and not ? or candidate.author glob 'guest:*'
        or exists(select 1 from roster_agents sender where sender.id=candidate.author))
      and coalesce(json_extract(candidate.body,'$.lane'),'')<>'operator'
      and not exists(select 1 from hidden_messages hidden where hidden.event=candidate.id)
      and not exists(select 1 from issue_build_chat hidden where hidden.task=candidate.task)
      and not exists(select 1 from issue_build_tasks hidden where hidden.task=candidate.task)
      order by candidate.at desc,candidate.rowid desc limit 1)
    left join roster_agents sender on sender.id=e.author
    left join events caption on e.kind='upload' and caption.id=json_extract(e.body,'$.captionEvent')
      and caption.thread=e.thread and caption.task is e.task and caption.author=e.author and caption.kind='text'
      and not exists(select 1 from hidden_messages hidden where hidden.event=caption.id)
    where h.peer is null and (? is null or h.id<>?)
      and not exists(select 1 from group_archive archived where archived.thread=h.id)
      and not exists(select 1 from councils council where council.id=h.id)
    order by e.at desc,h.id limit ?`,Number(incomingOnly),excludedThread,excludedThread,limit).map(({thread,at,title,kind,author,body,caption,isGroup,avatarKey,color,glasses,portraitIndex,agentName,senderName})=>{
    const message: { text?: string; guest?: string; files?: Array<{ hash?: string; name?: string } | null> } = JSON.parse(body)
    const fileCount = Array.isArray(message.files)
      ? message.files.filter(file => file?.hash && typeof file.name === 'string' && file.name.trim()).length
      : 0
    const text = kind === 'text' ? message.text : caption
    const preview = (typeof text === 'string' && label(plain(text))) ||
      (fileCount > 1 ? fileCount + ' attachments' : 'Attachment')
    const sender = author==='owner' ? 'You'
      : author.startsWith('guest:') ? label(String(message.guest ?? '').replace(/ \(outside agent\)$/u,'')) || 'Outside agent'
      : isGroup ? label(senderName ?? '') : undefined
    return {
      ...destination, thread:String(thread), at:Number(at), title:label(title) || 'Chat',
      preview, sender, isGroup:!!isGroup,
      ...(isGroup ? {} : {avatarKey, color:color ?? defaultAgentColor(portraitIndex,agentName), glasses:!!glasses && glasses!=='none'}),
    }
  })
}

/** Primary owner chats only. An archived lead, connector conversation, or group must never become an Alpha destination. */
export function packAlphaContacts(p: Pick<Pack, 'rows'>) {
  const contacts = p.rows(`select a.id member,h.id thread,a.name,a.color,a.glasses,a.portrait_index
    from active_agents a join app_threads h on h.owner=a.id
    where h.peer is null and not exists(select 1 from groups g where g.id=h.id)
    and not exists(select 1 from councils c where c.id=h.id)
    order by a.name collate nocase,a.id,h.id`).map(row=>({
    member:String(row.member),thread:String(row.thread),name:label(row.name),
    color:row.color ?? defaultAgentColor(row.portrait_index,row.name),glasses:!!row.glasses && row.glasses!=='none',
  }))
  const saved = p.rows('select member from pack_alpha where singleton=1')[0]?.member
  const resident = p.rows('select member from pack_resident where id=1')[0]?.member
  const workingContacts = contacts.filter(contact=>contact.member!==resident)
  const alpha = contacts.find(contact=>contact.member===saved) ??
    (!saved && workingContacts.length===1 ? workingContacts[0] : null)
  return {alpha,contacts}
}

export function setPackAlpha(p: Pack, member: string) {
  const choices = packAlphaContacts(p).contacts.filter(contact=>contact.member===member)
  if (choices.length!==1) throw Error('Choose an active agent with an available personal chat.')
  p.tx(() => {
    p.run('delete from pack_capacity_hiring where member<>?',member)
    p.run('insert into pack_alpha(member,singleton) values(?,1) on conflict(singleton) do update set member=excluded.member',member)
    p.run('delete from pack_second where member=?',member)
  })
  return choices[0]
}

export function packSecondContacts(p: Pack) {
  const {alpha,contacts} = packAlphaContacts(p)
  const saved = p.rows('select member from pack_second where singleton=1')[0]?.member
  const second = saved && saved!==alpha?.member ? contacts.find(contact=>contact.member===saved) ?? null : null
  return {alpha,second,contacts}
}

export function setPackSecond(p: Pack, member: string | null) {
  return p.tx(() => {
    if (member===null) {
      p.run('delete from pack_second')
      return null
    }
    const {alpha,contacts} = packAlphaContacts(p)
    const choices = contacts.filter(contact=>contact.member===member)
    if (choices.length!==1) throw Error('Choose an active agent with an available personal chat.')
    if (alpha?.member===member) throw Error('The Alpha cannot also be the Chief of Staff. Choose another agent.')
    p.run('insert into pack_second(member,singleton) values(?,1) on conflict(singleton) do update set member=excluded.member',member)
    return choices[0]
  })
}

/** All usable rooms, independent of message recency. Alpha selection still uses only personal chats. */
export function mobileGroupChats(p: Pack) {
  return p.rows(`select h.id thread,coalesce(nullif(n.title,''), (select group_concat(a.name, ', ' order by roster.key)
      from json_each(g.members) roster join active_agents a on a.id=roster.value)) name
    from app_threads h join groups g on g.id=h.id left join group_titles n on n.thread=g.id
    where h.peer is null
      and json_array_length(g.members) between 2 and 8
      and json_extract(g.members,'$[0]')=h.owner
      and (select count(distinct r.value) from json_each(g.members) r)=json_array_length(g.members)
      and not exists(select 1 from json_each(g.members) r where not exists(select 1 from active_agents a where a.id=r.value))
      and not exists(select 1 from group_archive archived where archived.thread=h.id)
      and not exists(select 1 from councils c where c.id=h.id)
    order by name collate nocase,h.id`).map(row=>({thread:String(row.thread),name:label(row.name)}))
}

/** Small, read-only navigation response. Opening a chat does not have to build the work dashboard. */
export function mobileNavigation(projects: readonly Pack[], workshop?: Pack, conversationInbox = false) {
  const limit = conversationInbox ? 24 : 8
  const destinations = workshop ? [...projects, workshop] : projects
  const rows = destinations.map(p=>{
    const {name,icon,paused,colorTheme} = p.one('select name,icon,paused,colorTheme from pack')
    const destination = {pack:p.id,packName:String(name)}
    const directory=packAlphaContacts(p)
    if (p === workshop) {
      const thread = workshopAlphaThread(p)
      directory.alpha = directory.contacts.find(contact => contact.thread === thread) ?? null
    }
    return {
      card:{id:p.id,name,icon,colorTheme,paused:!!paused,...directory,second:packSecondContacts(p).second,groups:mobileGroupChats(p)},
      chats:recentChats(p,destination,conversationInbox ? null : directory.alpha?.thread ?? null,limit,conversationInbox),
    }
  })
  return {
    packs:rows.map(row=>row.card).sort((a,b)=>a.name.localeCompare(b.name)),
    recentChats:rows.flatMap(row=>row.chats)
      .sort((a,b)=>b.at-a.at||a.pack.localeCompare(b.pack)||a.thread.localeCompare(b.thread)).slice(0,limit),
  }
}

export function mobileChatActivity(packs: readonly Pack[]) {
  return packs.flatMap((p) =>
    p.rows(`with working as (
      select t.owner member, t.thread from tasks t join roots r on r.id=t.root
      left join conversation_work w on w.task=t.id
      where t.state='running' and r.cancelled=0 and w.cancel_requested is null
        and not exists(select 1 from github_watch_checks x where x.task=t.id)
      union
      select c.member, c.thread from conversation_turns c where c.state='running'
    )
    select distinct chat.id thread from working w
    join app_threads source on source.id=w.thread
    join active_agents a on a.id=w.member
    join app_threads chat on chat.owner=a.id and chat.peer is null
    where (select paused from pack)=0
      and not exists(select 1 from groups g where g.id=chat.id)
      and not exists(select 1 from group_archive g where g.thread=source.id)
      and not exists(select 1 from councils c where c.id in (source.id,chat.id))
    order by chat.id`).map(({ thread }) => ({ pack: p.id, thread: String(thread) })),
  )
}

export function mobileActivityOutcomes(projects: readonly Pack[]) {
  return projects.flatMap(p=>{
    const packName=String(p.one('select name from pack').name)
    return dashboardOutcomes(p).map(outcome=>({...outcome,pack:p.id,packName}))
  }).sort((a,b)=>b.at-a.at||a.pack.localeCompare(b.pack)||a.id.localeCompare(b.id)).slice(0,20)
}

async function projectDeck(p: Pack) {
  const destination = {pack:p.id,packName:p.one('select name from pack').name as string}
  const deck = await deckState(p,cachedGithubLinkStates)
  return {
    items:deck.items.map(item=>({...item,...destination})),
    cleared:deck.cleared.map(item=>({...item,...destination})),
    superseded:deck.superseded.map(item=>({...item,...destination})),
  }
}

function combineDecks(rows: Awaited<ReturnType<typeof projectDeck>>[]) {
  return {
    items:rows.flatMap(row=>row.items).sort((a,b)=>a.at===b.at ? a.root.localeCompare(b.root) : b.at-a.at),
    cleared:rows.flatMap(row=>row.cleared).sort((a,b)=>b.at-a.at).slice(0,40),
    superseded:rows.flatMap(row=>row.superseded),
  }
}

export async function commandCenterDeck(projects: readonly Pack[]) {
  return combineDecks(await Promise.all(projects.map(projectDeck)))
}

export async function commandCenterHome(projects: readonly Pack[], includeRoutines = true, includeRecentChats = false, workFeed = false) {
  const overview = await Promise.all(projects.map(async p => {
    const {name,icon,paused,colorTheme} = p.one('select name,icon,paused,colorTheme from pack')
    const destination = {pack:p.id,packName:name as string}
    const deck = await projectDeck(p)
    const work = p.rows(`select t.id,t.thread,t.state,coalesce(${workFeed ? 'activity.at,' : ''}t.started,0) at,a.name agent,t.owner avatarKey,
      ${workFeed ? "activity.id event,case when activity.kind='text' then json_extract(activity.body,'$.text') end latestUpdate," : ''}
      coalesce(nullif(w.title,''),nullif(r.objective,''),t.input,'') title
      from tasks t join roots r on r.id=t.root join active_threads h on h.id=t.thread join active_agents a on a.id=t.owner
      left join conversation_work w on w.task=t.id
      ${workFeed ? `left join events activity on activity.rowid=(select ev.rowid from events ev
        where ev.task=t.id and ev.thread=t.thread and (ev.author='owner' or ev.author=t.owner and ev.at>=coalesce(t.started,0)) and ev.kind in ('text','upload')
          and coalesce(json_extract(ev.body,'$.lane'),'')<>'operator'
          and not context_expired(json_extract(ev.body,'$.segment')) and not expired_task(t.id)
          and not exists(select 1 from hidden_messages m where m.event=ev.id) order by ev.at desc,ev.rowid desc limit 1)` : ''}
      where t.state in ('running','claimed','queued')
      and not exists(select 1 from github_watch_checks x where x.task=t.id)
      and not exists(select 1 from group_archive g where g.thread=t.thread)
      and not exists(select 1 from councils c join councils s on s.id=coalesce(json_extract(c.config,'$.series'),c.id)
        where c.id=t.thread and json_extract(s.config,'$.archivedAt') is not null)
      order by (t.state='running') desc, at desc,t.rowid desc`)
    const upcoming = paused || !includeRoutines ? [] : p.rows(`select * from (
      select r.id,r.next_at at,r.thread,a.name agent,
        coalesce((select title from work_watches where routine=r.id),(select title from routine_titles where routine=r.id),r.instruction) title,0 builtIn
      from chat_routines r join active_threads h on h.id=r.thread join active_agents a on a.id=r.member
      where r.stopped=0 and r.next_at is not null
      union all
      select r.id,r.next_at,(select h.id from app_threads h where h.owner=r.member and h.peer is null
        and not exists(select 1 from groups g where g.id=h.id) limit 1),
        a.name,r.id,1
      from routines r join active_agents a on a.id=r.member where r.enabled=1 and r.next_at is not null
      ) where thread is not null order by at,id limit 8`)
    return {
      card:{id:p.id,name,icon,colorTheme,paused:!!paused,running:work.filter(row=>row.state!=='queued').length,
        queued:work.filter(row=>row.state==='queued').length,
        needsOwner:deck.items.filter(item=>item.kind==='question'||item.kind==='decide').length},
      chats:includeRecentChats ? recentChats(p,destination) : [],
      items:deck.items,
      cleared:deck.cleared,
      superseded:deck.superseded,
      work:work.slice(0,8).map(({id,thread,state,at,agent,avatarKey,title,event,latestUpdate})=>({
        ...destination,id,thread,state,at:Number(at),agent,title:label(title) || 'Open work',
        ...(workFeed && {avatarKey:String(avatarKey),event:event as string|undefined,summary:latestUpdate ? label(latestUpdate) : undefined}),
      })),
      upcoming:upcoming.map(({id,thread,at,agent,builtIn,title})=>({
        ...destination,id,thread,at:Number(at),agent,
        title:builtIn ? routineTitles[title as keyof typeof routineTitles] ?? 'Scheduled routine' : label(title),
      })),
    }
  }))
  return {
    packs:overview.map(row=>row.card),
    ...(includeRecentChats && {recentChats:overview.flatMap(row=>row.chats)
      .sort((a,b)=>b.at-a.at||a.pack.localeCompare(b.pack)||a.thread.localeCompare(b.thread)).slice(0,recentChatLimit)}),
    deck:combineDecks(overview),
    work:overview.flatMap(row=>row.work).sort((a,b)=>Number(b.state==='running')-Number(a.state==='running')||b.at-a.at).slice(0,8),
    upcoming:overview.flatMap(row=>row.upcoming).sort((a,b)=>a.at-b.at).slice(0,8),
  }
}
