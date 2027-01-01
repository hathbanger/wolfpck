import { readFileSync } from 'node:fs'
import type { Evaluation } from './evaluate.ts'
import type { Journal } from './ledger.ts'
import { signals } from './session-signals.ts'
import { feedbackFocuses, focusLabels, replyVerdicts, verdictLabels } from '../../runtime/reply-verdicts.ts'

type Period = Evaluation['periods'][number]
type Feedback = Period['feedback'][number]
const css = readFileSync(new URL('./dashboard.css', import.meta.url), 'utf8')
function escape(s: string) {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}
const n = (x: number | null) => (x === null ? '—' : x.toLocaleString('en-US'))
const count = (x: number, word: string, plural = word + 's') => `${n(x)} ${x === 1 ? word : plural}`
const pct = (a: number, b: number) => (b ? ((a / b) * 100).toFixed(1) + '%' : '—')
const date = (at: number) =>
  new Date(at).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  })
const short = (at: number) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
const windowLabel = (days: number) => (days === 1 ? '24 hours' : '7 days')

function jobs({ owners: [now, prior], days }: Period) {
  const { jobs, completed, asked } = now
  const rest = jobs - completed - asked
  const earlier = prior.jobs
    ? `${pct(prior.completed, prior.jobs)} in the previous ${windowLabel(days)}`
    : 'No jobs in the previous period'
  const direction =
    pct(completed, jobs) === pct(prior.completed, prior.jobs)
      ? 'Level with'
      : completed * prior.jobs > prior.completed * jobs
        ? 'Up from'
        : 'Down from'
  const gap = Math.max(0, Math.ceil(jobs * 0.98) - completed)
  return `<article class="jobs">
    <div><h2>Finished without asking you</h2>
      ${
        jobs
          ? `<div class="big">${pct(completed, jobs)}</div>
       <p>${n(completed)} of ${count(jobs, 'job')} so far. ${prior.jobs ? direction + ' ' + earlier : earlier}.</p>`
          : '<h3>No matching jobs yet</h3><p>Jobs appear when you send a message and the agent uses a tool during this period.</p>'
      }
    </div>
    ${
      jobs
        ? `<div class="breakdown"><div class="stack" aria-hidden="true">${[completed, asked, rest].map((v) => `<i style="flex:${v}"></i>`).join('')}</div>
      <dl>${['Finished without asking', 'Asked you for input', 'Unfinished without asking'].map((label, i) => `<div><dt>${label}</dt><dd>${n([completed, asked, rest][i])}</dd></div>`).join('')}</dl></div>`
        : `<p>${earlier}.</p>`
    }
    <div class="explain"><span>Only input cards count as asking. A finished job can still be wrong.</span>
      <details data-panel="goal"><summary>How the 98% goal works</summary>
      <p>We want agents to finish eligible work correctly and ask for decisions when needed. The records don’t tell us which jobs were eligible, so 98% is a reference for all jobs. ${jobs ? (gap ? `To reach 98%, ${n(completed + gap)} of these ${count(jobs, 'job')} would need to finish without asking. That’s ${n(gap)} more than the current count.` : 'This period reached that reference.') : ''}</p>
      <p>We count a job once per period when it has a top-level message from you and tool activity. We look for posted input cards, including approvals, during that period. We exclude questions Wolfpack settled internally. Questions in ordinary text aren’t counted here.</p>
      <p>Jobs with a card stay in “Asked you for input” even if they finished later. Other unfinished jobs may be running, stopped or unsuccessful. Both periods use the latest job status, so older jobs have had longer to finish. ${prior.jobs ? `Previously ${n(prior.completed)} of ${n(prior.jobs)} finished without asking.  ${n(prior.asked)} asked you for input.` : ''}</p>
      </details></div>
  </article>`
}

