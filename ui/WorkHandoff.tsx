import { Fragment, useEffect, useState } from 'react'
import type { publicBrief } from '../runtime/work-handoffs'
import { api } from './cards'
import { ChatReply } from './ChatReply'

export function WorkHandoff({
  pack,
  thread,
  event,
}: {
  pack: string
  thread: string
  event: string
}) {
  const [open, setOpen] = useState(false)
  const [brief, setBrief] = useState<ReturnType<typeof publicBrief>>()
  const [error, setError] = useState(false)
  const [linkError, setLinkError] = useState('')
  useEffect(() => {
    if (!open) return
    let live = true
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      try {
        const value = await api.command('workHandoff', {
          pack,
          thread,
          id: event,
        })
        if (live) {
          setBrief(value)
          setError(false)
        }
      } catch {
        if (live) {
          setBrief(undefined)
          setError(true)
        }
      }
      if (live) timer = setTimeout(refresh, 3000)
    }
    void refresh()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [pack, thread, event, open])
  return (
    <details
      className="work-handoff"
      onToggle={(e) => {
        setOpen(e.currentTarget.open)
        if (!e.currentTarget.open) setBrief(undefined)
      }}
    >
      <summary>Handoff details</summary>
      {open &&
        (brief ? (
          <dl>
            <dt>What a useful reply covers</dt>
            <dd>{brief.criteria}</dd>
            {([['Attached reply', brief.attachedReply], ['Handoff context', brief.contextReply]] as const).map(([label, reply]) =>
              reply !== undefined && <Fragment key={label}>
                <dt>{label}</dt>
                <dd>
                  {reply ? (
                    <ChatReply text={reply.text} before={null} agentReply={false}
                      initiallyExpanded pack={pack} sharedOnly onError={setLinkError} />
                  ) : 'This reply is no longer available.'}
                </dd>
              </Fragment>
            )}
            {linkError && <dd role="status">{linkError}</dd>}
            <dt>Already checked</dt>
            <dd>
              {brief.attempts.join(' · ') ||
                'No earlier shared checks recorded.'}
            </dd>
            {brief.evidence.length > 0 && (
              <>
                <dt>Shared evidence</dt>
                <dd>
                  {brief.evidence.map((item) => (
                    <div key={item.id}>
                      <strong>{item.title}</strong>{' '}
                      <small title={item.revision}>
                        ·{' '}
                        {item.id.startsWith('memory/')
                          ? 'v' + item.revision
                          : item.revision.slice(0, 8)}
                      </small>
                      {item.excerpt && <div>{item.excerpt}</div>}
                    </div>
                  ))}
                </dd>
              </>
            )}
          </dl>
        ) : (
          <p role="status">
            {error ? 'This handoff is unavailable.' : 'Opening handoff…'}
          </p>
        ))}
    </details>
  )
}
