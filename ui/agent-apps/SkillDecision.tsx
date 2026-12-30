import type { Row } from '../cards'
import { Button } from '../Button'
export function Contents({ pkg }: { pkg: Row }) {
  return (
    <div className="skill-contents">
      <strong>SKILL.md</strong>
      <pre>{pkg.markdown}</pre>
      {pkg.files?.map((f: Row) => (
        <details key={f.path}>
          <summary>{f.path}</summary>
          <pre>{f.content}</pre>
        </details>
      ))}
    </div>
  )
}

export function SkillDecision({
  proposal: p,
  data,
  busy,
  act,
  submit,
  note,
  setNote,
  canary,
  setCanary,
}: {
  proposal: Row
  data: Row
  busy: boolean
  act: (fn: () => Promise<unknown>) => void
  submit: (args: Row) => Promise<unknown>
  note: string
  setNote: (value: string) => void
  canary: string
  setCanary: (value: string) => void
}) {
  const source = data.reviews.find((r: Row) => r.id === p.review)?.snapshot
  const records = [...(source?.messages ?? []), ...(source?.calls ?? [])]
  const decide = (decision: string) =>
    act(() =>
      submit({
        id: p.id,
        decision,
        note: note,
        ...(p.canary && decision === 'approve' && { canary: JSON.parse(canary || 'null') }),
      }),
    )
  return (
    <article>
      <small>
        {p.scope} skill · {p.packName} / {p.agent}
      </small>
      <h3>{p.name}</h3>
      <p>{p.problem}</p>
      {p.canary && (
        <details>
          <summary>Independent canary required</summary>
          <p>
            {p.canaryReceipt
              ? 'Gauge’s result reached Dexter.'
              : p.canaryState
                ? `Gauge evaluation: ${p.canaryState.replaceAll('_', ' ')}.`
                : 'Waiting for Gauge evaluation.'}{' '}
            Verify the paired fixture readbacks and rollback before attaching the reviewed receipt.
          </p>
          <pre>{JSON.stringify({ proposal: p.id, ...p.canary }, null, 2)}</pre>
          <label>
            Reviewed canary receipt JSON
            <textarea maxLength={8192} value={canary} onChange={(e) => setCanary(e.target.value)} />
          </label>
        </details>
      )}
      <h4>Expected benefit</h4>
      <p>{p.benefit}</p>
      <h4>Verification</h4>
      <p>{p.verification}</p>
      <details>
        <summary>Source evidence</summary>
        <small>Assignment {p.source}</small>
        {source?.nomination && <blockquote>{source.nomination.lesson}</blockquote>}
        {p.evidence.map((id: string) => {
          const r = records.find((r) => r.id === id)
          return <blockquote key={id}>{r?.text || [r?.tool, r?.outcome].join(' · ')}</blockquote>
        })}
      </details>
      <details>
        <summary>Proposed skill contents</summary>
        <Contents pkg={p.package} />
      </details>
      <label>
        Revision notes
        <textarea value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <div className="actions">
        <Button variant="default" disabled={busy} onClick={() => decide('approve')}>
          Approve skill
        </Button>
        <Button disabled={busy || !note.trim()} onClick={() => decide('changes')}>
          Request changes
        </Button>
        <Button disabled={busy} onClick={() => decide('reject')}>
          Reject
        </Button>
      </div>
    </article>
  )
}
