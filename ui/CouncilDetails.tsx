import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Landmark, X } from 'lucide-react'
import { councilTitle } from '../runtime/council-title.ts'
import type { CouncilSettings } from '../runtime/council-settings'
import { Button } from './Button'
import { Dialog, Face } from './Chrome'
import { RightSidebar } from './RightSidebar'
import type { Row } from './cards'
import './council-details.css'

export function CouncilWelcome({ name, subtitle, description, rounds, open }: {
  name: string; subtitle?: string; description: string; rounds: number; open: () => void
}) {
  const identity = councilTitle(name,subtitle)
  return <section className="intro agent-preview council-welcome">
    <span className="council-identity-icon"><Landmark aria-hidden="true" size={36} /></span>
    <h2>{identity.title}</h2>
    {identity.subtitle && <p className="council-subtitle">({identity.subtitle})</p>}
    {description && <p>{description}</p>}
    <ol className="council-run-steps" aria-label="Council workflow">
      <li>Independent assessments</li>
      {rounds > 0 && <li>{rounds} discussion {rounds === 1 ? 'round' : 'rounds'}</li>}
      <li>Chair’s report</li>
    </ol>
    <button className="start-chat" onClick={open}>Council settings <ArrowUpRight size={14} /></button>
  </section>
}

const outputStatus: Record<string,string> = {
  waiting:'Waiting for the Council report',
  ready:'Draft ready to review',
  queued:'Comment queued for GitHub',
  posting:'Checking delivery to GitHub',
  posted:'Comment posted',
  failed:'Comment delivery needs attention',
}

export function councilOutputStatus(state: string) {
  return outputStatus[state] ?? 'Issue output'
}

