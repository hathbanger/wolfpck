import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { api, type Row } from '../cards'
import { Button } from '../Button'
import { sideBlocks } from '../side-record'
import { SideEntry, SideSteps } from '../SideRecord'
import { useBeat } from './useOracle'

// What the owner was writing, kept while they look at another idea.
const drafts = new Map<string, string>()

type Chat = { entries: Row[]; working: boolean; earlier?: number }

function readChat(value: Row, idea: string | undefined): Chat {
  if (idea) return { entries: value.entries, working: value.state === 'working', earlier: value.from || undefined }
  return {
    entries: value.entries.map((entry: Row) => ({
      ...entry,
      type: entry.kind === 'error' ? 'error' : 'text',
      from: entry.author,
    })),
    working: value.working,
    earlier: value.entries.length >= 60 ? value.entries[0].seq : undefined,
  }
}

/** A chat with the strategist, or with one idea when it is given. */
export function Talk({
  pack,
  idea,
  session,
  name,
  openers = [],
  placeholder,
  changed,
}: {
  pack: string
  idea?: string
  session?: string
  name: string
  openers?: string[]
  placeholder: string
  /** Something was sent or stopped, so the map may change. */
  changed: () => void
}) {
  const place = `${pack}:${idea ? `idea:${idea}` : `oracle:${session ?? ''}`}`
  const [text, setText] = useState(drafts.get(place) ?? '')
  const [failed, setFailed] = useState('')
  const [older, setOlder] = useState<Row[]>([])
  const [reached, setReached] = useState<number | null>()
  const [thinking, setThinking] = useState(false)
  const read = useCallback(
    (): Promise<Row> => api.command('oracleChat', { pack, idea, session }),
    [pack, idea, session],
  )
  const { value, error, again } = useBeat(read, thinking ? 1_500 : 10_000)
  const chat = useMemo(() => value && readChat(value, idea), [value, idea])
  const working = !!chat?.working
  useEffect(() => {
    if (thinking && !working) changed()
    setThinking(working)
  }, [working])
  const list = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  const entries = useMemo(() => {
    const now = chat?.entries ?? []
    const known = new Set(now.map((entry) => entry.id).filter(Boolean))
    return [...older.filter((entry) => !known.has(entry.id)), ...now]
  }, [older, chat])
  useLayoutEffect(() => {
    if (list.current && atEnd.current) list.current.scrollTop = list.current.scrollHeight
  }, [entries, working])

  async function act(work: () => Promise<unknown>) {
    setFailed('')
    try {
      await work()
      await again()
      changed()
      return true
    } catch (failure) {
      setFailed((failure as Error).message)
      return false
    }
  }
  // The same words sent again after a lost connection are the same message.
  const last = useRef({ text: '', key: '' })
  async function send(words: string) {
    const said = words.trim()
    if (!said) return
    if (last.current.text !== said) last.current = { text: said, key: crypto.randomUUID() }
    atEnd.current = true
    if (await act(() => api.command('oracleMessage', { pack, idea, session, text: said, key: last.current.key }))) {
      last.current = { text: '', key: '' }
      if (words === text) write('')
    }
  }
  function write(next: string) {
    setText(next)
    if (next) drafts.set(place, next)
    else drafts.delete(place)
  }
  const earlier = reached === undefined ? chat?.earlier : reached
  async function showEarlier() {
    atEnd.current = false
    try {
      const from = idea ? Math.max(0, earlier! - 60) : earlier!
      const page = readChat(await api.command('oracleChat', { pack, idea, session, from }), idea)
      // An idea's chat is read from a point to its end, the strategist's in pages.
      setOlder((now) => (idea ? page.entries : [...page.entries, ...now]))
      setReached(page.earlier ?? null)
    } catch (failure) {
      setFailed((failure as Error).message)
    }
  }
  const owner = entries.findLast((entry) => entry.from === 'owner')
  const blocks = sideBlocks(entries.map((entry) => (entry.goal ? { type: 'live_message' } : entry)))
  const stopped = !working && !!blocks.length && 'failure' in blocks.at(-1)!
  return (
    <div className="mind-talk">
      <div
        className="mind-record"
        ref={list}
        role="log"
        aria-label={`Talk with ${name}`}
        tabIndex={0}
        onScroll={({ currentTarget: el }) => {
          atEnd.current = el.scrollHeight - el.clientHeight - el.scrollTop < 24
        }}
      >
        {!!earlier && <Button onClick={() => void showEarlier()}>Show earlier</Button>}
        {!value && <p className="mind-quiet">{error || 'Loading…'}</p>}
        {value && !blocks.length && !working && (
          <p className="mind-quiet">
            {idea ? 'Nobody has argued about this one yet.' : 'Nothing said yet. Start anywhere.'}
          </p>
        )}
        {blocks.map((block) =>
          'steps' in block ? (
            <SideSteps key={block.at} steps={block.steps} />
          ) : 'failure' in block ? (
            <p key={block.at} className="mind-failure">
              {block.failure}
            </p>
          ) : (
            <SideEntry
              key={block.at}
              entry={{ ...block.entry, full: true, suppressLinkPreview: true, steered: false }}
              agent={name}
              pack={pack}
              thread=""
              card={() => null}
            />
          ),
        )}
        {working && (
          <p className="mind-thinking" role="status">
            <span aria-hidden="true" />
            Thinking
          </p>
        )}
      </div>
      {(failed || (value && error)) && (
        <p className="mind-error" role="alert">
          {failed || error}
        </p>
      )}
      {!working && (stopped ? !!owner?.text : !owner && !!openers.length) && (
        <div className="mind-openers">
          {stopped ? (
            <Button onClick={() => void send(owner!.text)}>Ask again</Button>
          ) : (
            openers.map((opener) => (
              <Button key={opener} onClick={() => void send(opener)}>
                {opener}
              </Button>
            ))
          )}
        </div>
      )}
      <form
        className="mind-say"
        onSubmit={(event) => {
          event.preventDefault()
          void send(text)
        }}
      >
        <textarea
          rows={2}
          value={text}
          placeholder={placeholder}
          aria-label={`Message ${name}`}
          onChange={(event) => write(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
            event.preventDefault()
            void send(text)
          }}
        />
        {working && !text.trim() ? (
          <Button type="button" onClick={() => void act(() => api.command('oracleStop', { pack, idea, session }))}>
            Stop
          </Button>
        ) : (
          <Button type="submit" variant="default" disabled={!text.trim()}>
            Send
          </Button>
        )}
      </form>
    </div>
  )
}
