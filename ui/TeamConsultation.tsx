import { ArrowUpRight, ChevronDown } from 'lucide-react'
import { Face } from './Chrome'
import type { Row } from './cards'

type Action = { label: string; run: () => void }
export type SpecialistContact = {
  id?: string
  agent?: Row
  thread?: string
  answer: boolean
  answerEvent?: string
  unavailable?: string
  delivered: boolean
  state?: string
  criteria?: string
  background?: boolean
  recovery?: Action
  followup?: Action
}

function status(peer: SpecialistContact) {
  if (peer.unavailable) return peer.unavailable
  if (peer.answer) return 'Replied'
  if (peer.state === 'running') return 'Working'
  if (peer.state === 'waiting_for_input' || peer.state === 'waiting_for_approval') return 'Needs a decision'
  if (peer.state === 'waiting_for_teammate') return 'Waiting for teammate'
  if (peer.state === 'blocked' || peer.state === 'interrupted') return 'Blocked'
  if (peer.state === 'cancelled') return 'Stopped'
  if (peer.state === 'completed') return 'Reply unconfirmed'
  return peer.delivered ? 'Received · Queued' : 'Sending'
}

export function TeamConsultation({ peers, open, id, aliases = [], errors = [] }: {
  peers: SpecialistContact[]
  open: (thread: string, event?: string) => void
  id?: string
  aliases?: string[]
  errors?: string[]
}) {
  const people = [...new Map(peers.map(peer => [peer.agent?.id, peer.agent])).values()]
  const labels = people.map(agent => agent?.name ?? 'Teammate')
  const replied = peers.filter(peer => peer.answer).length
  const needsRetry = peers.filter(peer => peer.recovery).length
  const working = peers.filter(peer => status(peer) === 'Working').length
  const counts = [
    peers.length > people.length ? peers.length + ' handoffs' : people.length > 1 ? people.length + ' teammates' : '',
    replied === peers.length ? (replied === 1 ? 'Replied' : replied + ' replies') : replied + '/' + peers.length + ' replies',
    working ? working + ' working' : '',
    needsRetry ? needsRetry + ' to retry' : '',
  ].filter(Boolean)
  return (
    <div className="team-consultation" id={id} role="group" aria-label="Specialist conversations">
      {aliases.map(alias => <span key={alias} id={alias} className="consult-anchor" aria-hidden="true" />)}
      <details className="consult-round">
        <summary>
          <span className="consult-avatars" aria-hidden="true">
            {people.slice(0,4).map((agent, i) => <Face key={agent?.id ?? i} agent={agent} />)}
          </span>
          <span className="consult-heading">
            <strong>{labels.length < 3 ? labels.join(' and ') : 'Team handoffs'}</strong>
            <span className="consult-counts">{counts.join(' · ')}</span>
          </span>
          <ChevronDown className="consult-chevron" size={15} aria-hidden="true" />
        </summary>
        <ul>
          {peers.map((peer, i) => {
            const name = peer.agent?.name ?? 'Teammate'
            const target = peer.thread
            return <li key={peer.id ?? peer.agent?.id ?? i}>
              {target ? <button onClick={() => open(target,peer.answerEvent)} aria-label={'Open conversation with ' + name}>{name} <ArrowUpRight size={13} aria-hidden="true" /></button> : <strong>{name}</strong>}
              <small>{peer.delivered && peer.state === 'running' ? 'Received · ' : ''}{status(peer)}{peer.background ? ' · Background' : ''}</small>
              {peer.criteria && <p>{peer.criteria}</p>}
              {(peer.recovery || peer.followup) && <div className="consult-actions">
                {[peer.recovery,peer.followup].map(action => action && <button key={action.label} onClick={action.run}>{action.label}</button>)}
              </div>}
            </li>
          })}
        </ul>
        {!!errors.length && <p className="consult-errors">{[...new Set(errors)].join(' ')}</p>}
      </details>
    </div>
  )
}
