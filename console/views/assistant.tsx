import { Bot, Check, ChevronRight, Loader2, Plus, Send, ShieldAlert, Square, Wrench, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { api, events, fmt } from '../api.ts'
import { StatusIcon } from '../charts.tsx'
import { usePoll } from '../live.ts'

type Block =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'tool'; id: string; name: string; input: unknown; ok?: boolean; preview?: string; ms?: number }
type Turn = { role: 'user' | 'assistant'; at: number; blocks: Block[] }
type Usage = { input: number; output: number; cacheRead: number }
type ChatSummary = { id: string; title: string; updated: number; turns: number; usage: Usage }
type Approval = { id: string; chat: string; tool: string; summary: string; at: number }

const toolNames: Record<string, string> = {
  git_push: 'Push to GitHub',
  open_pr: 'Open a pull request',
  deploy: 'Deploy to the live server',
  write_pack: 'Change live Pack data',
  install_dependencies: 'Install dependencies',
}

function ApprovalCard({ a, current, onDone }: { a: Approval; current: boolean; onDone: () => void }) {
  const [sending, setSending] = useState<boolean>()
  const [error, setError] = useState<string>()
  const decide = async (approved: boolean) => {
    setSending(approved)
    setError(undefined)
    try {
      await api(`/v1/console/agent/approvals/${a.id}`, { approved })
      onDone()
    } catch (e) {
      setError((e as Error).message)
      setSending(undefined)
    }
  }
  return (
    <div className={`rounded-xl border bg-[var(--panel)] p-3 ${current ? 'border-[var(--warning)]' : 'border-[var(--line)]'}`}>
      <div className="mb-1 flex items-center gap-2 font-medium">
        <ShieldAlert size={16} className="text-[var(--warning)]" />
        {toolNames[a.tool] ?? a.tool}
        <span className="ml-auto text-[11px] font-normal text-[var(--muted)]">
          {current ? '' : 'Another chat · '}
          {fmt.ago(a.at)}
        </span>
      </div>
      <div className="prose-console max-h-80 overflow-auto text-[13px]">
        <Markdown remarkPlugins={[remarkGfm]}>{a.summary}</Markdown>
      </div>
      {error ? <div className="mt-1 text-[var(--critical)]">{error}</div> : null}
      <div className="mt-2 flex justify-end gap-2">
        <button type="button" disabled={sending !== undefined} onClick={() => decide(false)} className="flex items-center gap-1.5 rounded-lg border border-[var(--line)] px-3 py-1.5 disabled:opacity-50">
          {sending === false ? <Loader2 size={14} className="animate-spin" /> : <X size={14} />} Decline
        </button>
        <button type="button" disabled={sending !== undefined} onClick={() => decide(true)} className="flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 font-medium text-white disabled:opacity-50">
          {sending === true ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} Approve
        </button>
      </div>
    </div>
  )
}

const starters = [
  'Give me a health check of wolfpackd right now: anything slow, failing or growing?',
  'Find the slowest command, fix it in your workspace with a test, and deploy it if the checks pass.',
  'Which Packs hold the most data, and which tables dominate each one?',
  'Walk me through how a runtime command travels from the desktop app to the runtime and back, with file:line references.',
  'What are the slowest commands and broker operations, and what in the code explains them?',
  'Summarise what changed on this branch versus main and whether the server tests pass.',
  'Are any GitHub watches or tasks stuck? Show me the evidence.',
]

function ToolCall({ b }: { b: Block & { type: 'tool' } }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="my-1 rounded-lg border border-[var(--line)] bg-[var(--sunken)]">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 px-2.5 py-1 text-left text-[12px]">
        <ChevronRight size={12} className={`shrink-0 ${open ? 'rotate-90' : ''}`} />
        <span className="shrink-0">{b.ok === undefined ? <Loader2 size={12} className="animate-spin" /> : <StatusIcon tone={b.ok ? 'good' : 'critical'} />}</span>
        <Wrench size={12} className="shrink-0 text-[var(--muted)]" />
        <span className="mono shrink-0 font-medium">{b.name}</span>
        <span className="mono min-w-0 flex-1 truncate text-[var(--muted)]">{JSON.stringify(b.input)}</span>
        {b.ms != null ? <span className="num shrink-0 whitespace-nowrap text-[var(--muted)]">{fmt.ms(b.ms)}</span> : null}
      </button>
      {open ? (
        <div className="border-t border-[var(--line)] p-2">
          <pre className="mono m-0 max-h-40 overflow-auto whitespace-pre-wrap">{JSON.stringify(b.input, null, 2)}</pre>
          {b.preview ? <pre className="mono m-0 mt-2 max-h-80 overflow-auto whitespace-pre-wrap border-t border-[var(--line)] pt-2">{b.preview}</pre> : null}
        </div>
      ) : null}
    </div>
  )
}

