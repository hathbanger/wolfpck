import { BookOpen, CornerDownRight, Flag, Radar, Route, TriangleAlert, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { useChatSides } from '../SideSessions'
import { api, type Row } from '../cards'
import type { ActionsState } from './useActions'
import { chatQuestions } from './chat-questions'

const icons = [Radar, TriangleAlert, Flag, BookOpen]

export function ChatQuestions({
  agent,
  disabled,
  ask,
}: {
  agent: Row
  disabled: boolean
  ask: (text: string) => void
}) {
  const listing = useChatSides()
  if (!listing?.tools?.questions) return null
  return (
    <div role="group" className="chat-questions" aria-label={'Ask ' + agent.name}>
      {chatQuestions(agent).map(({ label, text }, i) => {
        const Icon = icons[i]
        return (
          <button
            type="button"
            key={text}
            disabled={disabled}
            title={text}
            aria-description={text}
            onClick={() => ask(text)}
          >
            <Icon aria-hidden size={14} />
            <span>{label}</span>
          </button>
        )
      })}
    </div>
  )
}

type ReportProps = {
  pack: string
  thread: string
  event: string
  task: string
  copy?: boolean
  report: string
  time: string
  name: string
  open: (id: string, thread: string) => void
  act: ActionsState['act']
}

export function ReportQuest({ pack, thread, event, task, copy, report, time, name, open, act }: ReportProps) {
  const listing = useChatSides()
  const box = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const [goal, setGoal] = useState(
    'Check what’s changed since this report. Bring back the biggest open issue, the evidence and your recommended next step. Keep the findings here.',
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<{ text: string; key: string }>(undefined)
  const [uncertain, setUncertain] = useState(false)
  const [source, setSource] = useState<{ thread: string; name: string; text: string }>()
  const [lookupError, setLookupError] = useState('')
  if (!copy && !listing?.tools?.reportQuests) return null
  const active = !copy && listing?.sides.find((s) => !s.ended && s.reportTask === task)
  const target = source?.thread ?? thread
  const reporter = source?.name ?? name

  async function follow() {
    if (busy) return
    if (active) return open(active.id, thread)
    if (copy) {
      // Resolve the original report on demand. A copy may be in a different Pack.
      setBusy(true)
      setLookupError('')
      const dest = await api.command('sideList', { pack, reportCopy: event }).catch(() => undefined)
      setBusy(false)
      if (!box.current?.isConnected) return
      if (!dest?.thread || dest.task !== task) {
        setLookupError(
          'Couldn’t open this report in its original chat. Check access and whether side quests are enabled.',
        )
        return
      }
      if (dest.active) return open(dest.active, dest.thread)
      setSource(dest)
    }
    box.current?.showModal()
    input.current?.focus()
  }

  async function start() {
    if (!goal.trim() || busy || (copy && !source)) return
    if (active) {
      box.current?.close()
      return open(active.id, thread)
    }
    // A lost response must be reconciled with exactly the original payload and key.
    request.current ??= { text: '/quest ' + goal.trim(), key: crypto.randomUUID() }
    setBusy(true)
    setError('')
    try {
      const result = await act(
        'message',
        { pack, thread: target, ...request.current, reportEvent: event, composerSendReceipt: true },
        true,
      )
      if (!result) {
        setUncertain(true)
        setError('No confirmation yet. Retry the same request to check for a receipt.')
        return
      }
      request.current = undefined
      setUncertain(false)
      if (result.composerSend === 'rejected-before-acceptance') {
        setError(result.message || 'Couldn’t start a side quest for this report.')
        return
      }
      // An acknowledged message stays accepted even if refreshing the panel fails.
      box.current?.close()
      const fresh = await api.command('sideList', { pack, thread: target, chat: true }).catch(() => undefined)
      const side = fresh?.sides.find((s: Row) => s.origin === result)
      if (!box.current?.isConnected) return
      if (side) open(side.id, target)
      else setLookupError('Request received. Open the reporting wolf’s chat to see its side quests.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button
        className="report-quest"
        type="button"
        disabled={busy}
        aria-haspopup={active ? undefined : 'dialog'}
        onClick={follow}
      >
        <Route size={14} aria-hidden />
        {active ? 'Open side quest' : copy ? 'Follow up on report' : 'Start side quest'}
      </button>
      {lookupError && <p role="alert">{lookupError}</p>}
      <dialog
        ref={box}
        className="report-quest-dialog"
        aria-label="Follow up on a report"
        onCancel={(e) => {
          if (busy) e.preventDefault()
        }}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void start()
          }}
        >
          <header>
            <Route size={18} aria-hidden />
            Start a side quest
            <button type="button" disabled={busy} onClick={() => box.current?.close()} aria-label="Close">
              <X size={17} />
            </button>
          </header>
          <blockquote>
            <strong>
              {reporter} · {time}
            </strong>
            <span>{(source?.text ?? report).replace(/\*\*|__|`/g, '').slice(0, 240)}</span>
          </blockquote>
          <label>
            What should {reporter} investigate?
            <textarea
              ref={input}
              rows={4}
              maxLength={1000}
              value={goal}
              readOnly={busy || uncertain}
              onChange={(e) => {
                setGoal(e.target.value)
                setError('')
              }}
            />
          </label>
          <small>Uses this report as context. Your chat draft and routine schedule stay in place.</small>
          {error && <p role="alert">{error}</p>}
          <footer>
            <button type="button" disabled={busy} onClick={() => box.current?.close()}>
              Cancel
            </button>
            <button type="submit" disabled={!goal.trim() || busy}>
              <CornerDownRight size={15} aria-hidden />
              {busy ? 'Checking…' : active ? 'Open side quest' : uncertain ? 'Retry same request' : 'Start side quest'}
            </button>
          </footer>
        </form>
      </dialog>
    </>
  )
}
