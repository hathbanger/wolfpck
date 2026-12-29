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
  decisionRevision,
}: {
  apps: Controller
  pack: string
  thread: string
  chat: (id: string) => void
  draft: (context: string) => void
  task: (id: string) => void
  decisionRevision: string
}) {
  const request = apps.current!
  const [jobs, setJobs] = useState<AppJob[]>([])
  const [policies,setPolicies] = useState<Record<string,{enabled:boolean;draft?:boolean;base:string;detail:string;number:number;requiredCiMet?:boolean;sentinelApprovalUrl?:string;sentinelAttempt:number;sentinelApprovalSent?:boolean;sentinelApprovalDeclined?:boolean;threadHandoffs?:{path:string;url:string}[];reviewers?:Record<'Sentinel'|'Sentry',{open:number|null;pending?:boolean;deferredThread?:string}>;workflowApprovals?:{complete:boolean;runs:{name:string;url:string;approval:boolean;status?:string}[]}}>>({})
  const [view, setView] = useState<View | null>(null),
    [error, setError] = useState(''),
    [ready, setReady] = useState(false)
  const [selected, setSelected] = useState<Selected | null>(null),
    [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(''),
    [lastTask, showTask] = useState('')
  const [sessionRevision, renewSession] = useState(0)
  const [pollMinutes, setPollMinutes] = useState<number>()
  const [watchTarget, setWatchTarget] = useState('')
  const [workflowList,setWorkflowList] = useState('')
  const [approval,setApproval] = useState<{id:string;revision:string;base:string;url:string;attempt:number}|null>(null)
  const [approvalError,setApprovalError] = useState('')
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
        const v: View = request.template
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
        if (!mounted) {
          end(v.token)
          return
        }
        opened = v
        setPollMinutes(v.pollMinutes)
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
  async function action(name: string, item = selected, fromRow = false) {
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
      if (!fromRow) await api.command('appsCall', { pack, thread, token: view.token, method: 'select', args: { id: null } })
      if (!live.current) return
      if (!fromRow) resetSelection(n => n + 1)
      setNotice(name === 'Stop watching' ? 'Stopped watching ' + item?.title + '.' : name === 'Mark seen' ? 'Feedback marked as seen.' : 'Updated.')
    }
    setRefresh((n) => n + 1)
    apps.reload()
    return r
  }
  async function rowAction(args: Row) {
    if (!view?.watchRowActions || view.preview) throw Error('This view has closed.')
    if (lock.current) throw Error('Another action is finishing. Try again in a moment.')
    lock.current = true
    setBusy(true)
    setNotice('')
    setError('')
    try {
      const item = await api.command('appsCall', {pack, thread, token: view.token, method: 'rowTarget', args: {id: args.id, revision: args.revision, task: args.task}}) as Selected & {task?: string}
      if (!live.current) throw Error('This view has closed.')
      if (args.action === 'Open inline' && item.url) { apps.openItem(item.url); return 'Opened details.' }
      if (args.action === 'View task' && item.task) { task(item.task); return 'Opened task.' }
      if (args.action === 'Review Sentinel run' && item.id===selected?.id && item.revision===selected.revision) {
        reviewSentinel()
        return 'Opened Sentinel run.'
      }
      if (!['Start babysitting','Discuss','Resolve threads','Fix failing checks','Investigate','Address feedback','Stop watching','Mark seen','Unsubscribe','View feedback','Handoff','Pause','Resume','Open source'].includes(args.action) || !item.actions.includes(args.action))
        throw Error('This action has changed. Refresh the row and try again.')
      if (args.action === 'Mark seen' && item.feedbackId !== args.feedbackId) throw Error('New feedback arrived. Review the latest update first.')
      const receipt = await action(args.action, item, true)
      if (receipt?.task) return args.action + ' · ' + receipt.state
      if (receipt?.context) return 'Added to your chat draft.'
      if (receipt?.url) return 'Opened on GitHub.'
      return args.action === 'Mark seen' ? 'Feedback marked as seen.' : 'Watch updated.'
    } finally {
      lock.current = false
      if (live.current) setBusy(false)
    }
  }
  async function addWatch() {
    if (!view || !watchTarget.trim()) return
    const result = await api.command('appsAction', {
      pack, thread, token: view.token, action: 'Watch', target: watchTarget.trim(),
    })
    if (!live.current) return
    setWatchTarget('')
    setNotice(result.status === 'finished' ? 'Already closed · saved in Finished.' : result.managed ? 'Added to Babysitting.' : 'Watching ' + result.title + '.')
    setRefresh(n => n + 1)
    reload()
  }
  async function changePolling(minutes: number) {
    if (!view) return
    const saved = await api.command('appsAction', {pack, thread, token: view.token, action: 'Set polling interval', minutes})
    if (!live.current) return
    setPollMinutes(saved.minutes)
    setRefresh(n => n + 1)
  }
  const mergePolicy = selected && view?.watchInspector && !view.preview ? policies[selected.id] : undefined
  const heldWorkflows = mergePolicy?.workflowApprovals?.runs ?? []
  function reviewSentinel() {
    if (!selected || !mergePolicy?.sentinelApprovalUrl) throw Error('Select the current Sentinel run.')
    setError('')
    setApprovalError('')
    setApproval({id:selected.id,revision:selected.revision,base:mergePolicy.base,url:mergePolicy.sentinelApprovalUrl,attempt:mergePolicy.sentinelAttempt})
  }
  async function submitApproval() {
    if (!view || !approval) return
    setApprovalError('')
    try {
      const result=await api.command('appsAction',{pack,thread,token:view.token,action:'Approve Sentinel run',...approval})
      if (!live.current) return
      setNotice(result.detail)
      setApproval(null)
    } catch (e) {
      if (live.current) setApprovalError(message(e))
    } finally {
      if (live.current) setRefresh(n=>n+1)
    }
  }
  const reviewWorkflows = heldWorkflows.filter(run=>run.status==='admin-needed' || !mergePolicy?.requiredCiMet || run.url===mergePolicy.sentinelApprovalUrl)
  const optionalWorkflows = mergePolicy?.requiredCiMet && !mergePolicy.enabled
    ? heldWorkflows.filter(run=>run.status!=='admin-needed' && run.url!==mergePolicy.sentinelApprovalUrl) : []
  function workflowButton(workflow:(typeof heldWorkflows)[number],optional=false) {
    const runId=workflow.url.match(/\/runs\/(\d+)$/)?.[1]
    if (workflow.url===mergePolicy?.sentinelApprovalUrl && !workflow.status && !mergePolicy.sentinelApprovalSent)
      return <button key={workflow.url} className="watch-workflow-link" disabled={busy} onClick={reviewSentinel}>Review Sentinel run</button>
    const label=workflow.status==='admin-needed' ? 'Admin needed · '+workflow.name :
      workflow.status==='accepted' ? 'Approval accepted · '+workflow.name :
      workflow.status==='unconfirmed' ? 'Approval unconfirmed · '+workflow.name : workflow.url===mergePolicy?.sentinelApprovalUrl ? 'View Sentinel run' :
      (optional ? 'Optional workflow ' : 'Review workflow ')+(workflow.approval?'approval':'action')+' · '+workflow.name
    return <button key={workflow.url} className="watch-workflow-link"
      onClick={()=>void run(async()=>{await api.command('openEvidenceLink',{url:workflow.url})})}>
      {label}{optional && runId && ' · #'+runId} ↗</button>
  }
  async function toggleMerge() {
    if (!view || !selected || !mergePolicy) return
    const enabled=!mergePolicy.enabled
    await api.command('appsAction',{pack,thread,token:view.token,action:'Set merge policy',id:selected.id,
      revision:selected.revision,base:mergePolicy.base,enabled,requestId:crypto.randomUUID()})
    if (!live.current) return
    setPolicies(current=>({...current,[selected.id]:{...mergePolicy,enabled,detail:enabled?(mergePolicy.draft?'Queued to mark ready for review':'Checking merge conditions'):''}}))
    setRefresh(n=>n+1)
  }
  const selectedUrl = selected?.url && (githubItemLink(selected.url) || sentryItemLink(selected.url)) ? selected.url : undefined
  const itemApp = !view?.preview && (view?.app === 'issue-queue' || view?.app === 'pr-desk' || view?.watchList)
  const title = view?.title ?? request.title
  const content = (
    <div className={view?.app === 'babysitting' ? 'agent-app-host agent-app-host--babysitting' : 'agent-app-host'}>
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
            {view.app !== 'babysitting' && (itemApp || selectedUrl) ? (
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
          {view.pollMinutes !== undefined && pollMinutes !== undefined && (
            <details className="app-poll-settings">
              <summary>Polling</summary>
              <label className="app-poll-cadence" title="How often this Pack checks managed PRs">
                <select aria-label="Babysitting polling interval for this Pack" value={pollMinutes} disabled={busy}
                  onChange={e => { const minutes = Number(e.target.value); void run(() => changePolling(minutes)) }}>
                  {[...new Set([1, 2, 5, 10, 15, 30, 60, pollMinutes])].sort((a,b) => a-b).map(minutes =>
                    <option key={minutes} value={minutes}>Every {minutes} min</option>)}
                </select>
              </label>
            </details>
          )}
          <button type="submit" disabled={busy || !watchTarget.trim()}><Plus size={14}/> {view.app === 'babysitting' ? 'Babysit' : 'Watch'}</button>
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
      {!view && !error && (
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
          onJobs={(jobs,records,minutes)=>{
            if (minutes !== undefined && !lock.current) setPollMinutes(minutes)
            setJobs(jobs)
            setPolicies(Object.fromEntries(records.filter(r=>r.mergePolicy).map(r=>[r.id,r.mergePolicy])))
          }}
          onDismiss={close}
          onRowAction={rowAction}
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
          refresh={refresh+'/' + (view.watchInspector ? decisionRevision : '')}
          clearSequence={apps.clearSequence + selectionReset}
        />
      )}
      {mergePolicy && <section className="watch-merge-policy" aria-label="Merge policy">
        {reviewWorkflows.map(workflow=>workflowButton(workflow))}
        {approval && selected?.id===approval.id && selected.revision===approval.revision && mergePolicy.base===approval.base &&
          mergePolicy.sentinelApprovalUrl===approval.url && mergePolicy.sentinelAttempt===approval.attempt &&
          <Dialog label="Sentinel workflow approval" close={()=>setApproval(null)}>
            <div className="modal"><h2>Approve this Sentinel run?</h2>
              <p>Run #{approval.url.split('/').pop()} reviews PR #{mergePolicy.number} at <code>{approval.revision.slice(0,7)}</code> for {approval.base}.</p>
              {mergePolicy.sentinelApprovalDeclined && !approvalError && <p>GitHub declined approval from the connected account. Babysitter will keep checking this run.</p>}
              <button className="watch-workflow-link" onClick={()=>void run(async()=>{await api.command('openEvidenceLink',{url:approval.url})})}>View run on GitHub ↗</button>
              {approvalError && <p role="alert">{approvalError}</p>}
              <Button disabled={busy || mergePolicy.sentinelApprovalSent} onClick={()=>void run(submitApproval)}>Approve this run</Button>
              <Button variant="outline" disabled={busy} onClick={()=>setApproval(null)}>Close</Button>
            </div>
          </Dialog>}
        {optionalWorkflows.length>0 && selected && <>
          <button className="watch-workflow-link" onClick={()=>setWorkflowList(selected.id)}>Optional workflow runs ({optionalWorkflows.length})</button>
          {workflowList===selected.id && <Dialog label="Optional workflow runs" close={()=>setWorkflowList('')}>
            <div className="modal"><h2>Optional workflow runs</h2>
              {optionalWorkflows.map(workflow=>workflowButton(workflow,true))}
              <Button onClick={()=>setWorkflowList('')}>Close</Button>
            </div>
          </Dialog>}
        </>}
        {mergePolicy.threadHandoffs?.map(t=><button key={t.url} className="watch-workflow-link"
          onClick={()=>void run(async()=>{await api.command('openEvidenceLink',{url:t.url})})}>Maintainer needed · {t.path} ↗</button>)}
        <details className="watch-reviewer-evidence" key={selected?.id}>
          <summary>Reviewer evidence</summary>
          <div className="watch-reviewers" aria-label="Reviewer status">
          {(['Sentinel','Sentry'] as const).map(name=>{
            const count=mergePolicy.reviewers?.[name]?.open
            if (name==='Sentry' && !count) return null
            const deferred=mergePolicy.reviewers?.[name]?.deferredThread
            if (deferred && count==null) return <span key={name}><strong>{name}</strong> <button className="watch-workflow-link"
              onClick={()=>void run(async()=>{await api.command('openEvidenceLink',{url:deferred})})}>Deferred behind open thread ↗</button></span>
            return <span key={name}><strong>{name}</strong> {name==='Sentinel' && mergePolicy.sentinelApprovalUrl ? (mergePolicy.sentinelApprovalSent?'Checking run':'Awaiting approval') :
              count == null ? mergePolicy.reviewers?.[name]?.pending ? 'Reviewing' : 'Awaiting report' : count === 0 ? 'Clear' :
              count+' open finding'+(count === 1 ? '' : 's')}</span>
          })}
          </div>
        </details>
        <label><span><strong>Merge when ready</strong><small>#{mergePolicy.number} → {mergePolicy.base}</small></span>
          <input type="checkbox" role="switch" aria-label={'Merge when ready for PR #'+mergePolicy.number} checked={mergePolicy.enabled}
            disabled={busy} onChange={()=>void run(toggleMerge)}/></label>
        <small role="status">{mergePolicy.enabled || mergePolicy.detail ? mergePolicy.detail : mergePolicy.draft ? 'Automatic merge is off. Turning it on marks this draft ready for review.' : 'Automatic merge is off.'}</small>
      </section>}
      {selected && !view?.watchRowActions && (selected.actions.length > 0 || !selected.reference) && (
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
      {!view?.preview && (!view?.watchInspector || !view?.watchRowActions) && jobs.length > 0 && (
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
      defaultWidth={request.app === 'babysitting' || request.template === 'babysitting' ? 570 : undefined}
      label={title + ' panel'}
      className="agent-app-sidebar"
      close={close}
    >
      {content}
    </RightSidebar>
  )
}
