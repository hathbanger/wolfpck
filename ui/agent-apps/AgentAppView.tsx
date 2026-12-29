import { useEffect, useRef, useState } from 'react'
import {
  AppWindow,
  Radar,
  Plus,
  ArrowUpRight,
  ListFilter,
  Maximize2,
  PanelRight,
  PanelRightClose,
  Pin,
  PinOff,
  RefreshCw,
  X,
} from 'lucide-react'
import { githubItemLink, sentryItemLink } from '../../runtime/toolkit/evidence-url'
import { Button } from '../Button'
import { Dialog } from '../Chrome'
import { RightSidebar } from '../RightSidebar'
import { api, type Row } from '../cards'
import {
  message,
  shortVersion,
  type Controller,
  type View,
  type Selected,
  type Placement,
} from './useAgentApps'
import { AppFrame, type AppJob } from './AppFrame'

export function AgentAppView({
  apps,
  pack,
  thread,
  chat,
  draft,
  task,
}: {
  apps: Controller
  pack: string
  thread: string
  chat: (id: string) => void
  draft: (context: string) => void
  task: (id: string) => void
}) {
  const request = apps.current!
  const [jobs, setJobs] = useState<AppJob[]>([])
  const [view, setView] = useState<View | null>(null),
    [error, setError] = useState(''),
    [ready, setReady] = useState(false)
  const [selected, setSelected] = useState<Selected | null>(null),
    [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(''),
    [lastTask, showTask] = useState('')
  const [sessionRevision, renewSession] = useState(0)
  const [retired, setRetired] = useState('')
  const [watchTarget, setWatchTarget] = useState('')
  const [selectionReset, resetSelection] = useState(0)
  const lock = useRef(false),
    attempts = useRef(new Map<string, string>()),
    live = useRef(false)
  const focus = useRef<HTMLButtonElement>(null)
  const reload = apps.reload
  useEffect(() => {
    let mounted = true,
      opened: View | undefined
    live.current = true
    const end = (token: string) => {
      void api.command('appsClose', { pack, thread, token }).catch(() => {})
    }
    async function load() {
      try {
        const v: View & { retired?: string } = request.template
          ? await api.command('appsInstall', {
              pack,
              thread,
              template: request.template,
            })
          : await api.command('appsOpen', {
              pack,
              thread,
              app: request.app,
              version: request.version,
              preview: !!request.preview,
            })
        if (v.retired) {
          if (mounted) setRetired(v.retired)
          return
        }
        if (!mounted) {
          end(v.token)
          return
        }
        opened = v
        setView(v)
        if (request.template) reload()
      } catch (e) {
        if (mounted) setError(message(e))
      }
    }
    void load()
    if (!request.automatic) {
      focus.current?.focus({ preventScroll: true })
      if (request.placement === 'inline')
        focus.current
          ?.closest('.agent-app-inline')
          ?.scrollIntoView({ block: 'nearest' })
    }
    return () => {
      mounted = false
      live.current = false
      if (opened) end(opened.token)
    }
  }, [pack, thread, request.key, reload, sessionRevision])
  const placement = request.placement
  const installed = apps.list?.apps.find(
    (a) => a.id === (view?.app ?? request.app),
  )
  const pinned = installed?.pins.includes(thread) ?? false
  const sourceRefresh = installed?.capabilities.some((cap) =>
    ['sentry', 'github', 'watches'].includes(cap),
  )
  const previousInstall = useRef(installed?.version)
  const previousPin = useRef(pinned)
  useEffect(() => {
    if (!view || !installed) return
    const changed = previousInstall.current !== installed.version
    const unpinned = previousPin.current && !pinned
    previousInstall.current = installed.version
    previousPin.current = pinned
    if (view && !view.preview && installed?.version && !installed.enabled) {
      apps.close()
      return
    }
    if (unpinned && !view.preview) {
      apps.close()
      return
    }
    if (
      installed.enabled &&
      ((view.preview && installed.version === view.version) ||
        (changed && !view.preview && installed.version !== view.version))
    )
      apps.open({
        app: view.app,
        title: installed.title,
        placement,
      })
  }, [view, installed?.enabled, installed?.version, pinned])
  const move = (to: Placement) => {
    if (!view) return
    if (to === 'inline' && request.page !== 'Chats') chat(thread)
    apps.open(
      {
        app: view.app,
        title: view.title,
        version: view.preview ? view.version : undefined,
        preview: view.preview,
        placement: to,
        returnTo: to === 'expanded' ? placement : undefined,
      },
      to === 'inline' ? 'Chats' : request.page,
    )
  }
  const close = () =>
    placement === 'expanded' && request.returnTo && view
      ? move(request.returnTo)
      : apps.close()
  useEffect(() => {
    if (placement !== 'inline') return
    function escape(e: KeyboardEvent) {
      if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        (e.target as Element)?.closest('.agent-app-inline')
      ) {
        e.preventDefault()
        apps.close()
      }
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [placement, apps.close])
  async function run(fn: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await fn()
    } catch (e) {
      if (live.current) setError(message(e))
    } finally {
      lock.current = false
      if (live.current) setBusy(false)
    }
  }
  async function action(name: string, item = selected) {
    if (!view || (!item && name !== 'Refresh')) return
    const key = [name, item?.id, item?.revision, item?.feedbackId].join('/')
    const requestId = attempts.current.get(key) ?? crypto.randomUUID()
    attempts.current.set(key, requestId)
    const r = await api.command('appsAction', {
      pack,
      thread,
      token: view.token,
      action: name,
      requestId,
      ...(name === 'Refresh'
        ? {}
        : { id: item!.id, revision: item!.revision, feedbackId: item!.feedbackId }),
    })
    attempts.current.delete(key)
    // A late reply belongs to its originating chat. Never copy it into a newly selected chat.
    if (!live.current) return
    if (r.context && item) {
      apps.attachToDraft(view, item)
      draft('What should we do next about “' + item.title + '”?')
    }
    if (r.task) {
      showTask(r.task)
      setNotice(name + ' · ' + (r.state || 'queued') + ' in this conversation.')
    } else if (r.url) await api.command('openEvidenceLink', { url: r.url })
    else if (!r.context && name !== 'Refresh') {
      await api.command('appsCall', { pack, thread, token: view.token, method: 'select', args: { id: null } })
      if (!live.current) return
      resetSelection(n => n + 1)
      setNotice(name === 'Stop watching' ? 'Stopped watching ' + item?.title + '.' : name === 'Mark seen' ? 'Feedback marked as seen.' : 'Updated.')
    }
    setRefresh((n) => n + 1)
    apps.reload()
    return r
  }
  async function addWatch() {
    if (!view || !watchTarget.trim()) return
    const result = await api.command('appsAction', {
      pack, thread, token: view.token, action: 'Watch', target: watchTarget.trim(),
    })
    if (!live.current) return
    setWatchTarget('')
    setNotice(result.status === 'finished' ? 'Already closed · saved in Finished.' : 'Watching ' + result.title + '.')
    setRefresh(n => n + 1)
    reload()
  }
  const selectedUrl = selected?.url && (githubItemLink(selected.url) || sentryItemLink(selected.url)) ? selected.url : undefined
  const itemApp = !view?.preview && (view?.app === 'issue-queue' || view?.watchList)
  const title = view?.title ?? request.title
  const content = (
    <div className="agent-app-host">
      <header className="app-host-heading">
        <div>
          {view?.app === 'issue-queue' ? <ListFilter aria-hidden="true"/> : view?.watchList ? <Radar aria-hidden="true"/> : <AppWindow aria-hidden="true" />}
          <h2>{title}</h2>
        </div>
        {view && (
          <div className="app-host-toolbar">
            {!view.preview && (
              <button
                disabled={busy}
                title={pinned ? 'Unpin' : 'Pin'}
                aria-pressed={pinned}
                onClick={() =>
                  void run(async () => {
                    await apps.manage(view.app, pinned ? 'unpin' : 'pin')
                    if (live.current) {
                      if (pinned) apps.close()
                      else setNotice('Pinned to this conversation.')
                    }
                  })
                }
              >
                {pinned ? <PinOff /> : <Pin />}
                <span className="sr-only">{pinned ? 'Unpin' : 'Pin'}</span>
              </button>
            )}
            {itemApp || selectedUrl ? (
              <button title={selectedUrl ? 'View item details' : 'Select a report to view details'} aria-label="View item details" disabled={!selectedUrl} onClick={() => selectedUrl && apps.openItem(selectedUrl)}><PanelRight/></button>
            ) : placement === 'inline' ? (
              <button title="Dock" onClick={() => move('side')}>
                <PanelRight />
                <span className="sr-only">Dock</span>
              </button>
            ) : (
              <button title="Inline" onClick={() => move('inline')}>
                <AppWindow />
                <span className="sr-only">Inline</span>
              </button>
            )}
            {placement !== 'expanded' && (
              <button title="Expand" onClick={() => move('expanded')}>
                <Maximize2 />
                <span className="sr-only">Expand</span>
              </button>
            )}
            {!view.preview && sourceRefresh && (
              <button
                disabled={busy}
                title="Refresh sources"
                onClick={(e) => {
                  if (e.detail <= 1) void run(() => action('Refresh'))
                }}
              >
                <RefreshCw />
                <span className="sr-only">Refresh sources</span>
              </button>
            )}
          </div>
        )}
        <button
          ref={focus}
          className="app-icon-button"
          title={placement === 'expanded' ? 'Return to app' : 'Collapse app'}
          aria-label={
            placement === 'expanded' ? 'Return to app' : 'Collapse app'
          }
          onClick={close}
        >
          {placement === 'side' ? <PanelRightClose /> : <X />}
        </button>
      </header>
      {view?.watchList && !view.preview && (
        <form className="app-watch-add" onSubmit={e => { e.preventDefault(); void run(addWatch) }}>
          <input aria-label="GitHub issue or pull request to watch" placeholder="Paste a GitHub link or #number" value={watchTarget}
            maxLength={350} onChange={e => setWatchTarget(e.target.value)} disabled={busy} />
          <button type="submit" disabled={busy || !watchTarget.trim()}><Plus size={14}/> Watch</button>
        </form>
      )}
      {view?.preview && (
        <div className="app-preview-bar">
          <span>
            Fixture preview{' '}
            <code title={view.version}>{shortVersion(view.version)}</code>
          </span>
          <Button
            variant="default"
            disabled={!ready || busy}
            onClick={() =>
              void run(async () => {
                await apps.manage(view.app, 'activate', view.version)
                if (live.current)
                  apps.open({
                    app: view.app,
                    title,
                    placement,
                              })
              })
            }
          >
            Activate
          </Button>
        </div>
      )}
      {error && (
        <div className="apps-error" role="alert">
          {error}
          {!view && <Button onClick={() => apps.open(request)}>Retry</Button>}
        </div>
      )}
      {retired && <p className="apps-loading" role="status">{retired}</p>}
      {!view && !error && !retired && (
        <p className="apps-loading" role="status">
          {request.template ? 'Building app…' : 'Opening app…'}
        </p>
      )}
      {view && (
        <AppFrame
          view={view}
          pack={pack}
          thread={thread}
          onReady={() => setReady(true)}
          onJobs={setJobs}
          onDismiss={close}
          onReopen={() => {
            setSelected(null)
            apps.setSelection(null)
            setView(null)
            setError('')
            setReady(false)
            renewSession(n => n + 1)
          }}
          onSelection={(s) => {
            setSelected(s)
            apps.setSelection(s ? { key: request.key, record: s, view } : null)
            if (s) setNotice('')
            showTask('')
          }}
          refresh={String(refresh)}
          clearSequence={apps.clearSequence + selectionReset}
        />
      )}
      {selected && (selected.actions.length > 0 || !selected.reference) && (
        <section className="app-selection" aria-label="Selected item">
          <small>{selected.reference || selected.source}</small>
          <strong title={selected.title}>{selected.displayTitle || selected.title}</strong>
          <div className="apps-actions">
            {selectedUrl && <Button onClick={() => apps.openItem(selectedUrl)}>Open inline <PanelRight size={13}/></Button>}
            {(() => {
              const button = (name: string) => <Button key={name}
                variant={selected.reference && name === 'Investigate' ? 'default' : 'outline'}
                disabled={view?.preview || busy}
                onClick={e => { if (e.detail <= 1) void run(() => action(name)) }}>{name}</Button>
              if (!view?.watchList) return selected.actions.map(button)
              const quick = ['View feedback', 'Address feedback', 'Mark seen', 'Stop watching', 'Unsubscribe']
              const more = selected.actions.filter(name => !quick.includes(name))
              return <>{selected.actions.filter(name => quick.includes(name)).map(button)}
                {!!more.length && <details className="watch-more"><summary>More</summary><div>{more.map(button)}</div></details>}</>
            })()}
          </div>
        </section>
      )}
      {!view?.preview && jobs.length > 0 && (
        <details className="app-recent-work">
          <summary>Recent work · {jobs.length}</summary>
          <ul>
            {jobs.map((j) => (
              <li key={j.task}>
                <button onClick={() => task(j.task)}>
                  <span>
                    {j.action ?? 'App task'} · {j.state.replaceAll('_', ' ')}
                  </span>
                  <ArrowUpRight size={13} />
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {(notice || lastTask) && (
        <div className="app-action-notice" role="status">
          {notice}{' '}
          {lastTask && (
            <button onClick={() => task(lastTask)}>
              View task <ArrowUpRight size={13} />
            </button>
          )}
        </div>
      )}
    </div>
  )
  if (placement === 'expanded')
    return (
      <Dialog
        label={title + ' expanded'}
        className="app-expanded-dialog"
        close={close}
      >
        <section>{content}</section>
      </Dialog>
    )
  if (placement === 'inline')
    return (
      <section className="agent-app-inline" aria-label={title + ' inline'}>
        {content}
      </section>
    )
  return (
    <RightSidebar
      label={title + ' panel'}
      className="agent-app-sidebar"
      close={close}
    >
      {content}
    </RightSidebar>
  )
}
