import { useEffect, useState } from 'react'
import { Globe } from 'lucide-react'
import { api } from './cards'
import { useExtensionLink } from './extension-links'
import { externalEvidenceUrl } from '../runtime/toolkit/evidence-url'
import { firstLink } from './link-preview'
import type { LinkPreview as Preview } from '../runtime/link-preview'

const seen = new Map<string, Preview | null>()

/** Loads only for links the owner typed or sent. A link in an agent's reply is never fetched by itself. */
export function LinkPreview({
  text,
  pack,
  onError,
}: {
  text: string
  pack: string
  onError?: (message: string) => void
}) {
  const url = firstLink(text)
  const [preview, setPreview] = useState<Preview | null>(null)
  const known = !!url && !!externalEvidenceUrl(url)
  const allowed = useExtensionLink(url, known) || known
  useEffect(() => {
    setPreview((url && seen.get(url)) || null)
    if (!url || seen.has(url)) return
    let current = true
    const timer = setTimeout(() => {
      api.command('linkPreview', { pack, url }).then(
        (value: Preview | null) => {
          seen.set(url, value)
          if (current) setPreview(value)
        },
        () => {},
      )
    }, 400)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [url, pack])
  if (!url || !preview) return null
  const card = (
    <>
      <strong>{preview.title}</strong>
      {preview.description && <span>{preview.description}</span>}
      <small>
        <Globe size={11} aria-hidden="true" /> {preview.site}
      </small>
    </>
  )
  if (!allowed) return <div className="link-preview">{card}</div>
  return (
    <a
      className="link-preview"
      href={url}
      rel="noopener noreferrer nofollow"
      onClick={(event) => {
        event.preventDefault()
        void api.command('openEvidenceLink', { url }).catch(() => onError?.('Could not open this link.'))
      }}
    >
      {card}
    </a>
  )
}
