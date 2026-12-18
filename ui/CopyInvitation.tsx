import { useState, type RefObject } from 'react'
import { Check, Copy } from 'lucide-react'
import { browser, api } from './api'
import { Button } from './Button'

export function CopyInvitation({ text, field }: { text: string; field: RefObject<HTMLTextAreaElement | null> }) {
  const [status, setStatus] = useState<'idle' | 'copying' | 'copied' | 'failed'>('idle')

  async function copy() {
    setStatus('copying')
    try {
      if (browser) await navigator.clipboard.writeText(text)
      else if (await api.command('copyText', { text }) !== true) throw Error('Copy failed')
      setStatus('copied')
    } catch {
      field.current?.focus()
      field.current?.select()
      setStatus('failed')
    }
  }

  return (
    <>
      <Button type="button" variant="default" disabled={status === 'copying'} onClick={() => void copy()}>
        {status === 'copied' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
        Copy invitation
      </Button>
      <small className={status === 'copied' || status === 'failed' ? 'invitation-copy-status' : 'sr-only'} role="status">
        {status === 'copied' ? 'Invitation copied to clipboard.' : status === 'failed' ? 'Use your copy shortcut to copy the selected invitation.' : ''}
      </small>
    </>
  )
}
