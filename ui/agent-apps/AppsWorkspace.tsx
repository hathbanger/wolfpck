import { useState } from 'react'
import {
  ArrowUpRight,
  ChevronDown,
  Pin,
  PinOff,
  Plus,
} from 'lucide-react'
import { Button } from '../Button'
import type { Row } from '../cards'
import {
  message,
  shortVersion,
  type Controller,
  type Destination,
} from './useAgentApps'

export function AppLauncher({
  apps,
  browse,
}: {
  apps: Controller
  browse: () => void
}) {
  return (
    <div className="chat-app-list" role="group" aria-label="Pinned apps">
      {apps.pins.map((a) => (
        <button
          key={a.id}
          className="chat-app-launch"
          aria-pressed={apps.current?.app === a.id}
          onClick={() =>
            apps.current?.app === a.id
              ? apps.close()
              : apps.open({ app: a.id, title: a.title, placement: 'side' })
          }
        >
          <Pin size={12} />
          {a.title}
        </button>
      ))}
      {apps.pins.length > 0 && (
        <button type="button" className="chat-app-manage" onClick={browse}>
          Manage apps
        </button>
      )}
    </div>
  )
}

export function AppsWorkspace({
  apps,
  thread,
  threads,
  switchThread,
  agentName,
  chat,
  repair,
  addAgent,
}: {
  apps: Controller
  thread: string
  threads: Destination[]
  switchThread: (id: string) => void
  agentName: (id: string) => string
  chat: (id: string) => void
  repair: (id: string, brief: string) => void
  addAgent: () => void
}) {
  const [pending, setPending] = useState(false),
    [error, setError] = useState('')
  const [chosen, choose] = useState<Record<string, string>>({})
  const [disableCandidate, confirmDisable] = useState('')
  async function run(fn: () => Promise<void>) {
    setPending(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(message(e))
    } finally {
      setPending(false)
    }
  }
  const list = apps.list
  const starters =
    list?.templates.filter(
      (t) => !list.apps.some((a) => a.id === t.id && a.version),
    ) ?? []
  return (
    <section className="agent-apps-workspace" aria-label="Agent apps">
      {threads.length > 0 ? (
        <label className="apps-thread">
          Conversation
          <select value={thread} onChange={(e) => switchThread(e.target.value)}>
            {threads.map((t) => (
              <option value={t.id} key={t.id}>
                {t.title}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <div className="apps-empty">
          <p>Add an agent to use apps.</p>
          <Button onClick={addAgent}>Add agent</Button>
        </div>
      )}
      {(error || apps.problem) && (
        <div role="alert" className="apps-error">
          {error || apps.problem}{' '}
          <button
            onClick={() => {
              setError('')
              apps.reload()
            }}
          >
            Retry
          </button>
        </div>
      )}
      {!list && !apps.problem && <p role="status">Loading apps…</p>}
      {list && (
        <>
          <section className="apps-installed">
            <h3>Installed</h3>
            {list.apps.filter((a) => a.version).length === 0 && (
              <p className="apps-empty">No installed apps.</p>
            )}
            {list.apps
              .filter((a) => a.version)
              .map((a) => (
                <article className="apps-install" key={a.id}>
                  <div className="apps-install-row">
                    <h4>{a.title}</h4>
                    {!a.enabled && <small>Disabled</small>}
                    <div className="apps-actions">
                      <Button
                        disabled={!a.enabled || !thread}
                        onClick={() =>
                          apps.open({
                            app: a.id,
                            title: a.title,
                            placement: 'side',
                          })
                        }
                      >
                        Open
                      </Button>
                      {!a.system && <Button
                        aria-label={
                          a.pins.includes(thread)
                            ? 'Unpin from chat'
                            : 'Pin to chat'
                        }
                        title={
                          a.pins.includes(thread)
                            ? 'Unpin from chat'
                            : 'Pin to chat'
                        }
                        aria-pressed={a.pins.includes(thread)}
                        disabled={pending || !thread || !a.enabled}
                        onClick={() =>
                          void run(() =>
                            apps.manage(
                              a.id,
                              a.pins.includes(thread) ? 'unpin' : 'pin',
                            ),
                          )
                        }
                      >
                        {a.pins.includes(thread) ? <PinOff /> : <Pin />}
                      </Button>}
                    </div>
                  </div>
                  {!a.system && <details className="apps-install-settings">
                    <summary
                      aria-label={a.title + ' settings'}
                      title={a.title + ' settings'}
                    >
                      <ChevronDown />
                    </summary>
                    <p>{a.description}</p>
                    <dl>
                      <dt>Current version</dt>
                      <dd title={a.version}>{shortVersion(a.version)}</dd>
                      <dt>Builder</dt>
                      <dd>{agentName(a.builder) || a.builder}</dd>
                      <dt>Capabilities</dt>
                      <dd>{a.capabilities.join(', ') || 'None'}</dd>
                      <dt>Placement</dt>
                      <dd>
                        {a.pins
                          .map(
                            (id) =>
                              threads.find((t) => t.id === id)?.title ??
                              'Another conversation',
                          )
                          .join(', ') || 'Unpinned'}
                      </dd>
                      <dt>Active jobs</dt>
                      <dd>{a.jobs}</dd>
                      {a.capabilities.includes('watches') && (
                        <>
                          <dt>Active watches</dt>
                          <dd>{a.watches}</dd>
                        </>
                      )}
                    </dl>
                    {!!a.activity?.length && (
                      <ul className="apps-history">
                        {a.activity.slice(0, 4).map((h, i) => (
                          <li key={i}>
                            <span>{h.event}</span>
                            <time dateTime={new Date(h.at).toISOString()}>
                              {new Date(h.at).toLocaleDateString()}
                            </time>
                          </li>
                        ))}
                      </ul>
                    )}
                    {a.versions.length > 0 && (
                      <div className="apps-actions">
                        <select
                          aria-label={'Previously installed version of ' + a.title}
                          value={a.versions.some((v) => v.id === chosen[a.id] && !v.blocked) ? chosen[a.id] : ''}
                          onChange={(e) =>
                            choose((v) => ({ ...v, [a.id]: e.target.value }))
                          }
                        >
                          <option value="">Choose a version</option>
                          {a.versions.map((v) => (
                            <option key={v.id} value={v.id} disabled={!!v.blocked}>
                              {shortVersion(v.id)} ·{' '}
                              {new Date(v.created).toLocaleDateString()}
                              {v.blocked ? ' · Unavailable' : ''}
                            </option>
                          ))}
                        </select>
                        <Button
                          disabled={pending || !thread || !a.versions.some((v) => v.id === chosen[a.id] && !v.blocked)}
                          onClick={() =>
                            void run(() =>
                              apps.manage(a.id, 'rollback', chosen[a.id]),
                            )
                          }
                        >
                          Roll back
                        </Button>
                      </div>
                    )}
                    {a.versions.filter((v) => v.blocked).map((v) => (
                      <p key={v.id}>{shortVersion(v.id)}: {v.blocked}</p>
                    ))}
                    {a.enabled && a.jobs > 0 && (
                      <p>
                        Disabling this app cancels {a.jobs} active{' '}
                        {a.jobs === 1 ? 'task' : 'tasks'}.
                      </p>
                    )}
                    {a.enabled && a.watches > 0 && (
                      <p>
                        {a.watches} active{' '}
                        {a.watches === 1 ? 'watch stays' : 'watches stay'}{' '}
                        assigned to the monitoring agents.
                      </p>
                    )}
                    {disableCandidate === a.id && a.enabled && a.jobs > 0 ? (
                      <div className="apps-actions">
                        <Button
                          disabled={pending}
                          onClick={() =>
                            void run(async () => {
                              await apps.manage(a.id, 'disable')
                              confirmDisable('')
                            })
                          }
                        >
                          Cancel tasks and disable
                        </Button>
                        <Button
                          variant="ghost"
                          onClick={() => confirmDisable('')}
                        >
                          Keep enabled
                        </Button>
                      </div>
                    ) : (
                      <Button
                        disabled={pending || !thread}
                        onClick={() => {
                          if (a.enabled && a.jobs > 0) confirmDisable(a.id)
                          else
                            void run(() =>
                              apps.manage(
                                a.id,
                                a.enabled ? 'disable' : 'enable',
                              ),
                            )
                        }}
                      >
                        {a.enabled ? 'Disable app' : 'Enable app'}
                      </Button>
                    )}
                  </details>}
                </article>
              ))}
          </section>
          {starters.length > 0 && (
            <section>
              <h3>Add an app</h3>
              <div className="apps-templates">
                {starters.map((t) => (
                  <button
                    key={t.id}
                    disabled={!thread || apps.current?.template === t.id}
                    onClick={() =>
                      apps.open({
                        app: t.id,
                        title: t.title,
                        template: t.id,
                        placement: 'side',
                      })
                    }
                  >
                    <Plus size={14} />
                    <span>{t.title}</span>
                  </button>
                ))}
              </div>
            </section>
          )}
          {list.drafts.length > 0 && (
            <details className="apps-builds">
              <summary>
                Build activity · {list.drafts.length}
                {list.drafts.some((d) => d.status === 'failed') &&
                  ' · Needs attention'}
              </summary>
              {list.drafts.map((d) => (
                <article className="apps-build-history" key={d.id}>
                  <div>
                    <strong>{d.title}</strong>
                    <small>{d.status}</small>
                  </div>
                  {d.diagnostics && (
                    <details>
                      <summary>Build details</summary>
                      <pre>{d.diagnostics}</pre>
                    </details>
                  )}
                  <div className="apps-actions">
                    {['built', 'previewed'].includes(d.status) && (
                      <Button
                        disabled={!thread}
                        onClick={() =>
                          apps.open({
                            app: d.app,
                            title: d.title,
                            version: d.version,
                            preview: true,
                            placement: 'side',
                          })
                        }
                      >
                        Preview build
                      </Button>
                    )}
                    {threads.some((t) => t.id === d.thread) &&
                      (d.status === 'failed' ? (
                        <Button
                          onClick={() =>
                            repair(
                              d.thread,
                              'Please repair the failed build of “' +
                                d.title +
                                '” (draft ' +
                                d.id +
                                '), run its checks, and open a new preview.',
                            )
                          }
                        >
                          Repair in chat <ArrowUpRight />
                        </Button>
                      ) : (
                        <Button variant="ghost" onClick={() => chat(d.thread)}>
                          Originating chat <ArrowUpRight />
                        </Button>
                      ))}
                  </div>
                </article>
              ))}
            </details>
          )}
        </>
      )}
    </section>
  )
}
