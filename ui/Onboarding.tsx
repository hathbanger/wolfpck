import { useState } from 'react'
import type { SetupItem } from '../runtime/first-run'
import { api } from './api'
import { Button } from './Button'
import { Face } from './Chrome'
import './first-run.css'

export function ConnectModel({ model, recheck }: { model?: SetupItem; recheck: () => void }) {
  const [working, setWorking] = useState(false)
  const [notice, setNotice] = useState('')
  const [problem, setProblem] = useState('')
  async function signIn() {
    setWorking(true)
    setProblem('')
    try {
      const result = await api.command('firstRunAction', { action: 'codexLogin' })
      setNotice(typeof result === 'string' ? result : 'Finish signing in, then return here.')
    } catch (e) { setProblem((e as Error).message) }
    finally { setWorking(false) }
  }
  return (
    <div className="onboarding-connect">
      <div className="onboarding-drag" />
      <section aria-labelledby="onboarding-title">
        <div className="onboarding-mark"><Face brand /></div>
        <h1 id="onboarding-title">Wolfpack</h1>
        <p className="onboarding-lede">Your agent team, built around your work.</p>
        {!model ? <p role="status" className="onboarding-quiet">Getting ready…</p> : (
          <>
            <p>Connect a model to begin. The Workshop takes it from there.</p>
            {model.action === 'codexLogin' && <Button variant="default" disabled={working} onClick={() => void signIn()}>
              {working ? 'Opening sign-in…' : 'Sign in to Codex'}
            </Button>}
            <p className="onboarding-quiet">{notice || model.status}</p>
            {problem && <p className="failure" role="alert">{problem}</p>}
            {(notice || model.action === 'refresh') && <Button type="button" onClick={recheck}>Check again</Button>}
          </>
        )}
      </section>
    </div>
  )
}
