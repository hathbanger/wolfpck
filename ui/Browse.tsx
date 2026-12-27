import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, Puzzle, ScrollText, Search, X } from 'lucide-react'
import type { CatalogListing } from '../runtime/extensions/catalog'
import type { inspectSkill, installedSkills, SkillListing } from '../runtime/skill-store'
import { Button } from './Button'
import { api } from './cards'
import { Dialog } from './Chrome'
import { ExtensionReview, type Extension, type Inspection } from './ExtensionsSettings'
import { isGitHubLink, onBrowse, type BrowseRequest, type BrowseTab } from './browse-store'
import './browse.css'

type Installed = ReturnType<typeof installedSkills>[number]
type SkillReview = Awaited<ReturnType<typeof inspectSkill>>
type Agent = { id: string; name: string }
const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
const has = (query: string, ...text: (string | undefined)[]) =>
  query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.some((item) => item?.toLowerCase().includes(word)))

export function Browse({ pack, packName, agents }: { pack: string; packName: string; agents: Agent[] }) {
  const [request, setRequest] = useState<BrowseRequest>()
  useEffect(() => onBrowse(setRequest), [])
  useEffect(() => setRequest(undefined), [pack])
  if (!request || !pack) return null
  return (
    <Dialog label="Browse plugins and skills" className="browse-dialog" close={() => setRequest(undefined)}>
      <BrowsePanel
        key={request.tab + request.query}
        request={request}
        pack={pack}
        packName={packName}
        agents={agents}
        close={() => setRequest(undefined)}
      />
    </Dialog>
  )
}

