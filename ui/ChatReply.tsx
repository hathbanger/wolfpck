import { LinkPreview } from './LinkPreview'
import { EvidenceLink } from './EvidenceLink'
import { CodeBlock } from './CodeBlock'
import { useEffect, useId, useState, useMemo, useRef, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { KeyRound } from 'lucide-react'
import { externalEvidenceUrl } from '../runtime/toolkit/evidence-url'
import { browser } from './api'
import { api, type Row } from './cards'
import { linkMemoryReferences, replyPreview } from './reply-preview'
import { useCouncilReadOnly } from './council-read-only'
import { ChatWebLink } from './ChatWebLink'
import { markMentions } from './mention-markdown'
import type { AgentMention } from '../runtime/mention-text'

type OwnerPage = { id: string; result: string; lead?: string; messages?: {question:string;answer:string;author:string}[] }

export async function readOwnerPage(pack: string, id: string): Promise<OwnerPage | undefined> {
  try {
    const page = await api.command('ownerPageRead', { pack, id })
    if (page?.id === id && typeof page.result === 'string') return page
  } catch {}
}

/** A Page opens below its reply, which can be past the bottom of the transcript. */
export function revealOwnerPage(node: HTMLElement | null) {
  node?.scrollIntoView({ block: 'nearest' })
  node?.focus({ preventScroll: true })
}

const pageCommentMarkup: Components = {
  pre: CodeBlock,
  a: ({ href, children }) => {
    if (!externalEvidenceUrl(href)) return <>{children}</>
    return <a href={href} rel="noopener noreferrer nofollow" onClick={event => {
      event.preventDefault()
      void api.command('openEvidenceLink', { url: href }).catch(() => undefined)
    }}>{children}</a>
  },
  img: () => null,
}

function PageDiscussion({pack, initial}: {pack: string; initial: OwnerPage}) {
  const [page,setPage] = useState(initial)
  const [question,setQuestion] = useState('')
  const [pending,setPending] = useState(false)
  const [failed,setFailed] = useState(false)
  const retry = useRef<{key:string;text:string} | null>(null)
  if (!page.lead) return null
  return <section className="page-dialogue" aria-label="Private page chat">
    <strong>Ask {page.lead}</strong>
    <small>Private to this page</small>
    {browser ? <div className="page-comments-plain" role="log">{page.messages?.map((row, i) => <div key={i}>
      <p><b>You</b> {row.question}</p><p><b>{row.author}</b> {row.answer}</p>
    </div>)}</div> : <div className="page-comments" role="log" aria-label="Page comments" tabIndex={page.messages?.length ? 0 : undefined}>
      {page.messages?.map((row, i) => <article key={i}>
        <b>You</b>
        <Markdown skipHtml remarkPlugins={[remarkGfm]} components={pageCommentMarkup}>{row.question}</Markdown>
        <b>{row.author}</b>
        <Markdown skipHtml remarkPlugins={[remarkGfm]} components={pageCommentMarkup}>{row.answer}</Markdown>
      </article>)}
    </div>}
    <form onSubmit={async event=>{
      event.preventDefault()
      const text=question.trim()
      if (!text || pending) return
      if (retry.current?.text!==text) retry.current={text,key:crypto.randomUUID()}
      setPending(true)
      setFailed(false)
      try {
        const updated=await api.command('ownerPageAsk',{pack,id:page.id,...retry.current})
        if (updated?.id!==page.id || !Array.isArray(updated.messages)) throw Error()
        setPage(updated)
        setQuestion('')
        retry.current=null
      } catch { setFailed(true) }
      finally { setPending(false) }
    }}>
      <textarea aria-label="Question about this page" placeholder="Ask about this page…" rows={2} maxLength={2000}
        value={question} onChange={event=>setQuestion(event.target.value)} disabled={pending}/>
      <button type="submit" disabled={!question.trim() || pending}>{pending ? 'Asking…' : 'Send'}</button>
    </form>
    {failed && <small role="alert">Couldn’t load the reply. Try sending again.</small>}
  </section>
}

export function ChatReply({
  text,
  summary,
  mentions,
  before,
  children,
  linkPreviews,
  agentReply,
  initiallyExpanded,
  full,
  pack,
  member,
  sharedOnly,
  onError,
}: {
  text: string
  /** Short owner-facing line over an unchanged work record. The full text stays one click away. */
  summary?: string
  mentions?: AgentMention[]
  before: ReactNode
  children?: ReactNode
  linkPreviews?: boolean
  agentReply: boolean
  initiallyExpanded: boolean
  full?: boolean
  pack: string
  member?: string
  sharedOnly: boolean
  onError: (message: string) => void
}) {
  const readOnly = useCouncilReadOnly()
  const [expanded, setExpanded] = useState(initiallyExpanded),
    [memory, setMemory] = useState<Row>(),
    [ownerPage, setOwnerPage] = useState<OwnerPage>(),
    [pageUnavailable, setPageUnavailable] = useState(false),
    [pageOpens, setPageOpens] = useState(0),
    pagePanel = useRef<HTMLElement>(null),
    id = useId()
  // Every click reveals the outcome again, including a Page that is already open.
  useEffect(() => revealOwnerPage(pagePanel.current), [pageOpens])
  const preview = useMemo(
    () => (agentReply && !full ? summary ?? replyPreview(text) : undefined),
    [agentReply, full, summary, text],
  )
  async function openMemory(ref: string, version: number) {
    try {
      const result = await api.command('toolkitTest', {
        pack,
        member,
        tool: 'memory.search',
        input: {
          id: ref,
          version,
          ...(sharedOnly ? { visibility: 'shared' } : {}),
        },
      })
      if (result.outcome !== 'ok' || !result.data?.[0]) throw Error()
      setMemory(result.data[0])
    } catch {
      onError('This memory version is unavailable in this conversation.')
    }
  }
  // Snapshot refreshes must preserve mounted links and their visibility observers.
  async function openOwnerPage(ref: string) {
    const page = await readOwnerPage(pack, ref)
    setOwnerPage(page)
    setPageUnavailable(!page)
    setPageOpens((opens) => opens + 1)
  }
  const actions = useRef({ openMemory, openOwnerPage, onError })
  actions.current = { openMemory, openOwnerPage, onError }
  const components = useMemo<Components>(
    () => ({
      pre: CodeBlock,
      a: ({ href, children }) => {
        if (readOnly)
          return href && /^https:\/\//i.test(href)
            ? <a href={href} target="_blank" rel="noopener noreferrer nofollow">{children}</a>
            : <>{children}</>
        const pageRef = agentReply && !sharedOnly && href?.match(/^#owner-page\/([\da-f]{48})$/u)
        if (pageRef) return <button type="button" className="reply-memory"
          onClick={() => void actions.current.openOwnerPage(pageRef[1])}>{children}</button>
        const ref =
          agentReply &&
          href?.match(/^#pack-memory\/([\da-f-]{36})\/([1-9]\d{0,8})$/i)
        if (ref && member)
          return (
            <button
              className="reply-memory"
              title={'View saved memory, version ' + ref[2]}
              onClick={() =>
                void actions.current.openMemory(ref[1], Number(ref[2]))
              }
            >
              {children}
            </button>
          )
        if (externalEvidenceUrl(href))
          return (
            <EvidenceLink
              pack={pack}
              url={href!}
              open={() =>
                void api
                  .command('openEvidenceLink', { url: href })
                  .catch(() =>
                    actions.current.onError('Could not open this link.'),
                  )
              }
            >
              {children}
            </EvidenceLink>
          )
        if (href)
          return <ChatWebLink url={href} onError={(message) => actions.current.onError(message)}>{children}</ChatWebLink>
        return <>{children}</>
      },
    }),
    [agentReply, member, pack, readOnly, sharedOnly],
  )
  // Snapshots replace event objects, so compare tags by value.
  const tagKey = JSON.stringify(mentions ?? [])
  const latch = agentReply && text.startsWith('Latch · ')
  const shownText = preview && !expanded ? preview : text
  const visibleText = latch ? shownText.replace(/^Latch · /u, '') : shownText
  const markdown = useMemo(() => (
    <Markdown
      remarkPlugins={
        agentReply
          ? [remarkGfm, linkMemoryReferences]
          : mentions?.length
            ? [remarkGfm, markMentions(mentions)]
            : [remarkGfm]
      }
      skipHtml
      disallowedElements={['img', 'input']}
      unwrapDisallowed
      components={components}
    >
      {visibleText}
    </Markdown>
  ), [agentReply, components, tagKey, visibleText])
  return (
    <div className="markdown" data-detailed={preview ? true : undefined} data-latch={latch || undefined}>
      {latch && <div className="latch-header"><KeyRound size={13} aria-hidden="true" /><strong>Latch</strong><span>Permissions</span></div>}
      {before}
      <div id={id} className={agentReply ? 'reply-body' : undefined}>
        {markdown}
      </div>
      {preview && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={id}
          className="reply-disclosure"
          onClick={() => setExpanded(!expanded)}
        >
          {summary ? (expanded ? 'Hide work record' : 'Work record') : expanded ? 'Show less' : 'Read full reply'}
        </button>
      )}
      {pageUnavailable && <section ref={pagePanel} tabIndex={-1} className="reply-memory-detail" role="alert">
        This Page is unavailable here. It may have expired or been removed, or it can only be opened in the desktop app.
      </section>}
      {ownerPage && <section ref={pagePanel} tabIndex={-1} className="reply-memory-detail" aria-label="Owner-only Wolfpack Page">
        <header><strong>Wolfpack Page · Owner only</strong>
          <button type="button" onClick={() => setOwnerPage(undefined)}>Close Page</button>
        </header>
        <Markdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={['img', 'input']} unwrapDisallowed>
          {ownerPage.result}
        </Markdown>
        <PageDiscussion key={ownerPage.id} initial={ownerPage} pack={pack} />
      </section>}
      {memory && (
        <section className="reply-memory-detail" aria-label="Saved memory">
          <header>
            <strong>{memory.title}</strong>
            <button
              aria-label="Close saved memory"
              onClick={() => setMemory(undefined)}
            >
              Close
            </button>
          </header>
          <small>
            {memory.visibility === 'private' ? 'Private' : 'Pack'} memory ·
            version {memory.version}
          </small>
          <p>{memory.body}</p>
        </section>
      )}
      {linkPreviews && !readOnly && (
        <LinkPreview text={visibleText} pack={pack} onError={onError} />
      )}
      {children}
    </div>
  )
}
