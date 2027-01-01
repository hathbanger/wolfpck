import { useEffect, useState } from 'react'
import { ArrowRight, MessageSquareText, X } from 'lucide-react'
import { api, type Row } from './cards'
import { AgentTherapy } from './AgentTherapy'
import { BehaviorProgress } from './BehaviorGuide'
import { namedAgents } from './behavior-change'
import { Button } from './Button'
import { Dialog, Face } from './Chrome'
import './agent-interview.css'
import './behavior-change.css'

type Delivery =
  | { state: 'sending' }
  | { state: 'resolved'; status: string }
  | { state: 'failed'; error: string }
  | { state: 'replied'; session: string; reply: string; proposal: { id: string; passed: boolean } | null }

type Draft = { id: string; member: string }

const atOnce = 4

export function BehaviorChange({ pack, agents }: { pack: string; agents: Row[] }) {
  const [open, setOpen] = useState(false)
  const [message, setMessage] = useState('')
  const [picked, setPicked] = useState<Record<string, boolean>>({})
  const [deliveries, setDeliveries] = useState<Record<string, Delivery>>({})
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [resume, setResume] = useState<Draft | null>(null)

  const named = new Set(namedAgents(message, agents))
  const chosen = agents.filter((agent) => picked[agent.id] ?? named.has(agent.id))
  const sent = agents.filter((agent) => deliveries[agent.id])
  const failed = sent.filter((agent) => deliveries[agent.id].state === 'failed')
  const sending = sent.some((agent) => deliveries[agent.id].state === 'sending')
  const composing = open && !sent.length && !resume
  useEffect(() => {
    if (!composing) return
    let active = true
    setDrafts([])
    void api
      .command('therapyList', { pack, draftsOnly: true })
      .then(({ drafts }) => {
        if (active) setDrafts(drafts ?? [])
      })
      .catch(() => {
        if (active) setDrafts([])
      })
    return () => {
      active = false
    }
  }, [composing, pack])

  async function send(recipients: Row[]) {
    const text = message.trim()
    const mark = (id: string, delivery: Delivery) => setDeliveries((all) => ({ ...all, [id]: delivery }))
    for (const agent of recipients) mark(agent.id, { state: 'sending' })
    const waiting = [...recipients]
    await Promise.all(
      Array.from({ length: Math.min(atOnce, waiting.length) }, async () => {
        for (let agent = waiting.shift(); agent; agent = waiting.shift()) {
          try {
            const { reply, proposal, session } = await api.command('therapySend', {
              pack,
              member: agent.id,
              message: text,
              guided: true,
            })
            mark(agent.id, { state: 'replied', reply, proposal, session })
          } catch (e) {
            mark(agent.id, { state: 'failed', error: (e as Error).message })
          }
        }
      }),
    )
  }

  function another() {
    setMessage('')
    setPicked({})
    setDeliveries({})
  }

  const single = sent.length === 1 ? deliveries[sent[0].id] : null
  const reviewing = resume ? agents.find((a) => a.id === resume.member) : single?.state === 'replied' ? sent[0] : null
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        <MessageSquareText size={13} /> Change behavior
      </button>
      {open && reviewing && (
        <AgentTherapy
          pack={pack}
          agent={reviewing}
          expectedSession={resume?.id ?? (single?.state === 'replied' ? single.session : undefined)}
          review={() => {
            setOpen(false)
            if (resume) setResume(null)
            else another()
          }}
        />
      )}
      {open && !reviewing && (
        <Dialog className="agent-interview behavior-change" label="Change behavior" close={() => setOpen(false)}>
          <div className="interview-shell">
            <div className="interview-header">
              <div>
                <h2>Change behavior</h2>
                <small>Each agent drafts and tests a change. You decide what to apply.</small>
              </div>
              <button type="button" className="interview-close" aria-label="Close" onClick={() => setOpen(false)}>
                <X size={18} />
              </button>
            </div>
            <div className="interview-content">
              {sent.length === 0 ? (
                <>
                  {drafts.map((d) => {
                    const agent = agents.find((a) => a.id === d.member)
                    return (
                      agent && (
                        <button className="interview-entry" type="button" key={d.id} onClick={() => setResume(d)}>
                          <Face agent={agent} />
                          <span>
                            <strong>Continue with {agent.name}</strong>
                            <small>Open the saved session</small>
                          </span>
                          <ArrowRight size={16} />
                        </button>
                      )
                    )
                  })}
                  <textarea
                    rows={4}
                    autoFocus
                    aria-label="What should change"
                    placeholder="What should they do differently?"
                    value={message}
                    maxLength={1200}
                    onChange={(e) => setMessage(e.target.value)}
                  />
                  <fieldset className="behavior-agents">
                    <legend>Send to</legend>
                    {agents.map((agent) => (
                      <label key={agent.id}>
                        <input
                          type="checkbox"
                          checked={picked[agent.id] ?? named.has(agent.id)}
                          onChange={(e) => {
                            const { checked } = e.target
                            setPicked((all) => ({ ...all, [agent.id]: checked }))
                          }}
                        />
                        <Face agent={agent} />
                        <span>{agent.name}</span>
                      </label>
                    ))}
                  </fieldset>
                  <small>Agents you name in the message are picked for you.</small>
                </>
              ) : (
                <>
                  <p className="behavior-message">{message.trim()}</p>
                  <ul className="behavior-replies">
                    {sent.map((agent) => {
                      const delivery = deliveries[agent.id]
                      return (
                        <li key={agent.id} aria-label={agent.name}>
                          <strong>{agent.name}</strong>
                          {delivery.state === 'sending' && (
                            <BehaviorProgress pack={pack} member={agent.id} name={agent.name} />
                          )}
                          {delivery.state === 'resolved' && <p role="status">{delivery.status}</p>}
                          {delivery.state === 'failed' && (
                            <p className="interview-error" role="alert">
                              {delivery.error}
                            </p>
                          )}
                          {delivery.state === 'replied' && (
                            <>
                              <p>{delivery.reply}</p>
                              <small>
                                {!delivery.proposal
                                  ? 'No fix proposed yet. Continue in Therapy.'
                                  : delivery.proposal.passed
                                    ? 'Fix passed rehearsal. Review it to apply.'
                                    : 'Fix proposed, but it has not passed rehearsal.'}
                              </small>
                              <AgentTherapy
                                pack={pack}
                                agent={agent}
                                expectedSession={delivery.session}
                                onResolved={(status) =>
                                  setDeliveries((all) => ({ ...all, [agent.id]: { state: 'resolved', status } }))
                                }
                              />
                            </>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                </>
              )}
            </div>
            <div className="interview-footer">
              <div className="interview-actions">
                {sent.length === 0 ? (
                  <Button
                    type="button"
                    variant="default"
                    disabled={message.trim().length < 10 || !chosen.length}
                    onClick={() => void send(chosen)}
                  >
                    {chosen.length > 1
                      ? `Send to ${chosen.length} agents`
                      : chosen.length
                        ? `Send to ${chosen[0].name}`
                        : 'Choose an agent'}
                  </Button>
                ) : (
                  <>
                    {failed.length > 0 && (
                      <Button type="button" disabled={sending} onClick={() => void send(failed)}>
                        Try again
                      </Button>
                    )}
                    <Button type="button" disabled={sending} onClick={another}>
                      New message
                    </Button>
                  </>
                )}
              </div>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}
