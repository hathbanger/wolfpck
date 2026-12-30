import type { Evaluation } from './evaluate.ts'
import type { Journal } from './ledger.ts'
import { signals } from './session-signals.ts'
import { replyVerdicts, verdictLabels } from '../../runtime/reply-verdicts.ts'

function escape(s: string) {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}
const n = (x: number | null) => (x === null ? '—' : x.toLocaleString('en-US'))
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
function change(a: number | null, b: number | null) {
  if (a === null || b === null) return 'No comparison yet'
  const d = (a - b) * 100
  return (d > 0 ? '+' : '') + d.toFixed(1) + ' pp vs prior period'
}

function feedbackPanel([now, prior]: Evaluation['periods'][number]['feedback'], packs: number) {
  const header = `<h3>Reply feedback</h3><small>${now.sources} / ${packs} Packs recording feedback</small>`
  if (!now.sources) return `<article>${header}<p>Waiting for Packs with feedback support.</p></article>`
  if (!now.ratings && !prior.ratings && !now.reviewed)
    return `<article>${header}<p>Hover over a reply in desktop chat and choose Feedback. Rate good replies too. Repeat misses appear in the agent’s Library under Therapy.</p></article>`
  return `<div class="grid pair"><article>${header}
    <table><thead><tr><th>Rating</th><th>Now</th><th>Prior</th></tr></thead><tbody>
      ${replyVerdicts.map((v) => `<tr><td>${verdictLabels[v]}</td><td>${n(now.verdicts[v])}</td><td>${n(prior.verdicts[v])}</td></tr>`).join('')}
    </tbody></table>
    <p>${n(now.ratings)} replies rated. ${n(now.completed)} linked to completed jobs or turns, ${n(now.goalsMet)} to verified goals. ${n(now.unlinked)} unlinked. ${n(now.priced)} with reported spend.</p>
    <small>Ratings are voluntary. A completed job can still miss the mark.</small></article>
    <article><h3>Checks after a fix</h3><strong>${pct(now.passing, now.checked)}</strong>
    <p>${n(now.passing)} of ${n(now.checked)} later matching jobs passed the owner’s check for cases opened this period. ${n(prior.passing)} of ${n(prior.checked)} for the prior period.</p>
    <p>${n(now.reviewed)} feedback sessions opened · ${n(now.applied)} fixes applied</p>
    <hr><h3>Repeat feedback</h3><p>${n(now.repeats)} recurring issues, previously ${n(prior.repeats)}. Each needs the same rating on two distinct jobs or turns for one agent in one Pack. Review them in Library → Therapy.</p>
    <small>Simulated rehearsals never count as later jobs. Cost comparisons need metered runs.</small></article></div>`
}

