import { CircleAlert, CircleHelp, Moon } from 'lucide-react'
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

export function StateMark({ state }: { state: string }) {
  if (state === 'needs you') return <CircleHelp size={14} aria-hidden="true" />
  if (state === 'stuck') return <CircleAlert size={14} aria-hidden="true" />
  if (state === 'sleeping') return <Moon size={14} aria-hidden="true" />
  return <span className="side-dot" aria-hidden="true" />
}
