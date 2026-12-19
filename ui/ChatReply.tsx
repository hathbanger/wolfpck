import { EvidenceLink } from './EvidenceLink'
import { useId, useState, useMemo, useRef, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { externalEvidenceUrl } from '../runtime/toolkit/evidence-url'
import { api, type Row } from './cards'
import { linkMemoryReferences, replyPreview } from './reply-preview'
import { useCouncilReadOnly } from './council-read-only'
import { useExtensionLink } from './extension-links'

function ExtensionLink({ url, onError, children }: { url: string; onError: () => void; children: ReactNode }) {
  const allowed = useExtensionLink(url, false)
  if (!allowed) return <>{children}</>
  return <a href={url} rel="noopener noreferrer nofollow" onClick={(event) => {
    event.preventDefault()
    void api.command('openEvidenceLink', { url }).catch(onError)
  }}>{children}</a>
}

export function ChatReply({
  text,
  before,
  children,
  agentReply,
  initiallyExpanded,
  full,
  pack,
  member,
  sharedOnly,
  onError,
}: {
  text: string
  before: ReactNode
  children?: ReactNode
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
    [ownerPage, setOwnerPage] = useState<{ id: string; result: string }>(),
    id = useId()
  const preview = useMemo(
    () => (agentReply && !full ? replyPreview(text) : undefined),
    [agentReply, full, text],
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
    try {
      const page = await api.command('ownerPageRead', { pack, id: ref })
      if (page?.id !== ref || typeof page.result !== 'string') throw Error()
      setOwnerPage(page)
    } catch { onError('This Page is only available to the authenticated Wolfpack owner.') }
  }
  const actions = useRef({ openMemory, openOwnerPage, onError })
  actions.current = { openMemory, openOwnerPage, onError }
  const components = useMemo<Components>(
    () => ({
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
        if (href && /^https:\/\//.test(href))
          return <ExtensionLink url={href} onError={() => actions.current.onError('Could not open this link.')}>{children}</ExtensionLink>
        return <>{children}</>
      },
    }),
    [agentReply, member, pack, readOnly, sharedOnly],
  )
  const visibleText = preview && !expanded ? preview : text
  const markdown = useMemo(() => (
    <Markdown
      remarkPlugins={
        agentReply ? [remarkGfm, linkMemoryReferences] : [remarkGfm]
      }
      skipHtml
      disallowedElements={['img', 'input']}
      unwrapDisallowed
      components={components}
    >
      {visibleText}
    </Markdown>
  ), [agentReply, components, visibleText])
  return (
    <div className="markdown" data-detailed={preview ? true : undefined}>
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
          {expanded ? 'Show less' : 'Read full reply'}
        </button>
      )}
      {ownerPage && <section className="reply-memory-detail" aria-label="Owner-only Wolfpack Page">
        <header><strong>Wolfpack Page · Owner only</strong>
          <button type="button" onClick={() => setOwnerPage(undefined)}>Close Page</button>
        </header>
        <Markdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={['img', 'input']} unwrapDisallowed>
          {ownerPage.result}
        </Markdown>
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
      {children}
    </div>
  )
}
