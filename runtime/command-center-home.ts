import { deckState } from './deck.ts'
import { cachedGithubLinkStates } from './github-link-states.ts'
import { routineTitles } from './routine-kinds.ts'
import { scrub } from './toolkit/contracts.ts'
import type { Pack } from './store.ts'

const label = (value: string) => scrub(value).replace(/\s+/g,' ').trim().slice(0,160)

const recentChatLimit = 5

function recentChats(p: Pack, destination: {pack: string; packName: string}) {
  return p.rows(`select h.id thread, e.at, e.kind, e.author, e.body,
    g.id is not null isGroup, a.id avatarKey, a.color, a.glasses, sender.name senderName,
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
      and (candidate.author='owner' or candidate.author glob 'guest:*'
        or exists(select 1 from roster_agents sender where sender.id=candidate.author))
      and not exists(select 1 from hidden_messages hidden where hidden.event=candidate.id)
      and not exists(select 1 from issue_build_chat hidden where hidden.task=candidate.task)
      and not exists(select 1 from issue_build_tasks hidden where hidden.task=candidate.task)
      order by candidate.at desc,candidate.rowid desc limit 1)
    left join roster_agents sender on sender.id=e.author
    left join events caption on e.kind='upload' and caption.id=json_extract(e.body,'$.captionEvent')
      and caption.thread=e.thread and caption.task is e.task and caption.author=e.author and caption.kind='text'
      and not exists(select 1 from hidden_messages hidden where hidden.event=caption.id)
    where h.peer is null
      and not exists(select 1 from group_archive archived where archived.thread=h.id)
      and not exists(select 1 from councils council where council.id=h.id)
    order by e.at desc,h.id limit ?`,recentChatLimit).map(({thread,at,title,kind,author,body,caption,isGroup,avatarKey,color,glasses,senderName})=>{
    const message: { text?: string; guest?: string; files?: Array<{ hash?: string; name?: string } | null> } = JSON.parse(body)
    const fileCount = Array.isArray(message.files)
      ? message.files.filter(file => file?.hash && typeof file.name === 'string' && file.name.trim()).length
      : 0
    const text = kind === 'text' ? message.text : caption
    const preview = (typeof text === 'string' && label(text)) ||
      (fileCount > 1 ? fileCount + ' attachments' : 'Attachment')
    const sender = author==='owner' ? 'You'
      : author.startsWith('guest:') ? label(String(message.guest ?? '').replace(/ \(outside agent\)$/u,'')) || 'Outside agent'
      : isGroup ? label(senderName ?? '') : undefined
    return {
      ...destination, thread:String(thread), at:Number(at), title:label(title) || 'Chat',
      preview, sender, isGroup:!!isGroup,
      ...(isGroup ? {} : {avatarKey, color, glasses:!!glasses && glasses!=='none'}),
    }
  })
}

async function projectDeck(p: Pack) {
  const destination = {pack:p.id,packName:p.one('select name from pack').name as string}
  const deck = await deckState(p,cachedGithubLinkStates)
  return {
    items:deck.items.map(item=>({...item,...destination})),
    cleared:deck.cleared.map(item=>({...item,...destination})),
  }
}

function combineDecks(rows: Awaited<ReturnType<typeof projectDeck>>[]) {
  return {
    items:rows.flatMap(row=>row.items).sort((a,b)=>a.at===b.at ? a.root.localeCompare(b.root) : b.at-a.at),
    cleared:rows.flatMap(row=>row.cleared).sort((a,b)=>b.at-a.at).slice(0,40),
  }
}

export async function commandCenterDeck(projects: readonly Pack[]) {
  return combineDecks(await Promise.all(projects.map(projectDeck)))
}

export async function commandCenterHome(projects: readonly Pack[], includeRoutines = true, includeRecentChats = false) {
  const overview = await Promise.all(projects.map(async p => {
    const {name,icon,paused} = p.one('select name,icon,paused from pack')
    const destination = {pack:p.id,packName:name as string}
    const deck = await projectDeck(p)
    const work = p.rows(`select t.id,t.thread,t.state,coalesce(t.started,0) at,a.name agent,
      coalesce(nullif(w.title,''),nullif(r.objective,''),t.input,'') title
      from tasks t join roots r on r.id=t.root join active_threads h on h.id=t.thread join active_agents a on a.id=t.owner
      left join conversation_work w on w.task=t.id
      where t.state in ('running','claimed','queued')
      and not exists(select 1 from github_watch_checks x where x.task=t.id)
      and not exists(select 1 from group_archive g where g.thread=t.thread)
      and not exists(select 1 from councils c join councils s on s.id=coalesce(json_extract(c.config,'$.series'),c.id)
        where c.id=t.thread and json_extract(s.config,'$.archivedAt') is not null)
      order by (t.state='running') desc, t.started desc,t.rowid desc`)
    const upcoming = paused || !includeRoutines ? [] : p.rows(`select * from (
      select r.id,r.next_at at,r.thread,a.name agent,r.instruction title,0 builtIn
      from chat_routines r join active_threads h on h.id=r.thread join active_agents a on a.id=r.member
      where r.stopped=0 and r.next_at is not null
      union all
      select r.id,r.next_at,(select h.id from app_threads h where h.owner=r.member and h.peer is null
        and not exists(select 1 from groups g where g.id=h.id) limit 1),
        a.name,r.id,1
      from routines r join active_agents a on a.id=r.member where r.enabled=1 and r.next_at is not null
      ) where thread is not null order by at,id limit 8`)
    return {
      card:{id:p.id,name,icon,paused:!!paused,running:work.filter(row=>row.state!=='queued').length,
        queued:work.filter(row=>row.state==='queued').length,
        needsOwner:deck.items.filter(item=>item.kind==='question'||item.kind==='decide').length},
      chats:includeRecentChats ? recentChats(p,destination) : [],
      items:deck.items,
      cleared:deck.cleared,
      work:work.slice(0,8).map(({id,thread,state,at,agent,title})=>({
        ...destination,id,thread,state,at:Number(at),agent,title:label(title) || 'Open work',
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
