import {
  ArrowRight,
  ArrowDownRight,
  ArrowUpRight,
  Check,
  ChevronRight,
  CircleHelp,
  Activity,
  MessageSquareText,
  Sparkles,
  Star,
} from 'lucide-react'
import type { BlueprintProfile, BlueprintWolf } from '../runtime/workshop/blueprint'
import { Face } from './Chrome'
import { keyOf, upgrades, workState, type Upgrade } from './wolf-tuner'
import './workshop-wolf-grid.css'

type Props = { wolf: BlueprintWolf; stale: boolean }
function Status({ wolf, stale }: Props) {
  const a = wolf.activity
  const state = workState(a, stale)
  return (
    <span className="wt-status" data-state={state.tone}>
      <i />
      {state.label}
    </span>
  )
}
const fmt = (n: number) => n.toLocaleString()
const labels = { better: 'Better', worse: 'Worse', same: 'Same' }
function Metrics({ wolf }: { wolf: BlueprintWolf }) {
  const a = wolf.activity
  const delta = a.completed - a.previous
  const peak = Math.max(1, ...a.daily)
  const series = 'Completed per day, oldest first. ' + a.daily.join(', ') + '. Previous week ' + a.previous + '.'
  return (
    <>
      <div className="wt-chart">
        <div>
          <small>Jobs completed</small>
          <span>
            <b>{fmt(a.completed)}</b>
            {(a.completed > 0 || a.previous > 0) && (
              <span className="wt-trend" title={'Previous week · ' + a.previous}>
                {delta > 0 ? <ArrowUpRight size={14} /> : delta < 0 ? <ArrowDownRight size={14} /> : null}
                {delta > 0 ? '+' : ''}
                {fmt(delta)}
              </span>
            )}
          </span>
        </div>
        <div className="wt-bars" role="img" aria-label={series} title={series}>
          {a.daily.map((v, i) => (
            <i key={i} style={{ height: v ? Math.max(9, (100 * v) / peak) + '%' : 2 }} data-empty={!v} />
          ))}
        </div>
      </div>
      <div className="wt-counts">
        <span>
          <Activity size={14} />
          {a.stopped} stopped
        </span>
        <span>
          <Star size={14} />
          {a.rated ? fmt(a.positive) + '/' + fmt(a.rated) + ' nailed it' : 'No ratings'}
        </span>
      </div>
    </>
  )
}
export function WolfGrid({
  wolves,
  stale,
  onSelect,
  selected,
}: {
  selected: string
  wolves: BlueprintWolf[]
  stale: boolean
  onSelect: (w: BlueprintWolf) => void
}) {
  if (!wolves.length) return <p className="wt-empty">No matching wolves. Change the search or filters.</p>
  return (
    <div className="wt-grid" role="group" aria-label="All matching wolves">
      {wolves.map((w) => {
        const idea = upgrades(w)[0]
        const role = w.oracle ? 'Oracle' : w.session ? 'Session' : w.alpha ? 'Alpha' : w.second ? 'Second' : ''
        return (
          <button className="wt-card" data-current={selected === keyOf(w)} key={keyOf(w)} onClick={() => onSelect(w)}>
            <div className="wt-who">
              <Face agent={w} />
              <div title={w.name + ' · ' + w.packName}>
                <strong>{w.name}</strong>
                <small>
                  {w.packName}
                  {role ? ' · ' + role : ''}
                </small>
              </div>
              <Status wolf={w} stale={stale} />
            </div>
            <Metrics wolf={w} />
            <div className="wt-upgrade" data-active={!!idea}>
              {idea ? <Sparkles size={15} /> : w.review ? <Check size={15} /> : <MessageSquareText size={15} />}
              <span>
                {idea?.title ??
                  (w.review
                    ? 'Last edit · ' + labels[w.review]
                    : w.edited
                      ? 'Review last edit'
                      : w.activity.rated
                        ? 'View feedback'
                        : 'View blueprint')}
              </span>
              <ChevronRight size={15} />
            </div>
          </button>
        )
      })}
    </div>
  )
}
export function WolfPulse({ wolf, stale }: Props) {
  const a = wolf.activity
  return (
    <div className="wt-pulse">
      <div className="bp-line">
        <strong>Last 7 days</strong>
        <Status wolf={wolf} stale={stale} />
      </div>
      <Metrics wolf={wolf} />
      {!stale && (
        <small>
          Now · {a.running} running · {a.queued} queued · {a.input} awaiting input · {a.waiting} waiting · {a.paused}{' '}
          paused
        </small>
      )}
    </div>
  )
}
export function UpgradeList({
  wolf,
  profile,
  choose,
}: {
  wolf: BlueprintWolf
  profile: BlueprintProfile
  choose: (idea: Upgrade) => void
}) {
  const list = upgrades(wolf, profile)
  return (
    <div className="wt-tips">
      <h3>
        <Sparkles size={17} />
        Possible upgrades
      </h3>
      {!list.length && (
        <p className="bp-note">No clear change to suggest. Rate recent replies to highlight repeated problems.</p>
      )}
      {list.map((i) => (
        <article key={i.title}>
          <strong>{i.title}</strong>
          <p>{i.detail}</p>
          {i.rule && <blockquote>{i.rule}</blockquote>}
          <button type="button" className="wt-link" onClick={() => choose(i)}>
            {i.rule
              ? 'Preview trait'
              : i.target === 'directory'
                ? 'Edit directory'
                : i.target === 'role'
                  ? 'Review role'
                  : i.target === 'history'
                    ? 'Compare edits'
                    : 'Review replies'}
            <ArrowRight size={14} />
          </button>
        </article>
      ))}
    </div>
  )
}
export function TunerGuide() {
  return (
    <details className="wt-guide">
      <summary>
        <CircleHelp size={15} />
        How to read these numbers
      </summary>
      <p>
        Work status is a snapshot of open tasks. The bars show completed jobs for seven rolling 24-hour periods, oldest
        first. The change is the count compared with the previous seven days.
      </p>
      <p>
        Each job is a task owned by this wolf. Subtasks and routines can count separately. All recorded events must fall
        inside the week. Stopped totals include blocked, failed and interrupted jobs. Cancelled and ongoing jobs are
        excluded. Completion alone does not establish quality.
      </p>
      <p>
        “Nailed it” counts positive ratings among visible replies you rated, by reply date. Your rating of a saved edit
        stays separate. Suggestions are based on profile gaps, measured results or repeated feedback. Nothing is applied
        automatically.
      </p>
    </details>
  )
}
