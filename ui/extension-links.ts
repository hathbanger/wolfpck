import { useEffect, useState } from 'react'
import { api } from './cards'

const known = new Map<string, Promise<boolean>>()

export function extensionLinkAllowed(url: string) {
  if (!/^https:\/\/[^\s]{1,490}$/.test(url)) return Promise.resolve(false)
  let check = known.get(url)
  if (!check) {
    check = Promise.resolve(api.command('extensionLinkAllowed', { url })).then(value => value === true, () => false)
    known.set(url, check)
    if (known.size > 500) known.delete(known.keys().next().value!)
  }
  return check
}

export function useExtensionLink(url: string | undefined, skip: boolean) {
  const [allowed, setAllowed] = useState(false)
  useEffect(() => {
    if (skip || !url) return
    let live = true
    void extensionLinkAllowed(url).then(value => { if (live) setAllowed(value) })
    return () => { live = false }
  }, [url, skip])
  return allowed
}
