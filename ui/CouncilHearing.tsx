import { useRef, useState } from 'react'
import { Terminal } from 'lucide-react'
import { Dialog } from './Chrome'
import { Button } from './Button'
import { CopyInvitation } from './CopyInvitation'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Row } from './cards'

const rulingLabel: Record<string, string> = { settled: 'Settled', unproven: 'Unproven', unanswered: 'Not answered' }
const kindLabel: Record<string, string> = { blocker: 'Blocker', question: 'Question', finding: 'Disputed finding' }
const itemState = (d: Row) => (d.ruling ? d.ruling : d.answer ? 'answered' : 'open')

export function CouncilGuestSeat({ hearing }: { hearing: Row }) {
  return (
    <figure className="council-guest" data-state={hearing.status ? 'running' : 'idle'}>
      <span className="council-guest-face" aria-hidden="true">
        <Terminal size={30} />
      </span>
      <figcaption>
        <strong>{hearing.name}</strong>
        <small>Outside session</small>
      </figcaption>
      <p className="council-guest-status" role="status">
        {hearing.closing ? 'Finished. Waiting for the last rulings.' : hearing.status || (hearing.joined ? 'Joined' : 'Waiting for it to join…')}
      </p>
    </figure>
  )
}

export function CouncilDocket({ hearing, docket, members }: { hearing: Row; docket: Row[]; members: Row[] }) {
  const count = (state: string) => docket.filter((d) => itemState(d) === state).length
  return (
    <section className="card council-card council-docket" aria-label="Hearing docket" data-state={hearing.state}>
      <span className="eyebrow">
        {hearing.name} answers the council
        {hearing.state === 'closed' && ' · ended'}
      </span>
      <div className="council-docket-tally" role="status">
        <b data-ruling="settled">{count('settled')} settled</b>
        <b data-ruling="unproven">{count('unproven')} unproven</b>
        <b data-ruling="unanswered">{count('unanswered')} not answered</b>
        <span>
          {count('answered')} awaiting ruling · {count('open')} open
        </span>
      </div>
      {count('unproven') > 0 && <p className="council-docket-hint">Unproven means the evidence so far leaves the point open.</p>}
      <ol>
        {docket.map((d) => (
          <li key={d.id} data-state={itemState(d)}>
            <span className="council-docket-n">{d.n}</span>
            <div>
              <small>
                {kindLabel[d.kind]} · {members.find((m) => m.id === d.owner)?.name ?? 'Council'}
              </small>
              <p title={d.detail || undefined}>{d.title}</p>
              {d.reason && <q>{d.reason}</q>}
              {d.answer && (
                <details className="council-docket-answer">
                  <summary>Guest answer</summary>
                  <div>{d.answer}</div>
                </details>
              )}
            </div>
            <em>{d.ruling ? rulingLabel[d.ruling] : d.answer ? 'Ruling…' : 'Open'}</em>
          </li>
        ))}
      </ol>
    </section>
  )
}

export function CouncilAnswer({ body }: { body: Row }) {
  return (
    <div className="council-answer">
      {body.item && (
        <blockquote title={body.title}>
          <b>
            Item {body.item} · {kindLabel[body.kind] ?? 'Point'}
          </b>
          <span>{body.title}</span>
        </blockquote>
      )}
      <div className="markdown">
        <Markdown remarkPlugins={[remarkGfm]} skipHtml>
          {String(body.text)}
        </Markdown>
      </div>
    </div>
  )
}

export function CouncilRuling({ body }: { body: Row }) {
  return (
    <div className="council-position council-ruling" data-ruling={body.ruling}>
      <blockquote title={body.title}>
        <b>Item {body.item}</b>
        <span>{body.title}</span>
      </blockquote>
      <p>
        <em>{rulingLabel[body.ruling] ?? body.ruling}</em> {body.reason}
      </p>
    </div>
  )
}

export function CouncilHearingNote({ body }: { body: Row }) {
  return (
    <div className="council-sitting" role="separator">
      <span>
        {body.state === 'open'
          ? `${body.name} took a seat to answer ${body.items} open points`
          : `${body.name} left · ${body.settled} of ${body.items} points settled`}
      </span>
    </div>
  )
}

export function CouncilInvite({ invite, close, end }: { invite: Row; close: () => void; end: () => void }) {
  const invitationField = useRef<HTMLTextAreaElement>(null)
  const [where, setWhere] = useState<'local' | 'remote'>('local')
  const remote = invite.remote as { url: string; prompt: string } | null | undefined
  const text = where === 'remote' ? remote?.prompt : invite.prompt
  return (
    <Dialog label="Invite an outside session" close={close} className="council-invite-dialog">
      <div className="council-invite">
        <h2>Invite an outside session</h2>
        <div className="council-invite-where" role="tablist" aria-label="Where the agent runs">
          <button type="button" role="tab" aria-selected={where === 'local'} className={where === 'local' ? 'selected' : ''} onClick={() => setWhere('local')}>On this Mac</button>
          <button type="button" role="tab" aria-selected={where === 'remote'} className={where === 'remote' ? 'selected' : ''} onClick={() => setWhere('remote')}>Another computer</button>
        </div>
        {where === 'local' ? (
          <p>
            Paste this into any coding agent session on this computer, such as Claude Code in a terminal. It joins the room
            as <b>{invite.name}</b>, answers the council’s open points, and each member rules on its answers while you
            watch.
          </p>
        ) : remote ? (
          <p>
            Send this to a friend to paste into their agent, on any computer. It joins over HTTPS at <code>{remote.url}</code> as{' '}
            <b>{invite.name}</b>. The invitation includes a private token, so share it only with them.
          </p>
        ) : (
          <p>
            This Wolfpack has no public address yet. Start the server with a tunnel or Tailscale Funnel, then open the
            invitation again to get a link that works from other computers.
          </p>
        )}
        {text && <textarea ref={invitationField} readOnly value={text} rows={11} aria-label="Invitation to paste" onFocus={(e) => e.target.select()} />}
        <small>
          The session can read this council’s documents, report and room, and post answers. It cannot see anything else
          in Wolfpack, and the invitation stops working when the hearing ends.
        </small>
        <div className="council-invite-actions">
          {text && <CopyInvitation key={where} text={text} field={invitationField} />}
          <Button variant="ghost" onClick={end}>
            End hearing
          </Button>
          <Button variant="ghost" onClick={close}>
            Close
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
