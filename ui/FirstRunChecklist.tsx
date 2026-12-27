import { useEffect, useState } from 'react'
import { Bot, Code, FolderOpen, Terminal } from 'lucide-react'
import type { SetupAction, SetupItem } from '../runtime/first-run'
import { api, browser } from './api'
import { Button } from './Button'
import './first-run.css'

const actions: Record<SetupAction, string> = {
  codexLogin: 'Sign in to Codex',
  githubLogin: 'Sign in to GitHub',
  githubInstall: 'Get GitHub CLI',
  ollamaStart: 'Open or get Ollama',
  chooseHomebase: 'Choose homebase',
  refresh: 'Check again',
}

const setupIcons = { codex: Code, github: Terminal, ollama: Bot, homebase: FolderOpen }

export function FirstRunChecklist({ pack, homebase, chooseHomebase, onComplete, compact = false, embedded = false }: {
  pack?: string
  homebase?: string
  chooseHomebase: () => void | Promise<void>
  onComplete?: () => void
  compact?: boolean
  /** Inside a page section that already has its own heading. */
  embedded?: boolean
}) {
  const [rows, setRows] = useState<SetupItem[]>()
  const [revision, setRevision] = useState(0)
  const [reading, setReading] = useState(false)
  const [working, setWorking] = useState<SetupAction>()
  const [problem, setProblem] = useState('')
  const [notice, setNotice] = useState('')
  const complete = !!rows && rows.filter(row => row.required).every(row => row.ready)
  useEffect(() => {
    if (complete) onComplete?.()
  }, [complete, onComplete])
  useEffect(() => {
    let live = true
    let pending = false
    const check = () => {
      if (pending) return
      pending = true
      setReading(true)
      setProblem('')
      void (api.command('firstRunChecklist', pack ? { pack } : { homebase }) as Promise<SetupItem[]>)
        .then(next => { if (live) setRows(next) })
        .catch(() => {
          if (!live) return
          setRows(undefined)
          setProblem('Could not check setup on the Wolfpack host.')
        })
        .finally(() => { pending = false; if (live) setReading(false) })
    }
    check()
    window.addEventListener('focus', check)
    return () => { live = false; window.removeEventListener('focus', check) }
  }, [pack, homebase, revision])

  async function act(action: SetupAction) {
    setWorking(action)
    setProblem('')
    setNotice('')
    try {
      if (action === 'refresh') setRevision(value => value + 1)
      else if (action === 'chooseHomebase') await chooseHomebase()
      else {
        const result = await api.command('firstRunAction', { action })
        if (typeof result === 'string') setNotice(result)
      }
    } catch (e) { setProblem((e as Error).message) }
    finally { setWorking(undefined) }
  }
  if (compact && complete) return null
  const tiles = embedded && !browser
  return (
    <section className={`first-run-checklist${embedded ? ' embedded' : ''}${tiles ? ' first-run-tiles' : ''}`} aria-label="First-run checklist" aria-busy={reading}>
      {!embedded && <h3>First-run checklist</h3>}
      {!rows && !problem && <p role="status">Checking this host…</p>}
      {rows && <ul>
        {rows.map(row => {
          const Icon = setupIcons[row.id]
          return (
            <li key={row.id}>
              {tiles && <Icon aria-hidden="true" />}
              <div>
                <strong>{row.label}</strong>{!row.required && <small>Optional</small>}
                <div className="first-run-status" data-ready={row.ready}>{row.status}</div>
              </div>
              {row.action && <Button type="button" disabled={!!working || reading} onClick={() => void act(row.action!)}>{actions[row.action]}</Button>}
            </li>
          )
        })}
      </ul>}
      {problem && <p className="failure" role="alert">{problem}</p>}
      {notice && <p role="status">{notice}</p>}
      {(notice || (!rows && problem)) && <Button type="button" disabled={reading} onClick={() => void act('refresh')}>Refresh checklist</Button>}
    </section>
  )
}
