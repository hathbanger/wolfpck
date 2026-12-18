import { Check, ShieldCheck } from 'lucide-react'
import { Button } from './Button'
import { ChatReply } from './ChatReply'
import type { Row } from './cards'
import { displayTime } from './display-time'
import './pack-operations.css'

type Action = (name: string, args?: Row) => Promise<any>
export function PackResidentPanel({
  state,
  act,
  openChat,
  openProcedure,
  paused,
}: {
  state: Row
  act: Action
  openChat: (thread: string) => void
  openProcedure: (id: string) => void
  paused: boolean
}) {
  return (
    <section
      className="pack-operations resident-panel"
      aria-label="Pack operations"
    >
      <header>
        <ShieldCheck size={15} />
        <strong>Pack operations</strong>
        <span>
          {paused || !state.enabled
            ? 'Paused'
            : state.checked
              ? 'Watching'
              : 'Starting'}
        </span>
        {state.checked && <small>Checked {displayTime(state.checked)}</small>}
      </header>
      <div className="pack-operation-buttons">
        <Button onClick={() => act('packResidentScan')} disabled={paused}>
          Check Pack
        </Button>
        <Button
          onClick={() => act('packResidentReviewSkills')}
          disabled={paused}
        >
          Review public skills
        </Button>
        <Button
          onClick={() =>
            act('packResidentMonitoring', { enabled: !state.enabled })
          }
        >
          {state.enabled ? 'Pause monitoring' : 'Resume monitoring'}
        </Button>
      </div>
      {(state.incidents.length > 0 || state.procedures.length > 0) && (
        <details>
          <summary>
            Details
            {state.needsAttention
              ? ' · ' + state.needsAttention + ' to review'
              : ''}
          </summary>
          <ul>
            {state.incidents.map((incident: Row) => (
              <li
                key={
                  incident.kind +
                  '/' +
                  incident.subject +
                  '/' +
                  incident.observed
                }
              >
                {incident.detail}{' '}
                {incident.thread && (
                  <Button onClick={() => openChat(incident.thread)}>
                    Open chat
                  </Button>
                )}
              </li>
            ))}
            {state.procedures.map((procedure: Row) => (
              <li key={procedure.document}>
                <Button onClick={() => openProcedure(procedure.document)}>
                  Open {procedure.kind} recovery steps
                </Button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}

const active = [
  'queued',
  'running',
  'waiting_for_teammate',
  'waiting_for_input',
  'waiting_for_approval',
  'review_pending',
]
const queueQuestions = [
  ['What needs me?', 'What in your issue queue needs a decision from me? Give me your recommendation and what would change it.'],
  ['What changed?', 'What changed in your issue queue since our last check-in? Group related wins and setbacks, link the evidence, and tell me what changed the plan.'],
  ['What’s next?', 'What would you tackle next in your issue queue, and why? Tell me what you’re already handling and where I can help.'],
]

export function IssueQueue({ items, act, ask, agent }: { items: Row[]; act: Action; ask: (question: string) => void; agent: string }) {
  const closed = items.filter(item => item.closedAt).length
  const progress = `${closed} of ${items.length} verified closed`
  const decisions = items.filter(item => !item.closedAt && item.queueState === 'Needs decision').length
  const held = items.filter(item => !item.closedAt && item.queueState === 'Held').length
  const batch = items[0]
  return <section className="issue-queue">
    <details aria-label="Issue queue">
      <summary>
        <strong>Issue queue</strong>
        <span className="issue-queue-progress">{progress}
          {decisions > 0 && <span className="issue-queue-attention">{decisions} {decisions === 1 ? 'needs a decision' : 'need a decision'}</span>}
          {held > 0 && <span className="issue-queue-attention">{held} held</span>}
        </span>
        <span className="issue-queue-open">View queue</span>
      </summary>
      <div className="issue-queue-rows">
        <progress max={items.length} value={closed} aria-label={progress} />
        {batch?.repository && <label>
          <input type="checkbox" checked={batch.reviewsRequired !== false}
            onChange={event=>void act('issueBatchReviews',{batch:batch.batch,required:event.currentTarget.checked})}/>
          Require a separate review
        </label>}
        <ul>
          {items.map(item => {
            const number = item.url.split('/').at(-1)
            const state = item.closedAt ? 'Closed' : item.queueState ?? 'Waiting'
            return <li key={item.url}>
              <a href={item.url} onClick={event => { event.preventDefault(); void act('openEvidenceLink', { url: item.url }) }}>#{number}{item.queueTitle ? ` ${item.queueTitle}` : ''}</a>
              <span className="issue-queue-state" data-running={state === 'Running' || undefined}>{state}</span>
              <small>{item.queueDetail ?? 'Waiting for the next verified poll'}
                {item.queueObserved && <> · <time dateTime={new Date(item.queueObserved).toISOString()}>{displayTime(item.queueObserved)}</time></>}
              </small>
            </li>
          })}
        </ul>
      </div>
    </details>
    <div className="issue-queue-questions" role="group" aria-label={`Ask ${agent} about the queue`}>
      {queueQuestions.map(([label, question]) => <button key={label} type="button" onClick={() => ask(question)}>{label}</button>)}
    </div>
  </section>
}

export function IssueBatchCard({
  supervisor = false,
  openBuilders,
  items,
  events,
  pack,
  member,
  act,
  error,
  openChat,
  openTask,
}: {
  supervisor?: boolean
  openBuilders?: () => void
  items: Row[]
  events: Row[]
  pack: string
  member: string
  act: Action
  error: (message: string) => void
  openChat: (thread: string) => void
  openTask: (task: string) => void
}) {
  const closed = items.filter((item) => item.closedAt)
  const opened = items.filter((item) => item.pr && !item.closedAt)
  const blockers = items.filter((item) => item.blocker && !item.closedAt)
  const running = items.filter((item) => !item.pr && item.workerState === 'running')
  const queued = items.filter((item) => !item.closedAt && !item.blocker && !item.pr &&
    (!item.worker || item.workerState === 'queued'))
  const batch = items[0]
  return (
    <section
      className="pack-operations issue-batch-card"
      aria-label={supervisor ? 'Builds' : 'Issue backlog'}
    >
      <header>
        <strong>{supervisor ? 'Builds' : 'Issue backlog'}</strong>
        {!!closed.length && (
          <span className="pack-win">
            <Check size={15} />
            {closed.length} verified closed
          </span>
        )}
        {supervisor ? <small>{running.length} of {batch?.slots} building</small>
          : !!running.length && <small>{running.length} building</small>}
        {!!opened.length && <small>{opened.length} awaiting merge</small>}
        {!!queued.length && <small>{queued.length} queued</small>}
        {openBuilders && <Button onClick={openBuilders}>Open Builders</Button>}
      </header>
      {batch?.batchState === 'waiting_for_teammate' && batch.slots < 30 && (
        <div className="pack-operation-buttons">
          <Button onClick={() => void act('issueBatchParallel', { batch: batch.batch, slots: 30 })}>
            Build up to 30 at once
          </Button>
        </div>
      )}
      {!!(closed.length + opened.length) && (
        <ul className="pack-issue-wins">
          {[...closed, ...opened].map((item) => (
            <li key={item.url}>
              <ChatReply
                before={null}
                agentReply
                sharedOnly={false}
                initiallyExpanded
                text={
                  '[Issue #' +
                  item.url.split('/').at(-1) +
                  '](' +
                  item.url +
                  (item.closedAt ? ') closed' : ') has a PR') +
                  (item.pr ? ' · [PR](' + item.pr + ')' : '')
                }
                pack={pack}
                member={member}
                onError={error}
              />
            </li>
          ))}
        </ul>
      )}
      {!!blockers.length && (
        <div className="pack-operation-buttons">
          {blockers.map((item) => {
            const queued = active.includes(item.reviewState)
            if (supervisor && !queued && !item.pr && item.batchState!=='cancelled') return (
              <Button key={item.url} onClick={() => void act('issueBuildRetry',{batch:item.batch,issue:item.url})}>
                Retry #{item.url.split('/').at(-1)}
              </Button>
            )
            return (
              <Button
                key={item.url}
                onClick={async () => {
                  if (queued) {
                    openTask(item.reviewTask)
                    return
                  }
                  await act('issueBatchRecover', {
                    batch: item.batch,
                    issue: item.url,
                  })
                }}
              >
                {queued ? 'Triage review' : 'Have ' + item.lead + ' handle'} #
                {item.url.split('/').at(-1)}
              </Button>
            )
          })}
        </div>
      )}
      <details>
        <summary>Details</summary>
        {!supervisor && batch?.repository && batch.reviewsRequired !== false && (
          <fieldset>
            <legend>Required bot reviews for {batch.repository}</legend>
            {['Sentinel','Sentry'].map(bot=>(
              <label key={bot}>
                <input type="checkbox" checked={batch.reviewBots.includes(bot)}
                  onChange={event=>void act('issueBatchReviewBots',{batch:batch.batch,
                    bots:event.currentTarget.checked ? [...batch.reviewBots,bot] : batch.reviewBots.filter((name:string)=>name!==bot)})}/>
                {bot}{' '}
              </label>
            ))}
          </fieldset>
        )}
        <ul>
          {items.map((item) => (
            <li key={item.url}>
              <strong>#{item.url.split('/').at(-1)}</strong>
              {' · '}
              {item.closedAt
                ? 'Closed in GitHub'
                : item.mergeStatus || item.blocker ||
                  (item.workerState ?? 'Queued').replaceAll('_', ' ')}
              <div className="pack-operation-buttons">
                {item.worker && !supervisor && item.slots===1 && (
                  <Button onClick={() => openTask(item.worker)}>
                    Open task
                  </Button>
                )}
                {item.workerThread && !supervisor && item.slots===1 && (
                  <Button onClick={() => openChat(item.workerThread)}>
                    Open agent chat
                  </Button>
                )}
              </div>
              {item.workerReply && item.slots>1 && (
                <ChatReply before={null} agentReply sharedOnly={false} initiallyExpanded
                  text={item.workerReply} pack={pack} member={member} onError={error}/>
              )}
            </li>
          ))}
        </ul>
        {events
          .filter((e) => typeof e.body.text === 'string' &&
            !items.some(item=>item.slots>1 && item.worker===e.task && item.workerReply===e.body.text))
          .map((e) => (
            <div key={e.id} className="pack-operation-evidence">
              <ChatReply
                before={null}
                agentReply
                sharedOnly={false}
                text={e.body.text}
                initiallyExpanded
                pack={pack}
                member={member}
                onError={error}
              />
            </div>
          ))}
      </details>
    </section>
  )
}
