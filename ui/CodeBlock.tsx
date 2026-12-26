import { type ComponentPropsWithoutRef, useEffect, useRef, useState } from 'react'
import type { ExtraProps } from 'react-markdown'
import { Check, Copy } from 'lucide-react'
import { api, browser } from './api'

/** A message's code block, with a button that copies exactly what it holds. */
export function CodeBlock({ node: _, ...props }: ComponentPropsWithoutRef<'pre'> & ExtraProps) {
  const block = useRef<HTMLPreElement>(null)
  const reset = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => () => clearTimeout(reset.current), [])

  async function copy() {
    // Markdown ends a fenced block with a newline the author didn't write.
    const text = block.current?.textContent?.replace(/\n$/, '') ?? ''
    clearTimeout(reset.current)
    try {
      if (browser) await navigator.clipboard.writeText(text)
      else if ((await api.command('copyText', { text })) !== true) throw Error('Copy failed')
      setStatus('copied')
      reset.current = setTimeout(() => setStatus('idle'), 4000)
    } catch {
      setStatus('failed')
    }
  }

  return (
    <div className="code-block">
      <button type="button" className="code-copy" onClick={() => void copy()}>
        {status === 'copied' ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
        <span role="status">
          {status === 'copied' ? 'Copied' : status === 'failed' ? 'Couldn’t copy. Select the text instead' : 'Copy'}
        </span>
      </button>
      <pre {...props} ref={block} />
    </div>
  )
}