function nextStep(f: Feedback, queue: Evaluation['feedbackQueue']) {
  if (!f.sources)
    return [
      'Waiting for feedback support',
      'Check that your Packs are running a version of Wolfpack with reply feedback.',
    ]
  if (queue.sessions)
    return [
      'Continue your feedback session',
      'Open the agent’s Library → Therapy. Review the saved case and any rehearsals before applying a change.',
    ]
  if (queue.missed)
    return [
      'Review a missed check',
      'Open the agent’s Library → Therapy → Watching applied fixes. Look at what the check expected before changing the agent again.',
    ]
  if (queue.reviewable)
    return [
      'Review a repeated problem',
      'Open the agent’s Library → Therapy. If the examples describe the same problem, save a test the fix should pass. Cost issues need measured runs.',
    ]
  if (queue.costs)
    return [
      'Compare costs on similar jobs',
      'Open Library → Therapy to review the two cost reports. Compare actual runs of the same work before drawing conclusions.',
    ]
  if (queue.waiting)
    return [
      'Watch the next similar job',
      'Use the agent normally on a similar task. The next matching completed job can show whether the fix held up.',
    ]
  if (queue.monitoring)
    return [
      'Follow the next checks',
      'Wolfpack is watching later jobs. See the results under Library → Therapy → Watching applied fixes.',
    ]
  if (f.ratings)
    return [
      'Keep rating real replies',
      'Mark good answers too. The same issue on two different jobs for one agent gives you a pattern to review in Library → Therapy.',
    ]
  return [
    'Rate a reply in chat',
    'Hover over an agent’s reply on desktop and choose <b>Feedback</b>. Mark a good one <b>Nailed it</b> or tell Wolfpack what went wrong.',
  ]
}

function feedbackPanel([f, prior]: Period['feedback'], packs: number, queue: Evaluation['feedbackQueue']) {
  const [action, how] = nextStep(f, queue)
  const reasons = feedbackFocuses.filter((k) => f.reasons?.[k]).map((k) => focusLabels[k] + ' · ' + n(f.reasons[k]))
  const evidence = f.checked
    ? `${n(f.passing)} of ${count(f.checked, 'later check')} passed`
    : f.applied
      ? 'No later checks this period'
      : f.reviewed
        ? 'No fixes applied yet'
        : f.ratings
          ? count(f.ratings, 'reply rated', 'replies rated')
          : f.sources
            ? 'No ratings this period'
            : 'No feedback data yet'
  const status =
    f.reviewed || f.ratings
      ? `${f.reviewed ? count(f.ratings, 'rating') + ' · ' : ''}${count(f.repeats, 'repeat pattern')} · ${count(f.applied, 'fix applied', 'fixes applied')}`
      : 'Rate good answers and misses. If an issue repeats, you can turn it into a test.'
  return `<article class="card feedback"><h2><span class="dot-icon">${icon('reply')}</span> Your feedback</h2>
    <h3>${evidence}</h3><p>${status}</p>
    <div class="action"><b>${action}</b><p>${how}</p></div>
    <details data-panel="feedback"><summary>Ratings and follow-up checks</summary>
    <p>${n(f.sources)} of ${count(packs, 'Pack')} support feedback. The chart uses the date you last set each rating. The suggested action uses current sessions and checks across all Packs. They cover only the replies you rated.</p>
    ${
      f.sources
        ? `<table><thead><tr><th>Rating</th><th>Now</th><th>Previous</th></tr></thead><tbody>
      ${replyVerdicts.map((v) => `<tr><th scope="row">${verdictLabels[v]}</th><td>${n(f.verdicts[v])}</td><td>${n(prior.verdicts[v])}</td></tr>`).join('')}
    </tbody></table>
    <p>${reasons.length ? 'What mattered most · ' + reasons.join(' / ') : 'No reasons recorded. Choose Add why beside a rating in chat.'}</p>
    <p>${n(f.ratings)} replies rated, previously ${n(prior.ratings)}. ${n(f.completed)} linked to completed jobs or turns, ${n(f.goalsMet)} to verified goals, ${n(f.priced)} with reported spend and ${n(f.unlinked)} unlinked.</p>`
        : ''
    }
    <h4>Checks after a fix</h4>
    <p>A repeat means the same negative rating on two or more jobs or quick turns for one agent in a Pack during this period. Library → Therapy looks back to the last applied fix, so the counts may differ.</p>
    <p>${count(f.reviewed, 'feedback session')} opened, ${count(f.applied, 'fix applied', 'fixes applied')}. ${f.checked ? `${n(f.passing)} of ${count(f.checked, 'later check')} passed.` : 'No later jobs checked yet.'} ${prior.checked ? `For sessions opened in the previous period, ${n(prior.passing)} of ${n(prior.checked)} passed.` : ''}</p>
    <p>These are checks on matching work after a fix, grouped by the date the session opened. Rehearsals don’t count. The history includes fixes later rolled back. A passed check only covers the behavior you tested.</p>
    </details></article>`
}

