import type { Row } from '../cards'
import { ArrowUpRight } from 'lucide-react'
import { Button } from '../Button'
import type { ShellState } from './useShell'
import type { ChatEventsState } from './chatEvents'
import type { TranscriptViewState } from './useTranscriptView'
import type { ActionsState } from './useActions'

export function reportCard({
  shell,
  view,
  actions,
  talk,
  e,
  inChat,
}: {
  shell: ShellState
  view: TranscriptViewState
  actions: ActionsState
  talk: ChatEventsState
  e: Row
  inChat: boolean
}) {
  const { data } = shell
  const { jumpToChatMessage } = view
  const { act } = actions
  const { events } = talk

  const r = data?.reports.find((r: Row) => r.id === e.body.id)
  const original =
    inChat &&
    events.find(
      (item) =>
        item.task === e.task && item.kind === 'text' && item.author === e.author && item.body.text === r?.content,
    )
  return (
    r && (
      <section className="card contribution">
        <h3>
          {r.status === 'proposed'
            ? 'Review contribution'
            : r.status === 'accepted'
              ? 'Contribution accepted'
              : 'Revision requested'}
        </h3>
        {original ? (
          <button className="original-message" onClick={() => jumpToChatMessage(original.id)}>
            View original message <ArrowUpRight size={12} />
          </button>
        ) : (
          <p>{r.content}</p>
        )}
        <small>Version {r.version.slice(0, 12)}</small>
        {r.status === 'proposed' && (
          <>
            <Button
              variant="default"
              onClick={() =>
                act('review', {
                  id: r.id,
                  version: r.version,
                  decision: 'accepted',
                })
              }
            >
              Accept contribution
            </Button>
            <form
              onSubmit={(ev) => {
                ev.preventDefault()
                void act('review', {
                  id: r.id,
                  version: r.version,
                  decision: 'revision',
                  feedback: new FormData(ev.currentTarget).get('feedback'),
                })
              }}
            >
              <label>
                Revision feedback
                <input name="feedback" required />
              </label>
              <Button>Request revision</Button>
            </form>
          </>
        )}
      </section>
    )
  )
}
