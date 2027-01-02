import { ChatReply } from '../ChatReply'
import { useChatSides } from '../SideSessions'
import { questPhase, sideLabel } from '../side-lines'
import type { Row } from '../cards'
import type { ShellState } from './useShell'
import type { ForwardingState } from './useForwarding'

export function QuestEntry({
  shell,
  event,
  actions,
}: {
  shell: ShellState
  event: Row
  actions: ForwardingState['messageActions']
}) {
  const listing = useChatSides()
  const side = listing?.sides.find((item) => item.id === event.body.side)
  const frame = { id: event.id, ...actions.props(event) }
  if (questPhase(event) === 'start') {
    const goal = side?.goal ?? String(event.body.text).replace(/^Started a side quest: /, '')
    const status = side?.ended || side?.externalBlocker ? sideLabel(side) : 'Started'
    return (
      <article {...frame} className="entry entry-outcome quest-status" title={goal}>
        Side quest · {status} — {goal}
      </article>
    )
  }
  const result = side?.chatReturn
  if (!result || result.id !== event.body.sideReturn)
    return listing && !side ? (
      <article {...frame} className="entry entry-outcome">
        <p className="message">{event.body.text}</p>
      </article>
    ) : null
  return (
    <article {...frame} className="entry entry-outcome quest-answer">
      <ChatReply
        text={result.text}
        pack={shell.pack}
        before={null}
        initiallyExpanded
        agentReply
        linkPreviews={false}
        sharedOnly={false}
        onError={shell.E}
      />
    </article>
  )
}