const explanations = {
  workflow: ['Missing workflow files', 'agents tried to read missing GitHub workflow files more than once.'],
  logs: ['Blocked log requests', 'agents repeatedly requested full logs that chat couldn’t show.'],
  schema: ['Unavailable data tables', 'agents repeatedly requested database tables the Pack couldn’t provide.'],
  checkpoints: ['Context checkpoints', 'Wolfpack saved progress more than once to keep long conversations going.'],
  allowance: [
    'Conflicting budget messages',
    'Wolfpack repeatedly gave conflicting instructions about continuing work.',
  ],
}

function repeatPanel({ sessions: [now, prior] }: Period, packs: number) {
  const rows = now
    .map((r, i) => ({ ...r, prior: prior[i], unit: r.key === 'checkpoints' || r.key === 'allowance' ? 'task' : 'job' }))
    .sort((a, b) => b.repeated - a.repeated)
  const first = rows.find((r) => r.sources && r.repeated)
  const peak = Math.max(1, ...rows.map((r) => r.repeated))
  return `<article class="card repeats"><h2><span class="dot-icon">${icon('loop')}</span> What keeps happening?</h2>
    ${first ? `<p>In <b>${count(first.repeated, first.unit)}</b>, ${explanations[first.key][1]}</p>` : rows.some((r) => r.sources) ? '<p>No repeats recorded in the available data.</p>' : ''}
    ${
      rows.some((r) => r.sources)
        ? `<table class="comparison"><thead><tr><th>Issue</th><th>Now</th><th>Previous</th></tr></thead><tbody>
    ${rows
      .map(
        (r) => `<tr><th scope="row">${explanations[r.key][0]}</th>
      <td><span class="bar" aria-hidden="true"><i style="width:${(100 * r.repeated) / peak}%"></i></span>${r.sources ? count(r.repeated, r.unit) : '—'}</td>
      <td>${r.prior.sources ? n(r.prior.repeated) : '—'}</td></tr>`,
      )
      .join('')}</tbody></table>`
        : '<p>No data available yet.</p>'
    }
    ${rows.some((r) => r.sources) ? '<p class="tip">Each row counts jobs or tasks that hit that issue at least twice.</p>' : ''}
    <details data-panel="issues"><summary>Recurring session issues</summary>
      <p>The table above counts repeats. The table below includes one-off issues too. A dash means no data. Counts vary with workload and can span several builds.</p>
      <table><thead><tr><th>Issue</th><th>Affected</th><th>Previous</th><th>Packs</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><th scope="row">${signals[r.key]}</th><td>${n(r.sources ? r.affected : null)}</td><td>${n(r.prior.sources ? r.prior.affected : null)}</td><td>${r.sources}/${packs}</td></tr>`).join('')}</tbody></table>
      <p>Workflow counts need a recorded file path. Checkpoints count saves even when chat groups them, excluding automated pull request monitoring. Checkpoints can be normal for long tasks. The same job can appear on multiple rows.</p>
    </details>
  </article>`
}

function icon(name: 'reply' | 'loop') {
  return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${name === 'reply' ? 'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9l-6 4v-4a2 2 0 0 1-1-2V6a2 2 0 0 1 2-2ZM8 9h8m-8 4h5' : 'M3 11V9a3 3 0 0 1 3-3h14m-4-4 4 4-4 4M21 13v2a3 3 0 0 1-3 3H4m4-4-4 4 4 4'}"/></svg>`
}

