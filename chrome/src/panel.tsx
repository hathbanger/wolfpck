import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  ArrowUp,
  Camera,
  Check,
  ChevronDown,
  Copy,
  Crosshair,
  FileText,
  LogOut,
  RefreshCw,
  Square,
  TextCursorInput,
  X,
} from 'lucide-react'
import { faceTraits } from '../../ui/face-traits.ts'
import { wolfStill } from '../../ui/wolf-shape.ts'
import {
  askLimit,
  composeMessage,
  progress,
  quickActions,
  splitMessage,
  type ChatMessage,
  type ChatView,
  type QuickAction,
  type Shared,
} from './message.ts'
import { insertText, pickElement, readPage, stopPointing } from './page.ts'
import type { Pending } from './pending.ts'
import { takePicture, type Picture } from './pictures.ts'
import { command, connection, disconnect, pair, readConnection, SignedOut, type Connection } from './server.ts'
import './panel.css'

type Wolf = Parameters<typeof faceTraits>[0] & { id: string; name: string; role: string; thread: string }
type Pack = { id: string; name: string }
type Choice = { pack: string; thread: string }
type Tab = { id: number; windowId: number; url?: string }

const noAccess = 'Click the Wolfpack icon in the toolbar to share this page.'
const message = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong. Try again.')

async function run<A extends unknown[], R>(tab: Tab, func: (...args: A) => R, ...args: A) {
  try {
    const [answer] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func, args })
    return answer?.result
  } catch {
    throw Error(noAccess)
  }
}

function Face({ wolf, size }: { wolf: Wolf; size: number }) {
  const { portrait, color, pattern, glasses } = faceTraits(wolf)
  return <img className="face" alt="" width={size} height={size} src={wolfStill(portrait, color, pattern, glasses)} />
}

function Connect({ done }: { done: () => void }) {
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setError('')
    setBusy(true)
    try {
      const { url, code: once } = readConnection(code)
      // Chrome only shows this prompt during the click, before any other waiting.
      if (
        !/^http:\/\/(127\.0\.0\.1|localhost)(:|$)/.test(url) &&
        !(await chrome.permissions.request({ origins: [url + '/*'] }))
      )
        throw Error('Allow Chrome to reach that address, then try again.')
      await pair(url, once)
      done()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <main className="connect">
      <img className="face" alt="" width={84} height={84} src={wolfStill('alpha', 'coral')} />
      <h1>Bring your Pack to the page</h1>
      <p>
        In Wolfpack, open <strong>App Settings</strong> and find <strong>Chrome</strong>. Press{' '}
        <strong>Copy connection</strong>, then paste it here.
      </p>
      <form onSubmit={(event) => void submit(event)}>
        <label>
          Connection
          <input
            autoFocus
            required
            autoComplete="off"
            spellCheck={false}
            placeholder="Paste from Wolfpack"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </label>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <button className="primary" disabled={busy || !code.trim()}>
          {busy ? 'Connecting…' : 'Connect'}
        </button>
      </form>
    </main>
  )
}

function Reply({ text, put }: { text: string; put: (markdown: string, plain: string) => Promise<void> }) {
  const [copied, setCopied] = useState(false)
  const shown = useRef<HTMLDivElement>(null)
  return (
    <>
      <div className="markdown" ref={shown}>
        <Markdown
          remarkPlugins={[remarkGfm]}
          components={{
            a: ({ href, children }) => (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            ),
            // Loading a remote picture would tell its host that you read this reply.
            img: ({ src, alt }) => (
              <a href={typeof src === 'string' ? src : undefined} target="_blank" rel="noreferrer">
                {alt || 'Picture'}
              </a>
            ),
          }}
        >
          {text}
        </Markdown>
      </div>
      <div className="reply-tools">
        <button
          type="button"
          onClick={() =>
            void navigator.clipboard.writeText(text).then(() => {
              setCopied(true)
              setTimeout(() => setCopied(false), 1500)
            })
          }
        >
          {copied ? <Check /> : <Copy />} {copied ? 'Copied' : 'Copy'}
        </button>
        <button
          type="button"
          title="Put this text in the field you last clicked on the page"
          onClick={() => void put(text, shown.current?.innerText.trim() ?? text)}
        >
          <TextCursorInput /> Put in page
        </button>
      </div>
    </>
  )
}

