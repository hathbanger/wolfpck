import { useEffect, useState } from 'react'
import { ChevronDown, Mail } from 'lucide-react'
import type { AgentMailSettings as Connection } from '../runtime/agentmail'
import { api, type Row } from './cards'
import { Button } from './Button'

export function AgentMailSettings({pack,agents}:{pack:string;agents:Row[]}) {
  const [connection, setConnection] = useState<Connection>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [assigning, setAssigning] = useState(false)

  useEffect(() => {
    let current = true
    void api.command('agentMailSettings',{pack,action:'status'}).then((value:Connection) => {
      if (current) setConnection(value)
    }).catch(() => undefined)
    return () => { current = false }
  },[pack])

  async function update(action: string, args: Row = {}) {
    setBusy(true)
    setError('')
    try {
      const result: Connection = await api.command('agentMailSettings',{pack,action,...args})
      setConnection(result)
      return true
    } catch (problem) {
      setError((problem as Error).message)
      return false
    } finally {
      setBusy(false)
    }
  }

  return (
    <details className="kit-setting-group">
      <summary>
        <span><Mail size={15} /> AgentMail</span>
        <small>{connection?.connected ? 'Connected across Wolfpack' : 'Set up connection'}</small>
        <ChevronDown size={15} />
      </summary>
      <section className="kit-panel">
        <p>Connect an AgentMail organization for this Wolfpack server and assign its inboxes to agents in your Packs.</p>
        {!connection?.connected && (
          <form onSubmit={async (event) => {
            event.preventDefault()
            const form = event.currentTarget
            const key = new FormData(form).get('key')
            if (await update('connect',{key})) form.reset()
          }}>
            <label>
              Organization API key
              <input name="key" type="password" autoComplete="off" required />
            </label>
            <Button disabled={busy}>Connect AgentMail</Button>
          </form>
        )}
        {connection?.connected && (
          <>
            <Button disabled={busy} onClick={() => {
              if (window.confirm('Disconnect AgentMail from this Wolfpack server and clear all inbox assignments?'))
                void update('disconnect').then((ok) => { if (ok) setAssigning(false) })
            }}>Disconnect AgentMail</Button>
            {connection.assignments.map((entry) => (
              <div className="kit-row" key={entry.member}>
                <span><b>{agents.find((agent) => agent.id === entry.member)?.name ?? 'Former agent'}</b> {entry.inbox}</span>
                <small>{entry.canSend ? 'Read and send' : 'Read only'}</small>
                <Button disabled={busy} onClick={() => void update('assign',{member:entry.member,inbox:null})}>Unassign</Button>
              </div>
            ))}
            {!assigning ? (
              <Button disabled={busy || !agents.length} onClick={async () => {
                if (await update('list')) setAssigning(true)
              }}>Assign an inbox</Button>
            ) : connection.inboxes.length ? (
              <form onSubmit={async (event) => {
                event.preventDefault()
                const form = new FormData(event.currentTarget)
                if (await update('assign',{member:form.get('member'),inbox:form.get('inbox'),canSend:form.has('canSend')}))
                  setAssigning(false)
              }}>
                <label>
                  Agent
                  <select name="member" required>
                    {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
                  </select>
                </label>
                <label>
                  Inbox
                  <select name="inbox" required>
                    {connection.inboxes.map(({address}) => <option key={address} value={address}>{address}</option>)}
                  </select>
                </label>
                <label><input type="checkbox" name="canSend" /> Allow sending and replies</label>
                <div className="coding-actions">
                  <Button disabled={busy}>Save assignment</Button>
                  {connection.nextPageToken && (
                    <Button type="button" disabled={busy} onClick={() => void update('list',{pageToken:connection.nextPageToken})}>More inboxes</Button>
                  )}
                </div>
              </form>
            ) : <p>Create an inbox in the AgentMail console, then <button disabled={busy} onClick={() => void update('list')}>refresh</button>.</p>}
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </section>
    </details>
  )
}
