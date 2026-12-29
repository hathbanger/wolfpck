import { resolveCouncilIssue } from './council-outputs.ts'
import { attachCouncilIssues, readCouncilIssue } from './council-issues.ts'
import { councilSittings, openSession, startAssessment } from './council.ts'
import { councilTitle } from './council-title.ts'
import { createCouncilWatch } from './council-watch.ts'
import { publishPage } from './pages.ts'
import type { Pack } from './store.ts'
import { KitError, scrub, type Principal } from './toolkit/contracts.ts'
import { githubItemLink } from './toolkit/evidence-url.ts'

export const councilRequestSchema = `
  create table if not exists council_requests (
    session text primary key references council_sessions(id),
    thread text not null references threads(id),
    origin text,
    member text not null references agents(id),
    watch text not null,
    created integer not null,
    delivered integer
  );
  create index if not exists council_requests_origin on council_requests(origin,thread,member);
`

const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
const bare = (value: string) => normalize(value).replace(/\s+council$/, '')

export async function conveneCouncil(p: Pack, c: Principal, a: { council: string; proposal: string; title?: string; issueComment?: string },
  readIssue = readCouncilIssue) {
  const channelReview = c.slackOperator
  const target = channelReview ? githubItemLink(a.proposal.trim()) : undefined
  if (channelReview) {
    if (target?.repo !== channelReview.repository || a.issueComment)
      throw new KitError('denied','Pass the exact issue or pull request URL in this Slack channel’s repository.')
    const brief = target.kind==='Issue'
      ? 'Assess the issue, identify evidence and uncertainty, and recommend next steps and a verification plan.'
      : 'Report correctness risks and verification needs.'
    a = {council:a.council,proposal:'Review ' + target.url + (target.kind==='PR' ? ' for approval' : '') + '. ' + brief}
  }
  const sittings = councilSittings(p)
  const series = new Map<string, { name: string; names: string[]; latest: string }>()
  for (const s of sittings) {
    if (channelReview && !channelReview.councils.includes(s.series)) continue
    const {fullName,title,subtitle} = councilTitle(s.name,s.subtitle)
    series.set(s.series,{name:fullName,names:[title,fullName,subtitle].filter(Boolean).map(bare),latest:s.id})
  }
  const wanted = a.council.trim()
  const exact = [...series].filter(([id, s]) => id === wanted || s.latest === wanted ||
    sittings.some((x) => x.id === wanted && x.series === id) || s.names.includes(bare(wanted)))
  const matches = exact.length ? exact : [...series].filter(([, s]) => s.names.some(name=>name.startsWith(bare(wanted))))
  const names = [...series.values()].map((s) => s.name).join(', ')
  if (!matches.length) throw new KitError('failed', names ? `No council named “${wanted}” in this Pack. Councils here: ${names}.` : 'This Pack has no councils yet. The owner can create one in the app.')
  if (matches.length > 1) throw new KitError('failed', `More than one council matches “${wanted}”. Pass its ID: ` + matches.map(([id, s]) => `${s.name} (${id})`).join(', '))
  const [seriesId, chosen] = matches[0]
  const members = sittings.filter((s) => s.series === seriesId).map((s) => s.id)
  const marks = members.map(() => '?').join(',')
  const task = p.rows(`select t.id,w.origin,json_extract(e.body,'$.chiefAssignment')=t.root delegated
    from segments g join tasks t on t.id=g.task left join conversation_work w on w.task=t.id
    left join events e on e.id=w.origin and e.task=t.id and e.thread=t.thread and e.author='system'
    where g.id=? and t.thread=? and t.owner=?`, c.run, c.session, c.member)[0]
  const origin = task?.origin ?? null
  const output = a.issueComment ? await resolveCouncilIssue(p,{issue:a.issueComment,mode:'draft'}) : undefined
  const existing = () => task?.delegated || channelReview ? p.rows(`select q.session,q.watch,s.phase from council_requests q
    join council_sessions s on s.id=q.session left join council_issue_outputs o on o.session=s.id
    where q.origin=? and q.thread=? and q.member=? and s.council in (${marks}) and s.objective=?
      and o.repository is ? and o.number is ? order by q.created,q.session limit 1`,
    origin,c.session,c.member,...members,a.proposal.trim(),output?.repository ?? null,output?.number ?? null)[0] : undefined
  const result = (session: string, watch: string, phase = 'assessing') => ({
    council: scrub(chosen.name), session, watch, phase,
    next: channelReview ? 'The council’s completion will be posted in the requesting Slack thread.' :
      (output ? 'Review the issue comment draft in Council settings after the report is filed. ' : '') +
      (phase === 'assessing' || phase === 'reporting'
        ? 'The council is working now. When the chair files its report, the report page (with a Download PDF button) and the watch link post to this conversation automatically.'
        : 'This council session already ended. See its outcome in this conversation or on the watch page.'),
  })
  const checkBusy = () => {
    if (p.rows(`select 1 from council_sessions where council in (${marks}) and phase in ('assessing','reporting')`, ...members).length)
      throw new KitError('failed', `The ${chosen.name} council is still working on its current proposal. Try again when it files its report.`)
  }
  c.guard()
  const prior = existing()
  if (prior) return result(prior.session,prior.watch,prior.phase)
  checkBusy()
  const issue = output ? await readIssue(output) :
    target?.kind==='Issue' ? await readIssue({repository:target.repo,number:target.number}) : undefined
  c.guard()
  const afterRead = existing()
  if (afterRead) return result(afterRead.session,afterRead.watch,afterRead.phase)
  checkBusy()
  const used = p.rows('select 1 from council_sessions where council=?', chosen.latest).length > 0
  const thread = used ? openSession(p, chosen.latest, a.title) : chosen.latest
  if (!issue) await attachCouncilIssues(p, thread, a.proposal)
  c.guard()
  const replay = existing()
  if (replay) return result(replay.session,replay.watch,replay.phase)
  checkBusy()
  let watch = ''
  try {
    const session = startAssessment(p, thread, a.proposal, {
      output,
      issueDocument: issue,
      register(session) {
        if (!channelReview) watch = createCouncilWatch(p, { thread }).url
        p.run('insert into council_requests values(?,?,?,?,?,?,null)', session, c.session, origin, c.member, watch, Date.now())
      },
    })
    return result(session,watch)
  } catch (e) {
    throw new KitError('failed', e instanceof Error ? e.message : 'The council could not start.')
  }
}

