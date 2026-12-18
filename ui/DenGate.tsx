import React from 'react'
import { wolfOutline } from './wolf-shape'

const outline = wolfOutline()
const eye = 'M-4.25 1.75C-3.6 -0.7 -0.5 -3.1 4.35 -2.1C3.6 0.6 0.2 3.15 -4.25 1.75Z'

export function DenGate({
  name,
  status,
  failed = false,
  maintenance = false,
  children,
}: React.PropsWithChildren<{ name: string; status: string; failed?: boolean; maintenance?: boolean }>) {
  return (
    <section className="empty den-gate" data-state={maintenance ? 'maintenance' : failed ? 'failed' : 'opening'}>
      <svg className="den-crest" viewBox="0 0 120 120" aria-hidden="true" focusable="false">
        <circle className="den-ring" cx="60" cy="60" r="57" />
        <circle className="den-disc" cx="60" cy="60" r="40" />
        <circle className="den-orbit" cx="60" cy="60" r="57" pathLength="100" />
        <g transform="translate(31.2 31.5) scale(0.9)">
          <path className="den-wolf" d={outline} />
          <path className="den-eye" d={eye} transform="translate(23.9 28.9) scale(-1 1)" />
          <path className="den-eye" d={eye} transform="translate(40.1 28.9)" />
        </g>
      </svg>
      <h2>{maintenance ? `Waiting to open ${name}` : failed ? `Couldn’t open ${name}` : `Opening ${name}`}</h2>
      <p role="status">{status}</p>
      {children}
    </section>
  )
}
