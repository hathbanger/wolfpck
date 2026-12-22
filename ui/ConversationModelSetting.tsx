import type { PackSnapshotView } from '../runtime/pack-snapshot'
import { useState } from 'react'
import { Button } from './Button'
import { api, type Row } from './cards'

export function ConversationModelSetting({
  pack,
  member,
  data,
}: {
  pack: string
  member?: string
  data: PackSnapshotView
}) {
  const key = member ? 'conversation-model:' + member : 'conversation-model'
  const saved = data.conversationModels?.[key] ?? ''
  const inherited = member
    ? data.conversationModels?.['conversation-model']
    : undefined
  const [draft, setDraft] = useState(saved)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [savingMode, setSavingMode] = useState(false)
  const mode = member ? data.conversationModes?.[member] ?? 'fast' : 'fast'
  const last = data.conversationTurns?.find(
    (turn: Row) =>
      (!member || turn.member === member) && turn.diagnostics?.binding,
  )
  return (
    <section className="pack-management-card">
      <h4>Conversation model</h4>
      {member && <label>
        Conversation tools
        <select value={mode} disabled={savingMode} onChange={async event=>{
          const next = event.target.value
          setError('')
          setSavingMode(true)
          try { await api.command('conversationMode',{pack,member,mode:next}) }
          catch (error) { setError((error as Error).message) }
          finally { setSavingMode(false) }
        }}>
          <option value="fast">Fast chat</option>
          <option value="inspect">Fast chat with local inspection</option>
          <option value="execute">Execution first</option>
        </select>
      </label>}
      {member && mode==='inspect' && <p>Fast chat can check installed commands and read the indexed homebase using this agent’s grants.</p>}
      {member && mode==='execute' && <p>New owner requests go straight to the agent’s tool-enabled worker.</p>}
      {last && (
        <p>
          Last used {last.diagnostics!.binding.model} ·{' '}
          {last.diagnostics!.profile}
        </p>
      )}
      {mode!=='execute' && <form
        onSubmit={async (event) => {
          event.preventDefault()
          setError('')
          setSaving(true)
          try {
            await api.command('conversationModel', {
              pack,
              member,
              model: draft.trim() || null,
            })
          } catch (error) {
            setError((error as Error).message)
          } finally {
            setSaving(false)
          }
        }}
      >
        <label>
          Model ID on the current provider
          <input
            value={draft}
            maxLength={120}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={inherited || 'Automatic'}
          />
        </label>
        <Button type="submit" disabled={saving || draft.trim() === saved}>
          Save conversation model
        </Button>
      </form>}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