function BrowsePanel({
  request,
  pack,
  packName,
  agents,
  close,
}: {
  request: BrowseRequest
  pack: string
  packName: string
  agents: Agent[]
  close: () => void
}) {
  const [tab, setTab] = useState<BrowseTab>(request.tab)
  const [query, setQuery] = useState(request.query)
  const [reviewing, setReviewing] = useState(false)
  const search = useRef<HTMLInputElement>(null)
  useEffect(() => search.current?.focus(), [])
  return (
    <section className="browse">
      <header hidden={reviewing}>
        <div role="tablist" aria-label="Browse">
          {(['Plugins', 'Skills'] as const).map((name) => (
            <button
              key={name}
              type="button"
              role="tab"
              aria-selected={tab === name}
              onClick={() => {
                setTab(name)
                setQuery('')
                search.current?.focus()
              }}
            >
              {name}
            </button>
          ))}
        </div>
        <button type="button" className="browse-close" aria-label="Close" onClick={close}>
          <X size={18} />
        </button>
        <label className="browse-search">
          <Search size={16} aria-hidden="true" />
          <input
            ref={search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label={'Search ' + tab.toLowerCase()}
            placeholder={tab === 'Skills' ? 'Search, or paste a GitHub link' : 'Search plugins'}
          />
        </label>
      </header>
      {tab === 'Plugins' ? (
        <Plugins pack={pack} packName={packName} query={query} setReviewing={setReviewing} />
      ) : (
        <Skills pack={pack} packName={packName} agents={agents} query={query} setReviewing={setReviewing} />
      )}
    </section>
  )
}

function Plugins({
  pack,
  packName,
  query,
  setReviewing,
}: {
  pack: string
  packName: string
  query: string
  setReviewing: (open: boolean) => void
}) {
  const [plugins, setPlugins] = useState<CatalogListing[]>()
  const [extensions, setExtensions] = useState<Extension[]>([])
  const [failures, setFailures] = useState(0)
  const [review, setReview] = useState<Inspection>()
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const load = async () => {
    const [catalog, installed] = await Promise.all([api.command('extensionCatalog'), api.command('extensionList')])
    setPlugins(catalog.plugins)
    setFailures(catalog.failures.length)
    setExtensions(installed)
  }
  useEffect(() => {
    load().catch((e) => {
      setPlugins([])
      setError(message(e))
    })
  }, [])
  useEffect(() => setReviewing(!!review), [review])
  const run = async (id: string, work: () => Promise<unknown>) => {
    setBusy(id)
    setError('')
    try {
      await work()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy('')
    }
  }
  if (review)
    return (
      <div className="browse-body">
        <Back run={() => setReview(undefined)} />
        <ExtensionReview
          inspection={review}
          busy={!!busy}
          action={review.installed ? 'Update' : 'Install for ' + packName}
          cancel={() => setReview(undefined)}
          confirm={() =>
            void run(review.id, async () => {
              await api.command('extensionInstall', { source: review.source, sha256: review.sha256 })
              if (!review.installed) await api.command('extensionPackEnable', { id: review.id, pack, enabled: true })
              setReview(undefined)
              await load()
            })
          }
        />
        {error && <p role="alert">{error}</p>}
      </div>
    )
  const shown = plugins?.filter((item) => has(query, item.name, item.id, item.tagline, item.description, ...item.tags))
  return (
    <div className="browse-body">
      {error && <p role="alert">{error}</p>}
      {!shown && <p role="status">Loading plugins…</p>}
      {!!shown?.length && (
        <ul className="browse-list" aria-label="Plugins">
          {shown.map((item) => {
            const installed = extensions.find((extension) => extension.id === item.id)
            const on = !!installed?.packs.find((row) => row.id === pack)?.enabled
            return (
              <li key={item.id}>
                <Puzzle size={18} aria-hidden="true" />
                <div>
                  <strong>{item.name}</strong>
                  <p>{item.tagline || item.description}</p>
                </div>
                <div className="browse-actions">
                  {(!installed || item.update) && (
                    <Button
                      disabled={!!busy}
                      aria-label={(installed ? 'Update ' : 'Install ') + item.name}
                      onClick={() =>
                        void run(item.id, async () => {
                          const inspection: Inspection = await api.command('extensionInspect', { source: item.source })
                          if (inspection.sha256 !== item.sha256)
                            throw Error('This download does not match the catalog, so it was not installed.')
                          setReview(inspection)
                        })
                      }
                    >
                      {busy === item.id ? 'Checking…' : installed ? 'Update' : 'Install'}
                    </Button>
                  )}
                  {installed && (
                    <Toggle
                      label={item.name + ' in ' + packName}
                      on={on}
                      disabled={!!busy || !installed.enabled}
                      change={(enabled) =>
                        void run(item.id, async () => {
                          await api.command('extensionPackEnable', { id: item.id, pack, enabled })
                          await load()
                        })
                      }
                    />
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {shown && !shown.length && !error && <p>No plugins match.</p>}
      {!!failures && <p>{failures === 1 ? 'One catalog' : failures + ' catalogs'} couldn’t be read.</p>}
    </div>
  )
}

function Skills({
  pack,
  packName,
  agents,
  query,
  setReviewing,
}: {
  pack: string
  packName: string
  agents: Agent[]
  query: string
  setReviewing: (open: boolean) => void
}) {
  const [installed, setInstalled] = useState<Installed[]>()
  const [available, setAvailable] = useState<{ link: string; items: SkillListing[]; unavailable: string[] }>()
  const [review, setReview] = useState<SkillReview>()
  const [member, setMember] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const link = isGitHubLink(query) ? query.trim() : ''
  const refresh = async () => setInstalled(await api.command('skillInstalled', { pack }))
  useEffect(() => {
    refresh().catch((e) => {
      setInstalled([])
      setError(message(e))
    })
  }, [pack])
  useEffect(() => {
    let live = true
    setError('')
    const timer = window.setTimeout(
      () =>
        api.command('skillBrowse', { pack, ...(link && { link }) }).then(
          (result) => live && setAvailable({ link, ...result }),
          (e) => {
            if (!live) return
            setAvailable({ link, items: [], unavailable: [] })
            setError(message(e))
          },
        ),
      link ? 500 : 0,
    )
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [pack, link, attempt])
  useEffect(() => setReviewing(!!review), [review])
  const run = async (id: string, work: () => Promise<unknown>) => {
    setBusy(id)
    setError('')
    try {
      await work()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy('')
    }
  }
  const inspect = async (source: string, who: string) => {
    setReview(await api.command('skillInspect', { pack, source, ...(who && { member: who }) }))
    setMember(who)
  }
  if (review) {
    const install = (event: FormEvent) => {
      event.preventDefault()
      void run(review.source, async () => {
        await api.command('skillInstall', {
          pack,
          source: review.source,
          ref: review.ref,
          ...(member && { member }),
        })
        setReview(undefined)
        await refresh()
      })
    }
    const done = !!review.installed?.same && review.installed.on
    return (
      <form className="browse-body browse-review" onSubmit={install}>
        <Back run={() => setReview(undefined)} />
        <h2>/{review.name}</h2>
        <p>{review.description}</p>
        <p>
          <small>From {review.from}</small>
        </p>
        <pre tabIndex={0} aria-label="SKILL.md">
          {review.markdown}
        </pre>
        {review.files.map((file) => (
          <details key={file.path}>
            <summary>{file.path}</summary>
            <pre>{file.content}</pre>
          </details>
        ))}
        {!!review.leftOut.length && (
          <p role="note">
            Wolfpack can’t include {review.leftOut.length === 1 ? 'this file' : `these ${review.leftOut.length} files`},
            so parts of the skill may not work: {review.leftOut.slice(0, 8).join(', ')}
            {review.leftOut.length > 8 && ` and ${review.leftOut.length - 8} more`}.
          </p>
        )}
        <label>
          Who can use it
          <select
            value={member}
            disabled={!!busy}
            onChange={(e) => {
              const who = e.target.value
              void run(review.source, () => inspect(review.source, who))
            }}
          >
            <option value="">Everyone in {packName}</option>
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                Only {agent.name}
              </option>
            ))}
          </select>
        </label>
        <p>
          A skill is a set of instructions your agents follow with the tools they already have. Install only ones you
          trust.
        </p>
        {review.installed && !review.installed.same && (
          <p role="note">This replaces the /{review.name} skill you have now.</p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="browse-actions">
          <Button type="submit" variant="default" disabled={!!busy || done}>
            {done ? 'Installed' : busy ? 'Working…' : review.installed ? 'Update' : 'Install'}
          </Button>
        </div>
      </form>
    )
  }
  const current = available?.link === link ? available : undefined
  const mine = link ? [] : (installed?.filter((item) => has(query, item.name, item.description, item.agent)) ?? [])
  const groups = Map.groupBy(
    current?.items.filter((item) => link || has(query, item.name, item.description, item.from)) ?? [],
    (item) => item.from,
  )
  const isInstalled = (name: string) =>
    installed?.some((item) => item.name === name && item.scope === 'pack' && item.on)
  return (
    <div className="browse-body">
      {error && <p role="alert">{error}</p>}
      {!!mine.length && (
        <details open={!!query || mine.length <= 8}>
          <summary>
            In {packName} <small>{mine.length}</small>
          </summary>
          <ul className="browse-list" aria-label="Installed skills">
            {mine.map((item) => (
              <li key={item.scope + item.owner + item.name}>
                <ScrollText size={18} aria-hidden="true" />
                <div>
                  <strong>/{item.name}</strong>{' '}
                  <small>{item.agent ?? (item.scope === 'global' ? 'Built in' : '')}</small>
                  <p>{item.description}</p>
                </div>
                {item.scope !== 'global' && (
                  <Toggle
                    label={'/' + item.name + (item.agent ? ' for ' + item.agent : '')}
                    on={item.on}
                    disabled={!!busy}
                    change={(on) =>
                      void run(item.name, async () => {
                        await api.command('skillSet', {
                          pack,
                          scope: item.scope,
                          owner: item.owner,
                          name: item.name,
                          on,
                        })
                        await refresh()
                      })
                    }
                  />
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {!current && <p role="status">Loading skills…</p>}
      {[...groups].map(([from, items]) => (
        <section key={from} aria-label={from}>
          <h3>{from}</h3>
          <ul className="browse-list">
            {items.map((item) => (
              <li key={item.source}>
                <ScrollText size={18} aria-hidden="true" />
                <div>
                  <strong>/{item.name}</strong>
                  <p>{item.problem ?? item.description}</p>
                </div>
                {!item.problem && (
                  <Button
                    disabled={!!busy}
                    aria-label={(isInstalled(item.name) ? 'View ' : 'Install ') + item.name}
                    onClick={() => void run(item.source, () => inspect(item.source, ''))}
                  >
                    {busy === item.source ? 'Opening…' : isInstalled(item.name) ? 'View' : 'Install'}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {current && !groups.size && !mine.length && !error && <p>No skills match.</p>}
      {!!current?.unavailable.length && (
        <p>
          Couldn’t reach {current.unavailable.join(', ')}.{' '}
          <Button
            onClick={() => {
              setAvailable(undefined)
              setAttempt((value) => value + 1)
            }}
          >
            Try again
          </Button>
        </p>
      )}
    </div>
  )
}

function Back({ run }: { run: () => void }) {
  return (
    <button type="button" className="browse-back" onClick={run}>
      <ArrowLeft size={16} aria-hidden="true" /> Back
    </button>
  )
}

function Toggle({
  label,
  on,
  disabled,
  change,
}: {
  label: string
  on: boolean
  disabled: boolean
  change: (on: boolean) => void
}) {
  const [shown, setShown] = useState(on)
  useEffect(() => setShown(on), [on, disabled])
  return (
    <label className="browse-toggle">
      <input
        type="checkbox"
        role="switch"
        aria-label={label}
        checked={shown}
        disabled={disabled}
        onChange={(e) => {
          setShown(e.target.checked)
          change(e.target.checked)
        }}
      />
      {shown ? 'On' : 'Off'}
    </label>
  )
}
