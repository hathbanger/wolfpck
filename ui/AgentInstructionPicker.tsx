import { useEffect, useState } from 'react'
import { ChevronDown, RotateCw } from 'lucide-react'
import { api } from './cards'
import { Button } from './Button'
type Option = { path: string; label: string; scope: string }

export function AgentInstructionPicker({
  pack,
  project,
  initial = [],
}: {
  pack: string
  project: string
  initial?: string[]
}) {
  const [selected, select] = useState(initial)
  const [options, setOptions] = useState<Option[]>([])
  const [revision, refresh] = useState(0)
  const [loaded, setLoaded] = useState(false)
  const [error, fail] = useState('')
  const [filter, search] = useState('')
  const [path, preview] = useState('')
  const [content, setContent] = useState('')
  useEffect(() => {
    let live = true
    setLoaded(false)
    fail('')
    api
      .command('agentInstructionOptions', { pack })
      .then((items) => {
        if (live) {
          setOptions(items)
          setLoaded(true)
        }
      })
      .catch((e) => {
        if (live) fail(e.message)
      })
    return () => {
      live = false
    }
  }, [pack, project, revision])
  useEffect(() => {
    let live = true
    setContent('')
    if (path)
      api
        .command('previewAgentInstruction', { pack, path })
        .then((text) => {
          if (live) setContent(text || 'Empty Markdown file')
        })
        .catch((e) => {
          if (live) setContent(e.message)
        })
    return () => {
      live = false
    }
  }, [path, pack, revision])
  const missing = selected.filter(
    (file) => !options.some((item) => item.path === file),
  )
  const choices = [
    ...options,
    ...(loaded
      ? missing.map((file) => ({
          path: file,
          label: file,
          scope: 'Previously linked',
        }))
      : []),
  ]
  return (
    <details className="instruction-picker">
      <summary>
        Agent instruction files{' '}
        <span>
          {selected.length ? selected.length + ' selected' : 'Optional'}{' '}
          <ChevronDown size={14} />
        </span>
      </summary>
      {selected.map((file) => (
        <input key={file} type="hidden" name="instructionFiles" value={file} />
      ))}
      <div className="instruction-browser">
        <div className="instruction-search">
          <input
            type="search"
            aria-label="Filter instruction files"
            placeholder="Find an instruction file…"
            value={filter}
            onChange={(e) => search(e.target.value)}
          />
          <button
            type="button"
            aria-label="Refresh instruction files"
            onClick={() => refresh((n) => n + 1)}
          >
            <RotateCw size={15} />
          </button>
        </div>
        {error && <small className="failure">{error}</small>}
        {!loaded && !error && <small>Looking for instruction files…</small>}
        {['Personal', 'Project', 'Previously linked'].map((scope) => {
          const items = choices.filter(
            (o) =>
              o.scope === scope &&
              o.label.toLowerCase().includes(filter.toLowerCase()),
          )
          if (scope === 'Previously linked' && !items.length) return null
          return (
            <fieldset key={scope}>
              <legend>
                {scope === 'Previously linked'
                  ? 'Outside the current scan'
                  : scope + ' instructions'}
              </legend>
              {scope === 'Project' && project && (
                <small className="full-path">{project}</small>
              )}
              {!items.length && loaded && (
                <small>
                  {scope === 'Project' && !project
                    ? 'Choose a Pack homebase to find project files.'
                    : 'No matching files.'}
                </small>
              )}
              {items.map((o) => (
                <div key={o.path} className="instruction-option">
                  <label title={o.path}>
                    <input
                      type="checkbox"
                      checked={selected.includes(o.path)}
                      onChange={(e) =>
                        select(
                          e.target.checked
                            ? [...selected, o.path]
                            : selected.filter((s) => s !== o.path),
                        )
                      }
                      disabled={
                        !selected.includes(o.path) && selected.length >= 8
                      }
                    />
                    {o.label}
                  </label>
                  {scope !== 'Previously linked' && (
                    <button
                      type="button"
                      aria-label={'Preview ' + o.label}
                      aria-expanded={path === o.path}
                      onClick={() => preview(path === o.path ? '' : o.path)}
                    >
                      Preview
                    </button>
                  )}
                  {path === o.path && (
                    <div className="instruction-peek">
                      <small className="full-path">{o.path}</small>
                      <pre className="brief-preview">
                        {content || 'Loading…'}
                      </pre>
                    </div>
                  )}
                </div>
              ))}
            </fieldset>
          )
        })}
      </div>
    </details>
  )
}

export function MemberInstructions({
  pack,
  member,
  project,
  files,
  act,
}: {
  pack: string
  member: string
  project: string
  files: string[]
  act: (name: string, args: Record<string, unknown>) => Promise<any>
}) {
  const [saved, setSaved] = useState(false)
  return (
    <form
      onChange={() => setSaved(false)}
      onSubmit={async (e) => {
        e.preventDefault()
        setSaved(
          !!(await act('memberInstructions', {
            member,
            files: new FormData(e.currentTarget).getAll('instructionFiles'),
          })),
        )
      }}
    >
      <AgentInstructionPicker
        key={member + JSON.stringify(files)}
        pack={pack}
        project={project}
        initial={files}
      />
      <Button>Save instruction files</Button>
      {saved && <small role="status">Saved for the next run</small>}
    </form>
  )
}
