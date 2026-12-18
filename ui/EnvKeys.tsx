import React, { useEffect, useRef, useState } from 'react'
import { FileKey2, Check, LoaderCircle } from 'lucide-react'
import { Button } from './Button'
import { api, browser } from './api'
import { parseProviderEnv } from './provider-env'

type Candidate = { id: string; scope: string; name: string; status: string }

async function localKeys(file: File) {
  if (!/^\.env(?:\.[\w-]+)*$/.test(file.name)) throw Error('Choose a .env file.')
  try {
    if (file.size > 128 * 1024) throw Error()
    return parseProviderEnv(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()))
  } catch {
    throw Error('Choose a readable .env file up to 128 KiB.')
  }
}
export function EnvKeys({
  pack,
  scope,
  card,
}: {
  pack: string
  scope: string
  card: string
}) {
  const [rows, setRows] = useState<Candidate[]>([]),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const selected = useRef<File | undefined>(undefined)
  useEffect(() => {
    let live = true
    selected.current = undefined
    setRows([])
    setMessage('')
    setBusy(true)
    api
      .envKeys('scan', { pack, id: card })
      .then((found) => {
        if (live) setRows(found)
      })
      .catch(() => {
        if (live) setMessage('Couldn’t open the Pack’s .env file.')
      })
      .finally(() => { if (live) setBusy(false) })
    return () => {
      live = false
    }
  }, [pack, card])
  async function perform(
    action: 'choose' | 'import' | 'check' | 'save',
    candidate?: string,
    file?: File,
  ) {
    setBusy(true)
    setMessage('')
    try {
      const source = file ?? selected.current
      const result = await api.envKeys(action, {
        pack,
        id: card,
        ids: rows.map((r) => r.id),
        candidate,
        values: source && await localKeys(source),
      })
      if (action === 'import') selected.current = file
      if (action !== 'save' && result !== null) {
        setRows(result)
        if (!result.length)
          setMessage('No supported provider keys found in this file.')
      }
    } catch (e) {
      setMessage((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const ready = rows.find((r) => r.scope === scope && r.status === 'Accepted')
  return (
    <div className="env-keys">
      <div className="env-source">
        <FileKey2 size={16} />
        <strong>Project keys</strong>
        <button type="button" disabled={busy} onClick={() => browser ? picker.current?.click() : perform('choose')}>
          Choose .env…
        </button>
        {browser && <input ref={picker} type="file" hidden onChange={e => {
          const file = e.currentTarget.files?.[0]
          e.currentTarget.value = ''
          if (file) void perform('import', undefined, file)
        }} />}
      </div>
      {rows.length > 0 && (
        <>
          <ul>
            {rows.map((row) => (
              <li key={row.id}>
                <code>{row.name}</code>
                <span>{row.status}</span>
              </li>
            ))}
          </ul>
          <small>
            Check each key with its provider. This checks account access. Model
            usage also depends on available credit.
          </small>
          <div className="env-actions">
            <Button
              type="button"
              disabled={busy}
              onClick={() => perform('check')}
            >
              {busy ? <LoaderCircle size={13} className="spin" /> : null} Check{' '}
              {rows.length === 1 ? 'key' : 'keys'}
            </Button>
            {ready && (
              <Button
                type="button"
                variant="default"
                disabled={busy}
                onClick={() => perform('save', ready.id)}
              >
                <Check size={13} /> Save {ready.name} securely
              </Button>
            )}
          </div>
        </>
      )}
      {message && <p role="status">{message}</p>}
    </div>
  )
}
