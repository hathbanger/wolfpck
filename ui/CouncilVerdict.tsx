import { useEffect, useRef, useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ArrowUp, Download, MessageCircle, X } from 'lucide-react'
import { Dialog, Face } from './Chrome'
import { api } from './cards'
import { Button } from './Button'
import { useCouncilReadOnly } from './council-read-only'
import type { Row } from './cards'
import {
  CouncilAssessments,
  CouncilStreams,
  downloadReport,
  heat,
  positionLabel,
  stanceLabel,
  voice,
} from './Council'

const verdicts: Record<string, { word: string; line: string }> = {
  pursue: { word: 'Go', line: 'The pack would fund this as written.' },
  revise: { word: 'Not ready', line: 'The pack would change it before funding it.' },
  reject: { word: 'Kill it', line: 'The pack would not pursue this.' },
  'need-info': { word: 'Unproven', line: 'The pack cannot judge it on what it was given.' },
  split: { word: 'Split', line: 'The pack does not agree with itself.' },
  none: { word: 'No verdict', line: 'No member filed a stance.' },
}

const prompts = [
  'What is the single biggest reason this is not a yes?',
  'What is the cheapest thing we could do this week to learn the most?',
  'If we shipped this as written, what breaks first?',
]

const clean = (text: string) =>
  String(text)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\((Confirmed|Assumption|Estimate|Open)\)\s*/gi, '')
    .replace(/[*_`#>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()

const sentence = (text: string) => /^.{20,260}?[.!?](?=\s|$)/.exec(text)?.[0] ?? text.slice(0, 220)

const recommendation = (markdown: string) => {
  const body = /##\s*Recommendation\s*\n+([\s\S]*?)(?=\n##\s|\n---|$)/i.exec(markdown)?.[1]
  return body ? sentence(clean(body)) : ''
}

function summarize({
  members,
  assessments,
  positions,
  temperatures,
  report,
  brief,
}: {
  members: Row[]
  assessments: Row[]
  positions: Row[]
  temperatures: Row[]
  report?: Row
  brief?: Row
}) {
  const seats = members.filter((m) => m.kind === 'agent' && !m.chair)
  const chair = members.find((m) => m.kind === 'agent' && m.chair)
  const named = (id?: string) => members.find((m) => m.id === id)
  const reading = (id: string) => temperatures.filter((t) => t.member === id).at(-1)
  const readings = seats.map((m) => reading(m.id)?.value).filter((v): v is number => v !== undefined)
  const average = readings.length ? Math.round(readings.reduce((a, b) => a + b, 0) / readings.length) : undefined
  const counts = new Map<string, number>()
  for (const a of assessments) if (a.stance !== 'unstated') counts.set(a.stance, (counts.get(a.stance) ?? 0) + 1)
  const tally = [...counts].sort((a, b) => b[1] - a[1])
  const stance = !tally.length ? 'none' : tally[1]?.[1] === tally[0][1] ? 'split' : tally[0][0]
  const headline: string = brief?.headline || (report ? recommendation(report.markdown) : '')
  const findings = assessments.flatMap((a) =>
    (a.body.findings ?? []).map((f: Row, i: number) => {
      const taken = positions.filter((x) => x.target === a.member && x.finding === i + 1)
      return {
        owner: a.member as string,
        number: i + 1,
        claim: String(f.claim).replace(/^\d+\.\s*/, ''),
        basis: f.basis as string,
        taken,
        against: taken.filter((x) => x.position !== 'agree').length,
        disputes: taken.filter((x) => x.position === 'dispute').length,
        agrees: taken.filter((x) => x.position === 'agree').length,
      }
    }),
  )
  const faults = findings
    .filter((f) => f.against)
    .sort((a, b) => b.disputes * 2 + b.against - (a.disputes * 2 + a.against))
    .slice(0, 6)
  const ground = findings
    .filter((f) => f.agrees && !f.against)
    .sort((a, b) => b.agrees - a.agrees)
    .slice(0, 6)
  const blockers: Row[] = brief?.blockers?.length
    ? brief.blockers.map((b: Row) => ({
        ...b,
        member: members.find((m) => String(m.name).toLowerCase() === String(b.owner ?? '').toLowerCase())?.id,
      }))
    : assessments
        .filter((a) => a.body.risks?.length)
        .map((a) => ({ title: named(a.member)?.lens, why: a.body.risks[0], member: a.member }))
  const unanswered = assessments.flatMap((a) =>
    (a.body.questions ?? []).slice(0, 2).map((q: string) => ({ member: a.member as string, q })),
  )
  return { seats, chair, reading, average, tally, stance, headline, faults, ground, blockers, unanswered }
}

const tones: Record<string, string> = { pursue: '#12915a', revise: '#c27d00', reject: '#d43c2a', split: '#8a55d9' }

const printCss = `
*{-webkit-print-color-adjust:exact;print-color-adjust:exact;box-sizing:border-box}
.vp{font:10pt/1.42 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;color:#1c1c1b}
.vp h1{font-size:17pt;margin:0;letter-spacing:-.02em}
.vp h2{font-size:12pt;margin:16pt 0 6pt;letter-spacing:-.01em;break-after:avoid}
.vp h2 small{font-size:8.5pt;font-weight:400;color:#777;margin-left:6pt}
.vp h3{font-size:10pt;margin:0 0 2pt}
.vp p{margin:0 0 4pt}
.vp em{color:inherit}
.vp .kicker{font-size:7.5pt;font-weight:700;letter-spacing:.09em;text-transform:uppercase;color:#777}
.vp .meta{font-size:8.5pt;color:#777;margin:2pt 0 10pt}
.vp .hero{display:flex;gap:16pt;border:1.2pt solid var(--tone);border-radius:10pt;padding:14pt;break-inside:avoid}
.vp .hero>div:first-child{flex:none;width:150pt}
.vp .stamp{display:inline-block;border:2.4pt solid var(--tone);border-radius:7pt;color:var(--tone);font-size:20pt;font-weight:800;letter-spacing:-.03em;line-height:1;padding:4pt 9pt 5pt;text-transform:uppercase;white-space:nowrap;transform:rotate(-3deg)}
.vp .line{margin:10pt 0 6pt;font-size:9.5pt}
.vp .pill{display:inline-block;border:.7pt solid #ccc;border-radius:99pt;padding:0 6pt;font-size:8pt;font-weight:600;margin:0 3pt 3pt 0}
.vp .headline{font-size:14.5pt;font-weight:650;letter-spacing:-.02em;line-height:1.22;margin:0 0 5pt}
.vp .asked{font-size:8.5pt;color:#777;margin:0 0 6pt}
.vp svg{display:block;width:100%;height:auto}
.vp .who{font-weight:700;color:var(--member,#333)}
.vp .dot{display:inline-block;width:6.5pt;height:6.5pt;border-radius:50%;background:var(--member,#999);margin-right:3pt}
.vp .card{border:.7pt solid #d8d8d4;border-radius:8pt;padding:8pt 10pt;margin:0 0 6pt;break-inside:avoid}
.vp .blocker{display:flex;gap:8pt}
.vp .rank{flex:none;width:17pt;height:17pt;border-radius:50%;background:var(--tone);color:#fff;font-weight:700;font-size:9pt;text-align:center;line-height:17pt}
.vp .clears{background:#e9f4ee;border-radius:5pt;padding:4pt 7pt;margin:3pt 0}
.vp .clears b{color:#0e7448}
.vp .fault{border-left:2.4pt solid #d43c2a}
.vp .agreed{border-left:2.4pt solid #12915a}
.vp .tag{display:inline-block;border:.7pt solid #ccc;border-radius:99pt;padding:0 5pt;font-size:7.5pt;color:#666;margin-left:4pt}
.vp .stand{border-left:1.6pt solid var(--member,#999);padding:1pt 0 1pt 6pt;margin:3pt 0 0;font-size:9pt}
.vp .cols{display:flex;gap:12pt}
.vp .cols>div{flex:1;min-width:0}
.vp .legend{font-size:8.5pt;margin:4pt 0 0}
.vp .legend span{display:inline-block;margin-right:10pt}
.vp .word{border-color:var(--member,#ccc)}
.vp .q{margin:0 0 3pt;font-size:9.5pt}
.vp .said{margin:0 0 6pt;break-inside:avoid}
.vp .said>div{border-radius:7pt;background:#f3f3f1;padding:5pt 8pt}
.vp .report{break-before:page}
.vp .report h1{font-size:15pt;margin:0 0 6pt}
.vp .report h2{font-size:11pt;margin:10pt 0 3pt}
.vp .report ul,.vp .report ol{margin:0 0 5pt;padding-left:14pt}
.vp .foot{margin-top:12pt;font-size:8pt;color:#777}
`

function VerdictPrint({
  title,
  objective,
  members,
  agents,
  assessments,
  positions,
  temperatures,
  posts,
  report,
  brief,
  asked,
}: {
  title: string
  objective: string
  members: Row[]
  agents: Row[]
  assessments: Row[]
  positions: Row[]
  temperatures: Row[]
  posts: Row[]
  report?: Row
  brief?: Row
  asked: Row[]
}) {
  const { seats, chair, reading, average, tally, stance, headline, faults, ground, blockers, unanswered } = summarize({
    members,
    assessments,
    positions,
    temperatures,
    report,
    brief,
  })
  const named = (id?: string) => members.find((m) => m.id === id)
  const hue = (id?: string) => (voice(agents.find((a) => a.id === id))?.['--member' as never] as string | undefined) ?? '#888'
  const tint = (id?: string) => ({ '--member': hue(id) }) as React.CSSProperties
  const who = (id?: string) => (
    <span className="who" style={tint(id)}>
      <i className="dot" />
      {named(id)?.name ?? 'Chair'}
    </span>
  )
  const times = temperatures.map((t) => t.at as number)
  const t0 = Math.min(...times)
  const span = Math.max(...times) - t0 || 1
  const point = (t: Row) => [20 + ((t.at - t0) / span) * 460, 10 + (1 - t.value / 100) * 100].join(',')
  const marks = seats
    .filter((m) => reading(m.id))
    .sort((a, b) => reading(a.id)!.value - reading(b.id)!.value)
  return (
    <div className="vp" style={{ '--tone': tones[stance] ?? '#6b7280' } as React.CSSProperties}>
      <style>{printCss}</style>
      <div className="kicker">Council verdict</div>
      <h1>{title}</h1>
      <p className="meta">
        {new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })} · Draft. No human has
        authorized a decision. A Council recommendation, not a formal legal, security, procurement or product-readiness approval.
      </p>
      <div className="hero">
        <div>
          <span className="stamp">{verdicts[stance].word}</span>
          <p className="line">{verdicts[stance].line}</p>
          {tally.map(([s, n]) => (
            <span key={s} className="pill">
              {n} {String(stanceLabel[s] ?? s).toLowerCase()}
            </span>
          ))}
          {seats.length - assessments.length > 0 && <span className="pill">{seats.length - assessments.length} no response</span>}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          {headline && <p className="headline">{headline}</p>}
          <p className="asked">Asked: {clean(objective).slice(0, 200)}</p>
          <svg viewBox="0 0 500 78">
            <defs>
              <linearGradient id="vp-heat">
                <stop offset="0" stopColor="#3783ff" />
                <stop offset=".28" stopColor="#52c6d5" />
                <stop offset=".5" stopColor="#d9d6cf" />
                <stop offset=".72" stopColor="#ffb526" />
                <stop offset="1" stopColor="#ff5759" />
              </linearGradient>
            </defs>
            <rect x="20" y="44" width="460" height="7" rx="3.5" fill="url(#vp-heat)" />
            {marks.map((m, i) => {
              const x = 20 + reading(m.id)!.value * 4.6
              const up = i % 2 === 0
              return (
                <g key={m.id} fill={hue(m.id)}>
                  <line x1={x} x2={x} y1={up ? 26 : 34} y2="44" stroke={hue(m.id)} strokeWidth="1" />
                  <circle cx={x} cy={up ? 24 : 32} r="3.2" />
                  <text x={x} y={up ? 17 : 12} fontSize="7.5" fontWeight="700" textAnchor="middle" dy={up ? 0 : -3}>
                    {String(m.name).slice(0, 9)} {reading(m.id)!.value}
                  </text>
                </g>
              )
            })}
            {average !== undefined && <rect x={20 + average * 4.6 - 1.2} y="39" width="2.4" height="17" rx="1.2" fill="#1c1c1b" />}
            <text x="20" y="70" fontSize="7.5" fill="#777">
              Cold · drop it
            </text>
            {average !== undefined && (
              <text x="250" y="70" fontSize="8.5" fontWeight="700" textAnchor="middle" fill="#1c1c1b">
                Pack at {average}° · {heat(average)}
              </text>
            )}
            <text x="480" y="70" fontSize="7.5" fill="#777" textAnchor="end">
              Hot · ship it
            </text>
          </svg>
        </div>
      </div>

      <h2>
        What’s in the way<small>{brief?.blockers?.length ? 'ranked by the chair' : 'the first risk from each lens'}</small>
      </h2>
      {blockers.length ? (
        blockers.map((b, i) => (
          <div key={i} className="card blocker">
            <span className="rank">{i + 1}</span>
            <div>
              <h3>{b.title}</h3>
              {b.why && <p>{b.why}</p>}
              {b.unblock && (
                <p className="clears">
                  <b>Clears when</b> {b.unblock}
                </p>
              )}
              {b.member && <p style={{ fontSize: '8.5pt' }}>Owner: {who(b.member)}</p>}
            </div>
          </div>
        ))
      ) : (
        <p>Nothing was named as blocking this.</p>
      )}

      {faults.length > 0 && (
        <>
          <h2>
            Fault lines<small>where members push back on each other</small>
          </h2>
          {faults.map((f) => (
            <div key={f.owner + f.number} className="card fault">
              <p>
                {who(f.owner)}
                <span className="tag">{f.basis}</span>
              </p>
              <p>{f.claim}</p>
              {f.taken.map((x: Row) => (
                <p key={x.member} className="stand" style={tint(x.member)}>
                  <b style={{ color: hue(x.member) }}>
                    {named(x.member)?.name} {positionLabel[x.position]}
                  </b>{' '}
                  {x.reason}
                </p>
              ))}
            </div>
          ))}
        </>
      )}

      {ground.length > 0 && (
        <>
          <h2>
            Common ground<small>backed by other lenses, challenged by none</small>
          </h2>
          {ground.map((f) => (
            <div key={f.owner + f.number} className="card agreed">
              <p>
                {who(f.owner)}
                <span className="tag">{f.basis}</span>
                <span className="tag">
                  backed by {f.taken.map((x: Row) => named(x.member)?.name).join(', ')}
                </span>
              </p>
              <p>{f.claim}</p>
            </div>
          ))}
        </>
      )}

      {temperatures.length > 1 && (
        <div style={{ breakInside: 'avoid' }}>
          <h2>
            How minds moved<small>each member’s temperature through the round</small>
          </h2>
          <div className="card">
            <svg viewBox="0 0 500 120">
              {[0, 50, 100].map((v) => (
                <g key={v}>
                  <line x1="20" x2="480" y1={10 + (1 - v / 100) * 100} y2={10 + (1 - v / 100) * 100} stroke="#ddd" strokeDasharray="3 4" />
                  <text x="484" y={13 + (1 - v / 100) * 100} fontSize="7" fill="#999">
                    {v}
                  </text>
                </g>
              ))}
              {seats.map((m) => {
                const own = temperatures.filter((t) => t.member === m.id)
                if (!own.length) return null
                return (
                  <g key={m.id} fill={hue(m.id)}>
                    <polyline points={own.map(point).join(' ')} fill="none" stroke={hue(m.id)} strokeWidth="1.6" strokeLinejoin="round" />
                    {own.map((t, i) => (
                      <circle key={i} cx={point(t).split(',')[0]} cy={point(t).split(',')[1]} r={i === own.length - 1 ? 3 : 1.8} />
                    ))}
                  </g>
                )
              })}
            </svg>
            <p className="legend">
              {seats.map((m) => {
                const own = temperatures.filter((t) => t.member === m.id)
                return own.length ? (
                  <span key={m.id}>
                    {who(m.id)} {own[0].value}° → {own.at(-1)!.value}°
                  </span>
                ) : null
              })}
            </p>
          </div>
        </div>
      )}

      {posts.length > 0 && (
        <>
          <h2>
            Last words<small>each member’s closing take</small>
          </h2>
          {posts.map((post) => (
            <div key={post.member} className="card word" style={tint(post.member)}>
              <p>
                {who(post.member)} <span style={{ color: '#777', fontSize: '8.5pt' }}>{named(post.member)?.lens}</span>
                {reading(post.member) && <span className="tag">{reading(post.member)!.value}°</span>}
              </p>
              <p>{post.text}</p>
            </div>
          ))}
        </>
      )}

      {unanswered.length > 0 && (
        <>
          <h2>
            Still unanswered<small>questions the members could not settle themselves</small>
          </h2>
          {unanswered.map((u, i) => (
            <p key={i} className="q">
              {who(u.member)} {u.q}
            </p>
          ))}
        </>
      )}

      {asked.length > 0 && (
        <>
          <h2>
            Questions put to the council<small>asked after the report was filed</small>
          </h2>
          {asked.map((e) => (
            <div key={e.id} className="said">
              <p style={{ fontSize: '8.5pt', marginBottom: '2pt' }}>
                {e.author === 'owner' ? (
                  <b>
                    You asked{' '}
                    {[...String(e.body.text).matchAll(/(?:^|\s)@([\w-]+)/g)].map(([, n]) => n.replace(/-/g, ' ')).join(', ')}
                  </b>
                ) : (
                  <>
                    {who(e.author)} {named(e.author)?.chair ? 'Chair' : named(e.author)?.lens}
                  </>
                )}
              </p>
              <div>
                <Markdown remarkPlugins={[remarkGfm]} skipHtml>
                  {e.author === 'owner' ? String(e.body.text).replace(/(^|\s)@[\w-]+/g, '').trim() : String(e.body.text)}
                </Markdown>
              </div>
            </div>
          ))}
        </>
      )}

      {report && (
        <div className="report">
          <div className="kicker">Formal report · draft {report.version}{chair ? ' · written by ' + chair.name : ''}</div>
          <Markdown remarkPlugins={[remarkGfm]} skipHtml>
            {report.markdown}
          </Markdown>
        </div>
      )}
      <p className="foot">Generated by the Wolfpack Council. Review before you send it to anyone.</p>
    </div>
  )
}

const mention = (name: string) => '@' + String(name).trim().replace(/\s+/g, '-')

export function CouncilVerdict({
  title,
  objective,
  members,
  agents,
  assessments,
  positions,
  temperatures,
  posts,
  report,
  brief,
  events,
  streams,
  pack,
  fail,
  send,
  close,
}: {
  title: string
  objective: string
  members: Row[]
  agents: Row[]
  assessments: Row[]
  positions: Row[]
  temperatures: Row[]
  posts: Row[]
  report?: Row
  brief?: Row
  events: Row[]
  streams: Row[]
  pack: string
  fail: (message: string) => void
  send: (text: string) => Promise<unknown>
  close: () => void
}) {
  const readOnly = useCouncilReadOnly()
  const [to, setTo] = useState<string[]>([])
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [saved, setSaved] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const agent = (id?: string) => agents.find((a) => a.id === id)
  const named = (id?: string) => members.find((m) => m.id === id)
  const { seats, chair, reading, average, tally, stance, headline, faults, ground, blockers, unanswered } = summarize({
    members,
    assessments,
    positions,
    temperatures,
    report,
    brief,
  })

  const since = report?.at ?? Infinity
  const thread = events.filter((e) => e.kind === 'text' && e.at > since && (e.author === 'owner' || named(e.author)))
  const lastAsk = [...thread].reverse().find((e) => e.author === 'owner')
  const waiting = lastAsk
    ? [...String(lastAsk.body.text).matchAll(/(?:^|\s)@([\w-]+)/g)]
        .map(([, n]) => members.find((m) => mention(m.name).slice(1).toLowerCase() === n.toLowerCase()))
        .filter(
          (m): m is Row =>
            !!m &&
            !thread.some((e) => e.at > lastAsk.at && e.author === m.id) &&
            !streams.some((s) => s.member === m.id),
        )
    : []

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' })
  }, [thread.length, streams.length, waiting.length])

  const ask = (member: string | undefined, prompt: string) => {
    setTo(member ? [member] : [])
    setText(prompt)
    box.current?.focus()
  }
  const submit = async () => {
    const body = text.trim()
    if (!body || sending) return
    const who = (to.length ? to : chair ? [chair.id] : []).map((id) => mention(named(id)?.name)).join(' ')
    setSending(true)
    try {
      await send((who + ' ' + body).trim())
      setText('')
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setSending(false)
    }
  }

  const times = temperatures.map((t) => t.at as number)
  const t0 = Math.min(...times)
  const span = Math.max(...times) - t0 || 1
  const point = (t: Row) => [24 + ((t.at - t0) / span) * 540, 14 + (1 - t.value / 100) * 132] as const
  const rows: number[] = []
  const placed = [...seats]
    .filter((m) => reading(m.id))
    .sort((a, b) => reading(a.id)!.value - reading(b.id)!.value)
    .map((m) => {
      const value = reading(m.id)!.value as number
      const row = rows.findIndex((last) => value - last >= 9)
      const slot = row < 0 ? rows.length : row
      rows[slot] = value
      return { m, value, slot }
    })

  return (
    <Dialog label={'Verdict: ' + title} close={close} className="council-verdict-dialog">
      <div className="council-verdict" data-stance={stance}>
        <header className="verdict-top">
          <div>
            <small>Council verdict</small>
            <h1>{title}</h1>
          </div>
          {report && !readOnly && (
            <Button
              variant="default"
              disabled={exporting}
              onClick={() => {
                setExporting(true)
                setSaved(false)
                void api
                  .command('councilExport', {
                    pack,
                    id: report.id,
                    name: 'Verdict - ' + title,
                    format: 'pdf',
                    html: renderToStaticMarkup(
                      <VerdictPrint title={title} objective={objective} members={members} agents={agents} assessments={assessments}
                        positions={positions} temperatures={temperatures} posts={posts} report={report} brief={brief} asked={thread} />,
                    ),
                  })
                  .then((done) => setSaved(!!done))
                  .catch((e) => fail(String(e.message ?? e)))
                  .finally(() => setExporting(false))
              }}
            >
              <Download size={14} /> {exporting ? 'Exporting…' : 'Export PDF'}
            </Button>
          )}
          {saved && <small role="status">Saved</small>}
          <Button variant="ghost" aria-label="Close verdict" onClick={close}>
            <X size={16} /> Close
          </Button>
        </header>

        <main className="verdict-main">
          <section className="verdict-hero" aria-label="Verdict">
            <div className="verdict-stamp">
              <span>{verdicts[stance].word}</span>
              <small>{verdicts[stance].line}</small>
              <ul aria-label="Stances">
                {tally.map(([s, n]) => (
                  <li key={s} data-stance={s}>
                    {n} {String(stanceLabel[s] ?? s).toLowerCase()}
                  </li>
                ))}
                {seats.length - assessments.length > 0 && <li>{seats.length - assessments.length} no response</li>}
              </ul>
            </div>
            <div className="verdict-why">
              {headline && <p className="verdict-headline">{headline}</p>}
              <p className="verdict-objective" title={objective}>
                Asked: {clean(objective).slice(0, 180)}
              </p>
              <div className="verdict-scale" role="img" aria-label={average === undefined ? 'No temperature readings' : 'Council temperature ' + average + ' of 100'}>
                <div className="verdict-scale-wolves" style={{ height: 34 + rows.length * 30 }}>
                  {placed.map(({ m, value, slot }) => (
                    <button
                      key={m.id}
                      type="button"
                      disabled={readOnly}
                      style={{ ...voice(agent(m.id)), left: value + '%', bottom: slot * 30 }}
                      title={m.name + ' · ' + value + '° ' + heat(value) + (reading(m.id)?.note ? ' · ' + reading(m.id)!.note : '')}
                      onClick={() => ask(m.id, 'What would move your temperature above 70?')}
                    >
                      <Face agent={agent(m.id)} />
                      <b>{value}</b>
                    </button>
                  ))}
                </div>
                <div className="verdict-scale-bar">{average !== undefined && <i style={{ left: average + '%' }} />}</div>
                <div className="verdict-scale-ends">
                  <span>Cold · drop it</span>
                  {average !== undefined && (
                    <strong>
                      Pack at {average}° · {heat(average)}
                    </strong>
                  )}
                  <span>Hot · ship it</span>
                </div>
              </div>
            </div>
          </section>

          <section aria-label="What is in the way">
            <h2>
              What’s in the way <small>{brief?.blockers?.length ? 'ranked by the chair' : 'the first risk from each lens'}</small>
            </h2>
            {blockers.length ? (
              <ol className="verdict-blockers">
                {blockers.map((b, i) => (
                  <li key={i} style={voice(agent(b.member))}>
                    <span className="verdict-rank">{i + 1}</span>
                    <div>
                      <h3>{b.title}</h3>
                      {b.why && <p>{b.why}</p>}
                      {b.unblock && (
                        <p className="verdict-unblock">
                          <b>Clears when</b> {b.unblock}
                        </p>
                      )}
                      <footer>
                        {b.member && (
                          <span>
                            <Face agent={agent(b.member)} /> {named(b.member)?.name}
                          </span>
                        )}
                        {!readOnly && (
                          <button type="button" onClick={() => ask(b.member, 'On “' + b.title + '”: what exactly would clear this, and who has to do it?')}>
                            Ask {named(b.member)?.name ?? 'the chair'} ›
                          </button>
                        )}
                      </footer>
                    </div>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="verdict-empty">Nothing was named as blocking this.</p>
            )}
          </section>

          <div className="verdict-split">
            <section aria-label="Fault lines">
              <h2>
                Fault lines <small>where members push back on each other</small>
              </h2>
              {faults.length ? (
                faults.map((f) => (
                  <article key={f.owner + f.number} className="verdict-finding" style={voice(agent(f.owner))}>
                    <header>
                      <Face agent={agent(f.owner)} />
                      <b>{named(f.owner)?.name}</b>
                      <em data-basis={f.basis}>{f.basis}</em>
                    </header>
                    <p>{f.claim}</p>
                    <ul>
                      {f.taken.map((x: Row) => (
                        <li key={x.member} data-position={x.position} style={voice(agent(x.member))}>
                          <Face agent={agent(x.member)} />
                          <span>
                            <b>
                              {named(x.member)?.name} {positionLabel[x.position]}
                            </b>{' '}
                            {x.reason}
                          </span>
                        </li>
                      ))}
                    </ul>
                    {!readOnly && (
                      <button type="button" onClick={() => ask(f.owner, 'Your finding ' + f.number + ' was challenged. Do you still stand by it, and what would settle it?')}>
                        Ask {named(f.owner)?.name} to defend it ›
                      </button>
                    )}
                  </article>
                ))
              ) : (
                <p className="verdict-empty">No finding was disputed.</p>
              )}
            </section>
            <section aria-label="Common ground">
              <h2>
                Common ground <small>backed by other lenses, challenged by none</small>
              </h2>
              {ground.length ? (
                ground.map((f) => (
                  <article key={f.owner + f.number} className="verdict-finding" data-agreed="" style={voice(agent(f.owner))}>
                    <header>
                      <Face agent={agent(f.owner)} />
                      <b>{named(f.owner)?.name}</b>
                      <em data-basis={f.basis}>{f.basis}</em>
                      <span className="verdict-backers">
                        {f.taken.map((x: Row) => (
                          <Face key={x.member} agent={agent(x.member)} />
                        ))}
                        +{f.agrees}
                      </span>
                    </header>
                    <p>{f.claim}</p>
                  </article>
                ))
              ) : (
                <p className="verdict-empty">No finding picked up agreement from another lens.</p>
              )}
            </section>
          </div>

          {temperatures.length > 1 && (
            <section aria-label="How minds moved">
              <h2>
                How minds moved <small>each member’s temperature through the round</small>
              </h2>
              <div className="verdict-journey">
                <svg viewBox="0 0 588 160" role="img" aria-label="Temperature of each member over the round">
                  {[0, 50, 100].map((v) => (
                    <line key={v} x1="24" x2="564" y1={14 + (1 - v / 100) * 132} y2={14 + (1 - v / 100) * 132} />
                  ))}
                  {seats.map((m) => {
                    const own = temperatures.filter((t) => t.member === m.id)
                    if (!own.length) return null
                    const color = voice(agent(m.id))?.['--member' as never] as string
                    return (
                      <g key={m.id} style={{ color }}>
                        <polyline points={own.map((t) => point(t).join(',')).join(' ')} />
                        {own.map((t, i) => (
                          <circle key={i} cx={point(t)[0]} cy={point(t)[1]} r={i === own.length - 1 ? 4.5 : 2.5}>
                            <title>{m.name + ' · ' + t.value + '°' + (t.note ? ' · ' + t.note : '')}</title>
                          </circle>
                        ))}
                      </g>
                    )
                  })}
                </svg>
                <ul>
                  {seats.map((m) => {
                    const own = temperatures.filter((t) => t.member === m.id)
                    if (!own.length) return null
                    const moved = own.at(-1)!.value - own[0].value
                    return (
                      <li key={m.id} style={voice(agent(m.id))}>
                        <i /> {m.name}{' '}
                        <b>
                          {own[0].value}° → {own.at(-1)!.value}°
                        </b>
                        {moved !== 0 && <em data-moved={moved > 0 ? 'up' : 'down'}>{moved > 0 ? '▲' : '▼'} {Math.abs(moved)}</em>}
                      </li>
                    )
                  })}
                </ul>
              </div>
            </section>
          )}

          {posts.length > 0 && (
            <section aria-label="Last words">
              <h2>
                Last words <small>each member’s closing take</small>
              </h2>
              <div className="verdict-words">
                {posts.map((post) => (
                  <button key={post.member} type="button" disabled={readOnly} style={voice(agent(post.member))} onClick={() => ask(post.member, '')}>
                    <span>
                      <Face agent={agent(post.member)} />
                      <b>{named(post.member)?.name}</b>
                      <small>{named(post.member)?.lens}</small>
                      {reading(post.member) && <em>{reading(post.member)!.value}°</em>}
                    </span>
                    {post.text}
                  </button>
                ))}
              </div>
            </section>
          )}

          {unanswered.length > 0 && (
            <section aria-label="Still unanswered">
              <h2>
                Still unanswered <small>questions the members could not settle themselves</small>
              </h2>
              <ul className="verdict-questions">
                {unanswered.map((u, i) => (
                  <li key={i} style={voice(agent(u.member))}>
                    <Face agent={agent(u.member)} />
                    <span>{u.q}</span>
                    {!readOnly && (
                      <button type="button" onClick={() => ask(u.member, 'You asked: “' + u.q + '” What is your best guess, and how would we find out for sure?')}>
                        Ask ›
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section aria-label="Full assessments" className="verdict-assessments">
            <CouncilAssessments members={members} agents={agents} assessments={assessments} positions={positions} temperatures={temperatures} />
          </section>

          {report && (
            <details className="verdict-report">
              <summary>The formal one-page report · draft {report.version}</summary>
              <div className="markdown">
                <Markdown remarkPlugins={[remarkGfm]} skipHtml>
                  {report.markdown}
                </Markdown>
              </div>
              {!readOnly && <>
              <Button variant="outline" onClick={() => void downloadReport(pack, report, 'pdf').catch((e) => fail(String(e.message ?? e)))}>
                <Download size={14} /> Report only, PDF
              </Button>{' '}
              <Button variant="outline" onClick={() => void downloadReport(pack, report, 'md').catch((e) => fail(String(e.message ?? e)))}>
                <Download size={14} /> Report only, Markdown
              </Button>
              </>}
            </details>
          )}
          <p className="verdict-foot">
            Draft. No human has authorized a decision. This is a Council recommendation, not a formal legal, security, procurement or
            product-readiness approval.
          </p>
        </main>

        <aside className="verdict-chat" aria-label={readOnly ? 'Questions to the council' : 'Ask the council'}>
          <h2>
            <MessageCircle size={15} /> {readOnly ? 'Questions to the council' : 'Ask the council'}
          </h2>
          <div className="verdict-thread">
            {readOnly && !thread.length && !streams.length && <p className="verdict-empty">No one has asked the council a follow-up question yet.</p>}
            {!readOnly && !thread.length && !streams.length && (
              <div className="verdict-starters">
                <p>The round is over and every member still has the whole case in front of them. Pick who to ask, or start here:</p>
                {prompts.map((q) => (
                  <button key={q} type="button" onClick={() => ask(undefined, q)}>
                    {q}
                  </button>
                ))}
              </div>
            )}
            {thread.map((e) =>
              e.author === 'owner' ? (
                <div key={e.id} className="verdict-said mine">
                  <small>
                    {readOnly ? 'Owner' : 'You'} →{' '}
                    {[...String(e.body.text).matchAll(/(?:^|\s)@([\w-]+)/g)].map(([, n]) => n.replace(/-/g, ' ')).join(', ') ||
                      chair?.name}
                  </small>
                  <p>{String(e.body.text).replace(/(^|\s)@[\w-]+/g, '').trim()}</p>
                </div>
              ) : (
                <div key={e.id} className="verdict-said" style={voice(agent(e.author))}>
                  <small>
                    <Face agent={agent(e.author)} /> {named(e.author)?.name} · {named(e.author)?.chair ? 'Chair' : named(e.author)?.lens}
                  </small>
                  <div className="markdown">
                    <Markdown remarkPlugins={[remarkGfm]} skipHtml>
                      {String(e.body.text)}
                    </Markdown>
                  </div>
                </div>
              ),
            )}
            <CouncilStreams streams={streams} members={members} agents={agents} />
            {waiting.map((m) => (
              <div key={m.id} className="verdict-said verdict-waiting" style={voice(agent(m.id))}>
                <small>
                  <Face agent={agent(m.id)} busy /> {m.name} is thinking
                  <i>
                    <b />
                    <b />
                    <b />
                  </i>
                </small>
              </div>
            ))}
            <div ref={end} />
          </div>
          {!readOnly && <form
            className="verdict-composer"
            onSubmit={(e) => {
              e.preventDefault()
              void submit()
            }}
          >
            <div role="group" aria-label="Who to ask">
              {[...(chair ? [chair] : []), ...seats].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={to.includes(m.id) || (!to.length && m.id === chair?.id)}
                  title={m.chair ? 'Chair' : m.lens}
                  style={voice(agent(m.id))}
                  onClick={() => setTo((now) => (now.includes(m.id) ? now.filter((x) => x !== m.id) : [...now, m.id]))}
                >
                  <Face agent={agent(m.id)} /> {m.name}
                </button>
              ))}
              <button type="button" className="verdict-all" onClick={() => setTo(to.length === seats.length ? [] : seats.map((m) => m.id))}>
                {to.length === seats.length ? 'Clear' : 'Everyone'}
              </button>
            </div>
            <div>
              <textarea
                ref={box}
                rows={2}
                value={text}
                aria-label="Question for the council"
                placeholder="Ask why, ask what would change their mind, ask what to do next…"
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    void submit()
                  }
                }}
              />
              <button type="submit" aria-label="Send question" disabled={!text.trim() || sending}>
                <ArrowUp size={16} />
              </button>
            </div>
          </form>}
        </aside>
      </div>
    </Dialog>
  )
}
