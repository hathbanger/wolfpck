import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, ArrowUpRight, Plus, X } from 'lucide-react'
import type { workshopFloor } from '../runtime/workshop/floor'
import { api } from './cards'
import { crewKindLabels, dayHeading, forLine, groupByDay } from './agent-apps/crew-feed-format'
import { startVisibleRefresh } from './visible-interval'
import { floorHeadline, floorSummary, sinceLabel, stationDuty, toolFor, toolPaths, type Tool } from './workshop-tools'
import './workshop-floor.css'

type Floor = ReturnType<typeof workshopFloor>
type Member = Floor['crew'][number]
type Job = Floor['jobs'][number]

const pageSize = 24
const readEvery = 2500
const jobState: Record<Job['state'], string> = { 'needs you': 'Needs you', working: 'Working', waiting: 'Waiting' }

function ToolShape({ tool, className }: { tool: Tool; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 48 96" aria-hidden="true">
      <path d={toolPaths[tool]} fillRule="evenodd" />
    </svg>
  )
}

function Peg({ member, open }: { member: Member; open: (thread: string) => void }) {
  const tool = toolFor(member.station)
  const duty = member.station ? stationDuty[member.station] : 'Helps where needed'
  return (
    <li className="floor-peg" data-out={member.working} data-helper={!member.station}>
      <button
        type="button"
        disabled={!member.thread}
        onClick={() => member.thread && open(member.thread)}
        aria-label={`Chat with ${member.name}. ${duty}. ${member.working ? 'Working now' : 'Free'}`}
      >
        <span className="floor-tool">
          <ToolShape tool={tool} className="floor-outline" />
          <ToolShape tool={tool} className="floor-solid" />
        </span>
        <strong>{member.name}</strong>
        <small>{duty}</small>
      </button>
    </li>
  )
}

function JobRow({ job, worker, open }: { job: Job; worker?: Member; open: (thread: string) => void }) {
  return (
    <li className="floor-job" data-state={job.state}>
      <button type="button" onClick={() => open(job.thread)}>
        <ToolShape tool={toolFor(worker?.station ?? null)} />
        <span className="floor-job-text">
          <strong>{job.title || 'Untitled job'}</strong>
          <small>
            {job.from ? (
              <>
                {job.from.agent ? `${job.from.agent} in ${job.from.pack}` : job.from.pack}{' '}
                <ArrowRight size={12} aria-label="to" />{' '}
              </>
            ) : null}
            {worker?.name ?? 'A former crew member'}
            {job.since ? ` · ${sinceLabel(job.since)}` : ''}
          </small>
        </span>
        <span className="floor-job-state">{jobState[job.state]}</span>
      </button>
    </li>
  )
}

function Sent({ item }: { item: Floor['sent']['items'][number] }) {
  const more = [
    item.why && ['What went wrong first', item.why],
    item.steps && ['What agents do now', item.steps],
    item.check && ['How the crew will know it worked', item.check],
  ].filter(Boolean) as [string, string][]
  const line = (
    <>
      <strong>{item.title}</strong>
      <small>
        {crewKindLabels[item.kind].label} · {forLine(item)}
      </small>
    </>
  )
  return (
    <li>
      <details>
        <summary>{line}</summary>
        <div className="floor-sent-more">
          <p>{item.what}</p>
          {more.map(([title, text]) => (
            <section key={title}>
              <h5>{title}</h5>
              <p>{text}</p>
            </section>
          ))}
          {item.link && (
            <a href={item.link} target="_blank" rel="noreferrer">
              {item.link.replace(/^https?:\/\/(www\.)?/, '')}
            </a>
          )}
        </div>
      </details>
    </li>
  )
}

