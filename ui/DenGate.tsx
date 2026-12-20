import React from 'react'
import { DenCrest } from './DenCrest.ts'

export function DenGate({
  name,
  status,
  failed = false,
  maintenance = false,
  children,
}: React.PropsWithChildren<{ name: string; status: string; failed?: boolean; maintenance?: boolean }>) {
  const state = maintenance ? 'maintenance' : failed ? 'failed' : 'opening'
  return (
    <section className="empty den-gate" data-state={state}>
      <DenCrest orbit={state === 'opening'} />
      <h2>{state === 'maintenance' ? 'Wolfpack is getting an update' : failed ? `Couldn’t open ${name}` : `Opening ${name}`}</h2>
      <p role="status">{state === 'maintenance' ? `We’ll open ${name} automatically when the server is ready.` : status}</p>
      {state === 'failed' && children}
    </section>
  )
}
