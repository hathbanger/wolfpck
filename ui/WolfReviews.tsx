import { useEffect, useState } from 'react'
import { MessageSquareText, PencilLine, Undo2 } from 'lucide-react'
import {
  feedbackFocuses,
  focusLabels,
  type FeedbackFocus,
  replyVerdicts,
  verdictLabels,
  type ReplyVerdict,
} from '../runtime/reply-verdicts'
import type { BlueprintReview } from '../runtime/workshop/blueprint'
import type { WolfReply } from '../runtime/workshop/wolf-activity'
import { api } from './api'
import { ChangeFeedback, type ChangeRating } from './ChangeFeedback'

export type ReviewScope = { pack: string; source: string; member: string; updated: () => void }
const why = (e: unknown) => (e instanceof Error ? e.message : 'Could not confirm your feedback. Please refresh.')

export function EditReview({
  scope,
  edit,
  review,
}: {
  scope: ReviewScope
  edit: number
  review: BlueprintReview | null
}) {
  const { pack, source, member, updated } = scope
  const [busy, save] = useState(false),
    [error, fail] = useState('')
  const [draft, write] = useState<string>()
  const [current, show] = useState(review)
  useEffect(() => {
    if (draft === undefined && !busy) show(review)
  }, [review])
  async function send(value: ChangeRating | null, note = current?.note ?? '') {
    if (busy) return
    save(true)
    fail('')
    try {
      const result = await api.command('workshopBlueprintFeedback', {
        pack,
        source,
        member,
        target: 'edit',
        edit,
        value,
        expected: current?.at ?? null,
        note,
      })
      if (result?.edit !== edit || (result.review?.value ?? null) !== value)
        throw Error('Could not confirm the change rating.')
      show(result.review)
      write(undefined)
      updated()
    } catch (e) {
      fail(why(e))
      write(undefined)
      updated()
    } finally {
      save(false)
    }
  }
  return (
    <div className="wt-edit-review">
      <ChangeFeedback
        value={current?.value ?? null}
        disabled={busy || draft !== undefined}
        onChange={(v) => void send(v)}
      />
      {current && draft === undefined && (
        <div className="bp-line">
          <span className="bp-note">{current.note || 'Only your review of this edit'}</span>
          <button className="wt-link" disabled={busy} onClick={() => write(current.note)}>
            <PencilLine size={13} />
            {current.note ? 'Edit note' : 'Add a note'}
          </button>
        </div>
      )}
      {draft !== undefined && (
        <div className="wt-note">
          <textarea
            aria-label="Change feedback note"
            rows={2}
            maxLength={280}
            value={draft}
            onChange={(e) => write(e.target.value)}
          />
          <button
            className="wt-link"
            disabled={busy}
            onClick={() => {
              write(undefined)
              show(review)
            }}
          >
            Cancel
          </button>
          <button
            className="shop-plain"
            disabled={busy}
            onClick={() => current && void send(current.value, draft.trim())}
          >
            Save note
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}

export function ReplyReviews({ scope, turn }: { scope: ReviewScope; turn: number }) {
  const { pack, source, member, updated } = scope
  const [rows, set] = useState<WolfReply[]>(),
    [error, fail] = useState(''),
    [busy, save] = useState(''),
    [readError, readFailed] = useState('')
  const [reload, refresh] = useState(0)
  useEffect(() => {
    let live = true
    void api
      .command('workshopBlueprintReplies', { pack, source, member })
      .then((replies: WolfReply[]) => {
        if (live) {
          set(replies)
          readFailed('')
        }
      })
      .catch((e: unknown) => {
        if (live) {
          set(undefined)
          readFailed(why(e))
        }
      })
    return () => {
      live = false
    }
  }, [pack, source, member, turn, reload])
  async function rate(row: WolfReply, verdict: ReplyVerdict | null, focus: FeedbackFocus | null = null) {
    if (busy || (verdict === row.verdict && focus === row.focus)) return
    save(row.event)
    fail('')
    try {
      const result = await api.command('workshopBlueprintFeedback', {
        pack,
        source,
        member,
        target: 'reply',
        thread: row.thread,
        event: row.event,
        verdict,
        expected: row.verdict,
        expectedFocus: row.focus,
        focus,
      })
      if (result?.event !== row.event || result.verdict !== verdict || (result.focus ?? null) !== focus)
        throw Error('Could not confirm this reply rating.')
      set((old) => old?.map((item) => (item.event === row.event ? { ...row, verdict, focus } : item)))
    } catch (e) {
      fail(why(e))
      refresh((t) => t + 1)
    } finally {
      save('')
      updated()
    }
  }
  return (
    <section className="wt-replies" aria-label="Rate recent replies">
      <p>Replies to your own DMs from the last seven days. Your private ratings also appear in chat.</p>
      {error && <p role="alert">{error}</p>}
      {readError && <p role="alert">{readError}</p>}
      {!rows && !readError && <p role="status">Reading replies…</p>}
      {rows?.length === 0 && <p className="bp-note">No personal replies to rate this week.</p>}
      {rows?.map((row) => (
        <article key={row.event}>
          <div className="bp-line bp-note">
            <span>
              <MessageSquareText size={14} /> {new Date(row.at).toLocaleString()}
            </span>
            {row.verdict && (
              <button className="wt-link" disabled={!!busy} onClick={() => void rate(row, null)}>
                <Undo2 size={14} />
                Undo rating
              </button>
            )}
          </div>
          {row.question && (
            <div className="bp-owner">
              <b>You</b> {row.question}
              {row.shortened && '…'}
            </div>
          )}
          <div className="wt-reply">
            {row.text}
            {row.truncated && '… (long reply shortened)'}
          </div>
          <div className="wt-verdicts" role="group" aria-label="Rate this reply">
            {replyVerdicts.map((v) => (
              <button
                key={v}
                disabled={!!busy}
                aria-pressed={row.verdict === v}
                onClick={() => void rate(row, v, v === row.verdict ? row.focus : null)}
              >
                {verdictLabels[v]}
              </button>
            ))}
          </div>
          {row.verdict && row.focus !== undefined && (
            <label className="bp-line bp-note">
              What mattered most?
              <select
                disabled={!!busy}
                value={row.focus ?? ''}
                onChange={(e) => void rate(row, row.verdict, (e.target.value || null) as FeedbackFocus | null)}
              >
                <option value="">{row.focus ? 'Remove reason' : 'Add why'}</option>
                {feedbackFocuses.map((k) => (
                  <option key={k} value={k}>
                    {focusLabels[k]}
                  </option>
                ))}
              </select>
              <small>A reason earns 2 more review XP per linked job.</small>
            </label>
          )}
        </article>
      ))}
    </section>
  )
}
