import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, Check, Copy, Globe, Image as ImageIcon, Link2, X } from 'lucide-react'
import { api } from './cards'
import { copyText } from './clipboard'
import { useExtensionLink } from './extension-links'
import { externalEvidenceUrl } from '../runtime/toolkit/evidence-url'
import { previewLinks } from './link-preview'
import type { LinkPreview as Preview } from '../runtime/link-preview'

type Props = {
  text: string
  pack: string
  mode: 'message' | 'reply'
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
  const [copied, setCopied] = useState(false)
  const known = !!externalEvidenceUrl(url)
  const allowed = useExtensionLink(url, known) || known
  useEffect(() => {
    if (!copied) return
    const reset = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(reset)
  }, [copied])
  const image = !broken && preview.image
  const host = new URL(url).hostname.replace(/^www\./, '')
  const name = preview.siteName
  const subtitle = name && name.toLowerCase() !== host && !preview.title.startsWith(name) ? ` · ${name}` : ''
  const card = (
    <>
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
          {allowed ? (
            <ArrowUpRight size={15} aria-hidden="true" />
          ) : (
            <button
              type="button"
              aria-label={copied ? 'Link copied' : 'Copy link'}
              title={copied ? 'Link copied' : 'Copy link'}
              onClick={() =>
                void copyText(url).then(
                  () => setCopied(true),
                  () => onError?.('Could not copy this link.'),
                )
              }
            >
              {copied ? <Check size={14} /> : <Copy size={13} />}
            </button>
          )}
        </span>
        <strong>{preview.title}</strong>
        {preview.description && <span className="link-description">{preview.description}</span>}
      </span>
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

function PreviewSlot({ url, pack, onError, manual, draft }: Link & { manual: boolean; draft: boolean }) {
  const [requested, setRequested] = useState(!manual)
  const [preview, setPreview] = useState<Preview | null>()
  const target = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!requested) return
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
  }, [requested, pack, url, draft])

  const site = new URL(url).hostname.replace(/^www\./, '')
  if (!requested)
    return (
      <button className="link-request" type="button" title={url} onClick={() => setRequested(true)}>
        <ImageIcon size={13} aria-hidden="true" /> Preview {site}
      </button>
    )
  if (preview) return <PreviewCard url={url} preview={preview} onError={onError} />
  return (
    <span ref={target} className="link-pending" role="status">
      {manual && (preview === null ? `No preview for ${site}` : `Loading ${site}…`)}
    </span>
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
      <PreviewSlot key={`${link.pack}:${link.url}`} {...link} manual={false} draft />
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

/** Only an owner's first link loads automatically. Wolf links always require a click. */
export function LinkPreview({ text, pack, onError, mode }: Props) {
  const urls = useMemo(() => previewLinks(text), [text])
  if (!urls.length) return null
  return (
    <div className="link-previews">
      {urls.map((url, i) => (
        <PreviewSlot
          key={`${pack}:${mode}:${url}`}
          pack={pack}
          url={url}
          onError={onError}
          manual={mode === 'reply' || i > 0}
          draft={false}
        />
      ))}
    </div>
  )
}