function usage(s: Period['score']) {
  if (!s.jobs) return 'No repair rounds'
  const coverage = `${n(s.measured)} of ${count(s.calls, 'call')} measured`
  return s.noCalls || s.calls !== s.measured
    ? `Incomplete · ${coverage}${s.noCalls ? ' · ' + count(s.noCalls, 'round') + ' without calls' : ''}`
    : coverage
}

function quests({ quests: [now, prior], days }: Period) {
  const summary = now.started ? `${n(now.met)} of ${count(now.started, 'quest')} met the goal` : 'No new work quests'
  const rows = [
    ['Work quests started', now.started, prior.started],
    ['Goal met', now.met, prior.met],
    ['Returned short of the goal', now.unmet, prior.unmet],
    ['Returned without a grade', now.ungraded, prior.ungraded],
    ['Stopped', now.stopped, prior.stopped],
    ['Still open', now.open, prior.open],
  ]
  const checks = [
    ['Requested', now.checks, prior.checks],
    ['Passed on unchanged files', now.passed, prior.passed],
    ['Cited in a verified return', now.cited, prior.cited],
    ['Failed', now.failed, prior.failed],
    ['Unverified', now.unverified, prior.unverified],
    ['Skipped before launch', now.skipped, prior.skipped],
    ['Cancelled', now.cancelled, prior.cancelled],
    ['Outcome unknown', now.unknown, prior.unknown],
    ['Pending or running', now.active, prior.active],
  ]
  const table = (title: string, items: (string | number)[][]) =>
    `<table><thead><tr><th>${title}</th><th>Now</th><th>Previous</th></tr></thead><tbody>${items.map(([label, a, b]) => `<tr><th scope="row">${label}</th><td>${n(Number(a))}</td><td>${n(Number(b))}</td></tr>`).join('')}</tbody></table>`
  return `<details class="fold" data-panel="quests">
    <summary><span>Side quests <small>Last ${windowLabel(days)}</small></span><span>${summary}</span></summary>
    <div class="inside">
      <p>Each work quest counts once, when it started. An early recall can leave the goal unmet. Ideas are excluded.</p>
      ${table('Quest outcomes', rows)}
      <h3>Managed checks</h3>
      ${now.checks || prior.checks ? `<p>Each request counts once, even if it never ran. A passing check earns a citation only when a verified return names its command receipt.</p>${table('Check outcomes', checks)}` : '<p>No managed checks requested in either period.</p>'}
      ${now.overlapping ? `<p>During ${count(now.overlapping, 'finished command')}, you wrote in the main DM. A reply followed before the command ended in ${n(now.answered)} of those cases.</p>` : ''}
    </div>
  </details>`
}

