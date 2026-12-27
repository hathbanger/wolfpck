import type { LiveBlockView } from '../runtime/live-message-blocks'
import { useState } from 'react'
import { Button } from './Button'
import { ChatReply } from './ChatReply'
import type { Row } from './cards'

type Action = (name: string, args: Row) => Promise<any>
const labels: Record<string, string> = {
  queued: 'Queued',
  waiting: 'Waiting for change',
  working: 'In progress',
  needs_input: 'Needs input',
  succeeded: 'Completed',
  completed: 'Completed',
  running: 'In progress',
  blocked: 'Needs attention',
  stopped: 'Stopped',
}
function Blocks({ blocks }: { blocks?: LiveBlockView[] }) {
  return blocks?.map((block) => {
    switch (block.kind) {
      case 'text':
        return <p key={block.key}>{block.text}</p>
      case 'metric':
        return (
          <p key={block.key}>
            {block.label}: <strong>{block.value}</strong>
          </p>
        )
      case 'source':
        return (
          <p key={block.key}>
            {block.label}: <strong>{block.value}</strong>
            {block.verifiedAt && (
              <>
                {' '}
                · {block.stale ? 'Last verified' : 'Verified'}{' '}
                <time dateTime={new Date(block.verifiedAt).toISOString()}>
                  {new Date(block.verifiedAt).toLocaleString()}
                </time>
              </>
            )}
          </p>
        )
      case 'progress':
        return (
          <label key={block.key}>
            {block.label} <progress value={block.value} max={100} />{' '}
            {block.value}%
          </label>
        )
      case 'list':
        return (
          <div key={block.key}>
            <strong>{block.label}</strong>
            <ul>
              {block.items.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          </div>
        )
      case 'table':
        return (
          <table key={block.key}>
            <caption>{block.label}</caption>
            <thead>
              <tr>
                {block.columns.map((cell, i) => (
                  <th key={i} scope="col">
                    {cell}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <td key={j}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )
      case 'section':
        return (
          <details key={block.key}>
            <summary>{block.label}</summary>
            <Blocks blocks={block.blocks} />
          </details>
        )
    }
  })
}

export function LiveMessage({
  message,
  pack,
  act,
  openChat,
  fail,
}: {
  message: Row
  pack: string
  act: Action
  openChat: (thread: string) => void
  fail: (text: string) => void
}) {
  const [selected, setSelected] = useState<{
    revision: number
    id: string
    intent: string
  }>()
  const [sending, setSending] = useState(false)
  const body = message.body
  // An unsummarized task card repeats the start of its reply; anything else is the owner summary over it.
  const summarized = message.source?.startsWith('task/') && !!body.summary && !!body.details
    && body.summary !== body.details.slice(0, 4000)
  const workWatch = message.source?.startsWith('work-watch/') ? message.source.slice('work-watch/'.length) : null
  const canCheck = workWatch && ['waiting','blocked','queued'].includes(body.status)
  const chosen =
    selected &&
    (message.stableActions || selected.revision === message.revision) &&
    body.actions?.find(
      (item: Row) =>
        item.id === selected.id && JSON.stringify(item) === selected.intent,
    )
  return (
    <section className="pack-operations" aria-label={body.title}>
      <header>
        <strong>{body.title}</strong>
        <span role="status">{labels[body.status]}</span>
      </header>
      {body.summary && (
        <ChatReply
          text={body.summary}
          initiallyExpanded={false}
          before={null}
          agentReply
          pack={pack}
          member={message.author}
          sharedOnly={false}
          onError={fail}
        />
      )}
      <Blocks blocks={body.blocks} />
      {(canCheck || !!body.actions?.length) && (
        <div className="pack-operation-buttons">
          {canCheck && <Button disabled={sending} onClick={async () => {
            setSending(true)
            try {
              await act('workWatchCheckNow',{id:workWatch,thread:message.thread})
            } finally {
              setSending(false)
            }
          }}>Check now</Button>}
          {body.actions?.map((item: Row) => (
            <Button
              key={item.id}
              onClick={async () => {
                if (item.kind === 'open_evidence')
                  await act('openEvidenceLink', { url: item.url })
                else if (item.kind === 'refresh_source')
                  await act('liveMessageAction', {
                    id: message.id,
                    revision: message.revision,
                    actionId: item.id,
                  })
                else if (item.kind === 'open_chat') openChat(item.thread)
                else
                  setSelected({
                    revision: message.revision,
                    id: item.id,
                    intent: JSON.stringify(item),
                  })
              }}
            >
              {item.label}
            </Button>
          ))}
        </div>
      )}
      {message.deliveries?.map((receipt: Row) => (
        <p key={receipt.action} role="status">
          {body.actions.find((item: Row) => item.id === receipt.action)?.label}:{' '}
          {labels[receipt.state] ?? receipt.state}
        </p>
      ))}
      {chosen && (
        <div>
          <p>{chosen.instruction}</p>
          <Button
            disabled={sending}
            onClick={async () => {
              setSending(true)
              try {
                const receipt = await act('liveMessageAction', {
                  id: message.id,
                  revision: selected!.revision,
                  actionId: chosen.id,
                })
                if (receipt?.thread) openChat(receipt.thread)
                setSelected(undefined)
              } finally {
                setSending(false)
              }
            }}
          >
            Send to agent
          </Button>
          <Button onClick={() => setSelected(undefined)}>Cancel</Button>
        </div>
      )}
      {(body.details || body.rows?.length > 0) && (
        <details>
          <summary>{summarized ? 'Work record' : 'Details'}</summary>
          {body.rows?.length > 0 && (
            <dl>
              {body.rows.map((row: Row, index: number) => (
                <div key={index}>
                  <dt>{row.label}</dt>
                  <dd>{row.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {body.details && (
            <ChatReply
              text={body.details}
              initiallyExpanded
              before={null}
              agentReply
              pack={pack}
              member={message.author}
              sharedOnly={false}
              onError={fail}
            />
          )}
        </details>
      )}
    </section>
  )
}
