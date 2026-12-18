import type { ReactNode } from 'react'
import { BookOpen, Check, CircleAlert, Minus, ChevronRight } from 'lucide-react'
import type { Row } from '../cards'
import './skill-usage.css'

export function SkillUsage({ uses, feedback }: { uses: Row[]; feedback: (u: Row) => ReactNode }) {
  function entry(u: Row) {
    const name = u.name.replaceAll('-', ' ')
    const Icon = u.outcome === 'applied' ? Check : u.outcome === 'failed' ? CircleAlert : u.outcome === 'skipped' ? Minus : BookOpen
    const scope = ({global: 'All Packs', pack: 'Pack skill', agent: 'Agent skill'} as Record<string,string>)[u.scope] ?? u.scope
    const when = new Date(u.at)
    return <details key={u.id} className="usage-entry">
      <summary>
        <span className="usage-identity"><strong>{name.charAt(0).toUpperCase() + name.slice(1)}</strong><small>v{u.version}</small></span>
        <span className="usage-status" data-result={u.outcome}><Icon size={13} aria-hidden="true" />{u.outcome ? 'Reported ' + u.outcome : 'Loaded only'}</span>
        <span className="usage-meta">{[scope, u.packName, u.agentName].filter(Boolean).join(' · ')} · <time dateTime={when.toISOString()} title={when.toLocaleString()}>{when.toLocaleString(undefined, {month:'short', day:'numeric', hour:'numeric', minute:'2-digit'})}</time></span>
        <ChevronRight className="usage-chevron" size={15} aria-hidden="true" />
      </summary>
      <div className="usage-body"><strong>{u.outcome ? 'Agent report' : 'Load record'}</strong>
        <p>{u.detail || (u.outcome ? 'No additional notes.' : 'The agent opened this skill. No outcome has been reported.')}</p>
        {u.comparison && <p>Shared assignments, before → after: {u.comparison.before.calls} → {u.comparison.after.calls} calls · {u.comparison.before.failures} → {u.comparison.after.failures} failures</p>}
        {u.feedback.length > 0 && <strong>Feedback</strong>}{u.feedback.map((f: Row) => <blockquote key={f.at}>{f.detail}</blockquote>)}
        {feedback(u)}
      </div>
    </details>
  }
  return <section className="skill-usage" aria-label="Skill usage history"><h3><BookOpen size={18} aria-hidden="true" /> Skill usage history</h3>
    <p className="usage-intro">Skills agents opened and what they reported afterward.</p>
    {!uses.length && <p>No skills opened yet.</p>}
    {uses.slice(0, 3).map(entry)}
    {uses.length > 3 && <details className="usage-history"><summary>Earlier uses ({uses.length - 3})</summary>{uses.slice(3).map(entry)}</details>}
  </section>
}