function Question({
  question,
  answer,
}: {
  question: ChatView['questions'][number]
  answer: (text: string) => Promise<void>
}) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <form
      className="question"
      onSubmit={(event) => {
        event.preventDefault()
        setBusy(true)
        void answer(text).finally(() => setBusy(false))
      }}
    >
      <strong>{question.agent} needs an answer</strong>
      <p>{question.question}</p>
      <div>
        <input aria-label="Your answer" maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
        <button className="primary" disabled={busy || !text.trim()}>
          Answer
        </button>
      </div>
    </form>
  )
}

function Chat({ link, signedOut }: { link: Connection; signedOut: () => void }) {
  const [packs, setPacks] = useState<Pack[]>([])
  const [wolves, setWolves] = useState<Wolf[]>([])
  const [choice, setChoice] = useState<Choice | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [questions, setQuestions] = useState<ChatView['questions']>([])
  const [sent, setSent] = useState<{ id: string; task?: string } | null>(null)
  const [tab, setTab] = useState<Tab | null>(null)
  const [shared, setShared] = useState<Shared | null>(null)
  const [picture, setPicture] = useState<Picture | null>(null)
  const [peek, setPeek] = useState(false)
  const [pointing, setPointing] = useState(false)
  const [ask, setAsk] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [siteAllowed, setSiteAllowed] = useState(true)
  const box = useRef<HTMLTextAreaElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const cursor = useRef(0)
  const current = useRef<string>('')
  const attempt = useRef<{ for: string; key: string; text: string } | null>(null)
  const quiet = useRef(0)
  const wolf = wolves.find((w) => w.thread === choice?.thread)
  const host = useMemo(() => {
    try {
      const url = new URL(tab?.url ?? '')
      return /^https?:$/.test(url.protocol) ? url.hostname : ''
    } catch {
      return ''
    }
  }, [tab?.url])

  const sitePattern = host && tab?.url ? `${new URL(tab.url).protocol}//${host}/*` : ''
  useEffect(() => {
    let live = true
    setSiteAllowed(true)
    if (sitePattern)
      void chrome.permissions.contains({ origins: [sitePattern] }).then(
        (yes) => live && setSiteAllowed(yes),
        () => {},
      )
    return () => {
      live = false
    }
  }, [sitePattern])

  const report = useCallback(
    (error: unknown) => {
      if (error instanceof SignedOut) signedOut()
      else setNotice(message(error))
    },
    [signedOut],
  )

  useEffect(() => {
    void (async () => {
      const list: Pack[] = await command('packs')
      setPacks(list)
      const saved: Choice | undefined = (await chrome.storage.local.get('choice')).choice
      const pack = list.find((p) => p.id === saved?.pack) ?? list[0]
      if (pack) setChoice({ pack: pack.id, thread: saved?.pack === pack.id ? saved.thread : '' })
      else setNotice('Create a Pack in Wolfpack first.')
    })().catch(report)
  }, [report])

  const packId = choice?.pack
  useEffect(() => {
    if (!packId) return
    let live = true
    setWolves([])
    void command('snapshot', { pack: packId, history: 'window' })
      .then((s) => {
        if (!live) return
        const groups = new Set(s.groups.map((g: { id: string }) => g.id))
        const found: Wolf[] = s.agents.flatMap((a: Wolf) => {
          const own = s.threads.find((t: any) => t.owner === a.id && !t.peer && !t.surface && !groups.has(t.id))
          return own ? [{ ...a, thread: own.id }] : []
        })
        setWolves(found)
        setChoice((c) =>
          c?.pack === packId
            ? { pack: packId, thread: found.some((w) => w.thread === c.thread) ? c.thread : (found[0]?.thread ?? '') }
            : c,
        )
      })
      .catch((e) => live && report(e))
    return () => {
      live = false
    }
  }, [packId, report])

  const read = useCallback(async (to: Choice) => {
    const view: ChatView = await command('personalChat', {
      ...to,
      operation: { action: 'read', ...(cursor.current && { after: cursor.current }) },
    })
    if (current.current !== to.thread) return null
    const fresh = view.messages.filter((m) => m.seq > cursor.current)
    if (fresh.length) {
      cursor.current = fresh.at(-1)!.seq
      setMessages((old) => [...old, ...fresh].slice(-200))
    }
    setQuestions(view.questions)
    return view
  }, [])

  const thread = wolf ? choice?.thread : undefined
  useEffect(() => {
    if (!packId || !thread) return
    current.current = thread
    cursor.current = 0
    setMessages([])
    setQuestions([])
    setSent(null)
    void chrome.storage.local.set({ choice: { pack: packId, thread } })
  }, [packId, thread])

  const sentId = sent?.id
  useEffect(() => {
    if (!packId || !thread) return
    let live = true
    let timer: ReturnType<typeof setTimeout>
    quiet.current = 0
    const look = async () => {
      let wait = sentId ? 1200 : 8000
      try {
        if (document.visibilityState === 'visible') {
          const view = await read({ pack: packId, thread })
          if (!live) return
          if (view && sentId) {
            const now = progress(sentId, view)
            if (now.state === 'working' || now.state === 'waiting') {
              quiet.current = 0
              setSent((s) => (s && s.task !== now.task ? { ...s, task: now.task } : s))
            } else if (!now.quick || ++quiet.current >= 3) setSent(null)
          }
        }
      } catch (error) {
        if (!live) return
        report(error)
        wait = 8000
      }
      if (live) timer = setTimeout(look, wait)
    }
    void look()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [packId, thread, sentId, read, report])

  useEffect(() => {
    // Newer Chrome returns a promise here, which React would mistake for a cleanup function.
    if (messages.length) void end.current?.scrollIntoView({ block: 'end' })
  }, [messages, questions, sent, notice, shared, picture])

  const clearShared = useCallback(() => {
    setShared(null)
    setPicture(null)
    setPeek(false)
  }, [])

  const lookAt = useCallback(async (next: Tab) => {
    const page = await run(next, readPage, 60_000)
    if (!page) throw Error(noAccess)
    setTab({ ...next, url: page.url })
    return page
  }, [])

  const sharePage = useCallback(
    async (next: Tab) => {
      const page = await lookAt(next)
      const value: Shared = {
        title: page.title,
        url: page.url,
        page: page.text,
        ...(page.selection && { selection: page.selection }),
      }
      setShared(value)
      setNotice(
        page.text.length < 40 ? 'Chrome found little text here. Add a picture so your agent can see the page.' : '',
      )
      return value
    },
    [lookAt],
  )

  const snap = useCallback(async (next: Tab, box?: Parameters<typeof takePicture>[1]) => {
    try {
      const value = await takePicture(next.windowId, box)
      setPicture(value)
      return value
    } catch {
      throw Error('Click the Wolfpack icon in the toolbar, then take the picture again.')
    }
  }, [])

  const point = useCallback(
    async (next: Tab) => {
      setPointing(true)
      setNotice('')
      try {
        const page = await lookAt(next)
        const element = await run(next, pickElement)
        if (!element) return null
        const value: Shared = { title: page.title, url: page.url, element }
        setShared(value)
        await snap(next, element.box).catch(() => setPicture(null))
        box.current?.focus()
        return value
      } finally {
        setPointing(false)
      }
    },
    [lookAt, snap],
  )

  const handled = useRef('')
  useEffect(() => {
    let windowId = 0
    async function accept(pending: Pending | undefined) {
      if (!pending || pending.windowId !== windowId || handled.current === pending.id) return
      handled.current = pending.id
      await chrome.storage.session.remove('pending')
      const next = { id: pending.tabId, windowId }
      setNotice('')
      try {
        if (pending.kind === 'point') return void (await point(next))
        if (pending.kind === 'page') return void (await sharePage(next))
        const page = await lookAt(next)
        setPicture(null)
        setShared({
          title: page.title,
          url: page.url,
          [pending.kind]: pending.kind === 'selection' ? page.selection || pending.text : pending.text,
        })
        box.current?.focus()
      } catch (error) {
        // Chrome does not let extensions read its own pages, the Web Store or some PDFs.
        clearShared()
        setNotice(pending.kind === 'page' ? 'Chrome does not let extensions read this page.' : message(error))
      }
    }
    const follow = async () => {
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true })
      if (!active?.id) return
      const next = { id: active.id, windowId: active.windowId, url: active.url }
      setTab((old) => {
        if (old?.id !== next.id || (next.url && old.url !== next.url)) clearShared()
        return next
      })
    }
    const changed = (changes: Record<string, { newValue?: any }>) => void accept(changes.pending?.newValue)
    const activated = (info: { windowId: number }) => void (info.windowId === windowId && follow())
    const updated = (_id: number, change: { status?: string; url?: string }, at: ChromeTab) => {
      if (at.windowId === windowId && at.active && (change.url || change.status === 'loading')) {
        clearShared()
        void follow()
      }
    }
    void (async () => {
      windowId = (await chrome.windows.getCurrent()).id
      chrome.storage.session.onChanged.addListener(changed)
      chrome.tabs.onActivated.addListener(activated)
      chrome.tabs.onUpdated.addListener(updated)
      await follow()
      await accept((await chrome.storage.session.get('pending')).pending)
    })()
    return () => {
      chrome.storage.session.onChanged.removeListener(changed)
      chrome.tabs.onActivated.removeListener(activated)
      chrome.tabs.onUpdated.removeListener(updated)
    }
  }, [clearShared, lookAt, point, sharePage])

  async function send(text: string, context: Shared | null, shot: Picture | null) {
    if (!choice || !wolf || !text.trim() || busy) return
    setBusy(true)
    setNotice('')
    try {
      // Sending the same thing again after a lost connection reuses its key, so the server accepts it once.
      const signature = JSON.stringify([choice, text, context, shot?.bytes.length])
      if (attempt.current?.for !== signature)
        attempt.current = {
          for: signature,
          key: crypto.randomUUID(),
          text: composeMessage(text, context, crypto.randomUUID().slice(0, 8)).text,
        }
      const { key, text: full } = attempt.current
      const accepted = shot
        ? await command('attachFiles', {
            ...choice,
            key,
            caption: full,
            send: true,
            files: [{ name: shot.name, bytes: shot.bytes }],
          })
        : await command('personalChat', { ...choice, operation: { action: 'send', key, text: full } })
      attempt.current = null
      setSent({ id: typeof accepted === 'string' ? accepted : accepted.task })
      setAsk('')
      clearShared()
    } catch (error) {
      setAsk(text)
      report(error)
    } finally {
      setBusy(false)
    }
  }

  async function quick(action: QuickAction) {
    if (!tab) return
    try {
      if (action.share === 'point') {
        if (await point(tab)) setAsk(action.ask)
        return
      }
      if (action.share === 'picture') {
        const page = await lookAt(tab)
        const context = { title: page.title, url: page.url }
        setShared(context)
        return await send(action.ask, context, await snap(tab))
      }
      await send(action.ask, shared?.page || shared?.selection ? shared : await sharePage(tab), picture)
    } catch (error) {
      report(error)
    }
  }

  async function put(markdown: string, plain: string) {
    if (!tab) return
    try {
      const outcome = await run(tab, insertText, /(^|\.)(github|gitlab)\.com$/.test(host) ? markdown : plain)
      setNotice(
        outcome === 'done'
          ? 'Added to the page. Check it before you send it.'
          : 'Click a text field on the page first, then try again.',
      )
    } catch (error) {
      report(error)
    }
  }

  async function allowSite() {
    if (sitePattern && (await chrome.permissions.request({ origins: [sitePattern] }))) setSiteAllowed(true)
  }

  const preview = shared && composeMessage('', shared, 'preview')
  const chips = quickActions(tab?.url, !!shared?.selection)
  const what = shared?.element
    ? 'What you pointed at'
    : shared?.page
      ? 'This page'
      : shared?.selection
        ? 'Selected text'
        : shared?.link
          ? 'Link'
          : shared?.image
            ? 'Image'
            : 'Page address'

  return (
    <div className="chat">
      <header>
        {wolf && <Face wolf={wolf} size={38} />}
        <div className="who">
          <label className="pick wolf-pick">
            <span className="hidden">Agent</span>
            <select
              value={choice?.thread ?? ''}
              disabled={!!sent || !wolves.length}
              onChange={(e) => setChoice((c) => c && { ...c, thread: e.target.value })}
            >
              {wolves.map((w) => (
                <option key={w.id} value={w.thread}>
                  {w.name}
                </option>
              ))}
            </select>
            <ChevronDown aria-hidden="true" />
          </label>
          <label className="pick">
            <span className="hidden">Pack</span>
            <select
              value={choice?.pack ?? ''}
              disabled={!!sent}
              onChange={(e) => setChoice({ pack: e.target.value, thread: '' })}
            >
              {packs.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <ChevronDown aria-hidden="true" />
          </label>
        </div>
        <button
          type="button"
          className="icon"
          aria-label="Disconnect"
          title={'Disconnect from ' + link.url}
          onClick={() => void disconnect().then(signedOut)}
        >
          <LogOut />
        </button>
      </header>

      <section className="messages" aria-live="polite">
        {!messages.length && wolf && (
          <div className="empty">
            <Face wolf={wolf} size={92} />
            <h1>What should {wolf.name} look at?</h1>
            <p>{wolf.role.split(/[.\n]/)[0].slice(0, 90)}</p>
          </div>
        )}
        {messages.map((m) => {
          if (m.author !== 'owner' && m.author !== 'operator')
            return (
              <article className="theirs" key={m.id}>
                {m.author !== wolf?.name && <span className="by">{m.author === 'system' ? 'Wolfpack' : m.author}</span>}
                <Reply text={m.text} put={put} />
              </article>
            )
          const { ask: mine, shared: title } = splitMessage(m.text)
          return (
            <article className="mine" key={m.id}>
              <p>{mine}</p>
              {title && (
                <span className="source">
                  <FileText aria-hidden="true" /> {title}
                </span>
              )}
            </article>
          )
        })}
        {questions.map((q) => (
          <Question
            key={q.id + q.version}
            question={q}
            answer={async (text) => {
              try {
                await command('personalChat', {
                  ...choice,
                  operation: { action: 'answer', id: q.id, version: q.version, text },
                })
                setQuestions((all) => all.filter((other) => other.id !== q.id))
              } catch (error) {
                report(error)
              }
            }}
          />
        ))}
        {sent && !questions.length && (
          <div className="working" role="status">
            <i />
            <i />
            <i />
            <span>{wolf?.name} is on it. You can close this panel.</span>
            {sent.task && (
              <button
                type="button"
                onClick={() =>
                  void command('personalChat', { ...choice, operation: { action: 'cancel', id: sent.task } }).catch(
                    report,
                  )
                }
              >
                <Square /> Stop
              </button>
            )}
          </div>
        )}
        <div ref={end} />
      </section>

      <footer>
        {notice && (
          <p className="notice" role="status">
            {notice}
            <button type="button" className="icon" aria-label="Dismiss" onClick={() => setNotice('')}>
              <X />
            </button>
          </p>
        )}
        {pointing ? (
          <p className="notice pointing">
            Click something on the page.
            <button type="button" onClick={() => tab && void run(tab, stopPointing).catch(() => {})}>
              Cancel
            </button>
          </p>
        ) : (
          !sent && (
            <div className="actions">
              {chips.map((action) => (
                <button
                  type="button"
                  key={action.label}
                  disabled={busy || !wolf || !tab}
                  onClick={() => void quick(action)}
                >
                  {action.label}
                </button>
              ))}
            </div>
          )
        )}
        {host && !siteAllowed && (
          <p className="allow">
            <button
              type="button"
              title="Read pages on this site without clicking the icon each time"
              onClick={() => void allowSite()}
            >
              Always allow on {host}
            </button>
          </p>
        )}
        <form
          className="composer"
          onSubmit={(event) => {
            event.preventDefault()
            void send(ask, shared, picture)
          }}
        >
          {(shared || picture) && (
            <div className="sharing">
              {picture && <img src={picture.preview} alt="Picture to send" />}
              {shared && (
                <button type="button" className="shared-name" aria-expanded={peek} onClick={() => setPeek(!peek)}>
                  <strong>{what}</strong>
                  <span>{shared.title}</span>
                </button>
              )}
              <button type="button" className="icon" aria-label="Do not share this" onClick={clearShared}>
                <X />
              </button>
            </div>
          )}
          {peek && preview && (
            <div className="peek">
              <p>
                {preview.truncated
                  ? `${wolf?.name} gets the first part of this page:`
                  : `${wolf?.name} gets exactly this:`}
              </p>
              <pre>
                {preview.text
                  .split('\n')
                  .slice(4, -1)
                  .map((line) => line.replace(/^> /, ''))
                  .join('\n')}
              </pre>
            </div>
          )}
          <textarea
            ref={box}
            aria-label={'Message ' + (wolf?.name ?? 'your agent')}
            placeholder={
              shared ? `Ask ${wolf?.name ?? 'your agent'} about this…` : `Message ${wolf?.name ?? 'your agent'}…`
            }
            rows={2}
            maxLength={askLimit}
            value={ask}
            onChange={(e) => setAsk(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
              e.preventDefault()
              void send(ask, shared, picture)
            }}
          />
          <div className="tools">
            <button
              type="button"
              className="icon"
              aria-label={shared?.page ? 'Read the page again' : 'Share this page'}
              title={shared?.page ? 'Read the page again' : 'Share this page'}
              disabled={!tab}
              onClick={() => tab && void sharePage(tab).catch(report)}
            >
              {shared?.page ? <RefreshCw /> : <FileText />}
            </button>
            <button
              type="button"
              className="icon"
              aria-label="Point at something"
              title="Point at something on the page"
              disabled={!tab || pointing}
              onClick={() => tab && void point(tab).catch(report)}
            >
              <Crosshair />
            </button>
            <button
              type="button"
              className="icon"
              aria-label="Add a picture"
              title="Add a picture of what you see"
              disabled={!tab}
              onClick={() => tab && void snap(tab).catch(report)}
            >
              <Camera />
            </button>
            <button className="send" aria-label="Send" disabled={busy || !ask.trim() || !wolf}>
              <ArrowUp />
            </button>
          </div>
        </form>
      </footer>
    </div>
  )
}

function App() {
  const [link, setLink] = useState<Connection | null | undefined>()
  const refresh = useCallback(() => void connection().then(setLink), [])
  useEffect(() => {
    void chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
    refresh()
  }, [refresh])
  if (link === undefined) return null
  return link ? <Chat link={link} signedOut={refresh} /> : <Connect done={refresh} />
}

createRoot(document.getElementById('root')!).render(<App />)
