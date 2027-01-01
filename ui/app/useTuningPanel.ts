import { useEffect, useState } from 'react'
import type { Row } from '../cards'
import type { ShellState } from './useShell'

const justNow = 120_000
const seen = new Set<string>()
const asked = new EventTarget()

/** Brings back the panel for a change the owner picked in the chat. */
export const showTuning = (member: string, id: string) =>
  asked.dispatchEvent(new CustomEvent('show', { detail: { member, id } }))

/** When an agent opens its own profile in the chat on screen, its panel opens beside it. Closing it keeps it closed. */
export function useTuningPanel(shell: ShellState, inspect: (id: string) => void, appOpen: boolean) {
  const { data, thread, page, details, inspected, drawer } = shell
  const [shown, setShown] = useState<{ member: string; id: string }>()
  const latest = data?.events.findLast((e: Row) => e.thread === thread && e.kind === 'profile_tuning') as
    Row | undefined
  const id = latest?.body.tuning as string | undefined
  useEffect(() => {
    if (!latest || !id || page !== 'Chats' || seen.has(latest.id)) return
    seen.add(latest.id)
    if (Date.now() - latest.at > justNow) return
    // Something else is open there, perhaps with a half-written message. The card in the chat opens this one.
    if (drawer || appOpen || (inspected && inspected !== latest.author)) return
    setShown({ member: latest.author, id })
    inspect(latest.author)
  }, [latest?.id, page, thread])
  useEffect(() => {
    const show = (event: Event) => {
      const next = (event as CustomEvent<{ member: string; id: string }>).detail
      setShown(next)
      inspect(next.member)
    }
    asked.addEventListener('show', show)
    return () => asked.removeEventListener('show', show)
  })
  const open = details ? details.id : undefined
  useEffect(() => {
    // Closing the panel puts the profile back to normal the next time it opens.
    if (shown && !open) setShown(undefined)
  }, [open])
  return { of: (member: string) => (shown?.member === member ? shown.id : undefined), close: () => setShown(undefined) }
}
