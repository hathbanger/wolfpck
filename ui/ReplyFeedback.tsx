import { useEffect, useRef, useState } from 'react'
import {
  BadgeDollarSign,
  CircleHelp,
  MessageSquarePlus,
  Repeat2,
  ShieldQuestion,
  ThumbsDown,
  ThumbsUp,
  Undo2,
} from 'lucide-react'
import { replyVerdicts, verdictLabels, type ReplyVerdict } from '../runtime/reply-verdicts'
import { ActionMenu, type MenuAnchor } from './ActionMenu'
import { api } from './api'
import type { Row } from './cards'

const icons = {
  nailed: ThumbsUp,
  missed: ThumbsDown,
  expensive: BadgeDollarSign,
  unnecessary: CircleHelp,
  shouldAsk: ShieldQuestion,
  forgot: Repeat2,
}
type Ratings = Record<string, ReplyVerdict>
type View = { pack: string; thread: string; ratings: Ratings }

// One private read per conversation, including replies loaded by scrolling.
// Keep ratings out of shared snapshots and ordinary emoji reactions.
export function useReplyFeedback(pack: string, thread: string, enabled: boolean, fail: (s: string) => void) {
  const [view, setView] = useState<View>()
  const [menu, setMenu] = useState<MenuAnchor & { event: string }>()
  const [saving, setSaving] = useState('')
  const [refresh, reload] = useState(0)
  const generation = useRef(0)
  useEffect(() => {
    const seq = ++generation.current
    setView(undefined)
    setMenu(undefined)
    setSaving('')
    if (!enabled || !thread || !pack) return
    void api
      .command('replyFeedback', { pack, thread })
      .then((rows: { event: string; verdict: ReplyVerdict }[]) => {
        if (seq === generation.current && Array.isArray(rows))
          setView({ pack, thread, ratings: Object.fromEntries(rows.map((r) => [r.event, r.verdict])) })
      })
      .catch(() => {}) // A paired server may still be on a version without reply feedback.
    return () => {
      generation.current++
    }
  }, [pack, thread, enabled, refresh])

  async function save(event: string, verdict: ReplyVerdict | null) {
    const seq = generation.current
    const expected = view?.ratings[event] ?? null
    setMenu(undefined)
    if (expected === verdict || saving) return
    setSaving(event)
    try {
      const saved = await api.command('setReplyFeedback', { pack, thread, event, verdict, expected })
      if (saved?.event !== event || saved.verdict !== verdict) throw Error('Could not confirm feedback.')
      if (seq === generation.current)
        setView((prev) => {
          if (!prev) return prev
          const ratings = { ...prev.ratings }
          if (verdict) ratings[event] = verdict
          else delete ratings[event]
          return { ...prev, ratings }
        })
    } catch (error) {
      if (seq === generation.current) {
        fail((error as Error).message)
        reload((n) => n + 1)
      }
    } finally {
      if (seq === generation.current) setSaving('')
    }
  }

  return (e: Row) => {
    if (
      !enabled ||
      view?.pack !== pack ||
      view.thread !== thread ||
      e.kind !== 'text' ||
      e.hidden ||
      e.body?.appBuild ||
      typeof e.body?.text !== 'string' ||
      !e.body.text.trim()
    )
      return null
    const current = view.ratings[e.id]
    const Icon = current ? icons[current] : MessageSquarePlus
    const open = menu?.event === e.id
    const label = current ? 'Change feedback · ' + verdictLabels[current] : 'Give feedback on this reply'
    return (
      <>
        <button
          type="button"
          className="reply-feedback"
          data-rated={!!current}
          aria-label={label}
          title={label}
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={!!saving}
          onClick={(event) => {
            const trigger = event.currentTarget
            const box = trigger.getBoundingClientRect()
            setMenu({ event: e.id, trigger, x: box.left, y: box.bottom + 4 })
          }}
        >
          <Icon size={13} aria-hidden="true" />
          {saving === e.id ? 'Saving…' : current ? verdictLabels[current] : 'Feedback'}
        </button>
        {open && menu && (
          <ActionMenu label="Reply feedback" anchor={menu} close={() => setMenu(undefined)}>
            <div className="reply-verdicts">
              <small>Rate this reply</small>
              {replyVerdicts.map((v) => {
                const Mark = icons[v]
                return (
                  <button
                    key={v}
                    type="button"
                    role="menuitemradio"
                    aria-checked={current === v}
                    onClick={() => void save(e.id, v)}
                  >
                    <Mark aria-hidden="true" />
                    {verdictLabels[v]}
                  </button>
                )
              })}
              {current && (
                <button type="button" role="menuitem" onClick={() => void save(e.id, null)}>
                  <Undo2 />
                  Remove feedback
                </button>
              )}
            </div>
          </ActionMenu>
        )}
      </>
    )
  }
}
