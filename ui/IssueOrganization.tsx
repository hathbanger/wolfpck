import { useEffect, useState } from 'react'
import { Minus, Plus } from 'lucide-react'
import type { IssueDetail } from '../runtime/repository-issues'
import { api } from './cards'

export type OrganizationChange = {
  field: 'labels' | 'assignees' | 'milestone'
  value: string
  remove: boolean
}
type Option = { name: string; number?: number }
export function IssueOrganization({
  pack,
  repository,
  issue,
  busy,
  change,
}: {
  pack: string
  repository: string
  issue: IssueDetail
  busy: boolean
  change: (a: OrganizationChange) => void
}) {
  const fields: OrganizationChange['field'][] = []
  if (issue.viewerCanLabel) fields.push('labels')
  if (issue.viewerCanAssign) fields.push('assignees')
  if (issue.viewerCanSetMilestone) fields.push('milestone')
  const [field, setField] = useState(fields[0])
  const [text, setText] = useState(''),
    [cursor, setCursor] = useState<string | null>(null),
    [version, setVersion] = useState(0)
  const [page, setPage] = useState<{
    key: string
    options: Option[]
    next: string | null
    error?: boolean
  }>()
  const key = JSON.stringify([pack, repository, field, text, cursor, version])
  useEffect(() => {
    let valid = true
    const timer = setTimeout(
      () => {
        api
          .command('repositoryIssueOptions', {
            pack,
            repository,
            field,
            text,
            cursor,
          })
          .then((result: { options: Option[]; next: string | null }) => {
            if (valid) setPage({ key, ...result })
          })
          .catch(() => {
            if (valid) setPage({ key, options: [], next: null, error: true })
          })
      },
      text ? 250 : 0,
    )
    return () => {
      valid = false
      clearTimeout(timer)
    }
  }, [key])
  const current = page?.key === key ? page : undefined
  const selected: Option[] =
    field === 'labels'
      ? issue.labels.nodes
      : field === 'assignees'
        ? issue.assignees.nodes.map((a) => ({ name: a.login }))
        : issue.milestone
          ? [{ name: issue.milestone.title, number: issue.milestone.number }]
          : []
  const options = current?.options.filter(
    (o) => !selected.some((s) => s.name === o.name),
  )
  const modify = (o: Option, remove: boolean) =>
    change({ field, value: o.number ? String(o.number) : o.name, remove })
  return (
    <section className="issue-box issue-organize" aria-label="Organize issue">
      <div className="issue-actions">
        <label>
          Manage{' '}
          <select
            aria-label="Issue field"
            value={field}
            onChange={(e) => {
              setField(e.target.value as typeof field)
              setText('')
              setCursor(null)
            }}
          >
            {fields.map((f) => (
              <option key={f} value={f}>
                {f[0].toUpperCase() + f.slice(1)}
              </option>
            ))}
          </select>
        </label>
        <input
          aria-label={'Find ' + field}
          placeholder={'Find ' + field + '…'}
          maxLength={100}
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            setCursor(null)
          }}
        />
      </div>
      {!!selected.length && (
        <div className="issue-options">
          {selected.map((o) => (
            <button
              className="issue-outline"
              key={o.name}
              disabled={busy}
              aria-label={'Remove ' + o.name}
              onClick={() => modify(o, true)}
            >
              {o.name}
              <Minus size={12} />
            </button>
          ))}
        </div>
      )}
      <div className="issue-options">
        {!current ? (
          <span role="status">Loading choices…</span>
        ) : current.error ? (
          <button onClick={() => setVersion((n) => n + 1)}>
            Couldn’t load choices. Retry
          </button>
        ) : options?.length ? (
          options.map((o) => (
            <button
              className="issue-outline"
              key={o.name}
              disabled={busy}
              aria-label={'Set ' + o.name}
              onClick={() => modify(o, false)}
            >
              <Plus size={12} />
              {o.name}
            </button>
          ))
        ) : (
          <span>No more matches.</span>
        )}
      </div>
      <div className="issue-actions">
        {cursor && (
          <button className="issue-outline" onClick={() => setCursor(null)}>
            First choices
          </button>
        )}
        {current?.next && (
          <button
            className="issue-outline"
            onClick={() => setCursor(current.next)}
          >
            More choices
          </button>
        )}
      </div>
    </section>
  )
}