export function WorkshopFloor({
  pack,
  alpha,
  dexter,
  news,
  go,
  chat,
}: {
  pack: string
  alpha?: string
  dexter?: string
  news: number
  go: (page: string) => void
  chat: (thread: string) => void
}) {
  const [floor, setFloor] = useState<Floor>()
  const [failed, setFailed] = useState(false)
  const [team, setTeam] = useState('')
  const [limit, setLimit] = useState(pageSize)
  const lastRead = useRef(-Infinity)
  useEffect(
    () =>
      startVisibleRefresh(
        async (isCurrent) => {
          const wait = lastRead.current + readEvery - performance.now()
          if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
          if (!isCurrent()) return
          lastRead.current = performance.now()
          try {
            const next = await api.command('workshopFloor', {
              pack,
              team,
              limit,
              offset: new Date().getTimezoneOffset(),
            })
            if (!isCurrent()) return
            setFloor(next)
            setFailed(false)
          } catch {
            if (isCurrent()) setFailed(true)
          }
        },
        10_000,
        { pack, refreshOnWake: true },
      ),
    [pack, team, limit],
  )
  const choose = (next: string) => {
    lastRead.current = -Infinity
    setTeam(next)
    setLimit(pageSize)
  }
  const crew = useMemo(() => new Map(floor?.crew.map((member) => [member.id, member])), [floor])
  if (!floor)
    return (
      <p className="floor-loading" role="status">
        {failed ? 'Couldn’t open the Workshop. Trying again…' : 'Opening the Workshop…'}
      </p>
    )

  const { jobs, counts, sent, paused } = floor
  const onBench = counts.working + counts.waiting + counts.needsYou
  const specialists = floor.crew.filter((member) => member.station)
  const helpers = floor.crew.filter((member) => !member.station)
  const places = Object.entries(sent.totals.packs).sort((a, b) => b[1] - a[1])
  const most = Math.max(1, ...places.map(([, total]) => total))
  return (
    <section className="workshop-floor" aria-label="Workshop">
      <header className="floor-board">
        <div className="floor-top">
          <div>
            <h2>{floorHeadline(floor.crew, paused)}</h2>
            <p role="status">
              {failed ? 'Reconnecting. This may be out of date.' : floorSummary(floor.crew, counts, paused)}
            </p>
          </div>
          <div className="floor-actions">
            {alpha && (
              <button type="button" className="floor-primary" onClick={() => chat(alpha)}>
                <Plus size={16} /> Bring in a job
              </button>
            )}
            {dexter && (
              <button
                type="button"
                aria-label="Improvements"
                aria-description={news > 0 ? `${news} new` : undefined}
                onClick={() => chat(dexter)}
              >
                Improvements{news > 0 && <b>{news > 99 ? '99+' : news} new</b>}
              </button>
            )}
          </div>
        </div>
        <ul className="floor-pegs" aria-label="Crew">
          {specialists.map((member) => (
            <Peg key={member.id} member={member} open={chat} />
          ))}
        </ul>
        {helpers.length > 0 && (
          <ul className="floor-pegs floor-helpers" aria-label="Helpers">
            {helpers.map((member) => (
              <Peg key={member.id} member={member} open={chat} />
            ))}
          </ul>
        )}
      </header>

      <section className="floor-bench" aria-label="On the bench">
        <h3>On the bench</h3>
        {jobs.length ? (
          <ul>
            {jobs.map((job) => (
              <JobRow key={job.id} job={job} worker={crew.get(job.member)} open={chat} />
            ))}
          </ul>
        ) : (
          <p className="floor-empty">
            The bench is clear. When an agent in any Pack gets stuck or finishes something worth learning from, the job
            lands here.
          </p>
        )}
        {onBench > jobs.length && (
          <button type="button" className="floor-link" onClick={() => go('Tasks')}>
            See all {onBench} jobs <ArrowUpRight size={14} />
          </button>
        )}
      </section>

      <div className="floor-out">
        <section aria-label="Sent back to your Packs">
          <header>
            <h3>{team ? `Sent to ${team}` : 'Sent back to your Packs'}</h3>
            {team && (
              <button type="button" className="floor-link" onClick={() => choose('')}>
                <X size={14} /> Show every Pack
              </button>
            )}
          </header>
          {sent.items.length ? (
            groupByDay(sent.items).map((group) => (
              <div className="floor-day" key={group.day}>
                <h4>{dayHeading(group.day)}</h4>
                <ul>
                  {group.items.map((item) => (
                    <Sent key={item.id} item={item} />
                  ))}
                </ul>
              </div>
            ))
          ) : (
            <p className="floor-empty">
              Nothing yet. Fixes, new habits and app updates show up here as the crew finishes them.
            </p>
          )}
          {sent.next !== null && limit < 200 && (
            <button
              type="button"
              className="floor-link"
              onClick={() => {
                lastRead.current = -Infinity
                setLimit((count) => Math.min(200, count + pageSize * 2))
              }}
            >
              Show older work
            </button>
          )}
        </section>
        {places.length > 0 && (
          <aside aria-label="Where it went">
            <h3>Where it went</h3>
            <ul className="floor-places">
              {places.map(([name, total]) => (
                <li key={name}>
                  <button type="button" aria-pressed={team === name} onClick={() => choose(team === name ? '' : name)}>
                    <span>{name}</span>
                    <b>{total.toLocaleString()}</b>
                    <i style={{ transform: `scaleX(${total / most})` }} />
                  </button>
                </li>
              ))}
            </ul>
          </aside>
        )}
      </div>
      <footer className="floor-footer">
        <button type="button" onClick={() => go('Tasks')}>
          Tasks
        </button>
        <button type="button" onClick={() => go('Routines')}>
          Routines
        </button>
        <button type="button" onClick={() => go('Network')}>
          Network
        </button>
        <button type="button" onClick={() => go('Toolkit')}>
          Toolkit
        </button>
      </footer>
    </section>
  )
}