export function CouncilDetails({ council, settings, members, agents, output, running, proposal, initialTab, editable, error, act, openLink, openSitting, close }: {
  council: Row
  settings: CouncilSettings
  members: Row[]
  agents: Row[]
  output?: Row
  running: boolean
  proposal: string
  initialTab: 'Setup' | 'Issue output'
  editable: boolean
  error: string
  act: (name: string, args: Row) => Promise<any>
  openLink: (url: string) => void
  openSitting: (thread: string) => void
  close: () => void
}) {
  const closeButton = useRef<HTMLButtonElement>(null)
  useEffect(() => closeButton.current?.focus({preventScroll:true}), [])
  const [tab,setTab] = useState(initialTab)
  useEffect(() => setTab(initialTab), [initialTab])
  const [baseline,setBaseline] = useState({name:council.name,settings})
  const {title,subtitle} = councilTitle(baseline.name,baseline.settings.subtitle)
  const initialForm = {name:title,settings:{...baseline.settings,subtitle}}
  const [form,setForm] = useState(initialForm)
  const [busy,setBusy] = useState(false)
  const [message,setMessage] = useState('')
  const [removing,setRemoving] = useState(false)
  const [issue,setIssue] = useState('')
  const [objective,setObjective] = useState(proposal)
  const [mode,setMode] = useState<'draft'|'post'>('draft')
  const dirty = JSON.stringify(form)!==JSON.stringify(initialForm)
  const target = output && 'https://github.com/'+output.repository+'/issues/'+output.number
  function edit<K extends keyof CouncilSettings>(key: K,value: CouncilSettings[K]) {
    setMessage('')
    setForm(previous=>({...previous,settings:{...previous.settings,[key]:value}}))
  }
  async function save() {
    setBusy(true)
    setMessage('')
    try {
      const result = await act('councilSettingsSave',{thread:council.id,...form,baseline})
      if (result) {
        setBaseline(result)
        setForm(result)
        setMessage('Saved for the next run.')
      }
    } finally { setBusy(false) }
  }
  async function runIssue() {
    setBusy(true)
    setMessage('')
    try {
      const result = await act('councilIssueRun',{
        thread:council.id, objective:objective.trim() || 'Evaluate the GitHub issue from each lens. Recommend what the team should do next.',
        output:{issue,mode},
      })
      if (result?.thread && result.thread!==council.id) openSitting(result.thread)
      else if (result) setMessage('Council review started.')
    } finally { setBusy(false) }
  }
  async function remove() {
    setBusy(true)
    try {
      if (await act('councilSetArchived',{thread:council.id,archived:true})) close()
    } finally { setBusy(false) }
  }
  async function postIssue() {
    setBusy(true)
    try { await act('councilIssuePost',{session:output?.session}) }
    finally { setBusy(false) }
  }
  return <RightSidebar className="council-details" label="Council settings" close={close} defaultWidth={380}>
    <header>
      <span className="council-identity-icon"><Landmark size={21} aria-hidden="true" /></span>
      <h2 title={councilTitle(council.name,settings.subtitle).fullName}>{title}</h2>
      <button ref={closeButton} type="button" className="council-details-close" aria-label="Close Council settings" onClick={close}><X size={17} /></button>
    </header>
    <div className="council-detail-tabs" role="group" aria-label="Council settings section">
      {(['Setup','Issue output'] as const).map(item=><button type="button" aria-pressed={tab===item}
        key={item} onClick={()=>{setMessage('');setTab(item)}}>{item}</button>)}
    </div>
    <div className="council-detail-content">
      {tab==='Setup' ? <>
        <form className="council-detail-form" onSubmit={event=>{event.preventDefault();void save()}}>
          <fieldset disabled={!editable||busy}>
            <label>Council name<input required maxLength={80} value={form.name} onChange={event=>setForm({...form,name:event.target.value})}/></label>
            <label>Secondary headline<input maxLength={120} value={form.settings.subtitle}
              onChange={event=>edit('subtitle',event.target.value)}/></label>
            <label>Description<textarea rows={2} maxLength={600} value={form.settings.description}
              placeholder="What this Council reviews" onChange={event=>edit('description',event.target.value)}/></label>
            <label>Discussion rounds<select value={form.settings.rounds} onChange={event=>edit('rounds',Number(event.target.value))}>
              <option value={0}>Assessments to report</option>
              <option value={1}>1 round</option>
              <option value={2}>2 rounds</option>
              <option value={3}>3 rounds</option>
            </select></label>
            <label>Shared instructions<textarea rows={4} maxLength={4000} value={form.settings.instructions}
              placeholder="Evidence standards, decision criteria, or questions every member should consider" onChange={event=>edit('instructions',event.target.value)}/></label>
            <label>Chair’s report focus<textarea rows={3} maxLength={2000} value={form.settings.reportFocus}
              placeholder="What the chair should emphasize in the recommendation" onChange={event=>edit('reportFocus',event.target.value)}/></label>
          </fieldset>
          {editable && <Button variant="default" disabled={busy||!dirty} type="submit">Save Council settings</Button>}
        </form>
        <section className="council-detail-section">
          <h3>Member lenses</h3>
          <p>Members bring their agent instructions into the Council and get a lens for this room. The chair synthesizes the report.</p>
          <ul>{members.filter(member=>member.kind==='agent').map(member=>{
            const agent=agents.find(agent=>agent.id===member.id)
            return <li key={member.id}>
              {agent && <Face agent={agent}/>}
              <div><strong>{member.name}</strong><span>{[member.chair ? 'Chair' : '',member.lens].filter(Boolean).join(' · ')}</span></div>
            </li>
          })}</ul>
        </section>
      </> : <>
        {output && <section className="council-detail-section council-issue-result">
          <h3>{councilOutputStatus(output.state)}</h3>
          <button type="button" className="start-chat" onClick={()=>openLink(output.comment || target)}>
            {output.repository}#{output.number}<ArrowUpRight size={14}/>
          </button>
          {output.body && <pre>{output.body}</pre>}
          {output.error && <p>{output.error}</p>}
          {editable && output.body && ['ready','failed'].includes(output.state) &&
            <Button disabled={busy} onClick={()=>void postIssue()}>{output.state==='failed' ? 'Retry delivery' : 'Post comment to GitHub'}</Button>}
        </section>}
        {editable && <form className="council-detail-form" onSubmit={event=>{event.preventDefault();void runIssue()}}>
          <fieldset disabled={busy||running}>
            <label>GitHub issue<input required value={issue} maxLength={300} placeholder="#123 or a GitHub issue URL"
              onChange={event=>setIssue(event.target.value)}/></label>
            <label>Review objective<textarea rows={3} value={objective} maxLength={16000}
              placeholder="What should the Council decide?" onChange={event=>setObjective(event.target.value)}/></label>
            <label>After the report<select value={mode} onChange={event=>setMode(event.target.value==='post'?'post':'draft')}>
              <option value="draft">Draft a comment for review</option>
              <option value="post">Post a comment to this issue</option>
            </select></label>
          </fieldset>
          <Button type="submit" variant="default" disabled={busy||running||!issue.trim()}>
            {mode==='post' ? 'Start review and post comment' : 'Start review and draft comment'}
          </Button>
        </form>}
      </>}
      {message && <small role="status">{message}</small>}
      {tab==='Setup' && editable && <section className="council-detail-section">
        <Button type="button" disabled={busy || running} onClick={()=>setRemoving(true)}>Remove council…</Button>
        {running && <p>Finish this review before removing the Council.</p>}
      </section>}
    </div>
    {removing && <Dialog label="Remove council" close={()=>{if(!busy)setRemoving(false)}}>
      <div className="modal">
        <h2>Remove {title}?</h2>
        <p>All sessions and reports will be kept. You can restore the Council from the Councils menu.</p>
        {error && <p role="alert">{error}</p>}
        <div className="actions">
          <Button autoFocus disabled={busy} onClick={()=>setRemoving(false)}>Cancel</Button>
          <Button variant="default" disabled={busy} onClick={()=>void remove()}>Remove council</Button>
        </div>
      </div>
    </Dialog>}
  </RightSidebar>
}
