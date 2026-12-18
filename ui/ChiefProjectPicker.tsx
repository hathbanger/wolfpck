import { useEffect, useRef, useState } from 'react'
import { commandCenterPack } from '../runtime/command-center-id'
import { api } from './cards'
import { Button } from './Button'
import { Dialog } from './Chrome'
import { PackIcon } from './PackIcon'

export type ProjectShelf = 'Project library' | 'Runbooks'
export function isProjectShelf(page: string): page is ProjectShelf {
  return page === 'Project library' || page === 'Runbooks'
}

type ProjectPack = { id: string; name: string; icon?: string }

export function ChiefProjectPicker({ page, select, close }: {
  page: ProjectShelf
  select: (id: string) => Promise<void>
  close: () => void
}) {
  const [packs, setPacks] = useState<ProjectPack[]>()
  const [error, setError] = useState('')
  const [opening, setOpening] = useState(false)
  const selecting = useRef(false)
  useEffect(() => {
    let live = true
    // Same authorized project directory as the Packs rail, not a discovery
    // request against Chief's synthetic workspace or any of the project files.
    void api.command('packs').then((rows: ProjectPack[]) => {
      if (live) setPacks(rows.filter(pack => pack.id !== commandCenterPack))
    }).catch((failure: Error) => { if (live) setError(failure.message) })
    return () => { live = false }
  }, [])
  async function open(id: string) {
    if (selecting.current) return
    selecting.current = true
    setOpening(true)
    try { await select(id) }
    finally { selecting.current = false; setOpening(false) }
  }
  const title = `Choose a Pack for ${page}`
  return <Dialog label={title} close={close}>
    <div className="modal">
      <h2>{title}</h2>
      {error ? <p role="alert">{error}</p> : !packs ? <p role="status">Loading Packs…</p> : !packs.length ? (
        <p>No project Packs are available.</p>
      ) : <div className="pack-options">
        {packs.map(pack => <button key={pack.id} type="button" className="workspace-link" disabled={opening}
          onClick={() => void open(pack.id)}>
          <PackIcon name={pack.icon} size={22} />
          <span><strong>{pack.name}</strong>
            {packs.some(other => other.id !== pack.id && other.name === pack.name) && <small>{pack.id}</small>}
          </span>
        </button>)}
      </div>}
      <div className="actions"><Button autoFocus onClick={close}>Cancel</Button></div>
    </div>
  </Dialog>
}
