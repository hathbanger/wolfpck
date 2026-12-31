import { useEffect, useState } from 'react'
import { ChevronRight, Medal, RefreshCw } from 'lucide-react'
import { focusLabels, verdictLabels } from '../runtime/reply-verdicts'
import type { EvidencePoints } from '../runtime/workshop/evidence-points'
import { api } from './api'
import './workshop-evidence.css'

type Wolf = EvidencePoints['wolves'][number]
const count = (n: number, s: string) => n + ' ' + s + (n === 1 ? '' : 's')
const key = (w: Wolf) => w.source + '/' + w.id

function Recent({ wolf }: { wolf: Wolf }) {
  if (!wolf.jobs) return <p className="shop-footnote">No linked ratings or checks for {wolf.name} yet.</p>
  return (
    <>
      <p className="shop-footnote">
        {count(wolf.jobs, 'job')} · {wolf.checks} with a check ({wolf.unconfirmed} unconfirmed) ·{' '}
        {count(wolf.comparisons, 'comparison')} · {wolf.issues} flagged by reviewers
      </p>
      <ul aria-label="Recent evidence grades">
        {wolf.recent.map((item, index) => {
          const labels = [
            item.review && verdictLabels[item.review],
            item.focus && focusLabels[item.focus],
            item.review === 'nailed' && item.reportedIssue && 'Also flagged',
            item.proof === 'blocked' ? 'Unconfirmed' : item.proof && 'Checked by wolf',
            item.attempted && 'Attempt linked',
            item.comparison && 'Measured comparison',
          ].filter(Boolean)
          return (
            <li key={index}>
              <b aria-label={'Evidence grade ' + item.grade}>{item.grade}</b>
              <span>{labels.join(' · ')}</span>
              <small>{new Date(item.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</small>
            </li>
          )
        })}
      </ul>
    </>
  )
}

function Points({ data, review }: { data: EvidencePoints; review: (key: string) => void }) {
  const [selected, select] = useState('')
  const [expanded, expand] = useState(false)
  const { wolves, days, dailyLimit } = data
  const wolf = wolves.find((w) => key(w) === selected)
  const rows = wolf ? [wolf] : wolves
  const sum = (
    field: 'wolf' | 'review' | 'paired' | 'rated' | 'detailed' | 'jobs' | 'issues' | 'changes' | 'unconfirmed',
  ) => rows.reduce((n, r) => n + r[field], 0)
  const rated = sum('rated'),
    detailed = sum('detailed'),
    paired = sum('paired'),
    jobs = sum('jobs')
  const missing = rated - detailed
  return (
    <>
      <div className="shop-row">
        <small>Last {days} days</small>
        <select aria-label="Evidence by wolf" value={wolf ? selected : ''} onChange={(e) => select(e.target.value)}>
          <option value="">All wolves</option>
          {wolves.map((w) => (
            <option key={key(w)} value={key(w)}>
              {w.pack} · {w.name}
            </option>
          ))}
        </select>
      </div>
      <dl>
        <div>
          <dt>Wolf XP</dt>
          <dd>{sum('wolf')}</dd>
          <small>{count(jobs - rated + paired, 'job')} with evidence</small>
        </div>
        <div>
          <dt>Review XP</dt>
          <dd>{sum('review')}</dd>
          <small>{rated ? detailed + ' of ' + rated + ' with a reason' : 'No rated jobs yet'}</small>
        </div>
        <div>
          <dt>Paired</dt>
          <dd>{paired}</dd>
          <small>Check and rating</small>
        </div>
      </dl>
      {sum('changes') > 0 && (
        <p className="shop-footnote">Review XP includes {sum('changes')} from Blueprint ratings.</p>
      )}
      <p className="xp-next">
        {missing ? (
          <>
            Help explain {count(missing, 'rating')}. Choose <b>Add why</b> beside a rated reply for 2 more review XP per
            job.
          </>
        ) : !rated ? (
          <>
            In chat, choose <b>Feedback</b> on a reply for 1 review XP. Choose <b>Add why</b> for 2 more.
          </>
        ) : (
          <>
            Every rated job has a reason.{' '}
            {jobs > rated ? 'Rate a checked result to pair both sides.' : 'Keep rating real results, including misses.'}
          </>
        )}
      </p>
      {wolf ? (
        <>
          <Recent wolf={wolf} />
          <button type="button" className="shop-plain" onClick={() => review(key(wolf))}>
            Rate recent replies from {wolf.name}
          </button>
        </>
      ) : (
        <p className="shop-footnote">
          {sum('unconfirmed')} unconfirmed · {sum('issues')} flagged by reviewers · Choose a wolf to see grades.
        </p>
      )}
      <button type="button" className="shop-link" aria-expanded={expanded} onClick={() => expand(!expanded)}>
        <ChevronRight size={14} aria-hidden />
        How grades and XP work
      </button>
      {expanded && (
        <div className="xp-rules">
          <p>
            <b>Grades measure evidence.</b> A well-documented miss can earn A+. XP never changes a wolf’s instructions.
          </p>
          <p>
            <b>Review XP</b> is shared across admin ratings. Each job earns 1 for a linked rating and 2 more for a
            reason, whatever the verdict. Each rated Blueprint edit adds 1 separately.
          </p>
          <p>
            <b>Wolf XP</b> rewards evidence. A check backed by a recorded read earns 1, even if unconfirmed. A linked
            attempt followed by a read or a measured two-model comparison earns 3 total. A wolf’s own check counts
            separately from a review.
          </p>
          <p>
            <b>A+</b> for 6 points, <b>A</b> for 4, <b>B</b> for 2–3, <b>C</b> for 1. Each job counts once per wolf.
            Only the best {dailyLimit} jobs per wolf per UTC day earn wolf XP. The totals include all checks.
          </p>
          <p>
            Totals follow the date of the work. Editing, removing or hiding feedback can lower them. Repeated misses can
            become tests in Therapy.
          </p>
        </div>
      )}
    </>
  )
}

export function WorkshopEvidence({
  pack,
  days,
  review,
}: {
  pack: string
  days: number
  review: (key: string) => void
}) {
  const [data, setData] = useState<EvidencePoints>()
  const [error, setError] = useState(false)
  const [refresh, reload] = useState(0)
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let current = true
    setLoading(true)
    setError(false)
    void api
      .command('workshopEvidence', { pack, days })
      .then((result: EvidencePoints) => {
        if (current) setData(result)
      })
      .catch(() => {
        if (current) setError(true)
      })
      .finally(() => {
        if (current) setLoading(false)
      })
    return () => {
      current = false
    }
  }, [pack, days, refresh])
  return (
    <section className="shop-panel shop-evidence" aria-label="Evidence XP">
      <div className="shop-row">
        <h2>
          <Medal size={18} aria-hidden /> Evidence XP
        </h2>
        <button type="button" className="shop-link" onClick={() => reload((n) => n + 1)} disabled={loading}>
          <RefreshCw size={13} aria-hidden />
          {loading ? 'Loading…' : 'Refresh evidence'}
        </button>
      </div>
      {error ? (
        <p role="status">Couldn’t load evidence. Try refreshing.</p>
      ) : (
        data && <Points data={data} review={review} />
      )}
    </section>
  )
}
