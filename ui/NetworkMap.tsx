import { useEffect, useMemo, useRef } from 'react'
import { Radio } from 'lucide-react'
import { Face } from './Chrome'
import type { Row } from './cards'

type Peer = { id: string; name: string; port: number | null }
type Location = { x: number; y: number }
type Signal = { from: string; to: string; start: number; color: string }
const duration = 1500
const peerLimit = 12

function stateKey(row: Row) {
  return [row.state, row.tries, row.confirmed].join('/')
}

export function NetworkMap({ peers, agents, routes, traffic, selected, select }: {
  peers: Peer[]
  agents: Map<string, Row>
  routes: Row[]
  traffic: Row[]
  selected?: string
  select: (id?: string) => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const last = useRef<Map<string, string> | undefined>(undefined)
  const signals = useRef<Signal[]>([])
  const visiblePeers = useMemo(() => {
    const first = peers.slice(0, peerLimit)
    const extra = peers.find(peer => peer.id === selected)
    return extra && !first.some(peer => peer.id === extra.id)
      ? [...first.slice(0, -1), extra] : first
  }, [peers, selected])
  const locations = useMemo(() => new Map(visiblePeers.map((peer, i) => {
    const angle = -Math.PI / 2 + (i * 2 * Math.PI) / visiblePeers.length
    return [peer.id, { x: 0.5 + Math.cos(angle) * .377, y: .47 + Math.sin(angle) * .344 }]
  })), [visiblePeers])
  const resolve = (row: Row): [string | undefined, string | undefined] => [
    row.senderId ?? peers.find(peer => peer.name === row.sender)?.id,
    row.recipientId ?? peers.find(peer => peer.name === row.recipient)?.id,
  ]

  useEffect(() => {
    const node = canvas.current
    if (!node) return
    const ctx = node.getContext('2d')
    if (!ctx) return
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    const previous = last.current
    last.current = new Map(traffic.map(row => [row.id, stateKey(row)]))
    if (previous && !motion.matches) {
      const start = performance.now()
      for (const row of traffic) {
        if (previous.get(row.id) === stateKey(row) || ['expired', 'cancelled', 'unknown'].includes(row.state)) continue
        const [from, to] = resolve(row)
        if (from && to && from !== to)
          signals.current.push({ from, to, start, color: row.state === 'persisted' || row.kind === 'receipt' ? '#83efbd' : '#f8b68b' })
      }
      signals.current = signals.current.slice(-24)
    }
    const connections = routes.map(row => resolve(row))
    let frame = 0
    let width = 0
    let height = 0

    function draw(now: number) {
      frame = 0
      if (!width || !height || !ctx) return
      ctx.clearRect(0, 0, width, height)
      const point = (p: Location) => ({ x: p.x * width, y: p.y * height })
      const trace = (a: Location, b: Location, emphasis = false) => {
        const start = point(a), end = point(b)
        ctx.strokeStyle = emphasis ? '#75bcbd70' : '#76a3bd2b'
        ctx.lineWidth = emphasis ? 1.25 : 1
        ctx.beginPath()
        ctx.moveTo(start.x, start.y)
        ctx.lineTo(end.x, end.y)
        ctx.stroke()
      }
      for (const [id, where] of locations) trace(where, { x: .5, y: .47 }, id === selected)
      for (const [from, to] of connections) {
        const a = from && locations.get(from), b = to && locations.get(to)
        if (a && b) trace(a, b, !!selected && (from === selected || to === selected))
      }
      signals.current = motion.matches ? [] : signals.current.filter(signal => now - signal.start < duration)
      for (const signal of signals.current) {
        const a = locations.get(signal.from), b = locations.get(signal.to)
        if (!a || !b) continue
        const source = point(a), target = point(b)
        const elapsed = Math.max(0, (now - signal.start) / duration)
        const x = source.x + (target.x - source.x) * elapsed
        const y = source.y + (target.y - source.y) * elapsed
        const tail = Math.max(0, elapsed - .12)
        ctx.beginPath()
        ctx.moveTo(source.x + (target.x - source.x) * tail, source.y + (target.y - source.y) * tail)
        ctx.lineTo(x, y)
        ctx.strokeStyle = signal.color + '90'
        ctx.lineWidth = 2
        ctx.stroke()
        ctx.shadowColor = signal.color
        ctx.shadowBlur = 12
        ctx.fillStyle = signal.color
        ctx.beginPath()
        ctx.arc(x, y, 3, 0, 2 * Math.PI)
        ctx.fill()
        ctx.shadowBlur = 0
      }
      if (signals.current.length && !document.hidden) frame = requestAnimationFrame(draw)
    }
    function resize() {
      if (!node || !ctx) return
      const box = node.getBoundingClientRect()
      width = box.width
      height = box.height
      const ratio = Math.min(devicePixelRatio || 1, 2)
      node.width = Math.round(width * ratio)
      node.height = Math.round(height * ratio)
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
      redraw()
    }
    function redraw() {
      cancelAnimationFrame(frame)
      draw(performance.now())
    }
    function onMotion() { redraw() }
    const observer = new ResizeObserver(resize)
    observer.observe(node)
    resize()
    motion.addEventListener('change', onMotion)
    return () => {
      observer.disconnect()
      motion.removeEventListener('change', onMotion)
      cancelAnimationFrame(frame)
    }
  }, [locations, peers, routes, selected, traffic])

  return (
    <div className="network-field" aria-label="Pack network map">
      <canvas ref={canvas} aria-hidden="true" />
      <div className="network-hub" aria-hidden="true"><Radio size={22} /></div>
      {visiblePeers.map(peer => {
        const { x, y } = locations.get(peer.id)!
        return (
          <button type="button" className="network-node" key={peer.id}
            data-listening={!!peer.port} aria-pressed={peer.id === selected}
            title={peer.name + (peer.port ? ' · Listening' : ' · On demand')}
            aria-label={'Filter network traffic for ' + peer.name}
            style={{ left: x * 100 + '%', top: y * 100 + '%' }}
            onClick={() => select(peer.id === selected ? undefined : peer.id)}>
            <span><Face agent={agents.get(peer.id) ?? peer} /></span>
            <small>{peer.name}</small>
          </button>
        )
      })}
      {!peers.length && <p>Agent connections will appear here.</p>}
    </div>
  )
}
