import { useState } from 'react'
import { Play, ArrowUpRight } from 'lucide-react'
import { Button } from './Button'
import { api, type Row } from './cards'

export function FirstAssignment({
  pack,
  assignment,
  chat,
}: {
  pack: string
  assignment: Row
  chat: (thread: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function start() {
    if (assignment.task) return chat(assignment.thread)
    setBusy(true)
    setError('')
    try {
      const result = await api.command('startFirstAssignment', {
        pack,
        member: assignment.member,
        revision: assignment.revision,
      })
      chat(result.thread)
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="first-assignment-action">
      <Button
        disabled={busy || (!assignment.task && !assignment.applicable)}
        onClick={() => void start()}
      >
        {assignment.task ? <ArrowUpRight size={14} /> : <Play size={13} />}
        {assignment.task
          ? 'Open assignment chat'
          : busy
            ? 'Starting…'
            : 'Start first assignment'}
      </Button>
      {assignment.state && (
        <small>{assignment.state.replaceAll('_', ' ')}</small>
      )}
      {!assignment.task && !assignment.applicable && (
        <small>Choose the original homebase to start this assignment.</small>
      )}
      {error && <small role="alert">{error}</small>}
    </div>
  )
}
