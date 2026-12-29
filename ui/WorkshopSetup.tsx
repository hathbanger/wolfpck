import { useEffect, useState } from 'react'
import { Button } from './Button'
import { api, type Row } from './cards'

export function WorkshopSetup({
  packs,
  open,
  cancel,
}: {
  packs: Row[]
  open: (id: string) => void
  cancel: () => void
}) {
  const [path, setPath] = useState('')
  const [source, setSource] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    api
      .command('workshopInfo')
      .then((info) => {
        if (live) {
          if (info.id) open(info.id)
          else setPath(info.checkout || '')
        }
      })
      .catch((e) => setError(e.message))
    return () => {
      live = false
    }
  }, [])
  async function start() {
    setBusy(true)
    try {
      open(
        await api.command('workshopCreate', {
          homebase: path,
          adopt: source || undefined,
        }),
      )
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }
  return (
    <section className="pack-management workshop-setup">
      <h1>Open Workshop</h1>
      <p>
        Dexter checks in the background that pull request watches keep working, and tells you when a problem is found and fixed.
      </p>
      <label>
        Workspace
        <select value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="">Create a new Workshop</option>
          {packs.map((p) => (
            <option key={p.id} value={p.id}>
              Migrate {p.name}
            </option>
          ))}
        </select>
      </label>
      {source && (
        <p>
          This moves the selected Pack to Workshop in navigation. Its members,
          history, apps and connections stay together.
        </p>
      )}
      <label>
        Wolfpack source checkout
        <input value={path} onChange={(e) => setPath(e.target.value)} />
      </label>
      <div className="actions">
        <Button
          onClick={async () => {
            const dir = await api.command('pickHomebase')
            if (dir) setPath(dir)
          }}
        >
          Choose folder
        </Button>
        <Button variant="default" disabled={!path || busy} onClick={start}>
          {source ? 'Migrate Pack to Workshop' : 'Create Workshop'}
        </Button>
        <Button onClick={cancel}>Cancel</Button>
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
