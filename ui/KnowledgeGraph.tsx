import { useEffect, useMemo, useRef, useState } from 'react'
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
} from 'd3-force'
import { Focus, Minus, Plus, Search } from 'lucide-react'
import type { GraphNode, GraphKind, PackGraph } from '../runtime/toolkit/graph'
import { api } from './cards'
import './knowledge-graph.css'

type Point = GraphNode & { x: number; y: number }
const colors: Record<GraphKind, string> = {
  pack: '#78beaa',
  source: '#6d9fe2',
  file: '#8793b7',
  module: '#b995d7',
  note: '#dbad65',
  memory: '#c78eae',
  agent: '#48af90',
  concept: '#d48875',
  outcome: '#6fa8cf',
}
const names: Record<GraphKind, string> = {
  pack: 'Pack',
  source: 'Source',
  file: 'File',
  module: 'Module',
  note: 'Note',
  memory: 'Shared memory',
  agent: 'Agent',
  concept: 'Concept',
  outcome: 'Task outcome',
}
const radius = (kind: GraphKind) =>
  kind === 'pack' ? 13 : kind === 'source' ? 9 : 6
const short = (label: string) =>
  label.length > 23 ? label.slice(0, 20) + '…' : label
export function KnowledgeGraph({
  pack,
  member,
  openSources,
  openChat,
  openNote,
  openMemory,
  openFile,
}: {
  pack: string
  member: string
  openChat: (thread: string, event: string) => void
  openFile: (ref: NonNullable<GraphNode['fileVersion']>) => void
  openSources: () => void
  openNote: (id: string) => void
  openMemory: (id: string) => void
}) {
  const [data, setData] = useState<PackGraph>(),
    [query, setQuery] = useState(''),
    [error, setError] = useState('')
  const [selected, select] = useState('pack'),
    [scale, zoom] = useState(1),
    [pan, move] = useState({ x: 0, y: 0 })
  const drag = useRef<{
    x: number
    y: number
    startX: number
    startY: number
  } | null>(null)
  const previous = useRef(new Map<string, Point>())
  const last = useRef('')
  useEffect(() => {
    let active = true,
      timer: ReturnType<typeof setTimeout>
    async function refresh() {
      try {
        const snapshot = (await api.command('toolkitGraph', {
          pack,
          member: member || undefined,
          query: query.trim(),
        })) as PackGraph
        if (!active) return
        const signature = JSON.stringify(snapshot)
        if (signature !== last.current) {
          setData(snapshot)
          last.current = signature
        }
        setError('')
      } catch (e) {
        if (!active) return
        setError(String(e).replace(/^Error(?:: Error)?[: ]+/, ''))
        setData(undefined)
        last.current = ''
      }
      if (active) timer = setTimeout(refresh, document.hidden ? 8000 : 2000)
    }
    timer = setTimeout(refresh, query ? 180 : 0)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [pack, member, query])
  // Keep the same positions while counts and job progress change. Only actual
  // topology changes run the layout, seeded with the previous positions.
  const topology = JSON.stringify([
    data?.nodes.map((n) => [n.id, n.label, n.kind]),
    data?.edges,
  ])
  const points = useMemo(() => {
    if (!data) return []
    const nodes: Point[] = data.nodes.map((n, i) => {
      const old = previous.current.get(n.id)
      const angle = i * 2.39996,
        r = 34 * Math.sqrt(i)
      return {
        ...n,
        x: old?.x ?? Math.cos(angle) * r,
        y: old?.y ?? Math.sin(angle) * r,
        ...(n.kind === 'pack' ? { fx: 0, fy: 0 } : {}),
      }
    })
    const links = data.edges.map((e) => ({ source: e.from, target: e.to }))
    const sim = forceSimulation(nodes)
      .force(
        'links',
        forceLink<Point, (typeof links)[number]>(links)
          .id((n) => n.id)
          .distance(75)
          .strength(0.48),
      )
      .force('repel', forceManyBody().strength(-340))
      .force('space', forceCollide(32))
      .force('x', forceX(0).strength(0.065))
      .force('y', forceY(0).strength(0.15))
      .force('center', forceCenter())
      .stop()
    sim.tick(125)
    return nodes
  }, [topology])
  useEffect(() => {
    previous.current = new Map(points.map((n) => [n.id, n]))
  }, [points])
  const byId = new Map(points.map((n) => [n.id, n]))
  const active = data?.nodes.find((n) => n.id === selected) ?? data?.nodes[0]
  const nearby =
    data?.edges.filter((e) => e.from === active?.id || e.to === active?.id) ??
    []
  const width = Math.max(
    560,
    Math.max(...points.map((p) => Math.abs(p.x) + 72), 230) * 2,
  )
  const height = Math.max(
    300,
    Math.max(...points.map((p) => Math.abs(p.y) + 28), 130) * 2,
  )
  const reset = () => {
    zoom(1)
    move({ x: 0, y: 0 })
  }
  const adjust = (delta: number) =>
    zoom((z) => Math.max(0.5, Math.min(3, z + delta)))
  return (
    <section className="knowledge-graph" aria-label="Pack knowledge graph">
      <header>
        <div>
          <h3>Knowledge graph</h3>
          <p>
            Explore the sources, notes and decisions your Pack has connected.
          </p>
        </div>
        {data && (
          <span className="graph-live">
            <i />
            Live
          </span>
        )}
      </header>
      <div className="graph-tools">
        <label>
          <Search size={15} />
          <input
            aria-label="Find graph nodes"
            placeholder="Find a source, decision or outcome…"
            value={query}
            maxLength={120}
            onChange={(e) => {
              setQuery(e.target.value)
              reset()
            }}
          />
        </label>
        <div>
          <button
            title="Zoom out"
            aria-label="Zoom out"
            onClick={() => adjust(-0.25)}
          >
            <Minus />
          </button>
          <button title="Fit graph" aria-label="Fit graph" onClick={reset}>
            <Focus />
          </button>
          <button
            title="Zoom in"
            aria-label="Zoom in"
            onClick={() => adjust(0.25)}
          >
            <Plus />
          </button>
        </div>
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : !data ? (
        <p role="status">Opening knowledge graph…</p>
      ) : (
        <>
          <div className="graph-stage">
            <svg
              role="group"
              aria-label="Interactive knowledge network"
              viewBox={[-width / 2, -height / 2, width, height].join(' ')}
              onPointerDown={(e) => {
                if ((e.target as Element).closest('[role=button]')) return
                e.currentTarget.setPointerCapture(e.pointerId)
                drag.current = {
                  x: e.clientX,
                  y: e.clientY,
                  startX: pan.x,
                  startY: pan.y,
                }
              }}
              onPointerMove={(e) => {
                if (!drag.current) return
                const factor = 1 / (e.currentTarget.getScreenCTM()?.a || 1)
                move({
                  x:
                    drag.current.startX + (e.clientX - drag.current.x) * factor,
                  y:
                    drag.current.startY + (e.clientY - drag.current.y) * factor,
                })
              }}
              onPointerUp={() => {
                drag.current = null
              }}
              onPointerCancel={() => {
                drag.current = null
              }}
            >
              <g transform={`translate(${pan.x} ${pan.y}) scale(${scale})`}>
                {data.edges.map((e) => {
                  const a = byId.get(e.from),
                    b = byId.get(e.to)
                  return (
                    a &&
                    b && (
                      <line
                        key={JSON.stringify(e)}
                        x1={a.x}
                        y1={a.y}
                        x2={b.x}
                        y2={b.y}
                        className={
                          active?.id === a.id || active?.id === b.id
                            ? 'linked'
                            : ''
                        }
                      >
                        <title>
                          {a.label} {e.relation} {b.label}
                        </title>
                      </line>
                    )
                  )
                })}
                {points.map((n) => (
                  <g
                    key={n.id}
                    role="button"
                    aria-label={names[n.kind] + ' ' + n.label}
                    aria-pressed={n.id === active?.id}
                    tabIndex={0}
                    transform={`translate(${n.x} ${n.y})`}
                    onClick={() => select(n.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        select(n.id)
                      }
                    }}
                  >
                    <title>{n.label}</title>
                    <circle r={radius(n.kind) + 8} fill="transparent" />
                    <circle
                      r={radius(n.kind) + 4}
                      stroke={colors[n.kind]}
                      fill="none"
                      opacity={n.id === active?.id ? 0.9 : 0.2}
                    />
                    <circle r={radius(n.kind)} fill={colors[n.kind]} />
                    <text textAnchor="middle" y={radius(n.kind) + 16}>
                      {short(n.label)}
                    </text>
                  </g>
                ))}
              </g>
            </svg>
          </div>
          <div className="graph-metrics">
            {data.files.toLocaleString()} files and notes · {data.memories}{' '}
            shared {data.memories === 1 ? 'memory' : 'memories'} ·{' '}
            {data.edges.length} connections shown
          </div>
          {data.graphIssues?.map(row=><p role="status" key={row.label}>{row.label} · {row.issue}</p>)}
          {data.repositories?.map(repo => (
            <div className="graph-metrics" key={repo.id}>
              <div><strong>{repo.label}</strong> · {repo.current ? 'Indexed checkout' : 'Previous snapshot'} · {repo.files.toLocaleString()} files · {repo.imports.toLocaleString()} imports</div>
              <div>{repo.embedded ? repo.semantic.toLocaleString()+' inferred content similarities from '+repo.embedded.toLocaleString()+' embedded files' : 'No embedded files in this snapshot. Check Sources for indexing status and Settings for semantic search.'}</div>
              {repo.projects.map(project=><div key={project.path} title={project.path}>
                {project.path} · {project.issue || (project.built && project.checkout ? (project.built===project.checkout ? 'Matches indexed commit '+project.checkout.slice(0,8) : 'Built at '+project.built.slice(0,8)+' · indexed checkout '+project.checkout.slice(0,8)+' · different commits') : 'Commit coverage unknown')}
                {!project.issue && ' · '+project.inferred.toLocaleString()+' inferred relationships imported'}
              </div>)}
            </div>
          ))}
          {data.audit && (
            <div className="graph-metrics">
              Pack builder snapshot · {data.audit.indexed.toLocaleString()} indexed
              documents · {data.audit.edges.toLocaleString()} recorded
              relationships
            </div>
          )}
          {data.indexing.map((job, i) => (
            <div className="graph-job" key={job.label + i}>
              <span>
                {job.label} · {job.state}
              </span>
              <progress
                value={job.total ? job.done : undefined}
                max={job.total || undefined}
              />
              {job.total > 0 && (
                <small>
                  {job.done} / {job.total}
                </small>
              )}
            </div>
          ))}
          {query &&
            !data.nodes.some(
              (n) =>
                n.kind !== 'pack' &&
                (n.label + ' ' + n.detail)
                  .toLowerCase()
                  .includes(query.trim().toLowerCase()),
            ) && <p role="status">No matching knowledge found.</p>}
          {active && (
            <div className="graph-details">
              <small>
                <i style={{ background: colors[active.kind] }} />
                {names[active.kind]}
              </small>
              <h4>{active.label}</h4>
              <p>{active.detail}</p>
              {active.fileVersion && <button onClick={() => openFile(active.fileVersion!)}>Read reviewed file ↗</button>}
              {active.chat && <button onClick={() => openChat(active.chat!.thread,active.chat!.event)}>Open lead’s reply ↗</button>}
              {active.kind === 'note' && (
                <button onClick={() => openNote(active.id.slice(5))}>
                  Open shared note ↗
                </button>
              )}
              {active.kind === 'memory' && (
                <button onClick={() => openMemory(active.id.slice(7))}>
                  Open memory ↗
                </button>
              )}
              <div>
                {nearby.map((e) => {
                  const outgoing = e.from === active.id
                  const other = byId.get(outgoing ? e.to : e.from)
                  return (
                    other && (
                      <button
                        key={JSON.stringify(e)}
                        onClick={() => select(other.id)}
                      >
                        {outgoing
                          ? e.relation + ' →'
                          : '← ' + e.relation + ' ·'}{' '}
                        {other.label}
                      </button>
                    )
                  )
                })}
              </div>
            </div>
          )}
          {!data.files && !data.memories && !data.indexing.length && (
            <button onClick={openSources}>Manage knowledge sources</button>
          )}
        </>
      )}
    </section>
  )
}
