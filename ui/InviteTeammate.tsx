import { useEffect, useState, type FormEvent } from 'react'
import { Check, Copy, Link2, X } from 'lucide-react'
import { api, browser } from './api'
import { copyText } from './clipboard'
import { Dialog } from './Chrome'
import './invite-teammate.css'

type Made = { url: string; expires: number; name: string }

export function InviteTeammate({ close, defaultPack }: { close: () => void; defaultPack?: string }) {
  const [packs, setPacks] = useState<{ id: string; name: string }[]>()
  const [name, setName] = useState('')
  const [handle, setHandle] = useState('')
  const [pack, setPack] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [made, setMade] = useState<Made>()
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    api.command('peopleDirectory').then((d: { packs: { id: string; name: string }[] }) => {
      setPacks(d.packs)
      setPack(d.packs.some(p => p.id === defaultPack) ? defaultPack! : d.packs[0]?.id ?? '')
    }, (e: Error) => setError(e.message))
  }, [defaultPack])

  async function copy(url: string) {
    setCopied(false)
    setError('')
    try {
      await copyText(url)
      setCopied(true)
    } catch {
      setError('Couldn’t copy. Select and copy the invite link instead.')
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setCopied(false)
    const value = handle.trim().replace(/^@/, '')
    try {
      const result: Made = await api.command('peopleInvite', {
        name: name.trim(), pack, ...(value.includes('@') ? { email: value } : value ? { github: value } : {}),
      })
      setMade(result)
      if (!browser) await copy(result.url)
    } catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }

  return <Dialog label="Invite teammate" className="invite-teammate" close={() => { if (!busy) close() }}>
    <header>
      <span className="invite-icon"><Link2 size={18} aria-hidden="true" /></span>
      <div><h2>Invite a teammate</h2><p>They sign in with Google or GitHub, then see, fix and confirm their profile.</p></div>
      <button type="button" className="invite-close" aria-label="Close" onClick={close}><X size={18} /></button>
    </header>
    {made ? <div className="invite-made">
      <p><strong>{made.name.split(/\s+/)[0]}’s link is ready</strong>{copied ? ' and copied.' : '.'}</p>
      <div className="invite-url"><input readOnly value={made.url} onFocus={e => e.currentTarget.select()} aria-label="Invite link" />
        <button type="button" onClick={() => void copy(made.url)}>{copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy'}</button></div>
      {error && <p className="invite-error" role="alert">{error}</p>}
      <small>Works once · expires {new Date(made.expires).toLocaleDateString()}</small>
      <footer><button type="button" onClick={() => { setMade(undefined); setName(''); setHandle('') }}>Invite someone else</button>
        <button type="button" className="primary" onClick={close}>Done</button></footer>
    </div> : <form onSubmit={submit}>
      <label>Name <input autoFocus required maxLength={100} value={name} onChange={e => setName(e.target.value)} placeholder="Matt Austin" /></label>
      <label>Email or GitHub <span>optional</span><input value={handle} onChange={e => setHandle(e.target.value)} placeholder="matt@company.com or @matty" /></label>
      {packs && packs.length > 1 && <label>Works with <select value={pack} onChange={e => setPack(e.target.value)}>
        {packs.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
      {error && <p className="invite-error" role="alert">{error}</p>}
      <footer><button type="button" onClick={close} disabled={busy}>Cancel</button>
        <button type="submit" className="primary" disabled={busy || !name.trim() || !pack}>{busy ? 'Creating…' : 'Create invite link'}</button></footer>
    </form>}
  </Dialog>
}
