import type { ReactNode } from 'react'
import { api, browser } from './api'
import { chatWebUrl } from './link-preview'

/** Open the original destination only on a user click. The preview may have followed redirects. */
export function ChatWebLink({
  url,
  children,
  className,
  onError,
}: {
  url: string
  children: ReactNode
  className?: string
  onError?: (message: string) => void
}) {
  const href = chatWebUrl(url)
  if (!href) return <>{children}</>
  return (
    <a
      href={href}
      title={href}
      className={className}
      target="_blank"
      rel="noopener noreferrer nofollow"
      onClick={(event) => {
        if (browser) return
        event.preventDefault()
        void api.command('openDocumentLink', { url: href }).catch(() => onError?.('Could not open this link.'))
      }}
    >
      {children}
    </a>
  )
}
