import type { PackSnapshotView } from '../runtime/pack-snapshot'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Droplets,
  ArrowDown,
  ArrowUp,
  Search,
  CornerDownLeft,
  Clock3,
  CircleDot,
  Hash,
  MessageCircle,
  PanelRight,
  Layers,
  ListChecks,
  BookOpen,
  KeyRound,
  Settings2,
  Boxes,
  LibraryBig,
  ScrollText,
  Paperclip,
  Plus,
  Cpu,
  UsersRound,
  Landmark,
  Mic,
  Link2,
  GitPullRequest,
  Orbit,
} from 'lucide-react'
import { Dialog, Face } from './Chrome'
import { agentChatRoutes } from './agent-chat-routes'
import { api, type Row } from './cards'
import { openBrowse } from './browse-store'

export function conversationName(thread: Row, data: PackSnapshotView) {
  const name = (id: string) =>
    data.agents.find((a: Row) => a.id === id)?.name ?? 'Agent'
  const group = data.groups.find((g: Row) => g.id === thread.id)
  const council = (data.councils ?? []).find((c: Row) => c.id === thread.id)
  if (council) return council.name + ' council' + (council.number > 1 ? ' · session ' + council.number + (council.title && ' · ' + council.title) : '')
  if (group) return group.title || JSON.parse(group.members).map(name).join(', ')
  return thread.peer
    ? name(thread.peer) + ' & ' + name(thread.owner)
    : name(thread.owner)
}
type Command = {
  id: string
  title: string
  detail: string
  section: string
  icon: ReactNode
  keywords?: string
  run: () => void
}
type Props = {
  pack: string
  packs: Row[]
  data: PackSnapshotView | null
  agent?: Row
  hasIssueRemote: boolean
  admin: boolean
  peer: boolean
  close: () => void
  nav: (id: string, event?: string) => void
  inspect: (a: Row) => void
  page: (s: string, section?: string) => void
  modal: (s: string) => void
  selectPack: (s: string) => void
  upload: () => void
  ask: () => void
  invite?: () => void
  openSettings?: () => void
}
function normalized(value: string) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}
function readRecent(key: string): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(list)
      ? list.filter((v) => typeof v === 'string').slice(0, 5)
      : []
  } catch {
    return []
  }
}
export function CommandPalette({
  pack,
  packs,
  data: snapshot,
  agent,
  peer,
  hasIssueRemote,
  admin,
  close,
  nav,
  inspect,
  page,
  modal,
  selectPack,
  upload,
  ask,
  invite,
  openSettings,
}: Props) {
  const [query, Q] = useState(''),
    [index, I] = useState(0)
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    field.current?.focus()
  }, [])
  const data = snapshot?.pack?.id === pack ? snapshot : null
  const [remote, setRemote] = useState<{ pack: string; query: string; matches: Row[] }>()
  useEffect(() => {
    const text = query.trim()
    if (text.length < 2) return
    let live = true
    const timer = setTimeout(() => {
      api.command('messageSearch', { pack, query: text }).then(
        (result: Row) => { if (live) setRemote({ pack, query: text, matches: result.matches ?? [] }) },
        () => {})
    }, 150)
    return () => { live = false; clearTimeout(timer) }
  }, [pack, query])
  const historyKey = 'commands.recent.' + pack
  const recent = readRecent(historyKey)
  const commands: Command[] = []
  const add = (
    id: string,
    title: string,
    detail: string,
    section: string,
    icon: ReactNode,
    run: () => void,
    keywords = '',
  ) => {
    commands.push({ id, title, detail, section, icon, run, keywords })
  }
  if (invite) add('invite','Invite a teammate','One-time link to their profile','Actions',<Link2 />,invite,'invite teammate coworker link profile dossier onboard person')
  if (hasIssueRemote) add('page/Issues','Issues','Repository','Go to',<CircleDot/>,()=>page('Issues'),'GitHub open closed labels assignments triage backlog')
  if (data) {
    const routes = agentChatRoutes(data, pack)
    for (const t of data.threads) {
      const personal = routes.personal.get(t.owner) === t.id
      if (!personal && !routes.conversations.has(t.id)) continue
      const a = personal ? data.agents.find((x: Row) => x.id === t.owner) : undefined
      add(
        'chat/' + t.id,
        conversationName(t, data) + (t.surface === 'slack' ? ' · Slack' : ''),
        personal ? (a?.role ?? 'Agent') : 'Conversation',
        personal ? 'Agents' : 'Conversations',
        personal ? <Face agent={a} /> : <UsersRound />,
        () => nav(t.id),
        'open chat message' + (personal ? ' agent' : ' group team'),
      )
    }
    add('page/Project library','Ask the Librarian','Workspace','Go to',<LibraryBig />,()=>page('Project library','ask/'),'library ask questions chat graph project')
    add('library/browse','Browse documents','Librarian','Go to',<BookOpen />,()=>page('Project library','docs/'),'cards recipe box README project library')
    if (admin) add('page/Mind Room','Mind Room','Workspace','Go to',<Orbit />,()=>page('Mind Room'),'oracle ideas goals brainstorm map strategy')
    add('page/Runbooks','Runbooks','Workspace','Go to',<ScrollText />,()=>page('Runbooks'),'runbook procedure checklist run inputs schema retire')
    for (const [title, Icon, keywords] of [
      ['Watering Hole', Droplets, 'shared room guests invite other packs conversation'],
      ['Command Center', ListChecks, 'chief of staff all packs routines outcomes librarian'],
      ['Dashboard', ListChecks, 'pack dashboard metrics analytics overview'],
      ['Network', UsersRound, 'relay network messages peers receipts delivery'],
      ['Toolkit', Boxes, 'search tools integrations diagnostics'],
      ['Apps', Boxes, 'agent apps watchlist issue queue image gallery pinned panels'],
      ['Pull requests', GitPullRequest, 'pr github merge checks review'],
      ['Routines', Boxes, 'scheduled checks triage automation watches waiting react'],
      ['Task inbox', ListChecks, 'agent pull request updates watch handoff'],

      ['Knowledge', BookOpen, 'vault notes documents'],
      ['Tasks', ListChecks, 'jobs budget status'],
      ['Secrets', KeyRound, 'vault credentials keys'],
      ['Edit Pack', Settings2, 'manage pack name icon homebase instructions team connections'],
    ] as const)
      add(
        'page/' + title,
        title,
        'Workspace',
        'Go to',
        <Icon />,
        () => page(title),
        keywords,
      )
    for (const [section, keywords] of [
      ['Graph', 'knowledge graph map relationships network live indexing'],
      ['Memory', 'shared private decisions recall'],
      ['Sources', 'index repositories documents'],
      ['Activity', 'tool calls runs outcomes'],
    ]) add('toolkit/' + section, section, 'Pack toolkit', 'Go to', <Boxes />,
      () => page('Toolkit', section), keywords)
    add('browse/plugins', 'Browse plugins', 'This Pack', 'Actions', <Boxes />, () => openBrowse('Plugins'), 'install extensions catalog store')
    add('browse/skills', 'Browse skills', 'This Pack', 'Actions', <ScrollText />, () => openBrowse('Skills'), 'install slash commands github store')
    add(
      'new-agent',
      'Add agent',
      'This Pack',
      'Actions',
      <Plus />,
      () => modal('Add agent'),
      'new create member',
    )
    if (data.pack.id === pack && Array.isArray(data.groups) && data.agents.length > 1)
      add(
        'new-group',
        'New group chat',
        'This Pack',
        'Actions',
        <UsersRound />,
        () => modal('Create group'),
        'new group conversation',
      )
    if (data.agents.length > 1)
      add(
        'new-council',
        'Create council',
        'This Pack',
        'Actions',
        <Landmark />,
        () => modal('Create council'),
        'new council deliberate proposal PRD review motion',
      )
    add(
      'seat-interviews',
      'Seat interviews',
      'This Pack',
      'Actions',
      <Mic />,
      () => modal('Seat interviews'),
      'council seat interview delegate link person',
    )
    if (agent) {
      add(
        'details/' + agent.id,
        agent.name + '’s details',
        'Profile & appearance',
        'Actions',
        <PanelRight />,
        () => inspect(agent),
        'edit name color pattern sidebar',
      )
      add(
        'attach',
        'Attach files',
        'Choose a conversation',
        'Actions',
        <Paperclip />,
        upload,
        'upload import drop document image',
      )
      add(
        'model',
        'Choose a model',
        agent.name,
        'Actions',
        <Cpu />,
        () => modal('Conversation binding'),
        'change provider binding',
      )
      if (!peer && data.agents.length > 1)
        add(
          'ask',
          'Ask a teammate',
          agent.name,
          'Actions',
          <MessageCircle />,
          ask,
          'consult collaborate',
        )
    }
  }
  if (openSettings)
    add(
      'page/Settings',
      'App Settings',
      window.wolfpack?.macWindowControls ? 'Workspace · ⌘,' : 'Workspace',
      'Go to',
      <Settings2 />,
      openSettings,
      'preferences models',
    )
  for (const p of packs)
    if (p.id !== pack)
      add('pack/' + p.id, p.name, 'Switch Pack', 'Packs', <Layers />, () =>
        selectPack(p.id),
      )
  add(
    'new-pack',
    'New Pack',
    'Workspace',
    'Actions',
    <Plus />,
    () => modal('Start a Pack'),
    'create',
  )
  add(
    'new-pack-agent',
    'Build a Pack with an agent',
    'Chat with Mason or invite your own agent',
    'Actions',
    <Plus />,
    () => modal('Set up with my agent'),
    'create mason onboarding tap setup room',
  )
  const terms = normalized(query.trim()).split(/\s+/).filter(Boolean)
  if (terms.length && data && query.trim().length >= 2) {
    const names = new Map(
      data.threads.map((t: Row) => [t.id, conversationName(t, data)]),
    )
    const sent = new Set(
      data.events
        .filter((e: Row) => e.sent_task && e.body.draft)
        .map((e: Row) => e.sent_task),
    )
    const edited = new Set(
      data.consultations
        .filter((c: Row) => sent.has(c.child))
        .map((c: Row) => c.request),
    )
    let matches = 0
    const found = new Set<string>()
    for (let n = data.events.length - 1; n >= 0 && matches < 40; n--) {
      const e = data.events[n]
      if (
        e.kind !== 'text' ||
        e.hidden ||
        e.body.heldReceipt ||
        edited.has(e.id) ||
        (e.body.draft && e.sent_task) ||
        e.body.forwardedFrom ||
        typeof e.body.text !== 'string' ||
        !names.has(e.thread)
      )
        continue
      const line = e.body.text.replace(/\s+/g, ' ').trim()
      const searchable = normalized(line)
      if (!terms.every((t) => searchable.includes(t))) continue
      matches++
      found.add(e.id)
      const pos = searchable.indexOf(terms[0]),
        start = Math.max(0, pos - 26)
      add(
        'message/' + e.id,
        (start ? '…' : '') + line.slice(start, start + 120),
        String(names.get(e.thread)),
        'Messages',
        <Hash />,
        () => nav(e.thread, e.id),
      )
    }
    for (const e of remote?.pack === pack && remote.query === query.trim() ? remote.matches : []) {
      if (matches >= 40) break
      if (found.has(e.id) || !names.has(e.thread)) continue
      const searchable = normalized(e.text)
      if (!terms.every((t) => searchable.includes(t))) continue
      matches++
      const pos = searchable.indexOf(terms[0]),
        start = Math.max(0, pos - 26)
      add(
        'message/' + e.id,
        (start ? '…' : '') + e.text.slice(start, start + 120),
        String(names.get(e.thread)),
        'Messages',
        <Hash />,
        () => nav(e.thread, e.id),
      )
    }
  }
  const rank = (c: Command) => {
    const name = normalized(c.title),
      haystack = normalized(
        [c.title, c.keywords, c.detail, c.section].join(' '),
      )
    if (!terms.length)
      return recent.includes(c.id) ? 100 - recent.indexOf(c.id) : 0
    if (!terms.every((t) => haystack.includes(t)) && c.section !== 'Messages')
      return -1
    return (
      (c.section === 'Messages' ? 0 : 10) +
      (name === normalized(query.trim()) ? 100 : 0) +
      terms.reduce(
        (score, t) =>
          score + (name.startsWith(t) ? 12 : name.includes(t) ? 6 : 1),
        0,
      )
    )
  }
  const results = commands
    .map((c) => ({ c, score: rank(c) }))
    .filter((x) => x.score >= 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 40)
    .map((x) => x.c)
  const active = Math.min(index, Math.max(0, results.length - 1))
  useEffect(() => {
    document
      .getElementById('command-option-' + active)
      ?.scrollIntoView({ block: 'nearest' })
  }, [active, query])
  function run(cmd?: Command) {
    if (!cmd) return
    if (cmd.section !== 'Messages')
      localStorage.setItem(
        historyKey,
        JSON.stringify(
          [cmd.id, ...recent.filter((id) => id !== cmd.id)].slice(0, 5),
        ),
      )
    close()
    cmd.run()
  }
  return (
    <Dialog label="Command palette" className="command-shell" close={close}>
      <div className="command-surface">
        <div className="command-search">
          <Search aria-hidden="true" />
          <input
            ref={field}
            role="combobox"
            aria-label="Find an agent, message or command"
            aria-expanded="true"
            aria-controls="command-list"
            aria-autocomplete="list"
            aria-activedescendant={
              results.length ? 'command-option-' + active : undefined
            }
            placeholder="Find an agent, message or command…"
            value={query}
            onChange={(e) => {
              Q(e.target.value)
              I(0)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (
                (e.key === 'ArrowDown' || e.key === 'ArrowUp') &&
                results.length
              ) {
                e.preventDefault()
                I(
                  (active + (e.key === 'ArrowDown' ? 1 : -1) + results.length) %
                    results.length,
                )
              }
              if (e.key === 'Enter') {
                e.preventDefault()
                run(results[active])
              }
            }}
          />
          <button onClick={close} aria-label="Close command palette">
            <kbd>esc</kbd>
          </button>
        </div>
        <div
          id="command-list"
          role="listbox"
          aria-label="Results"
          className="command-results"
        >
          {results.map((c, i) => (
            <button
              type="button"
              role="option"
              aria-selected={i === active}
              tabIndex={-1}
              id={'command-option-' + i}
              key={c.id}
              onMouseDown={(e) => e.preventDefault()}
              onPointerMove={() => I(i)}
              onClick={() => run(c)}
            >
              <span className="command-icon">{c.icon}</span>
              <span className="command-copy">
                <strong>{c.title}</strong>
                <small>{c.detail}</small>
              </span>
              {!terms.length && recent.includes(c.id) ? (
                <Clock3 size={13} aria-label="Recent" />
              ) : (
                <span className="command-section">{c.section}</span>
              )}
            </button>
          ))}
        </div>
        {!results.length && (
          <p role="status" className="command-empty">
            No matches for “{query}”
          </p>
        )}
        <footer>
          {data && <span>Agent search: {data.pack.name} (current Pack)</span>}
          <span>
            <kbd>
              <ArrowUp />
              <ArrowDown />
            </kbd>{' '}
            Navigate
          </span>
          <span>
            <kbd>
              <CornerDownLeft />
            </kbd>{' '}
            Open
          </span>
        </footer>
      </div>
    </Dialog>
  )
}