function period(p: Evaluation['periods'][number], sources: number) {
  const {
    score: s,
    previous: b,
    predictions: f,
    owners: [o, prior],
  } = p
  const gap = Math.max(0, Math.ceil(o.jobs * 0.98) - o.completed)
  return `<section data-days="${p.days}" ${p.days === 1 ? 'hidden' : ''}>
    <div class="grid metrics">
      <article><h3>Rounds with a GitHub action</h3><strong>${pct(s.actions, s.jobs)}</strong>
        <p>${n(s.actions)} of ${n(s.jobs)} pushed a commit or resolved a thread. ${n(s.completed)} finished.</p><small>${change(s.rate, b.rate)}</small></article>
      <article><h3>Uncached input per action round</h3><strong>${n(s.recordedPerAction)}</strong>
        <p>${n(s.uncached)} tokens recorded across all rounds. ${n(s.measured)}/${n(s.calls)} calls measured.</p>
        <small>${s.measured !== s.calls || s.noCalls ? 'Partial usage · ' : ''}Prior period ${n(b.recordedPerAction)}</small></article>
      <article><h3>Finished without an input card</h3><strong>${pct(o.completed, o.jobs)}</strong>
        <p>${n(o.completed)} of ${n(o.jobs)} owner jobs. ${n(o.asked)} asked for input.</p>
        <small>98% benchmark · ${o.jobs ? n(gap) + ' short' : 'No jobs'} · prior ${pct(prior.completed, prior.jobs)}</small></article>
    </div>
    <div class="grid pair">
      <article><h2>Where to investigate</h2><p>Same revision, two or more rounds without a recorded push or resolution. Tokens cover those rounds only.</p>
        <div class="scroll"><table><thead><tr><th>PR &amp; head</th><th>No action</th><th>Same evidence</th><th>Uncached</th></tr></thead><tbody>
        ${p.queue.map((q) => `<tr><td>#${q.number} <code>${escape(q.head)}</code></td><td>${q.unconfirmed} / ${q.rounds}</td><td>${q.repeated || '—'}</td><td>${n(q.uncached)}</td></tr>`).join('')}
        </tbody></table></div>
        <p>${p.queue.length ? 'A useful diagnosis may have no GitHub action. A dash means no confirmed repeat. Older rounds lack evidence signatures.' : 'No repeated rounds in this window.'}</p>
        <hr><h3>Conflict checks</h3><p>${p.conflictHolds === null ? 'Waiting for a server with conflict tracking.' : n(p.conflictHolds) + ' distinct waits held through uncertain GitHub readings. Repeated polls count once.'}</p>
      </article>
      <article><h2>Replay of runner warnings</h2>
        <strong>${pct(f.hits, f.rechecked)}</strong><p>${n(f.hits)} of ${n(f.rechecked)} retested paths hit the dependency blocker again. ${n(f.paths - f.rechecked)} untested paths were left unscored.</p>
        <div class="meter"><i style="width:${(100 * f.hits) / (f.paths || 1)}%"></i><b style="width:${(100 * (f.rechecked - f.hits)) / (f.paths || 1)}%"></b></div>
        <small>Repeat · cleared · unscored &nbsp; / &nbsp; ${n(f.paths)} predictions</small>
        <p>Warnings caught ${n(f.hits)} of ${n(f.blocked)} recorded blockers (${pct(f.hits, f.blocked)}). Across all ${n(f.checked)} observed job and path pairs, ${pct(f.blocked, f.checked)} were blocked.</p>
        ${p.conflictHolds === null ? '<p>Older records omit passes on edited code. This can inflate the repeat rate. Only fresh records can enable reminders.</p>' : ''}
        <hr><h3>Restart interruptions</h3><p>${n(s.pauses)} stopped calls near a recorded pause used ${n(s.pausedInput)} uncached input tokens. Some work may have been reused.</p>
      </article>
    </div>
    ${feedbackPanel(p.feedback, sources)}
    <article>
      <h3>Recurring session issues</h3>
      <p>Each row counts tasks for chat notices or jobs for tool failures. A repeat means the same issue happened at least twice in that task or job during the period.</p>
      <div class="scroll"><table><thead><tr><th>Signal</th><th>Affected</th><th>Prior</th><th>With repeats</th><th>Prior repeats</th><th>Packs</th></tr></thead><tbody>
      ${p.sessions[0]
        .map(({ key, affected, repeated, sources: covered }, i) => {
          const before = p.sessions[1][i]
          const count = (v: number) => n(covered ? v : null)
          return `<tr><td>${signals[key]}</td><td>${count(affected)}</td><td>${count(before.affected)}</td><td>${count(repeated)}</td><td>${count(before.repeated)}</td><td>${covered} / ${sources}</td></tr>`
        })
        .join('')}
      </tbody></table></div>
      <p>Checkpoints count underlying saves outside automated watch care, even when chat groups them. Missing workflows need a recorded path. Counts include older builds and vary with workload.</p>
    </article>
  </section>`
}

export function render(report: Evaluation, j: Journal) {
  const { trend, policies, trial, workshop: w } = report
  const max = Math.max(1, ...trend.map((d) => d.jobs))
  const scored = j.hits + j.cleared
  const rule = policies.filter((p) => p.threshold && !p.held)
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'">
  <title>Wolfpack · Repair outcomes</title><style>
  *{box-sizing:border-box}body{margin:0;background:#f4f5ef;color:#16332b;font:15px/1.48 -apple-system,BlinkMacSystemFont,Arial,sans-serif;font-variant-numeric:tabular-nums}
  main{max-width:1180px;margin:auto;padding:28px 30px 60px}header,.row,.foot,nav{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
  header{margin-bottom:20px}header b{font-size:17px;letter-spacing:-.03em}small,code,.foot{font-size:12px;color:#51655c}
  h1,h2,h3,p,strong{margin:0}h1{font-size:clamp(29px,4vw,44px);letter-spacing:-.048em;line-height:1.13}
  h2{font-size:20px;letter-spacing:-.03em}h3{font-size:14px;font-weight:600}p{color:#50625c;font-size:14px;margin:9px 0}
  strong{display:block;font-size:34px;letter-spacing:-.04em;margin-top:8px;line-height:1.15}
  .hero{border-radius:20px;background:#103b33;padding:28px 32px;color:#fff}.hero p,.hero small{color:#c6ddd4}
  .tag{font-size:11px;text-transform:uppercase;letter-spacing:.13em;font-weight:700;color:#c4ef89;margin-bottom:12px}
  .hero .row{margin-top:22px;border-top:1px solid #42655d;padding-top:16px}.hero strong{color:#cdf896;font-size:26px;margin:0}
  .grid{display:grid;gap:14px;margin:14px 0}.metrics{grid-template-columns:repeat(3,minmax(0,1fr))}.pair{grid-template-columns:minmax(0,1.45fr) minmax(0,1fr)}
  article{background:#fff;border:1px solid #dfe4db;border-radius:16px;padding:21px;min-width:0;overflow-wrap:anywhere}
  nav{margin-top:24px}button{background:transparent;border:none;border-radius:20px;font:inherit;font-weight:600;cursor:pointer;padding:7px 15px;color:inherit}
  button[aria-pressed=true]{background:#163b31;color:white}.scroll{overflow:auto}table{width:100%;border-collapse:collapse;font-size:13px;white-space:nowrap}
  th,td{text-align:right;border-bottom:1px solid #edf0e9;padding:8px 4px}th{font-size:12px;color:#61746e}th:first-child,td:first-child{text-align:left}
  .bars{height:122px;display:flex;gap:2%;align-items:end;margin:14px 0 7px;border-bottom:1px solid #c3d4c8}
  .bars div{width:6%;background:#c9dcd4;position:relative;border-radius:4px 4px 0 0}.bars i{position:absolute;bottom:0;width:100%;background:#13735a}
  .meter{display:flex;height:12px;border-radius:20px;background:#e6e9e3;overflow:hidden;margin:17px 0 5px}.meter i{background:#13735a}.meter b{background:#e2a04b}
  hr{border:0;border-top:1px solid #e1e6df;margin:22px 0}details{margin-top:18px}summary{cursor:pointer;font-weight:600}
  @media(max-width:820px){main{padding:18px 14px}.metrics,.pair{grid-template-columns:1fr}.hero,article{padding:18px}.hero .row{display:grid;grid-template-columns:1fr 1fr}.grid{gap:10px}code{display:block}th,td{font-size:11px;padding:6px 2px;white-space:normal}}
  </style></head><body><main>
  <header><b>Wolfpack &nbsp; / &nbsp; Workshop</b><small id="fresh">${date(report.at)} · ${report.sources} Packs · run ${j.runs}</small></header>
  <div class="hero"><div class="tag">Local evaluation &nbsp; / &nbsp; Shadow mode</div><h1>Are repairs getting better?</h1>
    <p>${rule.length ? rule.map((r) => `${escape(r.name)} predicts a repeat when the same suite lacked a dependency ${r.threshold === 1 ? 'once' : 'twice'} on the same revision (${r.hits}/${r.sample} recent rechecks).`).join(' ') : 'No Pack currently meets the threshold for warnings.'} Local predictions leave worker instructions unchanged.</p>
    <div class="row"><div><strong>${n(j.pending)}</strong><small>Paths awaiting retest · ${n(j.numbers)} PR numbers</small></div>
    <div><strong>${n(scored)}</strong><small>Scored since ${short(j.since)}</small></div>
    <div><strong>${pct(j.hits, scored)}</strong><small>Repeated blocker · ${j.expired} expired · ${j.excluded} excluded</small></div>
    <div><strong>${trial.control.prs + trial.hint.prs ? trial.control.sustained + trial.hint.sustained : 'No trial yet'}</strong>
    <small>${trial.control.prs + trial.hint.prs ? 'PRs green twice, 24h apart' : 'Effect on repairs unmeasured'}</small></div></div></div>
  <nav><h2>Outcomes &amp; efficiency</h2><div><button data-window="1" aria-pressed="false">24 hours</button><button data-window="7" aria-pressed="true">7 days</button></div></nav>
  ${report.periods.map((p) => period(p, report.sources)).join('')}
  <div class="grid pair"><article><h2>Repair volume · 14 days</h2><p>Daily rounds in light green. Dark green marks those with a GitHub action.</p>
  <div class="bars">${trend.map((d) => `<div tabindex="0" role="img" aria-label="${short(d.from)}, ${d.actions} actions in ${d.jobs} rounds" title="${short(d.from)} · ${d.actions} / ${d.jobs}" style="height:${(100 * d.jobs) / max}%"><i style="height:${(100 * d.actions) / (d.jobs || 1)}%"></i></div>`).join('')}</div>
  <div class="foot"><span>${short(trend[0].from)}</span><span>Peak ${n(Math.max(...trend.map((d) => d.jobs)))} rounds</span><span>${short(report.at)}</span></div></article>
  <article><h2>Workshop verification</h2>${
    w
      ? `<strong>${w.engineering.verified ?? 0} / ${Object.values(w.engineering).reduce((a, b) => a + b, 0)}</strong><p>Engineering tickets verified. ${w.engineering.blocked ?? 0} blocked · ${w.engineering.expired ?? 0} expired · ${w.engineering.assigned ?? 0} assigned.</p>
  <p>${w.engineering.verifying ?? 0} awaiting verification · ${w.closed} closed incidents, ${w.unavailable} unavailable sources, ${w.active} open with a local source.</p>`
      : '<p>No Workshop connected.</p>'
  }</article></div>
  <article><h2>Controlled trial</h2>
  ${
    trial.control.prs + trial.hint.prs
      ? `<table><thead><tr><th>Group</th><th>PRs</th><th>With action</th><th>Green twice</th><th>Input per PR with action</th></tr></thead><tbody>
  ${(['control', 'hint'] as const)
    .map((label) => {
      const group = trial[label]
      return `<tr><td>${label === 'hint' ? 'Reminder' : 'Control'}</td><td>${n(group.prs)}</td><td>${pct(group.acted, group.prs)}</td><td>${pct(group.sustained, group.prs)}</td><td>${n(group.perAction === null ? null : Math.round(group.perAction))}</td></tr>`
    })
    .join('')}</tbody></table>`
      : ''
  }
  <p>${trial.control.prs} control PRs · ${trial.hint.prs} with a prerequisite reminder. ${trial.incomplete ? 'At least one settled job has missing usage or no recorded call. New reminders are on hold.' : trial.regression || policies.some((p) => p.held) ? 'Safety hold. Review the affected Pack.' : trial.enough ? 'Review outcomes before expanding.' : 'Waiting for at least 10 PRs per group in a Pack.'} No automatic rollout.</p>
  <details><summary>How the scores work</summary>
  <p>Historical replay uses earlier evidence only. A Pack needs at least 85% repeats across 12 rechecks, 8 jobs and 3 watches in the last 14 days. These initial limits are provisional. The rule tests one prior miss, then two, using up to 60 rechecks. It withdraws when neither qualifies. Hinted outcomes are excluded from training.</p>
  <p>Forward predictions expire 48 hours after the original result. A new task has to start after the prediction and check the same suite on the same revision. A different failure clears the missing-dependency prediction but does not pass the suite. Missing checks never earn credit.</p>
  <p>Owner jobs start with owner text and use tools. The benchmark shows the gap if 98% applied to all jobs. The actual goal is verified completion without avoidable interruptions for eligible work. Older jobs lack a reliable eligibility flag. Keep required decisions and approvals.</p>
  <p>Windows use settled rounds with a recorded time. Historical rounds with no timestamp are absent. A repeated signature is recorded only on new assignments. Green follow-up requires two complete GitHub reads at least 24 hours apart on the published commit with passing checks, no open threads and no newer repair.</p>
  </details></article>
  </main><script>
  const show=days=>{
    document.querySelectorAll('[data-days]').forEach(x=>x.hidden=x.dataset.days!==days)
    document.querySelectorAll('button').forEach(x=>x.setAttribute('aria-pressed',String(x.dataset.window===days)))
  }
  document.querySelectorAll('button').forEach(b=>b.onclick=()=>{location.hash=b.dataset.window;show(b.dataset.window)})
  show(location.hash==='#1'?'1':'7')
  if(Date.now()-${report.at}>2100000)document.querySelector('#fresh').prepend('Stale snapshot · ')
  setTimeout(()=>location.reload(),300000)
  </script></body></html>`
}
