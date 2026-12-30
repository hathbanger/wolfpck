import { useState } from 'react'
import { ArrowRight, ArrowUp, Check, HeartHandshake, RotateCcw, X } from 'lucide-react'
import { api, type Row } from './cards'
import { Button } from './Button'
import { Dialog, Face } from './Chrome'
import './agent-interview.css'
import './agent-therapy.css'
import { rehearsalCallout } from './therapy-rehearsal'
import { ReviewReplyCase, type ReplyCase } from './ReplyCase'

type Rehearsal = { case: string; pass: boolean; failures: string[]; tools: string[]; reply?: string }
type Baseline = Rehearsal & { suggestion?: { prompt: string; failures: string[] }; repeat?: { before: Rehearsal; after: Rehearsal } }
type Proposal = { id: string; cause: string | null; reason: string | null; diff: string; memoryDiff: string | null; passed: boolean; rehearsal: Rehearsal[]; before: Baseline | null }
type Session = {
  id: string; state: string; trigger: string; openedBy: string; summary: string | null
  incident: { note: string; runs: { request: string }[] }
  transcript: { speaker: string; text: string }[]
  proposal: Proposal | null
  cases: { id: string; prompt: string; expect: Record<string, unknown> }[]
  watch: { state: string; runs: { pass: boolean; failures: string[] }[] } | null
}
type Flag = { id: string; trigger: string; evidence: { quote?: string; tool?: string; denials?: number } }
type Version = { id: number; approved_by: string; reason: string; at: number }
type Board = { flags: Flag[]; sessions: Session[]; versions: Version[]; autoApply: boolean; feedback?: ReplyCase[] }

const triggerLabel: Record<string, string> = {
  reply_feedback: 'Repeat feedback',
  owner_correction: 'You corrected this agent', repeated_denials: 'Repeated tool denials', slipped: 'An earlier fix slipped', owner_handoff: 'You handed its stuck work to Workshop',
  owner: 'Opened by you', alpha: 'Opened by the Pack Alpha', chief_of_staff: 'Opened by the Chief of Staff',
}
const stateLabel: Record<string, string> = {
  open: 'In session', proposed: 'Fix proposed', awaiting_owner: 'Waiting for you', applied: 'Applied',
  rejected: 'Rejected', closed: 'Closed',
}
const live = (s: Session) => ['open', 'proposed', 'awaiting_owner'].includes(s.state)

function Diff({ text }: { text: string }) {
  return (
    <pre className="therapy-diff">
      {text.split('\n').map((line, i) => (
        <span key={i} className={line.startsWith('+ ') ? 'add' : line.startsWith('- ') ? 'del' : 'label'}>{line}{'\n'}</span>
      ))}
    </pre>
  )
}

function RehearsalResult({ label, result }: { label: string; result: Rehearsal }) {
  return (
    <li className={result.pass ? 'pass' : 'fail'}>
      {result.pass ? <Check size={13} /> : <X size={13} />}
      <span><strong>{label}</strong> {result.pass ? 'passes' : result.failures.join('; ')}
        {(result.tools.length > 0 || result.reply) && (
          <details><summary>Rehearsed plan</summary><p>{result.tools.join(' → ') || 'No tools'}</p>{result.reply && <p>“{result.reply}”</p>}</details>
        )}</span>
    </li>
  )
}

