import { useEffect, useState } from 'react'
import { Braces, ChevronDown } from 'lucide-react'
import { api, type Row } from './cards'
import { Button } from './Button'
import { displayTime } from './display-time'
import { EvidenceLink } from './EvidenceLink'
import { externalEvidenceUrl } from '../runtime/toolkit/evidence-url'
import './coding-tools.css'

const clean = (e: unknown) =>
  String(e instanceof Error ? e.message : e)
export function CodingTools({ pack }: { pack: string }) {
  const [state, set] = useState<Row>(),
    [error, fail] = useState('')
  useEffect(() => {
    let active = true
    api.command('toolkitCodingSettings', { pack }).then(
      (v) => {
        if (active) set(v)
      },
      (e) => {
        if (active) fail(clean(e))
      },
    )
    return () => {
      active = false
    }
  }, [pack])
  return (
    <section
      id="pack-coding-tools"
      className="pack-management-card coding-tools"
    >
      <header>
        <h2>
          <Braces size={17} /> Coding tools
        </h2>
      </header>
      <p>
        Inherited by Pi and both Codex runtimes. Claude and Gemini support
        discovery only.
      </p>
      {error && <p role="alert">{error}</p>}
      {state?.tools.map((tool: Row) => (
        <CodingSetting
          key={tool.id}
          pack={pack}
          tool={tool}
          grants={state.credentials}
          saved={set}
        />
      ))}
    </section>
  )
}
function CodingSetting({
  pack,
  tool,
  grants,
  saved,
}: {
  pack: string
  tool: Row
  grants: Row[]
  saved: (v: Row) => void
}) {
  const [options, set] = useState(tool.options),
    [enabled, enable] = useState(!!tool.enabled),
    [busy, working] = useState(''),
    [error, fail] = useState('')
  const dirty =
    JSON.stringify(options) !== JSON.stringify(tool.options) ||
    enabled !== tool.enabled
  async function update(action: string) {
    working(action)
    fail('')
    try {
      saved(
        await api.command(action, { pack, tool: tool.id, options, enabled }),
      )
    } catch (e) {
      fail(clean(e))
    } finally {
      working('')
    }
  }
  return (
    <details className="coding-setting">
      <summary>
        <strong>{tool.name}</strong>
        <span>
          {busy
            ? 'Checking…'
            : tool.enabled
              ? (tool.state ?? 'Check connection')
              : 'Disabled'}
        </span>
        <ChevronDown size={14} />
      </summary>
      <p>{tool.scope}</p>
      <label className="coding-enable">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => enable(e.target.checked)}
        />{' '}
        Enable for this Pack
      </label>
      {tool.id !== 'coding.context7' ? (
        <label>
          Executable path
          <input
            placeholder="Detect automatically"
            value={options.executable}
            onChange={(e) => set({ ...options, executable: e.target.value })}
          />
        </label>
      ) : (
        <label>
          Context7 credential
          <select
            value={options.credential}
            onChange={(e) => set({ ...options, credential: e.target.value })}
          >
            <option value="">Anonymous</option>
            {grants.map((g) => (
              <option key={g.ref} value={g.ref}>
                {g.ref}
              </option>
            ))}
          </select>
        </label>
      )}
      {
        <label>
          Path exclusions
          <textarea
            aria-label="Path exclusions"
            defaultValue={options.excluded.join('\n')}
            onChange={(e) =>
              set({
                ...options,
                excluded: e.target.value
                  .split('\n')
                  .map((s) => s.trim())
                  .filter(Boolean),
              })
            }
          />
          <small>
            One path per line. Use !path to include an indexed exception.
          </small>
        </label>
      }
      <div className="coding-limits">
        <label>
          Timeout (seconds)
          <input
            type="number"
            min={3}
            max={120}
            value={options.timeout}
            onChange={(e) =>
              set({ ...options, timeout: Number(e.target.value) })
            }
          />
        </label>
        <label>
          Concurrent calls
          <input
            type="number"
            min={1}
            max={4}
            value={options.concurrency}
            onChange={(e) =>
              set({ ...options, concurrency: Number(e.target.value) })
            }
          />
        </label>
      </div>
      {tool.detected && (
        <p>
          {tool.detected} · <code>{tool.location}</code>
        </p>
      )}
      {tool.detail && <p role="status">{tool.detail}</p>}
      {tool.used && <p>Last used {displayTime(tool.used)}</p>}
      <details className="coding-setup">
        <summary>Setup instructions</summary>
        <code>{tool.setup}</code>
        {tool.id === 'coding.context7' && (
          <p>
            Add a toolkit.context7 credential in an agent’s Secrets and approve
            its use. Select its reference here.
          </p>
        )}
      </details>
      {error && <p role="alert">{error}</p>}
      <div className="coding-actions">
        <Button
          disabled={!!busy || !dirty}
          onClick={() => update('toolkitCodingSave')}
        >
          Save changes
        </Button>
        <Button
          disabled={!!busy || dirty}
          onClick={() => update('toolkitCodingCheck')}
        >
          Check connection
        </Button>
      </div>
    </details>
  )
}
export function CodingResult({
  pack,
  member,
  id,
  label,
}: {
  pack: string
  member: string
  id: string
  label: string
}) {
  const [record, set] = useState<Row>(),
    [error, fail] = useState(''),
    [busy, working] = useState(false),
    [png, image] = useState('')
  async function load() {
    try {
      set(await api.command('toolkitCodingResult', { pack, member, id }))
      fail('')
    } catch (e) {
      fail(clean(e))
    }
  }
  async function decide(allow: boolean) {
    working(true)
    try {
      await api.command('toolkitCodingDecide', {
        pack,
        member,
        id,
        fingerprint: record?.review.fingerprint,
        allow,
      })
      await load()
    } catch (e) {
      await load()
      fail(clean(e))
    } finally {
      working(false)
    }
  }
  const data = record?.data
  return (
    <details
      className="coding-result"
      onToggle={(e) => {
        if (e.currentTarget.open) void load()
      }}
    >
      <summary>{label}</summary>
      {data?.diff ? (
        <>
          <pre>{data.diff}</pre>
          <p>Review status · {record?.review?.state ?? 'expired'}</p>
          {(!record?.review || record.review.state === 'stale') && (
            <p>Request a fresh preview against the current file.</p>
          )}
          {record?.review?.state === 'unknown' && (
            <Button disabled={busy} onClick={() => decide(true)}>
              Check applied file
            </Button>
          )}
          {record?.review?.state === 'pending' && (
            <div className="coding-actions">
              <Button disabled={busy} onClick={() => decide(true)}>
                Apply this patch
              </Button>
              <Button disabled={busy} onClick={() => decide(false)}>
                Decline
              </Button>
            </div>
          )}
        </>
      ) : data?.findings ? (
        <>
          <p>
            {data.total} findings · {data.scanned} files scanned
          </p>
          {data.findings.map((f: Row, i: number) => (
            <section key={i}>
              <strong>{f.message}</strong>
              <small>
                {f.severity} · {f.rule} · {f.path}:{f.start.line}
              </small>
              <pre>{f.snippet}</pre>
            </section>
          ))}
          {data.partial && (
            <p>
              Incomplete coverage · {data.errors.length} scanner errors.{' '}
              {data.missed.join(', ')}
            </p>
          )}
        </>
      ) : data?.matches ? (
        <>
          <p>
            {data.total} structural matches
            {data.truncated ? ' · showing the first 60' : ''}
          </p>
          {data.matches.map((m: Row, i: number) => (
            <section key={i}>
              <small>
                {m.path}:{m.range.start.line + 1}
              </small>
              <pre>{m.text}</pre>
            </section>
          ))}
        </>
      ) : data?.verification ? (
        <p>
          {data.verification.passed ? 'Passed' : 'Failed'} ·{' '}
          {data.verification.test}
          <small>
            {data.verification.path} · {data.verification.durationMs} ms
          </small>
          <small>
            Spec {data.verification.specHash?.slice(0, 12)} · Indexed revision{' '}
            {data.verification.revision?.slice(0, 12) ?? 'unavailable'}
          </small>
        </p>
      ) : (
        data && (
          <pre>
            {data.excerpt ??
              data.outline ??
              JSON.stringify(data.symbols ?? data, null, 2)}
          </pre>
        )
      )}
      {data?.coverage && (
        <small>
          {data.coverage.inspected} indexed files inspected ·{' '}
          {data.coverage.skipped} skipped · {data.revision?.slice(0, 12)}
          {data.coverage.indexState &&
            data.coverage.indexState !== 'ready' &&
            ' · Index ' + data.coverage.indexState}
        </small>
      )}
      {data?.requested && (
        <small>
          Requested {data.requested} · {data.versionState}
          {data.returned ? ' · returned ' + data.returned : ''}
        </small>
      )}
      {data?.sources?.map((s: string) => (
        <small key={s}>
          {externalEvidenceUrl(s) ? (
            <EvidenceLink
              pack={pack}
              url={s}
              open={() =>
                void api
                  .command('openEvidenceLink', { url: s })
                  .catch((e) => fail(clean(e)))
              }
            >
              {s}
            </EvidenceLink>
          ) : (
            s
          )}
        </small>
      ))}
      {record?.artifacts?.[1] && (
        <Button
          onClick={async () => {
            try {
              const a = await api.command('toolkitEvidence', {
                pack,
                member,
                id: record.artifacts[1],
              })
              image('data:image/png;base64,' + a.content)
            } catch (e) {
              fail(clean(e))
            }
          }}
        >
          View screenshot
        </Button>
      )}
      {png && <img alt="Captured preview" src={png} />}
      {error && <p role="alert">{error}</p>}
    </details>
  )
}
