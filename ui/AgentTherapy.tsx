import { useState, useEffect, useRef } from 'react'
import { ArrowRight, ArrowUp, Check, HeartHandshake, RotateCcw, X } from 'lucide-react'
import { api, type Row } from './cards'
import { Button } from './Button'
import { Dialog, Face } from './Chrome'
import './agent-interview.css'
import './agent-therapy.css'
import { BehaviorComparison, BehaviorProgress } from './BehaviorGuide'
import { rehearsalCallout } from './therapy-rehearsal'
import { ReviewReplyCase, type ReplyCase } from './ReplyCase'

type Rehearsal = { case: string; pass: boolean; failures: string[]; tools: string[]; reply?: string }
type Baseline = Rehearsal & { suggestion?: { prompt: string; failures: string[] }; repeat?: { before: Rehearsal; after: Rehearsal } }
type Proposal = { id: string; example?: string; voiceWord?:string; check?:string[]; cause: string | null; reason: string | null; diff: string; memoryDiff: string | null; passed: boolean; rehearsal: Rehearsal[]; before: Baseline | null }
type Session = {
  id: string; retried?:boolean; stale?:boolean; state: string; trigger: string; openedBy: string; summary: string | null
  incident: { note: string; runs: { request: string }[] }
  transcript: { speaker: string; text: string }[]
  proposal: Proposal | null
  cases: { id: string; prompt: string; expect: Record<string, unknown> }[]
  watch: { state: string; runs: { pass: boolean; failures: string[] }[] } | null
}
type Flag = { id: string; trigger: string; evidence: { quote?: string; tool?: string; denials?: number } }
type Version = { id: number; approved_by: string; reason: string; at: number }
type Board = { progress?:unknown; flags: Flag[]; sessions: Session[]; versions: Version[]; autoApply: boolean; feedback?: ReplyCase[] }

