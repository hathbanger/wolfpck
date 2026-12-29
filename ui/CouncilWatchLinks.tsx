import { useEffect, useState } from 'react'
import { Check, Copy, Eye } from 'lucide-react'
import { Dialog } from './Chrome'
import { Button } from './Button'
import { copyText } from './clipboard'
import { api, type Row } from './cards'

const day = (at: number) => new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })

export function CouncilWatchLinks({ pack, thread, name, close }: { pack: string; thread: string; name: string; close: () => void }) {
  const [links, setLinks] = useState<Row[]>()
  const [created, setCreated] = useState<Row>()
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  const load = () =>
    api.command('councilWatchList', { pack, thread }).then(setLinks).catch((e) => setError((e as Error).message))
  useEffect(() => {
    void load()
  }, [pack, thread])
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try {
      await work()
      await load()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog label="Watch link" close={close} className="council-invite-dialog">
      <div className="council-invite council-watch-links">
        <h2>
          <Eye size={18} aria-hidden="true" /> Watch link
        </h2>
        <p>
          Anyone with a watch link can follow <b>{name}</b> live in a browser, read-only: the transcript, members,
          docket, rulings and verdict. They cannot post, act or see anything else in this Pack. Revoke a link to cut off
          everyone using it.
        </p>
        {created ? (
          <>
            <textarea readOnly value={created.url} rows={2} aria-label="Watch link" onFocus={(e) => e.target.select()} />
            <small>Copy it now. Wolfpack keeps only a fingerprint of the link and cannot show it again.</small>
          </>
        ) : null}
        <div className="council-invite-actions">
          {created ? (
            <Button
              variant="default"
              onClick={async () => {
                setCopied(false)
                setError('')
                try {
                  await copyText(created.url)
                  setCopied(true)
                } catch {
                  setError('Couldn’t copy. Select and copy the watch link above.')
                }
              }}
            >
              {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy link'}
            </Button>
          ) : (
            <Button
              variant="default"
              disabled={busy}
              onClick={() => void run(async () => setCreated(await api.command('councilWatchCreate', { pack, thread })))}
            >
              Create watch link
            </Button>
          )}
          <Button variant="ghost" onClick={close}>
            Close
          </Button>
        </div>
        {error && <p role="alert">{error}</p>}
        <section aria-label="Active watch links">
          <span className="eyebrow">Active links</span>
          {links === undefined ? (
            <small>Loading…</small>
          ) : links.length === 0 ? (
            <small>No one can watch this council yet.</small>
          ) : (
            <ul className="council-watch-list">
              {links.map((l) => (
                <li key={l.id}>
                  <span>
                    Created {day(l.created)}
                    {l.expires ? ' · expires ' + day(l.expires) : ''}
                  </span>
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await api.command('councilWatchRevoke', { pack, id: l.id })
                        if (created?.id === l.id) setCreated(undefined)
                      })
                    }
                  >
                    Revoke
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </Dialog>
  )
}
