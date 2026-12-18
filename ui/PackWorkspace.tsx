import { useEffect, useState } from 'react'
import { FileText, FolderOpen } from 'lucide-react'
import type { PackWorkspace } from '../runtime/pack-config'
import { Button } from './Button'
import { api } from './cards'

const empty: PackWorkspace = {
  homebase: '',
  instructionMode: 'none',
  instructionText: '',
  instructionFile: '',
}
const labels = {
  none: 'None',
  inline: 'Write instructions',
  file: 'Link Markdown file',
} as const
export const instructionLabel = {
  none: 'None',
  inline: 'Written instructions',
  file: 'Linked Markdown file',
} as const
function problem(error: Error) {
  return error.message
}
function usePreview(homebase: string, file: string, linked: boolean, pack?: string) {
  const [tick, refresh] = useState(0)
  const [result, set] = useState({
    file: '',
    homebase: '',
    preview: '',
    error: '',
  })
  useEffect(() => {
    const focus = () => refresh((n) => n + 1)
    window.addEventListener('focus', focus)
    return () => window.removeEventListener('focus', focus)
  }, [])
  useEffect(() => {
    let live = true
    set({ file: '', homebase: '', preview: '', error: '' })
    if (!homebase && (!linked || !file)) return
    const timer = window.setTimeout(async () => {
      try {
        const value = await api.command('previewPackWorkspace', {
          pack,
          homebase,
          instructionMode: linked && file ? 'file' : 'none',
          instructionFile: file,
        })
        if (live) set({ ...value, error: '' })
      } catch (e) {
        if (live)
          set({
            file: '',
            homebase: '',
            preview: '',
            error: problem(e as Error),
          })
      }
    }, 180)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [homebase, file, linked, pack, tick])
  return result
}

export function WorkspaceFields({
  initial = empty, creating=false, pack, onEdit,
}: {
  initial?: PackWorkspace
  onEdit?: (fields: Partial<PackWorkspace>) => void
  creating?: boolean
  pack?: string
}) {
  const [source, setSource] = useState<'folder' | 'repository'>('folder')
  const [repository, setRepository] = useState('')
  const [homebase, setHomebase] = useState(initial.homebase)
  const [mode, setMode] = useState(initial.instructionMode)
  const [text, setText] = useState(initial.instructionText)
  const [file, setFile] = useState(initial.instructionFile)
  const [error, setError] = useState('')
  const cloning = creating && source === 'repository'
  const preview = usePreview(cloning ? '' : homebase, cloning ? '' : file, mode === 'file', pack)
  async function pick(folder: boolean) {
    try {
      setError('')
      const path = await api.command(
        folder ? 'pickHomebase' : 'pickPackInstructions',
      )
      if (path) {
        if (folder) { setHomebase(path); onEdit?.({homebase: path}) }
        else { setFile(path); onEdit?.({instructionFile: path}) }
      }
    } catch (e) {
      setError(problem(e as Error))
    }
  }
  return (
    <div className="workspace-fields">
      {creating && <label>
        Homebase source
        <select value={source} onChange={event => setSource(event.target.value as typeof source)}>
          <option value="folder">Local folder</option>
          <option value="repository">GitHub repository</option>
        </select>
      </label>}
      {cloning ? <label>
        GitHub repository URL
        <input name="repositoryUrl" type="url" required placeholder="https://github.com/owner/repository"
          value={repository} onChange={event => setRepository(event.target.value)} />
      </label> : <>
      <label htmlFor="homebase-path">{initial.location === 'server' ? 'Server checkout' : 'Homebase directory'}</label>
      <div className="path-field">
        <input
          id="homebase-path"
          name="homebase"
          placeholder="~/Projects/my-project"
          value={homebase}
          onChange={(e) => { setHomebase(e.target.value); onEdit?.({homebase: e.target.value}) }}
        />
        <Button
          type="button"
          onClick={() => pick(true)}
          aria-label="Choose homebase folder"
        >
          <FolderOpen size={15} />
          Choose folder
        </Button>
      </div>
      <small>
        {preview.homebase && preview.homebase !== homebase
          ? preview.homebase
          : 'Optional. Leave empty to use each session’s default directory.'}
      </small></>}
      <label htmlFor="instruction-mode">Pack instructions</label>
      <select
        id="instruction-mode"
        name="instructionMode"
        value={mode}
        onChange={(e) => {
          const instructionMode = e.target.value as PackWorkspace['instructionMode']
          setMode(instructionMode)
          onEdit?.({instructionMode})
        }}
      >
        {(Object.keys(labels) as Array<keyof typeof labels>).map((key) => (
          <option key={key} value={key}>
            {labels[key]}
          </option>
        ))}
      </select>
      {mode === 'inline' && (
        <label>
          Operating brief
          <textarea
            name="instructionText"
            rows={5}
            required
            maxLength={16384}
            placeholder="What should every agent in this Pack know?"
            value={text}
            onChange={(e) => { setText(e.target.value); onEdit?.({instructionText:e.target.value}) }}
          />
        </label>
      )}
      {mode === 'file' && (
        <>
          <label htmlFor="instruction-path">Markdown file</label>
          <div className="path-field">
            <input
              id="instruction-path"
              name="instructionFile"
              value={file}
              placeholder="AGENTS.md"
              required
              onChange={(e) => { setFile(e.target.value); onEdit?.({instructionFile:e.target.value}) }}
            />
            {!cloning && <Button
              type="button"
              onClick={() => pick(false)}
              aria-label="Choose Markdown file"
            >
              <FileText size={15} />
              Choose file
            </Button>}
          </div>
          {preview.file && (
            <>
              <small className="full-path">{preview.file}</small>
              <pre className="brief-preview" aria-label="File preview">
                {preview.preview || 'Empty Markdown file'}
              </pre>
            </>
          )}
        </>
      )}
      {(error || preview.error) && (
        <p className="failure" role="status">
          {error || preview.error}
        </p>
      )}
      {creating && (cloning ? repository.trim() : homebase.trim()) && <small>Wolfpack indexes this homebase first. In the Pack builder, GPT-6.2 Astra can inspect relevant project files and connected services, then ask about your goals.</small>}
      <small>
        All agents inherit these settings when their next run starts. Active
        runs finish with their current settings.
      </small>
    </div>
  )
}

export function WorkspaceSummary({
  settings,
  pack,
  edit,
}: {
  settings: PackWorkspace
  pack?: string
  edit: () => void
}) {
  const preview = usePreview(
    settings.homebase,
    settings.instructionFile,
    settings.instructionMode === 'file',
    pack,
  )
  const text =
    settings.instructionMode === 'inline'
      ? settings.instructionText.slice(0, 1200)
      : preview.preview
  return (
    <div className="pack-workspace-summary">
      <div className="settings-row">
        <span className="setting-icon">
          <FolderOpen />
        </span>
        <span className="setting-info">
          <strong>Homebase directory</strong>
          <small className="full-path" title={settings.homebase}>
            {settings.homebase.split('/').filter(Boolean).at(-1) || settings.homebase || 'Using each session’s default directory'}
          </small>
        </span>
        <Button onClick={edit}>
          {preview.error ? 'Repair Pack' : 'Edit Pack'}
        </Button>
      </div>
      <div className="settings-row">
        <span className="setting-icon">
          <FileText />
        </span>
        <span className="setting-info">
          <strong>Pack instructions</strong>
          <small>{instructionLabel[settings.instructionMode]}</small>
          {settings.instructionFile && (
            <small className="full-path">{settings.instructionFile}</small>
          )}
          {text && (
            <details>
              <summary>Preview instructions</summary>
              <pre className="brief-preview">{text}</pre>
            </details>
          )}
        </span>
      </div>
      {preview.error && (
        <p className="failure" role="status">
          {preview.error}
        </p>
      )}
    </div>
  )
}
