import { useState, useEffect, type FormEvent } from 'react'
import { Check, ChevronRight, Copy, Link2, Plus, Trash2, UserRound, X } from 'lucide-react'
import type { PersonFields } from '../runtime/people.ts'
import { api, browser } from './api'
import { copyText } from './clipboard'
import { Dialog } from './Chrome'
import { factLabel, factValue } from './dossier-facts'
import './people-directory.css'
import './dossier-update.css'
import { InviteTeammate } from './InviteTeammate'

type Fact = {id: string; kind: string; value: string; detail?: string; source: string; sourceLabel?: string; learnedBy?: string; at: number; state: 'active'|'pending'}
type Person = PersonFields & {id: string; version: number; facts?: Fact[]; agents?: {name:string;keyId:string}[]}
type Suggestion = {id: string; source: string; observedAt: number; fields: PersonFields}
type Directory = {people: Person[]; suggestions: Suggestion[]; packs: {id: string; name: string}[]}
type Editor = { person?: Person; suggestion?: Suggestion; name: string; aliases: string; accounts: string; memberships: PersonFields['memberships'] }
type Membership = PersonFields['memberships'][number]
const emptyMembership = (pack: string): Membership => ({pack,context:'',email:'',telegram:'',github:'',guest:false})

function openEditor(person?: Person, suggestion?: Suggestion): Editor {
  const memberships = person?.memberships ?? []
  const observed = suggestion?.fields
  const proposed = observed?.memberships.map(item => {
    const existing = memberships.find(member=>member.pack===item.pack)
    return existing ? {
      ...existing, context: item.context || existing.context, email: item.email || existing.email,
      telegram: item.telegram || existing.telegram, github: item.github || existing.github, x: item.x || existing.x,
    } : item
  }) ?? []
  const aliases = [...new Set([...(person?.aliases ?? []), ...(observed?.aliases ?? [])])]
  return {person,suggestion,name:person?.name ?? observed?.name ?? '',aliases:aliases.join(', '),accounts:(person?.accounts ?? observed?.accounts ?? []).join(', '),
    memberships:[...memberships.filter(item=>!proposed.some(member=>member.pack===item.pack)),...proposed]}
}