function repairs({ days, score: s, previous: b, queue, predictions: f, conflictHolds }: Period) {
  return `<details class="fold" data-panel="repairs">
    <summary><span>GitHub repairs <small>Last ${windowLabel(days)}</small></span><span>${s.jobs ? `${n(s.actions)} of ${count(s.jobs, 'round')} changed GitHub` : 'No repair rounds recorded'}</span></summary>
    <div class="inside">
      <p>One round is one repair attempt. A change means a recorded push or a resolved review thread. A useful diagnosis may have neither. Older push records can include attempts with no change.</p>
      <table><thead><tr><th>Repair activity</th><th>Now</th><th>Previous</th></tr></thead><tbody>
      ${[
        ['Rounds with a change', pct(s.actions, s.jobs), pct(b.actions, b.jobs)],
        ['Rounds completed', n(s.completed), n(b.completed)],
        ['Uncached input tokens', n(s.uncached), n(b.uncached)],
        ['Tokens per round with a change', n(s.recordedPerAction), n(b.recordedPerAction)],
        ['Usage coverage', usage(s), usage(b)],
      ]
        .map(([label, a, b]) => `<tr><th scope="row">${label}</th><td>${a}</td><td>${b}</td></tr>`)
        .join('')}
      </tbody></table>
      <p>The ratio uses measured input across all rounds divided by rounds with a change. Missing usage can make a period look cheaper. A dash means there’s no rate to compare.</p>
      <h3>Requests worth checking</h3>
      ${
        queue.length
          ? `<p>These pull requests had multiple rounds on the same revision without a recorded change. The last column counts tokens in those rounds only.</p>
      <div class="scroll"><table><thead><tr><th>Pull request</th><th>Unchanged rounds</th><th>Same evidence again</th><th>Uncached tokens</th></tr></thead><tbody>
      ${queue.map((q) => `<tr><th scope="row">#${q.number} <code>${escape(q.head)}</code></th><td>${q.unconfirmed} of ${q.rounds}</td><td>${q.repeated || 'None confirmed'}</td><td>${n(q.uncached)}</td></tr>`).join('')}</tbody></table></div>`
          : '<p>No pull requests with repeated unchanged rounds in this period.</p>'
      }
      <h4>Interruptions</h4>
      <p>${conflictHolds === null ? 'Conflict tracking unavailable.' : `${count(conflictHolds, 'wait')} for GitHub to clarify merge conflicts.`} ${count(s.pauses, 'call')} stopped near a pause, accounting for ${n(s.pausedInput)} uncached input tokens. Some work may have been reused.</p>
      <h4>Did the same test get blocked again?</h4>
      <p>We replay earlier checks to see how often a missing software dependency blocked the same test again. ${f.checked ? `${n(f.blocked)} of ${count(f.checked, 'check')} hit a blocker.` : 'No checks to replay yet.'} ${f.rechecked ? `Of ${count(f.rechecked, 'prediction')} we could check again, ${n(f.hits)} correctly predicted another block. ${f.blocked ? `That covers ${pct(f.hits, f.blocked)} of recorded blockers.` : ''}` : f.paths ? 'No predictions could be checked again yet.' : 'No predictions in this window.'} ${f.paths > f.rechecked ? `${count(f.paths - f.rechecked, 'prediction')} still unscored.` : ''}</p>
      ${conflictHolds === null ? '<p>Older records omit passes on edited code. This can inflate repeat rates.</p>' : ''}
    </div>
  </details>`
}

function workshop({ workshop: w, trend, at }: Evaluation) {
  const max = Math.max(...trend.map((d) => d.jobs), 0)
  const total = w ? Object.values(w.engineering).reduce((a, b) => a + b, 0) : 0
  return `<details class="fold" data-panel="workshop">
    <summary><span>Workshop <small>Current status</small></span><span>${w ? (total ? `${n(w.engineering.verified ?? 0)} of ${count(total, 'ticket')} verified` : 'No tickets yet') : 'No Workshop connected'}</span></summary>
    <div class="inside">
      ${
        w
          ? `<p>Verification means the receiving Pack checked the previously blocked tests again. Closing a ticket alone doesn’t verify the repair.</p>
      <p>${n(w.engineering.verifying ?? 0)} awaiting verification · ${n(w.engineering.blocked ?? 0)} blocked · ${n(w.engineering.expired ?? 0)} expired · ${n(w.engineering.assigned ?? 0)} assigned</p>
      <p>Among those awaiting verification, ${n(w.closed)} have closed incidents, ${n(w.unavailable)} have unavailable sources and ${n(w.active)} have an open incident with a local source.</p>`
          : '<p>No Workshop data available.</p>'
      }
      <h4>Repair rounds over 14 days</h4>
      ${
        max
          ? `<p>Each bar shows one day. The dark part counts rounds with a GitHub change. Select a bar for the exact counts.</p>
      <div class="bars">${trend.map((d) => `<button type="button" aria-label="${short(d.from)} · ${n(d.actions)} of ${count(d.jobs, 'round')} changed GitHub"><i style="height:${(100 * d.jobs) / max}%"><i style="height:${(100 * d.actions) / (d.jobs || 1)}%"></i></i></button>`).join('')}</div>
      <div class="axis"><span>${short(trend[0].from)}</span><output>Peak of ${count(max, 'round')}</output><span>${short(at)}</span></div>`
          : '<p>No repair rounds recorded.</p>'
      }
    </div>
  </details>`
}

