import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { api, AuthError, events } from './api.ts'
import type { Point } from './charts.tsx'

export type Bucket = { t: number; count: number; errors: number; sum: number; max: number }
export type LogLine = { at: string; event: string } & Record<string, unknown>
export type Live = {
  connected: boolean
  runtime: string
  gauges: Record<string, number | null>
  history: Record<string, Point[]>
  rates: Record<'http' | 'commands' | 'broker' | 'agent', Point[]>
  errors: Record<'http' | 'commands' | 'broker' | 'agent', Point[]>
  latency: Record<'http' | 'commands' | 'broker' | 'agent', Point[]>
  logs: LogLine[]
}

const keep = 900
const empty = (): Live => ({
  connected: false,
  runtime: 'starting',
  gauges: {},
  history: {},
  rates: { http: [], commands: [], broker: [], agent: [] },
  errors: { http: [], commands: [], broker: [], agent: [] },
  latency: { http: [], commands: [], broker: [], agent: [] },
  logs: [],
})

const trim = <T,>(a: T[], n = keep) => (a.length > n ? a.slice(a.length - n) : a)

export const LiveContext = createContext<Live>(empty())
export const useLive = () => useContext(LiveContext)

export function useLiveFeed(enabled: boolean, onAuth: () => void) {
  const [live, setLive] = useState<Live>(empty)
  const ref = useRef(live)
  ref.current = live
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    let pending = false
    const flush = () => {
      if (pending) return
      pending = true
      requestAnimationFrame(() => {
        pending = false
        setLive({ ...ref.current })
      })
    }
    ;(async () => {
      for (;;) {
        try {
          const [h, logs] = await Promise.all([
            api<{ gauges: Record<string, Point[]>; timelines: Record<string, Bucket[]> }>('/v1/console/history?seconds=900'),
            api<LogLine[]>('/v1/console/logs?limit=1000'),
          ])
          const next = empty()
          next.history = h.gauges
          for (const k of ['http', 'commands', 'broker', 'agent'] as const) {
            const b = h.timelines[k] ?? []
            next.rates[k] = b.map((x) => [x.t * 1000, x.count])
            next.errors[k] = b.map((x) => [x.t * 1000, x.errors])
            next.latency[k] = b.map((x) => [x.t * 1000, x.count ? x.sum / x.count : 0])
          }
          next.logs = logs
          ref.current = next
          flush()
          for await (const e of events('/v1/console/stream', undefined, controller.signal)) {
            const cur = ref.current
            if (e.type === 'tick') {
              cur.connected = true
              cur.runtime = e.runtime
              cur.gauges = e.gauges
              const history = { ...cur.history }
              for (const [name, v] of Object.entries(e.gauges as Record<string, number | null>))
                if (v != null && name in history) history[name] = trim([...history[name], [e.at, v]])
              cur.history = history
              for (const k of ['http', 'commands', 'broker'] as const) {
                const b = e.rates[k] as Bucket | undefined
                if (!b) continue
                const t = b.t * 1000
                const put = (list: Point[], v: number) => trim(list.at(-1)?.[0] === t ? [...list.slice(0, -1), [t, v]] : [...list, [t, v]])
                cur.rates = { ...cur.rates, [k]: put(cur.rates[k], b.count) }
                cur.errors = { ...cur.errors, [k]: put(cur.errors[k], b.errors) }
                cur.latency = { ...cur.latency, [k]: put(cur.latency[k], b.count ? b.sum / b.count : 0) }
              }
            } else if (e.type === 'log') cur.logs = trim([...cur.logs, e.line], 2000)
            flush()
          }
        } catch (e) {
          if (controller.signal.aborted) return
          if (e instanceof AuthError) return onAuth()
        }
        ref.current = { ...ref.current, connected: false }
        flush()
        await new Promise((r) => setTimeout(r, 2000))
        if (controller.signal.aborted) return
      }
    })()
    return () => controller.abort()
  }, [enabled])
  return live
}

export function usePoll<T>(path: string | null, every = 5000, deps: unknown[] = []) {
  const [data, setData] = useState<T>()
  const [error, setError] = useState<string>()
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!path) return
    let alive = true
    const load = () =>
      api<T>(path)
        .then((d) => alive && (setData(d), setError(undefined)))
        .catch((e) => alive && setError(e.message))
    load()
    const timer = every ? setInterval(load, every) : undefined
    return () => {
      alive = false
      if (timer) clearInterval(timer)
    }
  }, [path, every, tick, ...deps])
  return { data, error, reload: () => setTick((n) => n + 1) }
}
