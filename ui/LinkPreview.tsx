import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, Globe, Link2, X } from 'lucide-react'
import { api } from './api'
import { ChatWebLink } from './ChatWebLink'
import { previewLinks } from './link-preview'
import type { LinkPreview as Preview } from '../runtime/link-preview'

type Props = {
  text: string
  pack: string
  onError?: (message: string) => void
}

type Link = Pick<Props, 'pack' | 'onError'> & { url: string }

// Coalesce a send while the draft is loading. Keep the image cache in the runtime.
const pending = new Map<string, Promise<Preview | null>>()
function requestPreview(pack: string, url: string) {
  const key = JSON.stringify([pack, url])
  const existing = pending.get(key)
  if (existing) return existing
  const request: Promise<Preview | null> = api
    .command('linkPreview', { pack, url, image: true })
    .catch(() => null)
    .finally(() => pending.delete(key))
  pending.set(key, request)
  return request
}

function PreviewCard({ url, preview, onError }: Omit<Link, 'pack'> & { preview: Preview }) {
  const [broken, setBroken] = useState(false)
  const image = !broken && preview.image
  const host = new URL(url).hostname.replace(/^www\./, '')
  const name = preview.siteName
  const subtitle = name && name.toLowerCase() !== host && !preview.title.startsWith(name) ? ` · ${name}` : ''
  return (
    <ChatWebLink url={url} className="link-preview" onError={onError}>
      {image && (
        <img
          className="link-art"
          src={image}
          alt={preview.imageAlt ?? ''}
          decoding="async"
          onError={() => setBroken(true)}
        />
      )}
      <span className="link-details">
        <span className="link-source">
          <Globe size={12} aria-hidden="true" />
          <span>
            {host}
            {preview.site !== host ? ` → ${preview.site}` : subtitle}
          </span>
          <ArrowUpRight size={15} aria-hidden="true" />
        </span>
        <strong>{preview.title}</strong>
        {preview.description && <span className="link-description">{preview.description}</span>}
      </span>
    </ChatWebLink>
  )
}

function PreviewSlot({ url, pack, onError, draft = false }: Link & { draft?: boolean }) {
  const [preview, setPreview] = useState<Preview | null>()
  const target = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    let current = true
    const load = () => {
      void requestPreview(pack, url).then((value) => {
        if (current) setPreview(value)
      })
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        observer.disconnect()
        load()
      },
      { rootMargin: '300px' },
    )
    const timer = draft ? setTimeout(load, 400) : undefined
    if (!draft && target.current) observer.observe(target.current)
    return () => {
      current = false
      clearTimeout(timer)
      observer.disconnect()
    }
  }, [pack, url, draft])

  if (preview === null) return null
  return preview ? (
    <PreviewCard url={url} preview={preview} onError={onError} />
  ) : (
    <span ref={target} className="link-pending" aria-hidden="true" />
  )
}

export function DraftLinkPreview({
  hidden,
  onHide,
  ...link
}: Link & { hidden: boolean; onHide: (hide: boolean) => void }) {
  if (hidden)
    return (
      <div className="link-only">
        <Link2 size={14} aria-hidden="true" />
        <span role="status">Sending without a preview</span>
        <button type="button" onClick={() => onHide(false)}>
          Undo
        </button>
      </div>
    )
  return (
    <div className="link-previews">
      <PreviewSlot key={`${link.pack}:${link.url}`} {...link} draft />
      <button
        type="button"
        className="link-dismiss"
        aria-label="Remove link preview"
        title="Send without a preview"
        onClick={() => onHide(true)}
      >
        <X size={15} aria-hidden="true" />
      </button>
    </div>
  )
}

export function LinkPreview({ text, pack, onError }: Props) {
  const urls = useMemo(() => previewLinks(text), [text])
  if (!urls.length) return null
  return (
    <div className="link-previews">
      {urls.map((url) => (
        <PreviewSlot key={JSON.stringify([pack, url])} pack={pack} url={url} onError={onError} />
      ))}
    </div>
  )
}
