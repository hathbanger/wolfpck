import React, { useEffect, useState } from 'react'
import {
  Aperture,
  ArrowRight,
  Check,
  ChevronRight,
  Cloud,
  Command,
  HardDrive,
  KeyRound,
  Laptop,
  LoaderCircle,
  RefreshCw,
  Route,
  Search,
  Terminal,
  X,
} from 'lucide-react'
import { Dialog, Face } from './Chrome'
import { api, type Row } from './cards'
import { Button } from './Button'

export type ModelSelection = { provider: string; model: string; effort?: string }
type Option = { id: string; name: string; detail: string; efforts?: string[] }
const sources = [
  { id: 'ollama', name: 'Ollama', icon: HardDrive, local: true },
  { id: 'codex-local', name: 'Codex', icon: Terminal, local: true },
  { id: 'claude-code', name: 'Claude Code', icon: Terminal, local: true },
  { id: 'antigravity', name: 'Gemini (Antigravity)', icon: Terminal, local: true },
  { id: 'codex-account', name: 'Codex account', icon: Terminal, local: false },
  { id: 'openai', name: 'OpenAI', icon: Aperture, local: false },
  { id: 'anthropic', name: 'Anthropic', icon: Command, local: false },
  { id: 'openrouter', name: 'OpenRouter', icon: Route, local: false },
  { id: 'vercel-token-pass', name: 'Vercel Token Pass', icon: Cloud, local: false },
]
export const sourceName = (id: string) =>
  sources.find((x) => x.id === id)?.name ?? id
