import { useState, useEffect } from 'react'
import { ChevronRight, RefreshCw, Repeat2 } from 'lucide-react'
import { scoredJourneys } from '../runtime/verification-origin'
import type { SageOutcomes } from '../runtime/workshop/sage-outcomes'
import { startVisibleRefresh } from './visible-interval'
import { api } from './api'
import { copyText } from './clipboard'
import { displayTime } from './display-time'
import './workshop-feedback-cases.css'

type Item = SageOutcomes['items'][number]
const kinds = {
  product: 'Product issue',
  skill: 'Skill review',
  evaluation: 'Judgment test',
  outcome: 'Outcome report',
}
const labels = {
  reported: 'Needs review',
  reproduced: 'Reproduced',
  fixed: 'Ready to test',
  passed: 'Retest passed',
  rechecked: 'Held for 7 days',
  failed: 'Failed again',
  confirmed: 'Owner verified',
  dismissed: 'Dismissed',
  skill: 'Sent to Dexter',
  evaluation: 'Added to Therapy',
}
const verbs = {
  reproduced: 'Record failure',
  fixed: 'Record fix',
  passed: 'Record passing test',
  rechecked: 'Confirm it still works',
  failed: 'Record a regression',
  confirmed: 'Confirm outcome',
  dismissed: 'Dismiss',
  skill: 'Send to Dexter',
  evaluation: 'Create Therapy case',
}
const hints = {
  reproduced: 'What failed, and how did you reproduce it?',
  fixed: 'Link the change or identify the fix and revision.',
  passed: 'Where did you repeat the original check, and what passed?',
  rechecked: 'What fresh evidence shows it still works?',
  failed: 'Where and how did the problem return?',
  confirmed: 'What did you independently verify at the destination?',
}
function details(item: Item) {
  const title = item.topic.replaceAll('-', ' ').replace(/\bios\b/gi, 'iOS')
  return [
    title,
    '',
    ...(item.summary === item.test ? [] : [item.summary, '']),
    'Regression check',
    item.test,
    ...item.steps
      .filter((s) => s.action !== 'skill' && s.action !== 'evaluation')
      .map((s) => [labels[s.action], new Date(s.at).toISOString(), s.evidence].join(' · ')),
  ].join('\n')
}

