import { useEffect, useRef, useState } from 'react'
import { api, type Row } from './cards'
import { Button } from './Button'
import { Dialog } from './Chrome'
import { displayTime } from './display-time'
import { EvidenceLink } from './EvidenceLink'
import type { Action, Listing, Overview } from './Routines'

function openLink(url: string) {
  void api.command('openEvidenceLink', { url }).catch(() => {})
}

function mergeText(pr: Row, paused: boolean) {
  if (pr.merge.enabled)
    return pr.merge.detail || (paused ? 'Waits until this Pack resumes.' : 'Merges once GitHub’s requirements are met.')
  if (pr.merge.detail) return pr.merge.detail
  return pr.draft ? 'Off. Turning it on marks this draft ready for review.' : 'Off. A person merges this one.'
}

export function WatchDetails({
  pack,
  item,
  act,
  busy,
  chat,
  paused,
  loaded,
}: {
  pack: string
  item: Listing
  act: Action
  busy: boolean
  chat: (thread: string) => void
  paused: boolean
  loaded: Overview
}) {
  const r = item.record
  const [pr, setPr] = useState<Row>()
  const [problem, setProblem] = useState('')
  const [approving, setApproving] = useState<Row>()
  useEffect(() => {
    let live = true
    api
      .command('packPullRequestWatches', { pack, expanded: r.id, only: true })
      .then((result) => {
        if (!live) return
        setPr(result.watches[0])
        setProblem('')
      })
      .catch(() => live && setProblem('Could not load this watch’s controls. Retrying shortly.'))
    return () => {
      live = false
    }
  }, [pack, r.id, loaded])
  const watching = r.status === 'watching'
  const stale = pr?.controlRevision !== r.controlRevision
  const control = { id: r.id, revision: r.controlRevision }
  const approval = pr?.observation?.approval
  const current =
    approving &&
    approval?.url === approving.url &&
    approval.attempt === approving.attempt &&
    pr?.mergeRevision === approving.revision
      ? pr
      : undefined
  return (
    <>
      <EvidenceLink
        pack={pack}
        url={r.url}
        open={() =>
          void api.command('openRepositoryLink', { url: r.url }).catch(() => setProblem('Could not open GitHub.'))
        }
      >
        Open on GitHub
      </EvidenceLink>
      <p>
        {r.summary}
        {r.checked ? ' · Checked ' + displayTime(r.checked) : ''}
      </p>
      {pr?.care && !item.past && <p>{pr.care.summary}</p>}
      {r.error && <p>{r.error}</p>}
      {problem && <p role="alert">{problem}</p>}
      {pr?.care && pr.merge && pr.mergeRevision && (
        <label className="watch-merge">
          <span>
            <strong>Merge when ready</strong>
            <small>
              Into {pr.merge.target ?? pr.base}. {mergeText(pr, paused)}
            </small>
          </span>
          <input
            type="checkbox"
            role="switch"
            aria-label={'Merge when ready for PR #' + pr.number}
            checked={pr.merge.enabled}
            disabled={busy || stale || (paused && !pr.merge.enabled)}
            onChange={() =>
              void act(
                'setPullRequestWatchMerge',
                { id: r.id, revision: pr.mergeRevision, enabled: !pr.merge.enabled },
                pr.merge.enabled ? 'Automatic merge is off.' : 'Automatic merge is on.',
              )
            }
          />
        </label>
      )}
      {(approval || pr?.observation?.followUps?.length > 0) && (
        <div className="watch-follow-ups">
          {approval && (
            <Button
              disabled={busy || stale || approval.status === 'sent'}
              onClick={() => setApproving({ ...approval, revision: pr!.mergeRevision })}
            >
              {approval.status === 'sent' ? 'Sentinel run approved' : 'Review Sentinel run'}
            </Button>
          )}
          {pr?.observation?.followUps?.map((link: Row) => (
            <button type="button" key={link.url + link.label} onClick={() => openLink(link.url)}>
              {link.label} ↗
            </button>
          ))}
        </div>
      )}
      <div className="routine-actions">
        <Button onClick={() => chat(r.thread)}>Open chat</Button>
        {watching && (
          <Button disabled={busy} onClick={() => act('watchCheck', { id: r.id }, 'Check requested.')}>
            Check now
          </Button>
        )}
        {watching && pr && !pr.care && pr.state === 'OPEN' && r.controlRevision && (
          <Button
            disabled={busy}
            title="Fix failing checks, conflicts and review feedback on this pull request"
            onClick={() =>
              act('startPullRequestCare', control, item.record.name + ' now looks after this pull request.')
            }
          >
            Fix problems too
          </Button>
        )}
        {!item.past && r.controlRevision && (
          <Button
            disabled={busy}
            onClick={() =>
              act(
                'setPullRequestWatchPaused',
                { ...control, paused: watching },
                watching ? 'Watch paused.' + (pr?.merge?.enabled ? ' Automatic merge is off.' : '') : 'Watch resumed.',
              )
            }
          >
            {watching ? 'Pause' : 'Resume'}
          </Button>
        )}
        {!item.past && (
          <Button
            disabled={busy}
            onClick={() => act('watchStop', { id: r.id }, 'Watch stopped. You can find it in Past.')}
          >
            Stop watching
          </Button>
        )}
      </div>
      {approving && current && (
        <Dialog label="Sentinel run approval" close={() => setApproving(undefined)}>
          <div className="modal">
            <h2>Approve this Sentinel run?</h2>
            <p>
              Run #{approving.url.split('/').pop()} reviews PR #{current.number} at{' '}
              <code>{current.head.slice(0, 7)}</code> for {current.base}.
            </p>
            {approval.status === 'declined' && <p>GitHub declined approval from the connected account.</p>}
            <div className="routine-actions">
              <Button
                variant="default"
                disabled={busy}
                onClick={async () => {
                  await act(
                    'approvePullRequestRun',
                    {
                      id: r.id,
                      revision: approving.revision,
                      url: approving.url,
                      attempt: approving.attempt,
                    },
                    (result) => result.detail,
                  )
                  setApproving(undefined)
                }}
              >
                Approve this run
              </Button>
              <Button onClick={() => openLink(approving.url)}>View on GitHub</Button>
              <Button variant="ghost" onClick={() => setApproving(undefined)}>
                Close
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}

export function WatchPolling({ minutes, act, busy }: { minutes: number; act: Action; busy: boolean }) {
  return (
    <label className="watch-polling">
      Check pull requests agents look after
      <select
        value={minutes}
        disabled={busy}
        onChange={(e) =>
          void act('setPullRequestPolling', { minutes: Number(e.target.value) }, 'Check interval saved.')
        }
      >
        {[...new Set([1, 2, 5, 10, 15, 30, 60, minutes])]
          .sort((a, b) => a - b)
          .map((value) => (
            <option key={value} value={value}>
              {value === 1 ? 'Every minute' : 'Every ' + value + ' minutes'}
            </option>
          ))}
      </select>
    </label>
  )
}

export function AddPullRequest({
  agents,
  act,
  busy,
  saved,
}: {
  agents: Row[]
  act: Action
  busy: boolean
  saved: () => void
}) {
  const [watcher, setWatcher] = useState<string>(agents[0]?.id ?? '')
  const [target, setTarget] = useState('')
  const request = useRef(crypto.randomUUID())
  const name = agents.find((a) => a.id === watcher)?.name ?? 'agent'
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault()
        if (
          await act(
            'startPullRequestWatch',
            { watcher, target: target.trim(), requestId: request.current },
            (result) =>
              result.status === 'finished'
                ? 'That pull request is already closed. It is saved in Past.'
                : 'Pull request added. ' + result.watcher + ' looks after it.',
          )
        )
          saved()
      }}
    >
      <label>
        Agent
        <select
          value={watcher}
          onChange={(e) => {
            setWatcher(e.target.value)
            request.current = crypto.randomUUID()
          }}
        >
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Pull request
        <input
          value={target}
          maxLength={350}
          required
          placeholder="Paste a GitHub link or #number"
          onChange={(e) => {
            setTarget(e.target.value)
            request.current = crypto.randomUUID()
          }}
        />
      </label>
      <Button variant="default" disabled={busy || !watcher || !target.trim()}>
        Add to {name}
      </Button>
    </form>
  )
}
