import { sideLabel } from './side-lines'
import type { Row } from './cards'
import { CircleAlert, CircleHelp, Clock3, Moon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

/** Reads again after the chat's data changed. A burst of changes is one read. */
export function useReading<T>(read: () => Promise<T>, version: unknown) {
  const [value, setValue] = useState<T>()
  const [error, setError] = useState('')
  const [turn, setTurn] = useState(0)
  const latest = useRef(0)
  const first = useRef(true)
  useEffect(() => {
    const timer = window.setTimeout(
      () => {
        const id = ++latest.current
        read().then(
          (next) => {
            if (id !== latest.current) return
            setValue(next)
            setError('')
          },
          (failure) => id === latest.current && setError(String(failure.message ?? failure)),
        )
      },
      first.current ? 0 : 300,
    )
    first.current = false
    return () => window.clearTimeout(timer)
  }, [read, version, turn])
  useEffect(() => () => void latest.current++, [])
  return { value, error, again: () => setTurn((count) => count + 1) }
}

export function useSideLabel(side: Row) {
  const [, refresh] = useState(0)
  const since = side.state === 'waiting' ? side.waitingOn?.[0]?.at : null
  useEffect(() => {
    if (since == null) return
    const id = window.setInterval(() => refresh((tick) => tick + 1), 15000)
    return () => window.clearInterval(id)
  }, [since])
  return sideLabel(side)
}

export function StateMark({ state }: { state: string }) {
  if (state === 'needs you') return <CircleHelp size={14} aria-hidden="true" />
  if (state === 'stuck') return <CircleAlert size={14} aria-hidden="true" />
  if (state === 'waiting') return <Clock3 size={14} aria-hidden />
  if (state === 'sleeping') return <Moon size={14} aria-hidden="true" />
  return <span className="side-dot" aria-hidden="true" />
}