const line = (text: string, max: number) => text.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, max)

export function reportPage(markdown: string, headline?: string) {
  const title = line(/^#\s+(.+)$/m.exec(markdown)?.[1] ?? 'Council report', 140)
  const body = markdown.replace(/^#\s+.+$/m, '').trim()
  const parts = body.split(/^##\s+/m)
  const lead = parts.shift()!.trim()
  const sections = parts.map((part) => {
    const [heading, ...rest] = part.split('\n')
    return { heading: line(heading, 100) || 'Section', body: rest.join('\n').trim() || '—' }
  })
  if (lead) sections.unshift({ heading: 'Report', body: lead })
  const chunks = sections.flatMap((s) => {
    const out = []
    for (let i = 0; i < s.body.length; i += 6000) out.push({ heading: i ? line(s.heading + ' (continued)', 100) : s.heading, body: s.body.slice(i, i + 6000) })
    return out
  })
  const kept = chunks.slice(0, 11)
  if (chunks.length > 11) kept.push({ heading: 'More', body: chunks.slice(11).map((s) => '**' + s.heading + '**\n\n' + s.body).join('\n\n').slice(0, 6000) })
  const prose = body.split(/\n\s*\n/).map((x) => x.trim()).find((x) => x && !x.startsWith('_') && !x.startsWith('#'))
  let summary = line(headline || prose || title, 800)
  if (summary.length < 20) summary = (summary + ' — council report').slice(0, 800)
  return { title, summary, sections: kept }
}

export function deliverCouncilRequests(p: Pack, now = Date.now()) {
  for (const r of p.rows(
    `select q.*,s.phase,c.name from council_requests q join council_sessions s on s.id=q.session
      join councils c on c.id=s.council where q.delivered is null`,
  )) {
    const report = p.rows('select id,markdown from council_reports where session=? order by version desc limit 1', r.session)[0]
    if (!report && r.phase !== 'stopped' && r.phase !== 'assessed') continue
    p.tx(() => {
      if (p.one('select delivered from council_requests where session=?', r.session).delivered) return
      const brief = report && p.rows('select body from council_briefs where report=?', report.id)[0]
      const headline = brief ? String(JSON.parse(brief.body).headline ?? '') : ''
      let text: string
      if (!r.watch) {
        text = report ? [
          `The ${r.name} council filed its report in Wolfpack. Session \`${r.session}\`.`,
          ...(headline ? ['**Verdict:** '+line(headline,600)] : []),
        ].join('\n\n') :
          `The ${r.name} council stopped before filing a report. Session \`${r.session}\`.`
      } else if (report) {
        let page: string | undefined
        try {
          page = publishPage(p, r.member, null, reportPage(report.markdown, headline)).url
        } catch {}
        text = [
          `The ${r.name} council filed its report.`,
          '',
          ...(headline ? ['- **Verdict:** ' + line(headline, 600)] : []),
          ...(page ? [`- **Report:** [read it](${page}), then choose Download PDF for a PDF copy`] : []),
          `- **Watch:** [council transcript](${r.watch})`,
        ].join('\n')
      } else {
        text = `The ${r.name} council stopped before filing a report. The transcript so far is at [the watch link](${r.watch}).`
      }
      p.event(r.thread, null, r.member, 'text', r.origin ? {
        text, conversationTurn:r.origin,
        ...(!r.watch && report && {slackCouncilReport:report.id}),
      } : { text })
      p.run('update council_requests set delivered=? where session=?', now, r.session)
    })
  }
}