function warnings({ policies, trial }: Evaluation, j: Journal) {
  const scored = j.hits + j.cleared
  const rules = policies.filter((p) => p.threshold && !p.held)
  const held = trial.incomplete || trial.regression || policies.some((p) => p.held)
  const enrolled = trial.control.prs + trial.hint.prs
  return `<details class="fold" data-panel="experiment">
    <summary><span>Dependency warnings <small>Experiment</small></span><span>${held ? 'New reminders on hold' : enrolled ? count(enrolled, 'pull request') + ' in trial' : 'No trial yet'}</span></summary>
    <div class="inside">
      <h4>Local predictions since ${short(j.since)}</h4>
      <p>${scored ? `${n(j.hits)} of ${count(scored, 'rechecked prediction')} (${pct(j.hits, scored)}) correctly predicted that a test would still be blocked. This measures the prediction. It doesn’t tell us whether reminders improve repairs.` : 'No predictions have been checked again yet.'}</p>
      <p>${count(j.pending, 'test path')} awaiting a recheck across ${count(j.numbers, 'pull request number')} · ${n(j.expired)} expired · ${n(j.excluded)} excluded</p>
      <p>${rules.length ? rules.map((r) => `${escape(r.name)} predicts a repeat after a missing dependency blocked the same test on the same revision ${r.threshold === 1 ? 'once' : 'twice'} (${r.hits} repeats in ${r.sample} rechecks).`).join(' ') : 'No Pack currently qualifies for new warnings.'} Local predictions leave agent instructions unchanged.</p>
      <h4>Controlled trial across all recorded enrollments</h4>
      ${
        enrolled
          ? `<div class="scroll"><table><thead><tr><th>Group</th><th>Pull requests</th><th>With a change</th><th>Green twice</th><th>Tokens per changed request</th></tr></thead><tbody>
      ${(['control', 'hint'] as const)
        .map((label) => {
          const g = trial[label]
          return `<tr><th scope="row">${label === 'hint' ? 'With reminder' : 'Without reminder'}</th><td>${n(g.prs)}</td><td>${pct(g.acted, g.prs)}</td><td>${pct(g.sustained, g.prs)}</td><td>${n(g.perAction === null ? null : Math.round(g.perAction))}</td></tr>`
        })
        .join('')}</tbody></table></div>`
          : '<p>No pull requests enrolled yet. The effect of reminders on repairs is still unknown.</p>'
      }
      <p>${trial.incomplete ? 'Missing usage or calls put new reminders on hold.' : held ? 'Reminders are on hold. Review the affected Pack.' : trial.enough ? 'Review the results before expanding.' : 'The trial needs at least 10 pull requests per group in a Pack.'} There is no automatic rollout.</p>
      <details data-panel="rules"><summary>How the experiment works</summary>
      <p>Predictions expire after 48 hours. A later task has to check the same suite on the same revision. A different failure clears the prediction even if the suite still fails. Untested paths earn no credit.</p>
      <p>We use only information available before each assignment. A Pack needs 85% repeats across at least 12 rechecks, 8 jobs and 3 watches in 14 days. The rule tests one prior miss, then two, using up to 60 rechecks. Reminders stop when neither qualifies. The rule excludes results from jobs that received reminders.</p>
      <p>Green twice means two GitHub checks at least 24 hours apart on the published commit with passing tests, no open threads and no newer repair.</p></details>
    </div>
  </details>`
}