function CaseDetails({
  item,
  busy,
  save,
}: {
  item: Item
  busy: boolean
  save: (step: Record<string, unknown>) => void
}) {
  const [copied, copy] = useState('')
  const [evidence, note] = useState('')
  const [failed, regress] = useState(false)
  const [method, chooseMethod] = useState('github')
  const [build, revision] = useState('')
  const [destination, locate] = useState('')
  const [proof, pick] = useState('')
  const [requestCopied, showCopy] = useState(false)
  const [prompt, example] = useState('')
  const [phrase, requirePhrase] = useState('')
  const [confirm, ask] = useState(false)
  const action = failed ? 'failed' : item.next
  const needsProof = action === 'passed' || action === 'rechecked'
  const canFail = ['fixed', 'passed', 'rechecked', 'confirmed'].includes(item.state)
  return (
    <div className="sf-detail">
      {item.legacy && <small>From an earlier memory. Check for an existing issue before filing.</small>}
      <strong>{item.kind === 'product' ? 'Regression check' : 'What to check'}</strong>
      <p>{item.test}</p>
      {item.kind === 'product' && (
        <button
          type="button"
          className="shop-link"
          onClick={() =>
            void copyText(details(item)).then(
              () => copy('Issue draft copied'),
              () => copy('Couldn’t copy. Try again.'),
            )
          }
        >
          {copied || 'Copy issue draft with regression check'}
        </button>
      )}
      {item.kind === 'skill' &&
        !item.steps.some((s) => s.action === 'skill') &&
        (item.canReview ? (
          <details>
            <summary>Review with Dexter</summary>
            <p>Send this procedure and check to Dexter. Your Pack’s existing skill review and release rules apply.</p>
            <button type="button" className="shop-plain" disabled={busy} onClick={() => save({ action: 'skill' })}>
              Send to Dexter
            </button>
          </details>
        ) : (
          <small>Dexter needs a completed assignment. This report came from a conversation without one.</small>
        ))}
      {item.kind === 'evaluation' && !item.steps.some((s) => s.action === 'evaluation') && (
        <details>
          <summary>Create a judgment test</summary>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              save({ action: 'evaluation', prompt, expect: { mustMention: [phrase] } })
            }}
          >
            <label>
              New example for {item.wolf}
              <textarea
                minLength={12}
                maxLength={400}
                value={prompt}
                required
                onChange={(e) => example(e.target.value)}
              />
            </label>
            <label>
              Phrase the answer must include
              <input maxLength={120} required value={phrase} onChange={(e) => requirePhrase(e.target.value)} />
            </label>
            <button className="shop-plain" disabled={busy}>
              Create Therapy case
            </button>
          </form>
        </details>
      )}
      {item.steps.length > 0 && (
        <ol>
          {item.steps.map((s, i) => (
            <li key={i}>
              <strong>{labels[s.action]}</strong> · {displayTime(s.at)}
              <p>{['skill', 'evaluation'].includes(s.action) ? 'Reference ' + s.evidence : s.evidence}</p>
              {s.action === 'fixed' && s.target && <small>{s.target.split(' · ').slice(0, 2).join(' · ')}</small>}
              {s.proof && <small>Verified with receipt {s.proof.slice(0, 8)}</small>}
            </li>
          ))}
        </ol>
      )}
      {item.due && !item.ready && !failed && (
        <p>First retest passed. Check again on {displayTime(item.due)} or later.</p>
      )}
      {action && action in hints && (failed || item.ready) && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            save({
              action,
              evidence,
              ...(action === 'fixed'
                ? method === 'manual'
                  ? { manual: true }
                  : { destination: method === 'desktop' ? 'desktop/' + destination : destination, build }
                : {}),
              ...(needsProof ? { proof } : {}),
            })
          }}
        >
          {action === 'fixed' && (
            <>
              <label>
                Verification method
                <select
                  value={method}
                  onChange={(e) => {
                    chooseMethod(e.target.value)
                    locate('')
                    revision('')
                  }}
                >
                  <option value="github">GitHub Actions workflow</option>
                  <option value="desktop">Wolfpack desktop check</option>
                  <option value="manual">Manual check · no points</option>
                </select>
              </label>
              {method === 'manual' ? (
                <small>Record your own observation for any other destination. It won’t earn a verified point.</small>
              ) : (
                <>
                  <label>
                    {method === 'github' ? (
                      <>
                        Repository and numeric workflow ID
                        <input
                          required
                          maxLength={100}
                          placeholder="owner/repo#12345"
                          value={destination}
                          onChange={(e) => locate(e.target.value)}
                        />
                      </>
                    ) : (
                      <>
                        Desktop check
                        <select required value={destination} onChange={(e) => locate(e.target.value)}>
                          <option value="">Select a built-in check</option>
                          {scoredJourneys.map((journey) => (
                            <option key={journey} value={journey}>
                              {journey.replace(/-v1$/, '').replaceAll('-', ' ')}
                            </option>
                          ))}
                        </select>
                      </>
                    )}
                  </label>
                  <label>
                    {method === 'github' ? 'Full commit SHA' : 'Renderer build digest'}
                    <input
                      required
                      maxLength={64}
                      placeholder={method === 'github' ? '40 characters' : '64 characters'}
                      value={build}
                      onChange={(e) => revision(e.target.value)}
                    />
                  </label>
                </>
              )}
            </>
          )}
          {needsProof && (
            <>
              <p>
                Have {item.wolf} run the check in the original chat. Review the Verification card there before recording
                a pass.
              </p>
              <button
                type="button"
                className="shop-link"
                onClick={() =>
                  void copyText(
                    'Recheck this scenario at the named destination and revision. ' +
                      item.test +
                      (item.target?.startsWith('desktop/')
                        ? ' Use desktop.verify for the named journey and renderer build.'
                        : ' Use github.repository action=runs to inspect a new successful run of the named workflow on this exact commit. Do not start a workflow.') +
                      ' Only if the check passes, record work.proof with that read as evidence and this exact target: ' +
                      item.target,
                  ).then(
                    () => showCopy(true),
                    () => showCopy(false),
                  )
                }
              >
                {requestCopied ? 'Check request copied' : 'Copy check request'}
              </button>
              {item.proofs.length ? (
                <label>
                  Verification receipt
                  <select required value={proof} onChange={(e) => pick(e.target.value)}>
                    <option value="">Select a fresh check</option>
                    {item.proofs.map((r) => (
                      <option key={r.id} value={r.id}>
                        {displayTime(r.finished)} · {r.tool} · {r.id.slice(0, 8)}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <small>Waiting for a new receipt for this fix. Refresh cases after the check.</small>
              )}
            </>
          )}
          <label>
            {hints[action as keyof typeof hints]}
            <textarea required minLength={12} maxLength={400} value={evidence} onChange={(e) => note(e.target.value)} />
          </label>
          <button
            className="shop-go"
            disabled={busy || evidence.trim().length < 12 || (needsProof && !item.proofs.some((r) => r.id === proof))}
          >
            {verbs[action]}
          </button>
        </form>
      )}
      <div className="shop-row">
        {canFail && (
          <button
            className="shop-link"
            disabled={busy}
            onClick={() => {
              regress(!failed)
              note('')
            }}
          >
            {failed ? 'Cancel regression' : 'It failed again'}
          </button>
        )}
        {confirm ? (
          <>
            <button className="shop-plain" disabled={busy} onClick={() => save({ action: 'dismissed' })}>
              Remove case and any point
            </button>
            <button className="shop-link" onClick={() => ask(false)}>
              Cancel
            </button>
          </>
        ) : (
          <button className="shop-link" disabled={busy} onClick={() => ask(true)}>
            Dismiss case
          </button>
        )}
      </div>
    </div>
  )
}