export function AgentTherapy({ pack, agent }: { pack: string; agent: Row }) {
  const [open, setOpen] = useState(false)
  const [board, setBoard] = useState<Board | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [message, setMessage] = useState('')

  async function run<T>(label: string, body: () => Promise<T>) {
    setBusy(label)
    setError('')
    try { return await body() } catch (e) { setError((e as Error).message) } finally { setBusy('') }
  }
  const load = () => run('loading', async () => setBoard(await api.command('therapyList', { pack, member: agent.id })))
  const act = (label: string, action: string, args: Record<string, unknown>) =>
    run(label, async () => { await api.command(action, { pack, ...args }); setBoard(await api.command('therapyList', { pack, member: agent.id })) })

  const current = board?.sessions.find(live)
  const callout = current?.proposal ? rehearsalCallout(current.proposal) : null
  const ownerSession = current?.openedBy === 'owner'
  const history = board?.sessions.filter(s => !live(s)) ?? []
  const waiting = board?.sessions.filter(s => s.state === 'awaiting_owner').length ?? 0

  return (
    <>
      <button type="button" className="interview-entry" onClick={() => { setOpen(true); void load() }}>
        <HeartHandshake size={18} />
        <span>
          <strong>Therapy for {agent.name}</strong>
          <small>Fix behavior from real runs, rehearse the fix, then apply it.</small>
        </span>
        <ArrowRight size={15} />
      </button>
      {open && (
        <Dialog className="agent-interview agent-therapy" label={'Therapy for ' + agent.name} close={() => setOpen(false)}>
          <div className="interview-shell">
            <div className="interview-header">
              <Face agent={agent} />
              <div>
                <h2>Therapy for {agent.name}</h2>
                <small>{waiting ? `${waiting} fix waiting for you` : 'Sessions, fixes and history'}</small>
              </div>
              <button type="button" className="interview-close" aria-label="Close therapy" onClick={() => setOpen(false)}><X size={18} /></button>
            </div>
            <div className="interview-content">
              {busy === 'loading' && !board && <p role="status">Loading therapy…</p>}
              {board && (
                <>
                  {!current && !!board.feedback?.length && <section className="therapy-section">
                    <h3>Repeat feedback</h3>
                    {board.feedback.map(item=><ReviewReplyCase key={item.key} item={item} busy={!!busy}
                      open={args=>void act('open','therapyOpen',{member:agent.id,...args})}/>)}
                  </section>}
                  {board.flags.length > 0 && (
                    <section className="therapy-section">
                      <h3>Flags</h3>
                      {board.flags.map(f => (
                        <div className="therapy-flag" key={f.id}>
                          <span><strong>{triggerLabel[f.trigger] ?? f.trigger}</strong>{' '}
                            {f.evidence.quote ? `“${f.evidence.quote}”` : f.evidence.tool ? `${f.evidence.tool} denied ${f.evidence.denials} times` : ''}</span>
                          <button type="button" disabled={!!busy} onClick={() => void act('dismiss', 'therapyList', { dismiss: [f.id] })}>Dismiss</button>
                        </div>
                      ))}
                    </section>
                  )}

                  {current ? (
                    <section className="therapy-section">
                      <h3>{stateLabel[current.state]} · {triggerLabel[current.trigger] ?? current.trigger}</h3>
                      <p className="therapy-note">{current.incident.note}</p>
                      {current.trigger==='reply_feedback' && <p>Ask for a fix below. The current settings must miss the check twice and the fix must pass twice. Only you can apply it.</p>}
                      {current.summary && <p><strong>Summary:</strong> {current.summary}</p>}
                      {current.proposal && (
                        <>
                          <p><strong>Cause:</strong> {current.proposal.cause ?? 'unclear'}{current.proposal.reason ? ` · ${current.proposal.reason}` : ''}</p>
                          <Diff text={current.proposal.diff} />
                          {current.proposal.memoryDiff && (
                            <details open><summary>Private notebook changes</summary><Diff text={current.proposal.memoryDiff} /></details>
                          )}
                          <ul className="therapy-rehearsal">
                            {current.proposal.before && <RehearsalResult label="Current instructions on the incident:" result={current.proposal.before} />}
                            {current.proposal.rehearsal.map((r, i) => <RehearsalResult key={r.case} label={`Fix on case ${i + 1}:`} result={r} />)}
                            {current.proposal.before?.repeat && <>
                              <RehearsalResult label="Current settings, second run" result={current.proposal.before.repeat.before} />
                              <RehearsalResult label="Fix, second run" result={current.proposal.before.repeat.after} />
                            </>}
                          </ul>
                          {callout && <p role="status">{callout.message}</p>}
                          {current.proposal.before?.pass && (callout?.suggestion ? (
                            <div>
                              <p><strong>Suggested rehearsal case:</strong> “{callout.suggestion.prompt}”</p>
                              <p>The baseline failed ({callout.suggestion.failures.join('; ')}); the fix passed the same check.</p>
                            </div>
                          ) : <p>No distinguishing case was verified. Try a variation of the incident that exposes the old behavior, then rehearse it against both settings.</p>)}
                        </>
                      )}
                      {current.cases.length > 0 && (
                        <details>
                          <summary>{current.cases.length} regression case{current.cases.length === 1 ? '' : 's'} from this session</summary>
                          {current.cases.map(c => (
                            <div key={c.id} className="therapy-case">
                              <p>{c.prompt}</p>
                              <pre>{JSON.stringify(c.expect, null, 1)}</pre>
                              <button type="button" disabled={!!busy} onClick={() => act('retiring', 'therapyCaseRetire', { session: current.id, case: c.id })}>Retire case</button>
                            </div>
                          ))}
                        </details>
                      )}
                      {current.transcript.length > 0 && (
                        <details open={ownerSession}>
                          <summary>Conversation ({current.transcript.length / 2} turns)</summary>
                          {current.transcript.map((t, i) => (
                            <div className={'interview-turn ' + (t.speaker === 'agent' ? 'agent' : 'owner')} key={i}>
                              <strong>{t.speaker === 'agent' ? agent.name : ownerSession ? 'You' : current.trigger === 'chief_of_staff' ? 'Chief of Staff' : 'Pack Alpha'}</strong>
                              <p>{t.text}</p>
                            </div>
                          ))}
                        </details>
                      )}
                      {busy === 'turn' && <p className="interview-pending" role="status">{agent.name} is reflecting and rehearsing…</p>}
                    </section>
                  ) : (
                    <section className="therapy-section">
                      <h3>Start a session</h3>
                      <p>Describe what went wrong and what you want instead. {agent.name} will look at its recent runs, find the cause and propose the smallest fix.</p>
                      <textarea rows={3} maxLength={1200} value={note} placeholder={`What should ${agent.name} handle differently?`} onChange={e => setNote(e.target.value)} />
                      <Button variant="default" disabled={!!busy || note.trim().length < 10}
                        onClick={() => void act('open', 'therapyOpen', { member: agent.id, note: note.trim(), ...(board.flags[0] ? { flag: board.flags[0].id } : {}) }).then(() => setNote(''))}>
                        Start session
                      </Button>
                    </section>
                  )}

                  {board.sessions.some(s => s.watch) && (
                    <section className="therapy-section">
                      <h3>Watching applied fixes</h3>
                      {board.sessions.filter(s => s.watch).slice(0, 5).map(s => (
                        <p key={s.id} className={'therapy-watch ' + s.watch!.state}>
                          {s.summary ?? s.incident.note}: {s.watch!.runs.filter(r => r.pass).length} of {s.watch!.runs.length} later runs follow it
                          {s.watch!.state === 'slipped' ? ' · slipped' : s.watch!.state === 'holding' ? ' · holding' : ''}
                        </p>
                      ))}
                    </section>
                  )}

                  <section className="therapy-section">
                    <h3>Instruction history</h3>
                    {board.versions.length === 0 && <p>No therapy changes yet.</p>}
                    {board.versions.map((v, i) => (
                      <div className="therapy-version" key={v.id}>
                        <span><strong>v{v.id}</strong> {v.reason} <small>· {v.approved_by} · {new Date(v.at).toLocaleString()}</small></span>
                        {i > 0 && (
                          <button type="button" disabled={!!busy} onClick={() => void act('rollback', 'therapyRollback', { member: agent.id, version: v.id })}>
                            <RotateCcw size={12} /> Restore
                          </button>
                        )}
                      </div>
                    ))}
                    {history.length > 0 && <small>{history.length} past session{history.length === 1 ? '' : 's'}</small>}
                  </section>

                  <label className="therapy-auto">
                    <input type="checkbox" checked={board.autoApply} disabled={!!busy}
                      onChange={e => void act('settings', 'therapySettings', { autoApply: e.target.checked })} />
                    Auto-apply eligible fixes after rehearsal. Repeat feedback always needs your approval.
                  </label>
                </>
              )}
              {error && <div className="interview-error" role="alert">{error}</div>}
            </div>
            {current && (
              <div className="interview-footer">
                <div className="interview-actions">
                  <Button type="button" disabled={!!busy} onClick={() => void act('reject', 'therapyReject', { session: current.id, reason: 'Rejected by the owner.' })}>
                    {current.proposal ? 'Reject' : 'Close session'}
                  </Button>
                  {current.proposal && (
                    <Button variant="default" disabled={!!busy || !current.proposal.passed} onClick={() => void act('apply', 'therapyApply', { session: current.id, proposal: current.proposal!.id })}>
                      {busy === 'apply' ? 'Applying…' : current.proposal.passed ? 'Apply fix' : 'Fails rehearsal'}
                    </Button>
                  )}
                </div>
                {ownerSession && (
                  <form className="interview-composer" onSubmit={e => {
                    e.preventDefault()
                    const text = message.trim()
                    if (text) void act('turn', 'therapyTurn', { session: current.id, message: text }).then(() => setMessage(''))
                  }}>
                    <textarea rows={2} aria-label="Therapy message" placeholder={'Message ' + agent.name + '…'} value={message} maxLength={3000}
                      disabled={!!busy} onChange={e => setMessage(e.target.value)} />
                    <Button variant="default" type="submit" aria-label="Send therapy message" disabled={!!busy || !message.trim()}><ArrowUp size={16} /></Button>
                  </form>
                )}
              </div>
            )}
          </div>
        </Dialog>
      )}
    </>
  )
}