export function render(report: Evaluation, j: Journal) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'">
  <title>Wolfpack · Progress</title><style>${css}</style></head>
  <body><main>
    <header><div class="brand"><svg aria-hidden="true" width="31" height="31" viewBox="0 0 32 32" fill="currentColor"><path d="M3 3 12 9 16 8 20 9 29 3 27 16 30 21 24 20 16 30 8 20 2 21 5 16Z"/><path fill="#f3f6f2" d="m8 13 6 3-1 2-4-2zm16 0-6 3 1 2 4-2zm-11 9h6l-3 3z"/></svg>Wolfpack</div>
      <small id="fresh">Updated ${date(report.at)} · ${count(report.sources, 'Pack')}</small></header>
    <nav aria-label="Reporting period"><h1>How’s Wolfpack doing?</h1>
      <div class="switch">${[1, 7].map((d) => `<button type="button" data-window="${d}" aria-pressed="${d === 7}">${windowLabel(d)}</button>`).join('')}</div>
    </nav>
    ${report.periods
      .map(
        (p) => `<section data-days="${p.days}" aria-label="Last ${windowLabel(p.days)}" ${p.days === 1 ? 'hidden' : ''}>
      ${jobs(p)}
      <div class="pair">${feedbackPanel(p.feedback, report.sources, report.feedbackQueue)}${repeatPanel(p, report.sources)}</div>
      <div class="caption">Compared with the previous ${windowLabel(p.days)}. Counts can change as jobs finish.</div>
      <h2 class="more">More detail</h2>${quests(p)}${repairs(p)}
    </section>`,
      )
      .join('')}
    ${workshop(report)}${warnings(report, j)}
    <footer>Private to this Mac · Updates every 15 minutes while signed in · Snapshot ${n(j.runs)}</footer>
  </main><script>
    function show(){
      const days=location.hash==='#1'?'1':'7'
      document.querySelectorAll('[data-days]').forEach(x=>x.hidden=x.dataset.days!==days)
      document.querySelectorAll('[data-window]').forEach(x=>x.setAttribute('aria-pressed',String(x.dataset.window===days)))
    }
    document.querySelectorAll('[data-window]').forEach(b=>b.onclick=()=>{if(location.hash!=='#'+b.dataset.window)history.pushState(history.state,'','#'+b.dataset.window)
      show()})
    window.addEventListener('hashchange',show)
    window.addEventListener('popstate',show)
    show()
    const panels=Array.from(document.querySelectorAll('details'))
    for(const panel of panels) {
      const key=(panel.closest('[data-days]')?.dataset.days || 'global')+panel.dataset.panel
      panel.open=!!history.state?.[key]
      panel.ontoggle=()=>history.replaceState({...history.state,[key]:panel.open},'')
    }
    document.querySelectorAll('.bars button').forEach(b=>{
      b.onfocus=b.onmouseenter=b.onclick=()=>document.querySelector('.axis output').textContent=b.getAttribute('aria-label')
    })
    const fresh=document.querySelector('#fresh')
    function freshness(){
      if(Date.now()-${report.at}>2100000 && !fresh.classList.contains('stale')){
        fresh.classList.add('stale')
        fresh.prepend('Update overdue · ')
      }
    }
    freshness()
    setInterval(freshness,60000)
    setTimeout(()=>location.reload(),300000)
  </script></body></html>`
}
