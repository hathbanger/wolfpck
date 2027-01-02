import { StrictMode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Face } from './Chrome'
import type { Row } from './cards'
import { ChatReply } from './ChatReply'
import {
  CouncilAssessments,
  CouncilBar,
  CouncilBench,
  CouncilPosition,
  CouncilReport,
  CouncilSitting,
  CouncilTimeline,
  voice,
} from './Council'
import { CouncilAnswer, CouncilDocket, CouncilHearingNote, CouncilRuling } from './CouncilHearing'
import { CouncilVerdict } from './CouncilVerdict'
import { CouncilReadOnly } from './council-read-only'
import { displayTime } from './display-time'
import './style.css'
import './council.css'
import './council-watch.css'

const token =
  /^\/w\/([A-Za-z0-9_-]{43})\/?$/.exec(location.pathname)?.[1] ?? /^\/([A-Za-z0-9_-]{43})\/?$/.exec(location.pathname)?.[1]
const nothing = () => {}
const noAction = async () => false

type Link = 'connecting' | 'live' | 'polling' | 'gone'

function useWatch() {
  const [data, setData] = useState<Row>()
  const [link, setLink] = useState<Link>(token ? 'connecting' : 'gone')
  useEffect(() => {
    if (!token) return
    let stopped = false
    let poll: ReturnType<typeof setInterval> | undefined
    const read = async () => {
      const res = await fetch(`/w/${token}/state`, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' })
      if (res.status === 404) {
        if (!stopped) setLink('gone')
        return false
      }
      if (res.ok && !stopped) setData(await res.json())
      return res.ok
    }
    let failures = 0
    const stream = new EventSource(`/w/${token}/events`)
    stream.addEventListener('state', (e) => {
      failures = 0
      setData(JSON.parse((e as MessageEvent).data))
      setLink('live')
    })
    stream.onerror = () => {
      if (stream.readyState !== EventSource.CLOSED && ++failures < 3) return setLink('connecting')
      stream.close()
      void read().then((ok) => {
        if (!ok || stopped || poll) return
        setLink('polling')
        poll = setInterval(() => void read().then((still) => !still && clearInterval(poll)), 5_000)
      }).catch(() => setLink('connecting'))
    }
    void read().catch(nothing)
    return () => {
      stopped = true
      stream.close()
      clearInterval(poll)
    }
  }, [])
  return { data, link }
}

function Watch() {
  const { data, link } = useWatch()
  const [picked, pick] = useState('')
  const [verdict, setVerdict] = useState(false)
  const transcript = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const sittings: Row[] = data?.sittings ?? []
  const sitting = sittings.find((s) => s.id === picked) ?? sittings.at(-1)
  const view = useMemo(() => {
    if (!data || !sitting) return
    const members: Row[] = data.members.filter((m: Row) => m.council === sitting.id)
    const session: Row | undefined = data.sessions.filter((s: Row) => s.council === sitting.id).at(-1)
    const temperatures: Row[] = data.temperatures.filter((t: Row) => t.session === session?.id)
    const readings = [...new Map(temperatures.map((t) => [t.member, t.value])).values()] as number[]
    const hearing: Row | undefined = data.hearings.filter((h: Row) => h.session === session?.id).at(-1)
    const reports: Row[] = data.reports.filter((r: Row) => r.session === session?.id)
    return {
      members,
      session,
      temperatures,
      hearing,
      reports,
      murmurs: data.murmurs.filter((m: Row) => m.session === session?.id) as Row[],
      docket: data.docket.filter((d: Row) => d.hearing === hearing?.id) as Row[],
      assessments: data.assessments.filter((a: Row) => a.session === session?.id) as Row[],
      positions: data.positions.filter((x: Row) => x.session === session?.id) as Row[],
      posts: data.posts.filter((x: Row) => x.session === session?.id) as Row[],
      events: data.events.filter((e: Row) => e.thread === sitting.id) as Row[],
      temperature: readings.length ? Math.round(readings.reduce((a, b) => a + b, 0) / readings.length) : undefined,
    }
  }, [data, sitting?.id])
  const count = view?.events.length ?? 0
  useLayoutEffect(() => {
    const el = transcript.current
    if (el && follow.current) el.scrollTop = el.scrollHeight
  }, [count, sitting?.id, !!view])
  useEffect(() => {
    if (data?.name) document.title = data.name + ' · Wolfpack Council'
  }, [data?.name])

  if (link === 'gone')
    return (
      <section className="empty council-watch-gone" role="status">
        <Face brand />
        <h2>This watch link is no longer available</h2>
        <p>Ask the person who shared it for a new link.</p>
      </section>
    )
  if (!data || !sitting || !view) return <section className="empty" role="status">Opening council…</section>

  const agents: Row[] = data.agents
  const member = (id?: string | null) => agents.find((a) => a.id === id)
  const { members, session, temperatures, hearing, reports } = view
  const latest = reports.at(-1)
  return (
    <main>
      <header className="titlebar">
        <div className="pack-title">
          <Face brand /> Wolfpack Council
        </div>
        <h1 className="council-watch-name">
          {data.name}
          {sitting.title && <small> · {sitting.title}</small>}
        </h1>
        <div className="council-watch-link" role="status" data-link={link}>
          <i aria-hidden="true" />
          {link === 'live' ? 'Live' : link === 'polling' ? 'Updating' : 'Connecting…'} · read-only
        </div>
      </header>
      <CouncilBar
        agents={agents}
        members={members}
        artifacts={data.artifacts.filter((a: Row) => a.council === sitting.id)}
        council={sitting}
        sessions={sittings.map((s) => ({ ...s, phase: data.sessions.filter((x: Row) => x.council === s.id).at(-1)?.phase }))}
        openSession={pick}
        session={session}
        turns={data.turns.filter((t: Row) => t.session === session?.id)}
        murmurs={view.murmurs}
        latest={latest}
        verdict={() => setVerdict(true)}
        temperature={view.temperature}
        pack=""
        fail={nothing}
        hearing={hearing?.state === 'open' ? hearing : undefined}
        answered={view.docket.filter((d) => d.answer).length + ' of ' + view.docket.length + ' answered'}
        invite={nothing}
        assess={nothing}
        report={nothing}
        addIssue={noAction}
        newSession={noAction}
        seatDelegate={noAction}
      />
      <CouncilBench agents={agents} members={members} murmurs={view.murmurs} temperatures={temperatures}
        guest={hearing?.state === 'open' ? hearing : undefined} />
      {verdict && session && (
        <CouncilVerdict
          title={data.name + (sitting.title ? ' · ' + sitting.title : '')}
          objective={session.objective ?? ''}
          members={members}
          agents={agents}
          temperatures={temperatures}
          pack=""
          fail={nothing}
          assessments={view.assessments}
          positions={view.positions}
          posts={view.posts}
          report={latest && { ...latest, at: reports[0].at }}
          brief={data.briefs.find((b: Row) => b.report === latest?.id)}
          events={view.events}
          streams={[]}
          send={async () => {}}
          close={() => setVerdict(false)}
        />
      )}
      <div className="council-stage">
        {session && (
          <aside className="council-side" aria-label="Assessments">
            {hearing && <CouncilDocket hearing={hearing} docket={view.docket} members={members} />}
            <CouncilAssessments live={session.phase === 'assessing'} agents={agents} members={members} murmurs={view.murmurs}
              temperatures={temperatures} streams={[]} assessments={view.assessments} positions={view.positions} />
          </aside>
        )}
        <div
          className="transcript"
          ref={transcript}
          onScroll={(e) => {
            const el = e.currentTarget
            follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
          }}
        >
          {view.events.length === 0 && <p className="council-watch-quiet">The council has not started yet. This page updates on its own.</p>}
          {view.events.map((e) => {
            const who = member(e.author)
            const ownerBubble = e.author === 'owner' && ['text', 'upload'].includes(e.kind)
            return (
              <article
                key={e.id}
                id={e.id}
                data-owner-bubble={ownerBubble || undefined}
                title={ownerBubble ? displayTime(e.at) : undefined}
                className={'entry ' + (e.author === 'owner' ? 'mine ' : '') + (e.kind === 'text' && who ? 'council-voice ' : '') + 'entry-' + e.kind}
                style={who ? voice(who) : undefined}
              >
                <div className="by">
                  {who && <Face agent={who} />}
                  {e.author === 'owner' ? <span className="owner-name">Owner</span> : (who?.name ?? e.guest ?? 'Wolfpack')} <time>{displayTime(e.at)}</time>
                </div>
                {e.kind === 'council_assessments' ? (
                  <CouncilAssessments agents={agents} members={members} docked={e.body.session === session?.id}
                    assessments={data.assessments.filter((a: Row) => a.session === e.body.session)}
                    positions={data.positions.filter((x: Row) => x.session === e.body.session)}
                    temperatures={data.temperatures.filter((x: Row) => x.session === e.body.session)} />
                ) : e.kind === 'council_timeline' ? (
                  <CouncilTimeline agents={agents} members={members}
                    posts={data.posts.filter((x: Row) => x.session === e.body.session)}
                    temperatures={data.temperatures.filter((x: Row) => x.session === e.body.session)} />
                ) : e.kind === 'council_position' ? (
                  <CouncilPosition body={e.body} members={members} />
                ) : e.kind === 'council_answer' ? (
                  <CouncilAnswer body={e.body} />
                ) : e.kind === 'council_ruling' ? (
                  <CouncilRuling body={e.body} />
                ) : e.kind === 'council_hearing' ? (
                  <>
                    <CouncilHearingNote body={e.body} />
                    {e.body.state === 'open' && (
                      <div className="council-docket-inline">
                        <CouncilDocket hearing={data.hearings.find((x: Row) => x.id === e.body.hearing) ?? e.body}
                          docket={data.docket.filter((x: Row) => x.hearing === e.body.hearing)} members={members} />
                      </div>
                    )}
                  </>
                ) : e.kind === 'council_sitting' ? (
                  <CouncilSitting number={e.body.number} title={e.body.title} />
                ) : e.kind === 'council_report' ? (
                  data.reports.filter((r: Row) => r.id === e.body.report).map((r: Row) => (
                    <CouncilReport key={r.id} report={r} pack="" fail={nothing}
                      verdict={r.session === session?.id ? () => setVerdict(true) : undefined} />
                  ))
                ) : (
                  <ChatReply text={String(e.body.text ?? '')} full initiallyExpanded agentReply={e.author !== 'owner'} pack=""
                    sharedOnly onError={nothing} before={null} />
                )}
              </article>
            )
          })}
        </div>
      </div>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CouncilReadOnly.Provider value={true}>
      <div className="council-watch-app">
        <Watch />
      </div>
    </CouncilReadOnly.Provider>
  </StrictMode>,
)
