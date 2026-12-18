import { useEffect, useRef, useState } from 'react'
import { api, type Row } from '../cards'
import { startVisibleInterval } from '../visible-interval'
import { message, type View, type Selected } from './useAgentApps'

const guestMethods = new Set([
  'snapshot',
  'invoke',
  'select',
  'preferences',
  'ready',
  'dismiss',
  'rowAction',
  'contentHeight',
])
const frameColors = ['canvas', 'surface', 'ink', 'quiet', 'line', 'hover', 'blue']

function frameAppearance(dark: boolean) {
  const styles = getComputedStyle(document.documentElement)
  return {
    theme: dark ? 'dark' : 'light',
    palette: Object.fromEntries(frameColors.map(color => [color, styles.getPropertyValue('--' + color).trim()])),
  }
}

export function AppFrame({
  view,
  pack,
  thread,
  onReady,
  onJobs,
  onSelection,
  onDismiss,
  onRowAction,
  onReopen,
  refresh,
  clearSequence,
}: {
  view: View
  pack: string
  thread: string
  onReady: () => void
  onJobs: (jobs:AppJob[], records:Row[], pollMinutes?:number)=>void
  onSelection: (s: Selected | null) => void
  onRowAction: (args: Row) => Promise<string>
  onDismiss: () => void
  onReopen: () => void
  refresh: string
  clearSequence: number
}) {
  const iframe = useRef<HTMLIFrameElement>(null)
  const portRef = useRef<MessagePort | null>(null)
  const [error, setError] = useState('')
  const clearFromHost = useRef<() => void>(() => {}),
    previousClear = useRef(clearSequence)
  const callbacks = useRef({ onReady, onSelection, onDismiss, onJobs, onReopen, onRowAction })
  callbacks.current = { onReady, onSelection, onDismiss, onJobs, onReopen, onRowAction }
  useEffect(() => {
    const element = iframe.current
    if (!element) return
    const serverFrame = view.src.startsWith('/v1/apps/')
    if (serverFrame) {
      if (!('credentialless' in element)) {
        setError('This browser cannot isolate app frame credentials. Open the app in Chromium or Wolfpack Desktop.')
        return
      }
      element.setAttribute('credentialless', '')
    } else element.removeAttribute('credentialless')
    let live = true, renewing = false, connected = false
    const theme = matchMedia('(prefers-color-scheme: dark)')
    const tellTheme = () =>
      portRef.current?.postMessage({
        type: 'theme',
        ...frameAppearance(theme.matches),
      })
    const paletteObserver = new MutationObserver(tellTheme)
    paletteObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
    const timeout = window.setTimeout(() => {
      if (live)
        setError('The app did not finish opening. Reopen it to try again.')
    }, 20000)
    async function connect() {
      if (!element?.contentWindow || !live) return
      portRef.current?.close()
      connected = true
      const { port1, port2 } = new MessageChannel()
      portRef.current = port1
      let epoch = performance.now(),
        sent = 0,
        inFlight = 0,
        selected: string | undefined,
        selectedRevision: string | undefined,
        selectionSeq = 0
      const isCurrent = () => live && portRef.current === port1
      clearFromHost.current = () => {
        if (isCurrent()) {
          selectionSeq++
          selected = undefined
          callbacks.current.onSelection(null)
          port1.postMessage({ type: 'clearSelection' })
        }
      }
      port1.onmessage = async (event: MessageEvent) => {
        if (!isCurrent()) return
        const m = event.data
        if (
          !m ||
          typeof m.id !== 'string' ||
          m.id.length > 80 ||
          !m.id ||
          typeof m.method !== 'string' ||
          !guestMethods.has(m.method)
        )
          return
        const result = (data: Row) => {
          if (isCurrent()) port1.postMessage({ id: m.id, ...data })
        }
        if (performance.now() - epoch > 1000) {
          epoch = performance.now()
          sent = 0
        }
        if (++sent > 50 || inFlight >= 8) {
          result({ error: 'Wait for the current app requests to finish.' })
          return
        }
        if (!m.args || typeof m.args !== 'object' || Array.isArray(m.args)) {
          result({ error: 'Invalid app request.' })
          return
        }
        if (m.method === 'contentHeight') {
          const height = m.args.height
          if (view.watchInspector && Number.isSafeInteger(height) && height >= 0) {
            element.style.flex = `0 1 ${Math.min(height, 100000)}px`
          }
          result({ result: true })
          return
        }
        if (m.method === 'dismiss') {
          result({ result: true })
          callbacks.current.onDismiss()
          return
        }
        inFlight++
        let selection = 0
        if (m.method === 'select') {
          selection = ++selectionSeq
          selected = undefined
          callbacks.current.onSelection(null)
        }
        try {
          if (JSON.stringify(m.args).length > 64000)
            throw Error('App request exceeds the size limit.')
          if (m.method === 'rowAction') {
            if (!view.watchRowActions || view.preview) throw Error('Row actions unavailable for this view.')
            result({ result: await callbacks.current.onRowAction(m.args) })
            return
          }
          const data = await api.command('appsCall', {
            pack,
            thread,
            token: view.token,
            method: m.method,
            args: m.args,
          })
          if (!isCurrent()) return
          if(m.method==='snapshot'){
            setError('')
            callbacks.current.onJobs((data.jobs??[]).filter((j:AppJob)=>typeof j.task==='string').slice(0,12),data.records??[],data.pollMinutes)
          }
          if (m.method === 'select' && selection === selectionSeq) {
            selected = data?.id
            selectedRevision = data?.revision
            callbacks.current.onSelection(data?.id ? data : null)
          }
          if (
            m.method === 'snapshot' &&
            selected &&
            !data.records?.some(
              (r: Row) => r.id === selected && r.revision === selectedRevision,
            )
          ) {
            clearFromHost.current()
          }
          if (m.method === 'ready') {
            clearTimeout(timeout)
            setError('')
            callbacks.current.onReady()
          }
          result({ result: data })
        } catch (e) {
          if(isCurrent()){
            const problem = message(e)
            if (m.method === 'snapshot') {
              setError(problem)
              callbacks.current.onJobs([],[])
            }
            if (!renewing && /App permissions changed|This view has closed/.test(problem)) {
              renewing = true
              callbacks.current.onReopen()
            }
          }
          result({ error: message(e) })
        } finally {
          inFlight--
        }
      }
      port1.start()
      // A sandbox without allow-same-origin has an opaque origin; the port is delivered only to this iframe.
      if (view.selected && !view.preview) {
        try {
          const data = await api.command('appsCall', {
            pack,
            thread,
            token: view.token,
            method: 'select',
            args: view.selected,
          })
          if (isCurrent() && data?.revision === view.selected.revision) {
            selected = data.id
            selectedRevision = data.revision
            callbacks.current.onSelection(data)
          }
        } catch {
          /* The entity or its source may have changed since this view last opened. */
        }
      }
      if (isCurrent())
        element.contentWindow?.postMessage(
          {
            type: 'wolfpack-app-connect',
            ...frameAppearance(theme.matches),
            preferences: view.preferences,
            selected,
            preview: view.preview,
            watchRowActions: view.watchRowActions,
            fitContent: !!view.watchInspector,
          },
          '*',
          [port2],
        )
    }
    // Bind once to the expected opaque document, not to any later navigation.
    const hello = (event: MessageEvent) => {
      if (event.source === element.contentWindow && event.origin === 'null' &&
          event.data?.type === 'wolfpack-app-frame-ready' && event.data.path === view.src && !connected) void connect()
    }
    if (serverFrame) window.addEventListener('message', hello)
    else element.addEventListener('load', connect)
    // Set src after registering load so cached and local documents cannot race the handshake.
    element.style.removeProperty('flex')
    element.src = view.src
    theme.addEventListener('change', tellTheme)
    const stopRefresh = startVisibleInterval(() => {
      portRef.current?.postMessage({ type: 'refresh' })
    }, 12_000, { pack })
    return () => {
      live = false
      clearTimeout(timeout)
      paletteObserver.disconnect()
      stopRefresh()
      element.removeEventListener('load', connect)
      window.removeEventListener('message', hello)
      theme.removeEventListener('change', tellTheme)
      portRef.current?.close()
      portRef.current = null
    }
  }, [view, pack, thread])
  useEffect(() => {
    if (refresh) portRef.current?.postMessage({ type: 'refresh' })
  }, [refresh])
  useEffect(() => {
    if (previousClear.current !== clearSequence) {
      previousClear.current = clearSequence
      clearFromHost.current()
    }
  }, [clearSequence])
  return (
    <>
      {error && (
        <p className="apps-error" role="alert">
          {error}
          <button onClick={onReopen}>Reopen app</button>
        </p>
      )}
      <iframe
        className="agent-app-frame"
        title={view.title + ' workspace'}
        ref={iframe}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; display-capture 'none'; payment 'none'; usb 'none'; serial 'none'"
      />
    </>
  )
}
export type AppJob={task:string;action:string;state:string}
