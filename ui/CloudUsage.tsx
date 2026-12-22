import type { CloudUsage } from '../runtime/cloud-usage.ts'

const usd = (n: number) => (n > 0 && n < 0.0001 ? '<$0.0001' : '$' + n.toFixed(n < 1 ? 4 : 2))

export function CloudUsageRows({ usage }: { usage: CloudUsage }) {
  return (
    <>
      {usage.rows.map((row) => (
        <div key={row.scope}>
          <small>{row.scope === 'organization' ? 'Fly · Wolfpack org' : 'Fly · Personal trial app'}</small>
          <strong>{row.providerUsd === null ? 'Pending' : usd(row.providerUsd)}</strong>
          <small>
            {row.checked === null
              ? 'Awaiting provider usage'
              : 'Before credits · ' + new Date(row.checked).toLocaleString()}
          </small>
        </div>
      ))}
      <div>
        <small>Worker compute estimate</small>
        <strong>{usd(usage.rows.reduce((sum, row) => sum + row.estimateUsd, 0))}</strong>
        <small>
          {usage.rows.reduce((sum, row) => sum + row.machines, 0)} Machines ·{' '}
          {usage.rows.reduce((sum, row) => sum + row.seconds, 0).toLocaleString()} seconds
        </small>
      </div>
    </>
  )
}

export function CloudUsageNote({ usage }: { usage: CloudUsage }) {
  const pending = usage.rows.reduce((sum, r) => sum + r.pending, 0)
  return (
    <>
      Fly · {usage.month} UTC through {new Date(usage.updated).toLocaleString()}. Usage can lag by hours. Estimates
      cover measured Machine time including idle. {pending > 0 && <>{pending} pending or unmeasured. </>}These figures
      stay separate from payments and model spend.
    </>
  )
}
