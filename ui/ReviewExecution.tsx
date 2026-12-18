import { useEffect, useState } from 'react'
import { Dialog } from './Chrome'
import { Button } from './Button'
import { api, type Row } from './cards'
import { message } from './agent-apps/useAgentApps'

export function ReviewExecution({
  pack,
  task,
  close,
  openWorkshop,
}: {
  pack: string
  task: string
  close: () => void
  openWorkshop: () => void
}) {
  const [preview, setPreview] = useState<Row | null>(null)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    api
      .command('reviewPreview', { pack, task })
      .then((result) => {
        if (live) setPreview(result)
      })
      .catch((e) => {
        if (live) setError(message(e))
      })
    return () => {
      live = false
    }
  }, [pack, task])
  async function submit() {
    if (!preview) return
    setBusy(true)
    setError('')
    try {
      await api.command('reviewSubmit', { pack, task, digest: preview.digest })
      setSent(true)
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  const s = preview?.snapshot
  return (
    <Dialog label="Review with Dexter" close={close} className="workshop-share">
      <h2>{sent ? 'Sent to Dexter' : 'Review with Dexter'}</h2>
      {sent ? (
        <p>Follow this review in Dexter’s Improvements inbox.</p>
      ) : s ? (
        <>
          <p>
            Share this completed assignment from {s.agentName} in {s.packName}{' '}
            with Dexter in Workshop.
          </p>
          <details>
            <summary>
              Shared evidence · {s.messages.length} messages · {s.calls.length}{' '}
              tool calls
            </summary>
            {s.messages.map((r: Row) => (
              <blockquote key={r.id}>{r.text}</blockquote>
            ))}
            {s.calls.map((r: Row) => (
              <div key={r.id}>
                {r.tool} · {r.outcome}
              </div>
            ))}
            <p>
              Elapsed time · {Math.round(s.metrics.elapsedMs / 1000)} seconds
            </p>
            <p>
              Effective skills ({s.catalogOrigin}) ·{' '}
              {s.catalog
                .map((k: Row) => k.name + ' v' + k.version)
                .join(', ') || 'None'}
            </p>
            {!!s.apps?.length && <p>Workshop miniapps in this assignment · {s.apps.map((a: Row) => a.title).join(', ')}</p>}
            {s.catalog.length > 0 && (
              <p>
                Dexter can inspect the listed skill revisions and their
                supporting files for this review.
              </p>
            )}
          </details>
        </>
      ) : (
        !error && <p>Loading the selected assignment…</p>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        {!sent && (
          <Button
            variant="default"
            onClick={submit}
            disabled={busy || !preview}
          >
            Submit to Dexter
          </Button>
        )}
        {(sent || error) && (
          <Button onClick={openWorkshop}>Open Workshop</Button>
        )}
        <Button onClick={close}>{sent ? 'Done' : 'Cancel'}</Button>
      </div>
    </Dialog>
  )
}