export function PeopleDirectory({close, focus}: {close: () => void; focus?: string}) {
  const [data,setData] = useState<Directory>()
  const [editor,setEditor] = useState<Editor>()
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [status,setStatus] = useState('')
  const [confirmDelete,setConfirmDelete] = useState(false)
  const [query,setQuery] = useState('')
  const [invite,setInvite] = useState<{person: string; url: string; expires: number}>()
  const [inviting,setInviting] = useState(false)

  async function load() {
    const next: Directory = await api.command('peopleDirectory')
    setData(next)
    setEditor(current => current?.person ? openEditor(next.people.find(person=>person.id===current.person!.id), current.suggestion) : current)
    return next
  }
  useEffect(()=>{void load().then(next=>{
    const person = focus && next.people.find(item=>item.id===focus)
    if (person) setEditor(openEditor(person))
  }).catch(e=>setError(e.message))},[])

  async function reviewFact(id: string, action: 'delete'|'accept') {
    setBusy(true)
    setError('')
    try {
      await api.command('peopleFactReview',{id,action})
      setStatus(action === 'delete' ? 'Fact removed.' : 'Fact accepted.')
      await load()
    } catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }

  const inviteCopied = 'Invite link copied.'
  async function copyInvite(url: string) {
    setStatus('')
    try {
      await copyText(url)
      setStatus(inviteCopied)
    } catch {
      setStatus('Couldn’t copy. Select and copy the invite link instead.')
    }
  }

  async function createInvite(person: string) {
    setBusy(true)
    setError('')
    setStatus('')
    try {
      const made: {url: string; expires: number} = await api.command('peopleInvite',{person})
      setInvite({person,...made})
      if (!browser) await copyInvite(made.url)
    } catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }

  function edit(person?: Person, suggestion?: Suggestion) {
    setEditor(openEditor(person,suggestion))
    setError('')
    setStatus('')
    setConfirmDelete(false)
  }

  async function review(args: Record<string,unknown>, message: string) {
    setBusy(true)
    setError('')
    try {
      await api.command('peopleReview',args)
      setEditor(undefined)
      setStatus(message)
      await load()
    } catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }

  function save(event: FormEvent) {
    event.preventDefault()
    if (!editor || busy) return
    void review({action:'save', id:editor.person?.id, version:editor.person?.version, suggestion:editor.suggestion?.id,
      fields:{name:editor.name,aliases:editor.aliases.split(',').map(alias=>alias.trim()).filter(Boolean),accounts:editor.accounts.split(',').map(account=>account.trim()).filter(Boolean),memberships:editor.memberships}},
      editor.suggestion ? 'Suggestion approved.' : 'Contact saved.')
  }

  function changeMembership(pack: string, field: Exclude<keyof Membership,'pack'>, value: string | boolean | Membership['plans']) {
    setEditor(current=>current && ({...current,memberships:current.memberships.map(item=>item.pack===pack ? {...item,[field]:value} : item)}))
  }

  const filtered = data?.people.filter(person=>[person.name,...person.aliases].some(value=>value.toLowerCase().includes(query.trim().toLowerCase()))) ?? []
  return <Dialog label="People" className="people-dialog" close={()=>{if(!busy)close()}}>
    <section className="people-directory">
      <header className="people-header">
        <span className="command-center-icon"><UserRound size={22} aria-hidden="true"/></span>
        <div><h2>People</h2><p>Manage contacts and choose what each Pack can see.</p></div>
        {!editor && data && <div className="people-header-actions"><button type="button" onClick={()=>setInviting(true)}><Link2 size={15}/> Invite teammate</button>
          <button className="command-center-primary" onClick={()=>edit()}><Plus size={17}/> Add person</button></div>}
        <button type="button" className="people-close" aria-label="Close People" disabled={busy} onClick={close}><X size={20}/></button>
      </header>
      {error && <p className="command-center-error" role="alert">{error} <button type="button" onClick={()=>{setError('');void load().then(()=>setEditor(undefined)).catch(e=>setError(e.message))}}>Reload</button></p>}
      {status && <p role="status">{status}</p>}
      {!data && !error && <p role="status">Loading People…</p>}
      {data && !editor && <>
        {!!data.suggestions.length && <section aria-label="Contact suggestions">
          <h3>Suggestions to review <span>{data.suggestions.length}</span></h3>
          <ul className="people-list">{data.suggestions.map(item=><li key={item.id}>
            <button type="button" onClick={()=>edit(undefined,item)}><span><strong>{item.fields.name}</strong>
              <small>{item.source} · {new Date(item.observedAt).toLocaleDateString()}</small></span><ChevronRight size={16}/></button>
          </li>)}</ul>
        </section>}
        <section aria-label="Saved contacts">
          <h3>Saved contacts</h3>
          {!!data.people.length && <input type="search" aria-label="Find a person" placeholder="Find a person" value={query} onChange={event=>setQuery(event.target.value)}/>}
          {!filtered.length && <p>{query ? 'No matching contacts.' : 'Add a person or review a suggestion to get started.'}</p>}
          <ul className="people-list">{filtered.map(person=><li key={person.id}>
            <button type="button" onClick={()=>edit(person)}><span><strong>{person.name}</strong>
              <small>{[person.memberships.map(item=>data.packs.find(pack=>pack.id===item.pack)?.name ?? 'Unavailable Pack').join(' · ') || 'Owner only',
                person.facts?.length ? `${person.facts.length} ${person.facts.length === 1 ? 'fact' : 'facts'}` : ''].filter(Boolean).join(' · ')}</small></span><ChevronRight size={16}/></button>
          </li>)}</ul>
        </section>
      </>}
      {data && editor && <form className="people-form" onSubmit={save}>
        <h3>{editor.suggestion ? 'Review contact suggestion' : editor.person ? 'Edit contact' : 'Add person'}</h3>
        <fieldset disabled={busy}>
          {editor.suggestion && <label>Save to
            <select value={editor.person?.id ?? ''} onChange={event=>edit(data.people.find(person=>person.id===event.target.value),editor.suggestion)}>
              <option value="">New contact</option>
              {data.people.map(person=><option key={person.id} value={person.id}>{person.name}</option>)}
            </select>
          </label>}
          <label>Name <input required maxLength={100} value={editor.name} onChange={event=>setEditor({...editor,name:event.target.value})}/></label>
          <label>Aliases <input placeholder="Separate aliases with commas" value={editor.aliases} onChange={event=>setEditor({...editor,aliases:event.target.value})}/></label>
          <label>Other accounts <input placeholder="github:work-login, email:me@work.com" value={editor.accounts} onChange={event=>setEditor({...editor,accounts:event.target.value})}/></label>
        </fieldset>
        {editor.person && <fieldset disabled={busy} className="people-invite">
          <legend>Invite to fill in</legend>
          <p>Send {editor.person.name.split(/\s+/)[0]} a one-time link. They sign in with Google or GitHub, then see, fix and confirm their own profile.</p>
          {invite?.person === editor.person.id
            ? <div className="invite-link"><input readOnly value={invite.url} onFocus={event=>event.currentTarget.select()} aria-label="Invite link"/>
                <button type="button" onClick={() => void copyInvite(invite.url)}><Copy size={13} aria-hidden="true" /> {status === inviteCopied ? 'Copied' : 'Copy'}</button>
                <small>Works once · expires {new Date(invite.expires).toLocaleDateString()}</small></div>
            : <button type="button" onClick={()=>void createInvite(editor.person!.id)}><Link2 size={13}/> Create invite link</button>}
        </fieldset>}
        {!!editor.person?.agents?.length && <fieldset><legend>Verified agents</legend>
          {editor.person.agents.map(agent=><p key={agent.keyId}>{agent.name} · TAP {agent.keyId}</p>)}</fieldset>}
        {!!editor.person?.facts?.length && <fieldset disabled={busy}>
          <legend>What Wolfpack knows</legend>
          <ul className="people-facts">{editor.person.facts.map(fact=><li key={fact.id} className={fact.state}>
            <span className="kind">{factLabel(fact.kind)}</span>
            <span className="value">{factValue(fact)}{fact.detail && <> · {fact.detail}</>}
              <span className="source">{fact.state === 'pending' ? 'Conflicts with what you said · ' : ''}{fact.sourceLabel ?? fact.source} · {new Date(fact.at).toLocaleDateString()}</span></span>
            <span className="actions">
              {fact.state === 'pending' && <button type="button" aria-label={`Accept ${factLabel(fact.kind)}`} onClick={()=>void reviewFact(fact.id,'accept')}><Check size={12}/> Accept</button>}
              <button type="button" aria-label={`Remove ${factLabel(fact.kind)}`} onClick={()=>void reviewFact(fact.id,'delete')}><Trash2 size={12}/></button>
            </span>
          </li>)}</ul>
        </fieldset>}
        <fieldset disabled={busy}>
          <legend>Pack access</legend>
          <p>Selected Packs can look up this name and its aliases. Context and handles are shared per Pack.</p>
          {data.packs.map(pack=>{
            const membership = editor.memberships.find(item=>item.pack===pack.id)
            return <div key={pack.id} className="people-membership">
              <label className="people-check"><input type="checkbox" checked={!!membership} onChange={event=>setEditor({...editor,
                memberships:event.target.checked ? [...editor.memberships,emptyMembership(pack.id)] : editor.memberships.filter(item=>item.pack!==pack.id)})}/>{pack.name}</label>
              {membership && <div className="people-membership-fields">
                <label className="people-check"><input type="checkbox" checked={!membership.guest}
                  onChange={event=>changeMembership(pack.id,'guest',!event.target.checked)}/>Open this Pack’s pages, except confidential ones</label>
                <strong>Wolfplans and polls</strong>
                <small>Available after this person claims their profile and signs in to a shared Page.</small>
                {([['start','Start plans'],['code','Schedule code edits'],['publish','Create Pages and DM themselves'],['agents','Invite registered agents']] as const).map(([grant,label])=>
                  <label key={grant}><input type="checkbox" checked={membership.plans?.includes(grant) ?? false}
                    onChange={event=>changeMembership(pack.id,'plans',event.target.checked ? [...(membership.plans ?? []),grant] : membership.plans?.filter(v=>v!==grant))}/>{label}</label>)}
                <label>Pack context<textarea rows={2} maxLength={800} value={membership.context} onChange={event=>changeMembership(pack.id,'context',event.target.value)}/></label>
                <label>Email<input type="email" maxLength={254} value={membership.email} onChange={event=>changeMembership(pack.id,'email',event.target.value)}/></label>
                <label>Telegram username<input maxLength={32} value={membership.telegram} onChange={event=>changeMembership(pack.id,'telegram',event.target.value.replace(/^@/,''))}/></label>
                <label>X username<input maxLength={16} value={membership.x ?? ''} onChange={event=>changeMembership(pack.id,'x',event.target.value.replace(/^@/,''))}/></label>
                <label>GitHub username<input maxLength={39} value={membership.github} onChange={event=>changeMembership(pack.id,'github',event.target.value.replace(/^@/,''))}/></label>
              </div>}
            </div>
          })}
          {editor.memberships.filter(item=>!data.packs.some(pack=>pack.id===item.pack)).map(item=><div key={item.pack}>
            <button type="button" onClick={()=>setEditor({...editor,memberships:editor.memberships.filter(member=>member.pack!==item.pack)})}>Remove unavailable Pack</button>
          </div>)}
        </fieldset>
        {confirmDelete && <p>Remove this contact from People and revoke lookup in all Packs?</p>}
        <div className="people-form-actions">
          <button type="button" disabled={busy} onClick={()=>setEditor(undefined)}>Cancel</button>
          {editor.suggestion && <button type="button" disabled={busy} onClick={()=>void review({action:'dismiss',suggestion:editor.suggestion?.id},'Suggestion dismissed.')}>Dismiss suggestion</button>}
          {editor.person && !editor.suggestion && <button type="button" disabled={busy} onClick={()=>confirmDelete
            ? void review({action:'delete',id:editor.person?.id,version:editor.person?.version},'Contact removed.')
            : setConfirmDelete(true)}>{confirmDelete ? 'Confirm removal' : 'Remove contact'}</button>}
          <button type="submit" className="command-center-primary" disabled={busy}>{editor.suggestion ? 'Approve contact' : 'Save contact'}</button>
        </div>
      </form>}
    </section>
    {inviting && <InviteTeammate close={()=>{setInviting(false);void load()}}/>}
  </Dialog>
}
