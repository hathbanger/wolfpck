import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ArrowLeft, BookOpen, FileText, Folder } from 'lucide-react'
import { api, type Row } from './cards'
import { Button } from './Button'
import { projectDocLink, isProjectDocument } from '../runtime/project-doc-link'

const issue = (e: unknown) =>
  String(e instanceof Error ? e.message : e)
function DocumentImage({
  pack,
  path,
  alt,
}: {
  pack: string
  path: string
  alt: string
}) {
  const [src, set] = useState('')
  const target = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    let live = true
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return
        observer.disconnect()
        api
          .command('libraryImage', { pack, path })
          .then((s) => {
            if (live) set(s)
          })
          .catch(() => {})
      },
      { rootMargin: '350px' },
    )
    if (target.current) observer.observe(target.current)
    return () => {
      live = false
      observer.disconnect()
    }
  }, [pack, path])
  return (
    <span ref={target}>
      {src ? <img src={src} alt={alt} /> : <em>{alt || 'Image'}</em>}
    </span>
  )
}

export function ProjectDocs({
  pack,
  path,
  anchor,
  agents,
  open,
  back,
  ask,
  cite,
}: {
  pack: string
  path: string
  anchor: string
  agents: Row[]
  open: (path: string, anchor?: string) => void
  back: () => void
  ask: () => void
  cite: (id: string, path: string, text?: string) => void
}) {
  const [doc, setDoc] = useState<{ text: string } | null>(null)
  const [error, fail] = useState('')
  const [recipient, choose] = useState('')
  const content = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let sequence = 0
    function load() {
      const run = ++sequence
      api
        .command('libraryDocument', { pack, path })
        .then((d) => {
          if (run === sequence) {
            setDoc(d)
            fail('')
          }
        })
        .catch((e) => {
          if (run === sequence) {
            setDoc(null)
            fail(issue(e))
          }
        })
    }
    load()
    window.addEventListener('focus', load)
    return () => {
      sequence++
      window.removeEventListener('focus', load)
    }
  }, [pack, path])
  useLayoutEffect(() => {
    if (!doc || !anchor) return
    if (/^line\/\d+$/.test(anchor)) {
      const line=Number(anchor.slice(5))
      const blocks=Array.from(content.current?.querySelectorAll<HTMLElement>('[data-start-line]') ?? [])
      const target=blocks.filter(el=>Number(el.dataset.startLine)<=line).at(-1) ?? blocks[0]
      target?.classList.add('changed-passage')
      target?.scrollIntoView({block:'center'})
      return ()=>target?.classList.remove('changed-passage')
    }
    const occurrences = new Map<string, number>()
    for (const h of content.current?.querySelectorAll('h1,h2,h3,h4,h5,h6') ??
      []) {
      const slug = (h.textContent || '')
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}_ -]/gu, '')
        .replace(/ /g, '-')
      const n = occurrences.get(slug) ?? 0
      occurrences.set(slug, n + 1)
      if ((n ? slug + '-' + n : slug) === anchor) {
        h.scrollIntoView({ block: 'start' })
        break
      }
    }
  }, [anchor, doc?.text])
  return (
    <section className="document-reader" aria-label="Document reader">
      <header className="reader-toolbar">
        <button className="library-back" onClick={back}>
          <ArrowLeft size={16} /> Library
        </button>
        <span>
          <FileText size={14} />
          {path}
        </span>
        <button className="library-back reader-ask" onClick={ask}>
          Ask the Librarian
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      {!doc ? (
        !error && <p role="status">Opening document…</p>
      ) : (
        <>
          <div className="document-markdown" ref={content}>
            {!/^\s*#\s+\S/m.test(doc.text) && <h1>{path.split('/').at(-1)}</h1>}
            {doc.text.trim() ? (
              <Markdown
                skipHtml
                remarkPlugins={[remarkGfm]}
                rehypePlugins={[() => tree => {
                  function mark(node:import('hast').RootContent | import('hast').Root) {
                    if(node.type==='element' && node.position && /^(p|li|h[1-6]|pre|tr|blockquote|hr)$/.test(node.tagName))
                      node.properties['data-start-line']=node.position.start.line
                    if('children' in node) for(const child of node.children) mark(child)
                  }
                  mark(tree)
                }]}
                components={{
                  a: ({ href, children }) => {
                    const link = projectDocLink(path, href || '')
                    if (link && isProjectDocument(link.path))
                      return (
                        <a
                          href={href}
                          onClick={(e) => {
                            e.preventDefault()
                            open(link.path, link.anchor)
                          }}
                        >
                          {children}
                        </a>
                      )
                    if (/^https?:\/\//i.test(href || ''))
                      return (
                        <a
                          href={href}
                          onClick={(e) => {
                            e.preventDefault()
                            void api
                              .command('openDocumentLink', { url: href })
                              .catch((e) => fail(issue(e)))
                          }}
                        >
                          {children}
                        </a>
                      )
                    return <>{children}</>
                  },
                  img: ({ src, alt }) => {
                    const link = projectDocLink(
                      path,
                      typeof src === 'string' ? src : '',
                    )
                    return link ? (
                      <DocumentImage
                        key={link.path}
                        pack={pack}
                        path={link.path}
                        alt={alt || ''}
                      />
                    ) : (
                      <em>{alt}</em>
                    )
                  },
                  table: ({ children }) => (
                    <div className="document-table">
                      <table>{children}</table>
                    </div>
                  ),
                }}
              >
                {doc.text}
              </Markdown>
            ) : (
              <p>This document is empty.</p>
            )}
          </div>
          <footer className="reader-actions">
            <label>
              <BookOpen size={16} /> Conversation
              <select
                value={recipient}
                onChange={(e) => choose(e.target.value)}
              >
                <option value="">Choose an agent</option>
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
            <Button
              disabled={!recipient}
              onClick={() => cite(recipient, path, doc.text)}
            >
              Ask about this document
            </Button>
            <Button disabled={!recipient} onClick={() => cite(recipient, path)}>
              Add citation to chat draft
            </Button>
          </footer>
        </>
      )}
    </section>
  )
}

export function ProjectDocsBrowser({ pack, path, agents, open, cite }: {
  pack: string; path: string; agents: Row[]; open: (path:string)=>void; cite:(id:string,path:string,text?:string)=>void
}) {
  const [result, setResult] = useState<Row | null>(null)
  const [recipient, choose] = useState('')
  useEffect(() => {
    let sequence = 0
    function load() {
      const id = ++sequence
      api.command('projectDocs', { pack, path })
        .then(value => { if (sequence === id) setResult(value) })
        .catch(() => { if (sequence === id) setResult({ error: 'This folder or document is unavailable.' }) })
    }
    load()
    window.addEventListener('focus', load)
    return () => { sequence++; window.removeEventListener('focus', load) }
  }, [pack, path])
  const parents = path.split('/').slice(0, -1)
  return (
    <article className="knowledge-detail project-docs">
      <h2>Project library</h2>
      {path && <nav aria-label="Document location">
        <Button onClick={() => open('')}>Overview</Button>
        {parents.map((folder, index) => <Button key={index} onClick={() => open(parents.slice(0, index + 1).join('/'))}>{folder}</Button>)}
      </nav>}
      {!result ? <p role="status">Loading…</p> : result.error ? <p role="status">{result.error}</p> : result.entries ? <>
        {!path && result.overview && <div className="kb-preview">
          <Markdown skipHtml components={{ img: ({alt}) => <span>{alt}</span>, a: ({children}) => <span>{children}</span> }}>{result.overview}</Markdown>
        </div>}
        <h3>docs/{path}</h3>
        {!result.entries.length && <p>{result.missingDocs ? 'This Pack has no docs folder in its homebase.' : 'This folder is empty.'}</p>}
        <ul className="project-doc-files">{result.entries.map((entry: Row) => <li key={entry.name}>
          <Button onClick={() => open([path, entry.name].filter(Boolean).join('/'))}>
            {entry.folder ? <Folder size={16}/> : <FileText size={16}/>} {entry.name}{entry.folder ? '/' : ''}
          </Button>
        </li>)}</ul>
      </> : <>
        <h3>docs/{path}</h3>
        <div className="project-doc-actions">
          <label>Conversation <select value={recipient} onChange={event => choose(event.target.value)}>
            <option value="">Choose an agent</option>
            {agents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
          </select></label>
          <Button disabled={!recipient} onClick={() => cite(recipient, path, result.text)}>Ask about this document</Button>
          <Button disabled={!recipient} onClick={() => cite(recipient, path)}>Add citation to chat draft</Button>
        </div>
        {path.toLowerCase().endsWith('.md') ?
          <div className="kb-preview"><Markdown skipHtml components={{ img: ({alt}) => <span>{alt}</span>, a: ({children}) => <span>{children}</span> }}>{result.text}</Markdown></div> :
          <pre className="project-doc-text">{result.text}</pre>}
      </>}
    </article>
  )
}
