import { useCallback, useEffect, useRef, useState } from 'react'
import type { Goal, Idea } from '../../runtime/oracle/map.ts'
import type { Backdrop } from '../../runtime/oracle/backdrops.ts'
import type { OracleSession } from '../../runtime/oracle/sessions.ts'
import { api } from '../cards'
import type { Link, Need } from './layout'

export type Setting = {
  on: boolean
  exists: boolean
  name?: string
  backdrop?: Backdrop
  seenBy?: string[]
  lastWeek?: { calls: number; tokens: number; cost: number }
}
export type OracleMap = Setting & {
  goals: Goal[]
  ideas: Idea[]
  total: number
  needs: Need[]
  links: (Link & { why: string })[]
  /** The ideas that are thinking right now. */
  working: string[]
  talking: boolean
  sessions: OracleSession[]
}

/** Reads now, then again on a beat while the window is visible. The Oracle's changes are not pushed to clients. */
export function useBeat<T>(read: () => Promise<T>, every: number) {
  const [value, setValue] = useState<T>()
  const [error, setError] = useState('')
  const seen = useRef('')
  const turn = useRef(0)
  const again = useCallback(async () => {
    const mine = ++turn.current
    try {
      const next = await read()
      if (mine !== turn.current) return
      const body = JSON.stringify(next)
      // The same answer keeps its identity, so nothing is drawn again.
      if (body !== seen.current) {
        seen.current = body
        setValue(next)
      }
      setError('')
    } catch (failure) {
      if (mine === turn.current) setError((failure as Error).message)
    }
  }, [read])
  useEffect(() => {
    seen.current = ''
    setValue(undefined)
    setError('')
  }, [read])
  useEffect(() => {
    void again()
    const beat = () => {
      if (!document.hidden) void again()
    }
    const timer = window.setInterval(beat, every)
    document.addEventListener('visibilitychange', beat)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', beat)
      turn.current++
    }
  }, [again, every])
  return { value, error, again }
}

export function useOracleMap(pack: string, busy: boolean) {
  const read = useCallback(async (): Promise<OracleMap | Setting> => {
    const setting: Setting = await api.command('oracleSetting', { pack })
    if (!setting.on) return setting
    // A map is read 500 ideas at a time.
    const first: OracleMap = await api.command('oracleMap', { pack, limit: 500 })
    const ideas = [...first.ideas]
    while (ideas.length < first.total) {
      const page: OracleMap = await api.command('oracleMap', { pack, limit: 500, offset: ideas.length })
      if (!page.ideas.length) break
      ideas.push(...page.ideas)
    }
    return { ...first, ...setting, ideas }
  }, [pack])
  return useBeat(read, busy ? 3_000 : 10_000)
}
