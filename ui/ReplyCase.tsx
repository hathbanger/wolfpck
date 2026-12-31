import { useState } from 'react'
import { Button } from './Button'
import type { ReplyVerdict } from '../runtime/reply-verdicts'

export type ReplyCase = {
  key: string
  label: string
  verdict: ReplyVerdict
  jobs: number
  reasons?: string[]
  prompt: string
  costs: (number | null)[]
}

export function ReviewReplyCase({
  item,
  busy,
  open,
}: {
  item: ReplyCase
  busy: boolean
  open: (args: Record<string, unknown>) => void
}) {
  const [prompt, setPrompt] = useState(item.prompt)
  const [keyword, setKeyword] = useState('')
  const [check, setCheck] = useState(
    item.verdict === 'unnecessary' ? 'avoidAsk' : item.verdict === 'shouldAsk' ? 'ask' : 'mustMention',
  )
  const [value, setValue] = useState('')
  const question = check === 'ask' || check === 'avoidAsk'
  const tool = check.endsWith('Call')
  const ready =
    (question || value.trim()) && keyword.trim() && prompt.trim().toLowerCase().includes(keyword.trim().toLowerCase())
  const test =
    check === 'mustMention'
      ? 'include'
      : check === 'mustNotMention'
        ? 'avoid'
        : check === 'mustCall'
          ? 'call'
          : 'avoid calling'
  return (
    <details className="reply-case">
      <summary>
        {item.label} · {item.jobs} jobs
      </summary>
      {!!item.reasons?.length && <p>What mattered in these examples · {item.reasons.join(' · ')}</p>}
      {item.verdict === 'expensive' ? (
        <>
          <p>Reported model spend by this agent through each of the two rated replies</p>
          <strong>{item.costs.map((c) => (c === null ? 'Unknown' : '$' + c.toFixed(4))).join(' · ')}</strong>
          <p>Compare metered runs of the same job. Rehearsals simulate tools and cannot prove savings.</p>
        </>
      ) : (
        <>
          <p>
            Review and edit one example. Remove private details. Saving adds this test to the agent’s regression cases.
            Future rehearsals send it to the agent’s model.
          </p>
          <label>
            Test request
            <textarea rows={2} maxLength={2000} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          </label>
          <label>
            Watch future requests containing
            <input
              placeholder="A distinctive phrase from the request"
              maxLength={120}
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
            />
          </label>
          <div>
            <select
              aria-label="Expected behavior"
              value={check}
              onChange={(e) => {
                setCheck(e.target.value)
                setValue('')
              }}
            >
              <option value="ask">Ask the owner</option>
              <option value="avoidAsk">Proceed without asking</option>
              <option value="mustMention">Reply must include</option>
              <option value="mustNotMention">Reply must avoid</option>
              <option value="mustCall">Must call tool</option>
              <option value="mustNotCall">Must avoid tool</option>
            </select>
            {!question && (
              <input
                aria-label="Expected phrase or tool"
                maxLength={tool ? 80 : 120}
                placeholder={tool ? 'team.ask_owner' : 'Word or phrase'}
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            )}
          </div>
          <Button
            disabled={busy || !ready}
            onClick={() => {
              const expect = {
                appliesTo: [keyword.trim()],
                ...(question ? { askOwner: check === 'ask' } : { [check]: [value.trim()] }),
              }
              const instruction = question
                ? check === 'ask'
                  ? 'ask the owner.'
                  : 'proceed without asking.'
                : `${test} “${value.trim()}”.`
              open({
                note: `${item.label}. For this example, ${instruction}`,
                feedback: { key: item.key, prompt: prompt.trim(), expect },
              })
            }}
          >
            Save case and start session
          </Button>
        </>
      )}
    </details>
  )
}