function Thinking({ text, live }: { text: string; live: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="my-1 text-[12px] text-[var(--muted)]">
      <button type="button" onClick={() => setOpen(!open)} className="flex items-center gap-1.5">
        <ChevronRight size={12} className={open ? 'rotate-90' : ''} />
        {live ? 'Thinking…' : 'Reasoning'}
      </button>
      {open ? <div className="mt-1 whitespace-pre-wrap border-l-2 border-[var(--line)] pl-3">{text}</div> : null}
    </div>
  )
}

export function Assistant() {
  const chats = usePoll<ChatSummary[]>('/v1/console/agent/chats', 0)
  const pending = usePoll<Approval[]>('/v1/console/agent/approvals', 2000)
  const [chat, setChat] = useState<string>()
  const [turns, setTurns] = useState<Turn[]>([])
  const [usage, setUsage] = useState<Usage>()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const stop = useRef<AbortController | undefined>(undefined)
  const end = useRef<HTMLDivElement>(null)

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' })
  }, [turns])

  const open = async (id?: string) => {
    stop.current?.abort()
    setChat(id)
    setError(undefined)
    if (!id) return setTurns([]), setUsage(undefined)
    const c = await api<{ turns: Turn[]; usage: Usage }>(`/v1/console/agent/chats/${id}`)
    setTurns(c.turns)
    setUsage(c.usage)
  }

  const send = async (message: string) => {
    if (!message.trim() || busy) return
    setText('')
    setError(undefined)
    setBusy(true)
    const controller = new AbortController()
    stop.current = controller
    const mine: Turn = { role: 'user', at: Date.now(), blocks: [{ type: 'text', text: message }] }
    const reply: Turn = { role: 'assistant', at: Date.now(), blocks: [] }
    setTurns((t) => [...t, mine, reply])
    const update = (fn: (blocks: Block[]) => Block[]) => setTurns((t) => [...t.slice(0, -1), { ...reply, blocks: (reply.blocks = fn(reply.blocks)) }])
    const append = (type: 'text' | 'thinking', delta: string) =>
      update((blocks) => {
        const last = blocks.at(-1)
        return last?.type === type ? [...blocks.slice(0, -1), { ...last, text: last.text + delta }] : [...blocks, { type, text: delta }]
      })
    try {
      for await (const e of events('/v1/console/agent', { chat, message }, controller.signal)) {
        if (e.type === 'chat') setChat(e.id)
        else if (e.type === 'text') append('text', e.text)
        else if (e.type === 'thinking') append('thinking', e.text)
        else if (e.type === 'tool') update((b) => [...b, { type: 'tool', id: e.id, name: e.name, input: e.input }])
        else if (e.type === 'tool_result') update((b) => b.map((x) => (x.type === 'tool' && x.id === e.id ? { ...x, ok: e.ok, preview: e.preview, ms: e.ms } : x)))
        else if (e.type === 'approval' || e.type === 'approval_result') pending.reload()
        else if (e.type === 'usage') setUsage(e.usage)
        else if (e.type === 'error') setError(e.message)
      }
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message)
    } finally {
      setBusy(false)
      chats.reload()
    }
  }

  return (
    <div className="grid h-full grid-cols-[240px_minmax(0,1fr)]">
      <aside className="flex min-h-0 flex-col border-r border-[var(--line)] p-2">
        <button type="button" onClick={() => open(undefined)} className="mb-2 flex items-center gap-1.5 rounded-lg border border-[var(--line)] px-2 py-1.5 font-medium hover:bg-[var(--sunken)]">
          <Plus size={14} /> New chat
        </button>
        <div className="min-h-0 flex-1 overflow-auto">
          {(chats.data ?? []).map((c) => (
            <button key={c.id} type="button" onClick={() => open(c.id)} className={`mb-0.5 block w-full rounded-lg px-2 py-1.5 text-left ${chat === c.id ? 'bg-[var(--sunken)] font-medium' : 'hover:bg-[var(--sunken)]'}`}>
              <div className="truncate">{c.title}</div>
              <div className="text-[11px] text-[var(--muted)]">
                {fmt.ago(c.updated)} · {fmt.n(c.usage.input + c.usage.output + c.usage.cacheRead)} tokens
              </div>
            </button>
          ))}
        </div>
      </aside>
      <section className="flex min-h-0 flex-col">
        <div className="min-h-0 flex-1 overflow-auto px-6 py-5">
          <div className="mx-auto flex max-w-3xl flex-col gap-4">
            {!turns.length ? (
              <div className="pt-8">
                <div className="mb-1 flex items-center gap-2 text-base font-semibold">
                  <Bot size={18} className="text-[var(--accent)]" /> wolfpackd lead engineer
                </div>
                <p className="mt-0 text-[var(--muted)]">
                  It reads live metrics, Pack data, logs, traces and the source, and it changes the code in its own workspace: edits, sandboxed commands, tests and commits. Pushing, pull requests, deploying to this server and changing live Pack data each wait for you to approve here.
                </p>
                <div className="grid gap-2 md:grid-cols-2">
                  {starters.map((s) => (
                    <button key={s} type="button" onClick={() => send(s)} className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 text-left hover:border-[var(--accent)]">
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            {turns.map((t, i) =>
              t.role === 'user' ? (
                <div key={i} className="self-end whitespace-pre-wrap rounded-2xl bg-[var(--accent)] px-3.5 py-2 text-white">
                  {(t.blocks[0] as { text: string }).text}
                </div>
              ) : (
                <div key={i} className="prose-console">
                  {t.blocks.map((b, j) =>
                    b.type === 'text' ? (
                      <Markdown key={j} remarkPlugins={[remarkGfm]}>
                        {b.text}
                      </Markdown>
                    ) : b.type === 'thinking' ? (
                      <Thinking key={j} text={b.text} live={busy && i === turns.length - 1 && j === t.blocks.length - 1} />
                    ) : (
                      <ToolCall key={j} b={b} />
                    ),
                  )}
                  {busy && i === turns.length - 1 && !t.blocks.length ? (
                    <div className="flex items-center gap-2 text-[var(--muted)]">
                      <Loader2 size={14} className="animate-spin" /> Working…
                    </div>
                  ) : null}
                </div>
              ),
            )}
            {(pending.data ?? []).map((a) => (
              <ApprovalCard key={a.id} a={a} current={a.chat === chat} onDone={pending.reload} />
            ))}
            {error ? <div className="text-[var(--critical)]">{error}</div> : null}
            <div ref={end} />
          </div>
        </div>
        <form
          className="border-t border-[var(--line)] p-3"
          onSubmit={(e) => {
            e.preventDefault()
            send(text)
          }}
        >
          <div className="mx-auto flex max-w-3xl items-end gap-2">
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  send(text)
                }
              }}
              rows={Math.min(8, Math.max(1, text.split('\n').length))}
              placeholder="Ask about the server or the data, or have it build, test and ship a change…"
              className="flex-1 resize-none rounded-xl border border-[var(--line)] bg-[var(--panel)] px-3 py-2 outline-none focus:border-[var(--accent)]"
            />
            {busy ? (
              <button type="button" onClick={() => stop.current?.abort()} className="rounded-xl border border-[var(--line)] p-2.5" title="Stop">
                <Square size={16} />
              </button>
            ) : (
              <button type="submit" disabled={!text.trim()} className="rounded-xl bg-[var(--accent)] p-2.5 text-white disabled:opacity-40" title="Send">
                <Send size={16} />
              </button>
            )}
          </div>
          {usage ? (
            <div className="num mx-auto mt-1 max-w-3xl text-right text-[11px] text-[var(--muted)]">
              {fmt.n(usage.input)} in · {fmt.n(usage.cacheRead)} cached · {fmt.n(usage.output)} out
            </div>
          ) : null}
        </form>
      </section>
    </div>
  )
}