type Props = {
  pack: string
  agent?: Row
  active: ModelSelection
  initial?: ModelSelection
  creating?: boolean
  allowedProviders?: string[]
  purpose?: string
  grants: Row[]
  close: () => void
  apply: (value: ModelSelection) => Promise<void>
  connect: (value: ModelSelection) => Promise<void>
}
export function ModelPicker({
  pack,
  agent,
  active,
  initial,
  creating = false,
  allowedProviders,
  purpose,
  grants,
  close,
  apply,
  connect,
}: Props) {
  const start = initial ?? active
  const [provider, setProvider] = useState(start.provider),
    [selected, pick] = useState(start.model),
    [effort, setEffort] = useState(start.effort ?? '')
  const [query, search] = useState(''),
    [models, setModels] = useState<Option[]>([]),
    [loading, setLoading] = useState(true)
  const [issue, setIssue] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [revision, reload] = useState(0)
  const source = sources.find((x) => x.id === provider)!
  useEffect(() => {
    let live = true
    setLoading(true)
    setIssue('')
    setError('')
    setModels([])
    api
      .command('modelOptions', { pack, provider })
      .then(({ models, issue }) => {
        if (live) {
          setModels(models)
          setIssue(issue ?? '')
        }
      })
      .catch(() => {
        if (live) setIssue('Model library unavailable. Try refreshing.')
      })
      .finally(() => {
        if (live) setLoading(false)
      })
    return () => {
      live = false
    }
  }, [pack, provider, revision])
  function changeSource(id: string) {
    if (id === provider) return
    setProvider(id)
    pick(
      id === start.provider
        ? start.model
        : id === active.provider
          ? active.model
          : '',
    )
    setEffort(id === start.provider ? start.effort ?? '' : id === active.provider ? active.effort ?? '' : '')
    search('')
  }
  const term = query.trim().toLowerCase()
  const filtered = models.filter((m) =>
    (m.name + ' ' + m.id).toLowerCase().includes(term),
  )
  const chosen = models.find((m) => m.id === selected)
  const selectedEffort = chosen?.efforts?.includes(effort) ? effort : undefined
  const authorized = grants.some(
    (g) => g.member === agent?.id && g.scope === provider && g.enabled,
  )
  const needsKey =
    !creating && !source.local && provider !== 'codex-account' && !authorized
  const same =
    !creating && provider === active.provider && selected === active.model && selectedEffort === active.effort
  async function confirm() {
    if (!chosen || busy) return
    setBusy(true)
    setError('')
    try {
      const value = { provider, model: chosen.id, ...(selectedEffort ? { effort: selectedEffort } : {}) }
      if (needsKey) await connect(value)
      else if (same) close()
      else await apply(value)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      label="Choose a model"
      close={() => {
        if (!busy) close()
      }}
    >
      <section className="model-picker" aria-busy={busy}>
        <header className="picker-head">
          <div>
            <h2>{purpose ?? 'Choose a model'}</h2>
            <p>
              {agent && <Face agent={agent} />}{' '}
              {creating ? 'New agent' : agent?.name}
              {!creating && <span>· {purpose ? 'Quota recovery' : 'This conversation'}</span>}
            </p>
          </div>
          <button
            className="picker-close"
            aria-label="Close model picker"
            disabled={busy}
            onClick={close}
          >
            <X size={17} />
          </button>
        </header>
        <div className="picker-body">
          <nav aria-label="Model sources" className="picker-sources">
            {[true, false].map((local) => (
              <div key={String(local)}>
                <h3>{local ? 'On this Mac' : 'Cloud providers'}</h3>
                {sources
                  .filter((s) => s.local === local && (!allowedProviders || allowedProviders.includes(s.id)))
                  .map((s) => (
                    <button
                      key={s.id}
                      aria-pressed={provider === s.id}
                      disabled={busy}
                      onClick={() => changeSource(s.id)}
                    >
                      <s.icon size={15} />
                      {s.name}
                      {provider === s.id && <ChevronRight size={12} />}
                    </button>
                  ))}
              </div>
            ))}
          </nav>
          <div className="picker-library">
            <label className="model-search">
              <Search size={15} />
              <input
                type="search"
                aria-label="Search models"
                placeholder={'Search ' + source.name + ' models'}
                value={query}
                onChange={(e) => search(e.target.value)}
              />
            </label>
            <div className="library-heading">
              <span>{provider === 'ollama' || provider === 'codex-local' ? 'Installed models' : 'Model catalog'}</span>
              {!loading && <span>{filtered.length}</span>}
              <button
                title="Refresh model list"
                aria-label="Refresh model list"
                disabled={loading || busy}
                onClick={() => reload((r) => r + 1)}
              >
                <RefreshCw size={13} />
              </button>
            </div>
            {loading ? (
              <p className="picker-empty" role="status">
                <LoaderCircle className="spin" />
                Loading models…
              </p>
            ) : issue ? (
              <p className="picker-empty" role="status">
                {issue}
              </p>
            ) : !filtered.length ? (
              <p className="picker-empty">
                {term
                  ? 'No models match your search.'
                  : provider === 'ollama' || provider === 'codex-local'
                    ? 'Install a chat model in Ollama, then refresh.'
                    : 'No compatible models in this catalog.'}
              </p>
            ) : (
              <div
                className="model-list"
                role="radiogroup"
                aria-label={source.name + ' models'}
              >
                {filtered.map((m) => (
                  <label key={m.id} className="model-option" title={m.id}>
                    <input
                      type="radio"
                      name="model-option"
                      aria-label={m.id}
                      checked={selected === m.id}
                      disabled={busy}
                      onChange={() => {
                        pick(m.id)
                        setEffort(provider === active.provider && m.id === active.model ? active.effort ?? '' : '')
                        setError('')
                      }}
                    />
                    <span className="model-option-text">
                      <strong>{m.name}</strong>
                      <small>
                        {m.id === m.name ? m.detail : m.id}
                        {m.id !== m.name && m.detail && ' · ' + m.detail}
                      </small>
                    </span>
                    {active.provider === provider &&
                      active.model === m.id &&
                      !creating && <span className="using-model">Current</span>}
                    <span className="option-check">
                      {selected === m.id && <Check size={12} />}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </div>
        </div>
        {error && (
          <p role="alert" className="picker-error">
            {error}
          </p>
        )}
        {chosen?.efforts?.length ? (
          <label className="picker-effort">
            Reasoning effort
            <select value={selectedEffort ?? ''} disabled={busy} onChange={(event) => setEffort(event.target.value)}>
              <option value="">Provider default</option>
              {chosen.efforts.map(level => <option key={level} value={level}>{level === 'xhigh' ? 'Extra high' : level[0].toUpperCase()+level.slice(1)}</option>)}
            </select>
          </label>
        ) : null}
        <footer className="picker-foot">
          <span className="source-note">
            {source.local ? (
              <Laptop size={15} />
            ) : needsKey ? (
              <KeyRound size={15} />
            ) : (
              <Cloud size={15} />
            )}
            {source.id === 'codex-account'
              ? 'Your ChatGPT sign-in · host toolkit · counts native turns'
              : source.id === 'codex-local'
                ? 'Native Codex · local model and host toolkit'
                : source.id === 'claude-code'
                  ? 'Host Claude sign-in · text and Wolfpack tools'
                  : source.id === 'antigravity' ? 'Host Antigravity sign-in · delegated tasks, images included'
                  : source.id === 'vercel-token-pass' ? 'Token Pass only · use a pass-scoped key'
                  : source.local
                    ? 'Runs on this Mac'
                    : needsKey
                      ? 'API key needed'
                      : creating
                        ? 'Authorize a key before chatting'
                        : 'Uses your authorized key'}
          </span>
          <Button
            variant="default"
            disabled={!chosen || busy}
            onClick={confirm}
          >
            {busy ? (
              <>
                <LoaderCircle className="spin" />
                Checking…
              </>
            ) : needsKey ? (
              <>
                Connect {source.name}
                <ArrowRight size={14} />
              </>
            ) : same ? (
              'Done'
            ) : (
              <>
                Use model
                <ArrowRight size={14} />
              </>
            )}
          </Button>
        </footer>
      </section>
    </Dialog>
  )
}
