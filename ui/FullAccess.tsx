import { useEffect, useState } from 'react'
import { ChevronDown, TriangleAlert } from 'lucide-react'
import { api } from './cards'
import { Button } from './Button'

type State = { supported: boolean; enabled: boolean }

export function FullAccess() {
  const [state, setState] = useState<State>()
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    void api
      .command('fullAccess', {})
      .then((value: State) => {
        if (current) setState(value)
      })
      .catch(() => undefined)
    return () => {
      current = false
    }
  }, [])

  async function set(enabled: boolean) {
    setError('')
    try {
      setState(await api.command('fullAccessSet', { enabled }))
    } catch (problem) {
      setError((problem as Error).message)
    }
  }

  if (!state?.supported) return null
  return (
    <details className="kit-setting-group">
      <summary>
        <span>
          <TriangleAlert size={15} /> Full computer access
        </span>
        <small>{state.enabled ? 'On' : 'Off'}</small>
        <ChevronDown size={15} />
      </summary>
      <section className="kit-panel">
        <p>
          When on, agents answering a message you send from your iPhone or this app can run commands on this Mac as you,
          with no sandbox.
        </p>
        <p>
          They can read your keys and saved passwords, and a bad web page or file could steer them. Scheduled work,
          Slack and teammate handoffs stay sandboxed.
        </p>
        <Button type="button" onClick={() => void set(!state.enabled)}>
          {state.enabled ? 'Turn off full access' : 'Turn on full access'}
        </Button>
        {error && <p role="alert">{error}</p>}
      </section>
    </details>
  )
}
