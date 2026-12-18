import baseStyles from './frame-base.css?inline'
import issueQueueStyles from './issue-queue.css?inline'
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'

const globalFrame = globalThis as any
globalFrame.React = React
let connected = false
const frameColors = { canvas: '--bg', surface: '--card', ink: '--fg', quiet: '--muted', line: '--line', hover: '--tint', blue: '--frame-accent' }

function applyAppearance(data: { theme?: unknown; palette?: Record<string, unknown> }) {
  const root = document.documentElement
  root.dataset.theme = data.theme === 'dark' ? 'dark' : 'light'
  const colors = Object.entries(frameColors).map(([name, token]) => [token, data.palette?.[name]] as const)
  const valid = colors.every(([, value]) => typeof value === 'string' && /^#[\da-f]{3}(?:[\da-f]{3})?$/i.test(value))
  for (const [token, value] of colors) {
    if (valid && typeof value === 'string') root.style.setProperty(token, value)
    else root.style.removeProperty(token)
  }
  root.toggleAttribute('data-host-palette', valid)
}

window.addEventListener('message', function connect(event) {
  if (
    connected ||
    event.source !== parent ||
    event.data?.type !== 'wolfpack-app-connect' ||
    event.ports.length !== 1
  )
    return
  connected = true
  const port = event.ports[0]
  const pending = new Map<
    string,
    { resolve: (x: any) => void; reject: (reason: Error) => void }
  >()
  const call = (method: string, args: object = {}) =>
    new Promise<any>((resolve, reject) => {
      const id = crypto.randomUUID()
      pending.set(id, { resolve, reject })
      port.postMessage({ id, method, args })
    })
  const container = (
    document.getElementById('root') ||
      document.body.appendChild(document.createElement('main'))
  )
  const root = createRoot(container)
  // Measure content, not the viewport: short watches must be able to shrink again.
  const size = event.data.fitContent ? new ResizeObserver(() => {
    const height = Math.ceil(container.getBoundingClientRect().height)
    void call('contentHeight', { height }).catch(() => {})
  }) : null
  if (size) {
    container.style.display = 'flow-root'
    size.observe(container)
  }
  let snapshot: any,
    preferences = event.data.preferences || {},
    selected: string | undefined = event.data.selected,
    sequence = 0,
    selectionSequence = 0,
    ready = false
  const render = () =>
    flushSync(() =>
      root.render(
        React.createElement(globalFrame.WolfpackComponent, {
          ...snapshot,
          preferences,
          selected,
          preview: !!event.data.preview,
          invoke: async (tool: string, input: object = {}) => {
            const r = await call('invoke', {
              tool,
              input,
              requestId: crypto.randomUUID(),
            })
            await refresh()
            return r.value
          },
          rowAction: event.data.watchRowActions ? async (id: string, action: string, task?: string) => {
            const row = snapshot.records.find((record: { id: string }) => record.id === id)
            if (!row) throw Error('This watch is no longer visible.')
            const receipt = await call('rowAction', { id, action, revision: row.revision, feedbackId: row.feedback?.id, task })
            await refresh()
            return receipt
          } : undefined,
          select: async (id: string) => {
            const current = ++selectionSequence
            await call('select', { id })
            if (current !== selectionSequence) return
            selected = id
            render()
          },
          savePreferences: async (value: object) => {
            await call('preferences', { value })
            preferences = value
            render()
          },
        }),
      ),
    )
  async function refresh() {
    const current = ++sequence
    try {
      const data = await call('snapshot')
      if (current === sequence) {
        snapshot = data
        render()
        if (!ready) {
          ready = true
          void call('ready').catch(() => {})
        }
      }
    } catch (e) {
      if (current === sequence)
        root.render(React.createElement('p', { role: 'alert' }, String(e)))
    }
  }
  applyAppearance(event.data)
  port.onmessage = (e) => {
    if (e.data?.type === 'refresh') {
      void refresh()
      return
    }
    if (e.data?.type === 'clearSelection') {
      selectionSequence++
      selected = undefined
      if (snapshot) render()
      return
    }
    if (e.data?.type === 'theme') {
      applyAppearance(e.data)
      return
    }
    const promise = pending.get(e.data?.id)
    if (!promise) return
    pending.delete(e.data.id)
    if (e.data.error) promise.reject(Error(e.data.error))
    else promise.resolve(e.data.result)
  }
  port.start()
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.defaultPrevented) {
      e.preventDefault()
      void call('dismiss').catch(() => {})
    }
  })
  const css = document.createElement('style')
  css.textContent = baseStyles + issueQueueStyles
  document.head.append(css)
  // The frame document loads the SDK before the versioned component.
  void refresh()
  window.addEventListener(
    'pagehide',
    () => {
      size?.disconnect()
      port.close()
      pending.clear()
    },
    { once: true },
  )
})

// The browser host waits for the real bootstrap, not an initial about:blank
// load or a subsequent navigation. The app bridge still uses MessageChannel.
if (location.pathname.startsWith('/v1/apps/') && window !== parent) {
  window.addEventListener('DOMContentLoaded', () => parent.postMessage({
    type: 'wolfpack-app-frame-ready', path: location.pathname,
  }, '*'), { once: true })
}