const triggerLabel: Record<string, string> = {
  habit_overload: 'Too many saved habits', habit_slipped: 'A habit needs attention',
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

export function AgentTherapy({ pack, agent, review, onResolved, expectedSession }: { pack: string; agent: Row; review?: () => void; onResolved?: (status: string) => void; expectedSession?:string }) {
  const [notice,setNotice] = useState('')
  const content = useRef<HTMLDivElement>(null)
  const close = () => { setOpen(false); setNotice(''); review?.() }
  const [open, setOpen] = useState(!!review)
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
  const refresh = async (resolved = !!notice) => {
    const data:Board = await api.command('therapyList', { pack, member: agent.id })
    const activeId = data.sessions.find(live)?.id
    if(expectedSession && (resolved ? !!activeId : activeId !== expectedSession)) {
      setBoard(null)
      throw new Error('That session has ended. Reopen Change behavior to see the current drafts.')
    }
    setBoard(data)
  }
  const load = () => run('loading', refresh)
  useEffect(() => { if(review) void load() }, [pack, agent.id, expectedSession])
  const act = (label: string, action: string, args: Record<string, unknown>) =>
    run(label, async () => {
      let resolved = !!notice
      content.current?.scrollTo(0,0)
      try {
        await api.command(action, { pack, ...args })
        if (label === 'turn') setMessage('')
        if (label === 'open') setNote('')
        if (label === 'rollback') setNotice('Previous settings restored')
        if (label === 'apply' || label === 'reject') {
          resolved = true
          const status = label === 'apply' ? 'Change applied' : 'Session closed'
          setNotice(status)
          onResolved?.(status)
        }
      } finally {
        await refresh(resolved)
      }
    })

  const current = board?.sessions.find(live)
  const callout = current?.proposal ? rehearsalCallout(current.proposal) : null
  const ownerSession = current?.openedBy === 'owner'
  const guided = ownerSession && current?.trigger === 'owner'
  const working = busy === 'turn' || busy === 'open' || busy === 'retry' || !!board?.progress
  const latest = current?.transcript.filter(m=>m.speaker==='agent').at(-1)?.text
  const history = board?.sessions.filter(s => !live(s)) ?? []
  const waiting = board?.sessions.filter(s => s.state === 'awaiting_owner').length ?? 0

  return (
    <>
      {!review && <button type="button" className="interview-entry" onClick={() => { setBoard(null); setOpen(true); void load() }}>
        <HeartHandshake size={18} />
        <span>
          <strong>Therapy for {agent.name}</strong>
          <small>Fix behavior from real runs, rehearse the fix, then apply it.</small>
        </span>
        <ArrowRight size={15} />
      </button>}
      {open && (
        <Dialog className="agent-interview agent-therapy" label={'Therapy for ' + agent.name} close={close}>
          <div className="interview-shell">
            <div className="interview-header">
              <Face agent={agent} />
              <div>
                <h2>Therapy for {agent.name}</h2>
                <small>{waiting ? `${waiting} fix waiting for you` : current ? 'Review a behavior change' : 'Sessions, fixes and history'}</small>
              </div>
              <button type="button" className="interview-close" aria-label="Close therapy" onClick={close}><X size={18} /></button>
            </div>
            <div className="interview-content" ref={content}>
              {error && <div className="interview-error" role="alert">{error}<button type="button" onClick={()=>void load()}>Refresh</button></div>}
              {notice && <div className="guide-status ready" role="status"><Check size={18}/><div><strong>{notice}</strong><p>{notice === 'Change applied' ? agent.name+' will use the saved changes on future runs. You can restore the previous version below.' : 'Your previous settings are still active.'}</p></div></div>}
              {working && <BehaviorProgress pack={pack} member={agent.id} name={agent.name} onIdle={board?.progress && !busy ? load : undefined}/>}
              {busy === 'loading' && !board && <p role="status">Loading therapy…</p>}
              {board && !working && (
                <>
                  {!current && !notice && !!board.feedback?.length && <section className="therapy-section">
                    <h3>Repeat feedback</h3>
                    {board.feedback.map(item=><ReviewReplyCase key={item.key} item={item} busy={!!busy}
                      open={args=>void act('open','therapyOpen',{member:agent.id,...args})}/>)}
                  </section>}
                  {current ? (
                    <section className="therapy-section">
                      {current.stale ? <div className="guide-status paused" role="status"><div><strong>{agent.name}’s settings changed</strong><p>This draft uses older instructions. Close this session and start a new one to test against the latest settings.</p></div></div> :
                        current.proposal ? <BehaviorComparison proposal={current.proposal} retried={!!current.retried} busy={!!busy}
                          onVoice={word=>void act('retry','therapyTurn',{session:current.id, retryProposal:current.proposal!.id, replaceVoiceWord:word, message:'Test the voice on an everyday example.'})}/> :
                        <h3>{latest ? agent.name+' needs your input' : 'Ready to begin'}</h3>}
                      {!current.proposal && latest && <p className="therapy-note">{latest}</p>}
                      <details open={!current.proposal && !latest}><summary>{stateLabel[current.state]} · {triggerLabel[current.trigger] ?? current.trigger}</summary><p className="therapy-note">{current.incident.note}</p></details>
                      {current.trigger==='reply_feedback' && <p>Ask for a fix below. The current settings must miss the check twice and the fix must pass twice. Only you can apply it.</p>}
                      {current.summary && <p><strong>Summary:</strong> {current.summary}</p>}
                      {current.proposal && (
                        <>
                          <h3>What would change</h3>
                          {current.proposal.reason && <p>{current.proposal.reason}</p>}
                          {current.proposal.diff && current.proposal.diff !== '(notebook changed)' && <Diff text={current.proposal.diff} />}
                          {current.proposal.memoryDiff && (
                            <details open><summary>Private notebook changes</summary><Diff text={current.proposal.memoryDiff} /></details>
                          )}
                          <details><summary>Test details · {current.proposal.rehearsal.filter(r=>r.pass).length} of {current.proposal.rehearsal.length} passed</summary>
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
                          </details>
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
                        <details>
                          <summary>Conversation ({current.transcript.length / 2} turns)</summary>
                          {current.transcript.map((t, i) => (
                            <div className={'interview-turn ' + (t.speaker === 'agent' ? 'agent' : 'owner')} key={i}>
                              <strong>{t.speaker === 'agent' ? agent.name : t.speaker === 'guide' ? 'Wolfpack' : ownerSession ? 'You' : current.trigger === 'chief_of_staff' ? 'Chief of Staff' : 'Pack Alpha'}</strong>
                              <p>{t.text}</p>
                            </div>
                          ))}
                        </details>
                      )}

                    </section>
                  ) : notice ? null : (
                    <section className="therapy-section">
                      <h3>Start a session</h3>
                      <p>Describe what went wrong and what you want instead. {agent.name} will look at its recent runs, find the cause and propose the smallest fix.</p>
                      <textarea rows={3} maxLength={1200} value={note} placeholder={`What should ${agent.name} handle differently?`} onChange={e => setNote(e.target.value)} />
                      <Button variant="default" disabled={!!busy || note.trim().length < 10}
                        onClick={() => void act('open', 'therapySend', { member: agent.id, message: note.trim(), guided: true })}>
                        Draft and test
                      </Button>
                    </section>
                  )}

                  {board.flags.length > 0 && (
                    <details key={current?.id ?? 'past'} className="therapy-flags">
                      <summary>Other things to review ({board.flags.length})</summary>
                      {board.flags.map(f => (
                        <div className="therapy-flag" key={f.id}>
                          <span><strong>{triggerLabel[f.trigger] ?? f.trigger}</strong>{' '}
                            {f.evidence.quote ? `“${f.evidence.quote}”` : f.evidence.tool ? `${f.evidence.tool} denied ${f.evidence.denials} times` : ''}</span>
                          <button type="button" disabled={!!busy} onClick={() => void act('dismiss', 'therapyList', { dismiss: [f.id] })}>Dismiss</button>
                        </div>
                      ))}
                    </details>
                  )}

                  {board.sessions.some(s => s.watch) && (
                    <section className="therapy-section">
                      <h3>Watching applied fixes</h3>
                      {board.sessions.filter(s => s.watch).slice(0, 5).map(s => (
                        <p key={s.id} className={'therapy-watch ' + s.watch!.state}>
                           {s.summary ?? s.incident.note} · {s.watch!.state === 'no_case' ? 'No live check for this change' : s.watch!.state === 'rolled_back' ? 'Restored previous settings' : !s.watch!.runs.length ? 'Waiting for matching work' : s.watch!.runs.filter(r=>r.pass).length+' of '+s.watch!.runs.length+' later runs passed'}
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

            </div>
            {notice && !current && <div className="interview-footer"><div className="interview-actions">
              {!expectedSession && <Button type="button" onClick={()=>setNotice('')}>Another change</Button>}
              <Button type="button" variant="default" onClick={close}>Done</Button>
            </div></div>}
            {current && !working && (
              <div className="interview-footer">
                <div className="interview-actions">
                  <Button type="button" disabled={!!busy} onClick={() => void act('reject', current.stale ? 'therapyClose' : 'therapyReject', { session: current.id, reason: current.stale ? 'Settings changed.' : 'Rejected by the owner.' })}>
                    {current.proposal && !current.stale ? 'Reject' : 'Close session'}
                  </Button>
                  {current.stale ? null : current.proposal?.passed ? (
                    <Button variant="default" disabled={!!busy} onClick={() => void act('apply', 'therapyApply', { session: current.id, proposal: current.proposal!.id })}>
                      {busy === 'apply' ? 'Applying…' : 'Apply fix'}
                    </Button>
                  ) : guided && current.proposal ? (
                    <Button variant="default" disabled={!!busy} onClick={() => void act('retry','therapyTurn',{session:current.id, retryProposal: current.proposal!.id, message:'Revise this draft and run the checks again.'})}>
                      Revise and retest
                    </Button>
                  ) : ownerSession && !latest ? (
                    <Button variant="default" disabled={!!busy} onClick={() => void act('turn','therapyTurn',{session:current.id,message:'Propose the smallest fix to the request and rehearse it.', guided:true})}>
                      Draft and test
                    </Button>
                  ) : null}
                </div>
                {ownerSession && !current.stale && (
                  <form className="interview-composer" onSubmit={e => {
                    e.preventDefault()
                    const text = message.trim()
                    if (text) void act('turn', 'therapyTurn', { session: current.id, message: text, guided: true })
                  }}>
                    <textarea rows={2} aria-label="Therapy message" placeholder={current.proposal ? 'Optional feedback for ' + agent.name + '…' : 'Message ' + agent.name + '…'} value={message} maxLength={3000}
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
