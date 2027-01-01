import { useEffect, useRef, useState } from 'react'
import { Check, CircleAlert, CircleCheck, LoaderCircle, MessagesSquare } from 'lucide-react'
import { api } from './cards'
import { Button } from './Button'
import type { GuideProgress } from '../runtime/therapy-guide'
import './behavior-guide.css'

const steps = ['Draft', 'Rehearse', 'Compare', 'Review']

function Steps({ step }: { step: number }) {
  return (
    <ol className="guide-steps" aria-label="Behavior change progress">
      {steps.map((title, index) => (
        <li key={title} aria-current={index === step ? 'step' : undefined} className={index < step ? 'complete' : ''}>
          <span>{index < step ? <Check size={12} /> : index + 1}</span>
          {title}
        </li>
      ))}
    </ol>
  )
}

export function BehaviorProgress({
  pack,
  member,
  name,
  onIdle,
}: {
  pack: string
  member: string
  name: string
  onIdle?: () => void
}) {
  const [status, setStatus] = useState<GuideProgress | null>(null)
  const [offline, setOffline] = useState(false)
  const idle = useRef(onIdle)
  idle.current = onIdle
  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const { progress } = await api.command('therapyList', { pack, member, progressOnly: true })
        if (stopped) return
        setOffline(false)
        if (progress) setStatus(progress)
        else if (idle.current) return idle.current()
      } catch {
        if (!stopped) setOffline(true)
      }
      if (!stopped) timer = setTimeout(poll, 900)
    }
    void poll()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [pack, member])
  const stage = status?.stage
  return (
    <section className="behavior-guide">
      <Steps step={stage === 'compare' ? 2 : stage === 'rehearse' ? 1 : 0} />
      <div role="status" className="guide-status">
        <LoaderCircle size={19} className="guide-spinner" />
        <div>
          <strong>
            {offline
              ? 'Reconnecting to the live update…'
              : stage === 'compare'
                ? 'Checking the same example with the current settings'
                : stage === 'rehearse'
                  ? 'Testing the draft in a simulation'
                  : status?.retry
                    ? name + ' is revising the draft and its check'
                    : stage === 'draft'
                      ? name + ' is drafting a change'
                      : 'Getting started…'}
          </strong>
          <p>
            {status?.retry
              ? status.voiceWord
                ? 'Trying an everyday example without the “' + status.voiceWord + '” requirement.'
                : 'Trying once more. The first check failed' + (status.failed ? ' — ' + status.failed : '.')
              : 'You can review the result before anything changes.'}
          </p>
        </div>
      </div>
    </section>
  )
}

type Plan = { case: string; pass: boolean; failures: string[]; reply?: string; tools: string[] }
export function BehaviorComparison({
  proposal,
  retried,
  onVoice,
  busy,
}: {
  proposal: {
    before: Plan | null
    passed: boolean
    rehearsal: Plan[]
    example?: string
    voiceWord?: string
    check?: string[]
  }
  retried: boolean
  busy: boolean
  onVoice: (word: string) => void
}) {
  const { before, passed, rehearsal, example, voiceWord } = proposal
  const after = before && rehearsal.find((r) => r.case === before.case)
  const issue = rehearsal.find((r) => !r.pass)?.failures[0]
  return (
    <div className="behavior-guide">
      {passed && <Steps step={3} />}
      <div className={'guide-status ' + (passed ? 'ready' : 'paused')} role="status">
        {passed ? <CircleCheck size={20} /> : <CircleAlert size={20} />}
        <div>
          <strong>
            {passed
              ? 'Ready for your review'
              : retried
                ? 'The second try still needs work'
                : 'The draft needs another pass'}
          </strong>
          <p>
            {passed
              ? (retried ? 'The revised draft passed. ' : '') +
                'Check the replies and edits below. Your current settings are still active.'
              : voiceWord
                ? 'This test requires the word “' +
                  voiceWord +
                  '”. If you only meant to change the tone, try an everyday question without that requirement. All other checks stay in place.'
                : issue
                  ? 'The check failed — ' + issue + '. Your draft is saved.'
                  : rehearsal.length
                    ? 'The comparison needs another check. Your current settings are still active.'
                    : 'There’s no test for this draft yet. Your current settings are still active.'}
          </p>
          {!passed && voiceWord && (
            <Button variant="default" type="button" disabled={busy} onClick={() => onVoice(voiceWord)}>
              Test the voice instead
            </Button>
          )}
        </div>
      </div>
      {before && after && (
        <div className="guide-demo">
          <div className="guide-caption">
            <MessagesSquare size={15} /> Simulated conversation
          </div>
          {example && <p className="guide-question">{example}</p>}
          <div className="guide-pair">
            {[before, after].map((r, i) => (
              <div key={i}>
                <div className="guide-caption">
                  <strong>{i ? 'Proposed' : 'Current'}</strong>
                  <span>{r.pass ? 'Passed' : r.reply === undefined ? 'Unavailable' : 'Missed check'}</span>
                </div>
                <p>{r.reply || (r.tools.length ? 'No written reply' : 'No reply to preview')}</p>
                {r.tools.length > 0 && <small>{r.tools.join(' → ')}</small>}
              </div>
            ))}
          </div>
          {proposal.check?.length ? <small>Checked for {proposal.check.join(' · ')}</small> : null}
          <small>Tools were simulated. Judge the tone yourself.</small>
        </div>
      )}
    </div>
  )
}
