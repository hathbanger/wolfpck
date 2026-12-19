import React, { useState } from 'react'
import { BookOpen, ChevronRight, Newspaper } from 'lucide-react'
import type { Row } from '../cards'
import { Button } from '../Button'

function describe(n: Row) {
  const title = String(n.title || 'Workshop update')
  if (n.scenario) {
    const name=title.replace(/^Skill Scout found /,'')
    return {headline:name.charAt(0).toUpperCase()+name.slice(1),category:'Skill Scout',Icon:BookOpen}
  }
  if (n.memoryUpdate) return { headline: title, category: 'Agent memory', Icon: BookOpen }
  const skill = /^Published (.+) v\d+$/.exec(title)
  const app = /^Updated (.+)$/.exec(title)
  const detail = String(n.text || '').replace(/^[^·\n]+ · /, '')
  let headline = skill ? skill[1].replace(/[-_]/g, ' ').replace(/^./, x => x.toUpperCase()) : title
  if (skill?.[1] === 'verify-miniapp-record-fields') headline = 'Check that preview data also appears in the live app'
  if (app && detail) headline = detail.split(/(?<=[.!?])\s/)[0]
  if (app?.[1] === 'Babysitting' && detail.startsWith('Show the selected watch’s number, title and status in a compact row.')) headline = 'See the selected PR and its status at a glance'
  return { headline, category: skill ? 'New skill' : app ? app[1] : 'Workshop update', Icon: skill ? BookOpen : Newspaper }
}

export function ImprovementNews({ news, busy, review, openAudit, showExample, undoMemory, memoryFeedback }: {
  news: Row[]; busy: boolean; review: (ids: string[], read: boolean) => void; openAudit?: () => void
  showExample?: (event:string)=>void
  memoryFeedback?: (event:string,version:string,verdict:string)=>void
  undoMemory?: (event:string)=>void
}) {
  const [read, setRead] = useState(false)
  const [query, setQuery] = useState('')
  const [example,setExample]=useState<string>()
  const visible = news.filter(n => !!n.reviewed === read && `${describe(n).headline} ${n.title} ${n.text}`.toLowerCase().includes(query.trim().toLowerCase()))
  const label = read ? 'unread' : 'read'
  return <section className="improvement-news" aria-label="Workshop updates">
    <h3>What’s new</h3>
    <div className="news-tools"><select aria-label="Show updates" value={read ? 'read' : 'unread'} onChange={e => setRead(e.target.value === 'read')}><option value="unread">Unread ({news.filter(n => !n.reviewed).length})</option><option value="read">Recently read</option></select>
    <input type="search" aria-label="Search recent updates" placeholder="Search updates" value={query} onChange={e => setQuery(e.target.value)} /></div>
    {visible.length > 1 && <Button variant="ghost" disabled={busy} onClick={() => review(visible.map(n => n.id), !read)}>Mark {visible.length} shown {label}</Button>}
    {!visible.length && <p>{query ? 'No matching updates.' : read ? 'No recently read updates.' : 'You’re all caught up.'}</p>}
    {visible.map(n => {
      const { headline, category, Icon } = describe(n)
      const skill = !n.scenario && /^Published (.+) (v\d+)$/.exec(String(n.title))
      const text = String(n.text || '')
      // Published skill receipts use the first middle dot to separate scope from purpose.
      const split = text.indexOf(' · ')
      const audience = split < 0 ? '' : text.slice(0, split)
      const purpose = split < 0 ? text : text.slice(split + 3)
      return <article key={n.id}><details><summary><Icon size={18} aria-hidden="true"/><span><small>{category}{skill && <span className="news-version">{skill[2]}</span>}</small><strong>{headline}</strong></span><ChevronRight className="news-chevron" size={16} aria-hidden="true"/></summary>
        <div className="news-receipt">
          {skill ? <dl className="news-facts">
            <div><dt>Skill ID</dt><dd><code>{skill[1]}</code></dd></div>
            {audience && <div><dt>Applies to</dt><dd>{audience}</dd></div>}
            {purpose && <div><dt>Purpose</dt><dd>{purpose}</dd></div>}
          </dl> : <><strong>{n.title}</strong><p>{n.text}</p></>}
          {n.scoutSource && <a href={n.scoutSource} target="_blank" rel="noreferrer">Original source</a>}
          {n.versions?.map((v:Row) => <fieldset key={v.id} disabled={busy}><legend>{v.topic}</legend>
            <small>Owner message <code>{v.source}</code></small>
            <Button disabled={busy || v.helpful} onClick={()=>memoryFeedback?.(n.id,v.id,'helpful')}>{v.helpful ? 'Marked helpful' : 'Helpful'}</Button>
            <Button onClick={()=>memoryFeedback?.(n.id,v.id,'incorrect')}>Dismiss as incorrect</Button>
            <Button onClick={()=>memoryFeedback?.(n.id,v.id,'one-off')}>Dismiss as one-off</Button>
          </fieldset>)}
          <div className="news-tools">
            {n.scenario && <Button variant="outline" disabled={busy} aria-expanded={example===n.id} onClick={()=>{
              setExample(n.id)
              if (!n.result && !['queued','running'].includes(n.demoState)) showExample?.(n.id)
            }}>{example===n.id && n.demoState==='blocked'?'Retry example':'See it in action'}</Button>}
            {n.canUndoMemory ? <Button disabled={busy} onClick={() => undoMemory?.(n.id)}>Undo memory update</Button> : n.memoryUpdate ? <small>Update undone</small> : null}
            {openAudit && n.audit && <Button onClick={openAudit}>Open homebase audit</Button>}
            <Button disabled={busy} onClick={() => review([n.id], !read)}>Mark {label}</Button>
          </div>
          {example===n.id && n.scenario && <section className="scout-example" aria-label="Skill example">
            <h4>Practice scenario</h4>
            <p>{n.scenario}</p>
            {n.result ? <>
              <h4>Dexter’s result</h4>
              <p>{n.result}</p>
              {n.expected && <><strong>{n.passed ? 'Passed both checks' : 'Example needs review'}</strong><p>{n.expected}</p></>}
            </> : <p role="status">{['queued','running'].includes(n.demoState) ? 'Dexter is running the example.' : 'The example is ready to retry.'}</p>}
          </section>}
        </div>
      </details></article>
    })}
  </section>
}
