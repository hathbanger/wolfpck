import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ChevronLeft, FileText, Folder } from 'lucide-react'
import { Button } from './Button'

export type PickKind = 'folder' | 'markdown' | 'any'
type Listing = { path: string; parent: string | null; roots: string[]; entries: { name: string; path: string; folder: boolean }[] }
type List = (path: string | undefined, kind: PickKind) => Promise<Listing>

function Picker({ title, kind, list, done }: { title: string; kind: PickKind; list: List; done: (path: string | null) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [view, setView] = useState<Listing>()
  const [error, setError] = useState('')
  const [chosen, setChosen] = useState('')
  const open = (path?: string) => {
    setError('')
    list(path, kind).then(
      next => {
        setView(next)
        setChosen(kind === 'markdown' ? '' : next.path)
      },
      e => setError((e as Error).message),
    )
  }
  useEffect(() => {
    dialog.current?.showModal()
    open()
  }, [])
  return (
    <dialog ref={dialog} className="native-dialog path-picker" onCancel={() => done(null)} aria-label={title}>
      <div className="modal path-picker-panel">
        <h2>{title}</h2>
        <div className="path-picker-bar">
          <Button aria-label="Up one folder" disabled={!view?.parent} onClick={() => view?.parent && open(view.parent)}>
            <ChevronLeft size={14} />
          </Button>
          <code title={view?.path}><bdi>{view?.path ?? '…'}</bdi></code>
        </div>
        {view && view.roots.length > 1 && (
          <div className="path-picker-roots">
            {view.roots.map(root => (
              <button key={root} type="button" onClick={() => open(root)}>{root}</button>
            ))}
          </div>
        )}
        <ul className="path-picker-list">
          {view?.entries.map(entry => (
            <li key={entry.path}>
              <button
                type="button"
                className={chosen === entry.path ? 'chosen' : undefined}
                onClick={() => (entry.folder && kind !== 'any' ? open(entry.path) : setChosen(entry.path))}
                onDoubleClick={() => entry.folder && open(entry.path)}
              >
                {entry.folder ? <Folder size={14} /> : <FileText size={14} />}
                {entry.name}
              </button>
            </li>
          ))}
          {view && !view.entries.length && <li className="path-picker-empty">Nothing to choose here.</li>}
        </ul>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions">
          <Button onClick={() => done(null)}>Cancel</Button>
          <Button variant="default" disabled={!chosen} onClick={() => done(chosen)}>
            {kind === 'folder' ? 'Use this folder' : 'Choose'}
          </Button>
        </div>
      </div>
    </dialog>
  )
}

export function choosePath(title: string, kind: PickKind, list: List) {
  return new Promise<string | null>(resolve => {
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    const done = (path: string | null) => {
      root.unmount()
      host.remove()
      resolve(path)
    }
    root.render(<Picker title={title} kind={kind} list={list} done={done} />)
  })
}