export function WorkshopFeedbackCases({ pack }: { pack: string }) {
  const [data, set] = useState<SageOutcomes>()
  const [version, select] = useState('')
  const [filter, choose] = useState('')
  const [expanded, show] = useState(false)
  const [busy, wait] = useState(false)
  const [error, warn] = useState('')
  const [revision, reload] = useState(0)
  const [checking, check] = useState(true)
  useEffect(() => {
    // Cases span multiple Packs. Revalidate on wake and periodically while visible.
    // Keep unsent form state mounted, but never display stale reports during a read.
    let epoch = 0
    const hide = () => {
      if (document.hidden) {
        epoch++
        check(true)
      }
    }
    document.addEventListener('visibilitychange', hide)
    const stop = startVisibleRefresh(
      async (current) => {
        const request = ++epoch
        check(true)
        try {
          const result = await api.command('workshopFeedbackCases', { pack })
          if (current() && epoch === request) {
            set(result)
            warn('')
          }
        } catch {
          if (current() && epoch === request) {
            set(undefined)
            warn('Couldn’t load feedback cases.')
          }
        } finally {
          if (current() && epoch === request) check(false)
        }
      },
      15000,
      { refreshOnWake: true },
    )
    return () => {
      stop()
      document.removeEventListener('visibilitychange', hide)
    }
  }, [pack, revision])
  async function save(item: Item, step: Record<string, unknown>) {
    wait(true)
    try {
      await api.command('workshopFeedbackStep', {
        pack,
        step: { version: item.version, revision: item.revision, ...step },
      })
      check(true)
      wait(false)
      reload((n) => n + 1)
    } catch (e) {
      warn(
        String(e)
          .replace(/^.*?Error: (?:Error: )?/, '')
          .slice(0, 200),
      )
      wait(false)
    }
  }
  const visible = (data?.items ?? []).filter((i) => !filter || i.kind === filter).sort((a, b) => order(a) - order(b))
  function order(i: Item) {
    return i.next === 'rechecked' && i.ready ? 0 : i.state === 'failed' ? 1 : !i.next ? 4 : i.ready ? 2 : 3
  }
  return (
    <section className="shop-panel sf" aria-label="Sage feedback">
      <div className="shop-row">
        <h2>
          <Repeat2 size={18} aria-hidden /> Did the fixes hold?
        </h2>
        <button
          className="shop-link"
          disabled={busy}
          onClick={() => {
            check(true)
            reload((n) => n + 1)
          }}
        >
          <RefreshCw size={13} aria-hidden /> Refresh cases
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {checking && <p role="status">Checking access…</p>}
      {data && (
        <div hidden={checking}>
          <p className="shop-footnote">Sage · Owner checks across participating Packs</p>
          <dl>
            <div>
              <dt>Cases</dt>
              <dd>{data.items.length}</dd>
            </div>
            <div>
              <dt>Repeated</dt>
              <dd>{data.reopened}</dd>
            </div>
            <div>
              <dt>Recheck due</dt>
              <dd>{data.due}</dd>
            </div>
            <div>
              <dt>Sage points</dt>
              <dd>{data.verified}</dd>
            </div>
          </dl>
          <p className="shop-footnote">
            {data.tested > 0 && (
              <>
                <strong>
                  {data.verified} of {data.tested}
                </strong>{' '}
                tested fixes passed a second check at least 7 days later.{' '}
                {data.waiting > 0 && <>{data.waiting} awaiting follow-up. </>}
              </>
            )}
            Sage earns a point for two checks on the same fix, at least 7 days apart. Each needs a fresh receipt and
            your confirmation. A repeat removes the point.
          </p>
          {data.items.length > 0 && (
            <div className="sf-filters">
              {['', ...Object.keys(kinds)].map((key) => (
                <button
                  type="button"
                  key={key}
                  aria-pressed={key === filter}
                  onClick={() => {
                    choose(key)
                    show(false)
                    select('')
                  }}
                >
                  {key ? kinds[key as Item['kind']] : 'All'}{' '}
                  <small>{key ? data.items.filter((i) => i.kind === key).length : data.items.length}</small>
                </button>
              ))}
            </div>
          )}
          {visible.slice(0, expanded ? undefined : 4).map((item) => (
            <div key={item.version} className="sf-item">
              <button
                className="sf-toggle"
                aria-expanded={version === item.version}
                onClick={() => select(item.version === version ? '' : item.version)}
              >
                <span>
                  <small>
                    {item.packName} · {item.wolf} · {kinds[item.kind]}
                    {item.repeats ? ' · ' + (item.repeats + 1) + ' reports' : ''}
                  </small>
                  <strong>{item.topic.replaceAll('-', ' ').replace(/\bios\b/gi, 'iOS')}</strong>
                </span>
                <span className="sf-state" data-held={item.points || undefined}>
                  {item.next === 'rechecked' && item.ready ? 'Recheck due' : labels[item.state]}
                </span>
                <ChevronRight size={14} aria-hidden />
              </button>
              {version === item.version && (
                <>
                  {item.test !== item.summary && <p>{item.summary}</p>}
                  <CaseDetails key={item.revision} item={item} busy={busy} save={(step) => void save(item, step)} />
                </>
              )}
            </div>
          ))}
          {!visible.length && (
            <p className="shop-footnote">
              {filter
                ? 'No cases of this type.'
                : 'New product reports, skill reviews and judgment tests will appear here.'}
            </p>
          )}
          {visible.length > 4 && (
            <button className="shop-link" onClick={() => show(!expanded)}>
              {expanded ? 'Show fewer' : 'Show all ' + visible.length + ' cases'}
            </button>
          )}
        </div>
      )}
    </section>
  )
}
