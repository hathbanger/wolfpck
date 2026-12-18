import { useEffect, useState } from 'react'
import { ChevronDown, ShieldCheck } from 'lucide-react'
import type { HostPermissions as Report, PermissionItem } from '../runtime/host-permissions'
import { api } from './cards'
import { Button } from './Button'

const statusText: Record<PermissionItem['status'], string> = {
  granted: 'Allowed', denied: 'Not allowed', undetermined: 'Not asked yet', unchecked: 'Not checked yet', unavailable: 'Not available', error: 'Could not check',
}

export function HostPermissions() {
  const [report, setReport] = useState<Report>()
  const [error, setError] = useState('')

  useEffect(() => {
    let current = true
    const load = () => api.command('hostPermissions', {}).then((value: Report) => { if (current) setReport(value) }).catch(() => undefined)
    void load()
    const timer = setInterval(load, 5000)
    return () => { current = false; clearInterval(timer) }
  }, [])

  async function run(action: 'hostPermissionsCheck' | 'hostPermissionsOpen', args = {}) {
    setError('')
    try {
      const result = await api.command(action, args)
      if (action === 'hostPermissionsCheck') setReport(result)
    } catch (problem) {
      setError((problem as Error).message)
    }
  }

  if (!report) return null
  const missing = report.supported ? report.missing.length : 0
  const hasReport = report.supported && Boolean(report.checkedAt) && report.items.length > 0
  const summary = !report.supported ? 'Unavailable'
    : hasReport ? (missing ? `${missing} need attention` : 'All allowed')
    : report.checking ? 'Checking…'
    : report.checkFailed ? 'Check failed'
    : 'Not checked yet'
  return (
    <details className="kit-setting-group" open={missing > 0 || (report.supported && !hasReport)}>
      <summary>
        <span><ShieldCheck size={15} /> Mac permissions</span>
        <small>{summary}</small>
        <ChevronDown size={15} />
      </summary>
      <section className="kit-panel">
        {!report.supported ? <p>{report.reason}</p> : <>
          <p>Agents run commands through <strong>Wolfpack Server</strong> on the Mac that hosts this server. macOS asks once for each permission; buttons open System Settings on that Mac.</p>
          {!hasReport ? <p role="status">{report.checking ? 'Checking permissions on the server Mac.'
            : report.checkFailed ? 'Wolfpack Server could not check permissions. Use Ask macOS again to retry.'
            : 'No permission report yet. Use Ask macOS again to check permissions on the server Mac.'}</p>
            : report.checkFailed && !report.checking && <p role="status">The latest check failed. Showing the last successful report. Use Ask macOS again to retry.</p>}
          {hasReport && <ul className="host-permissions">
            {report.items.map((item) => (
              <li key={item.id}>
                <span>
                  <strong>{item.label}</strong> · {statusText[item.status]}
                  <small>{item.detail}{item.parts && Object.keys(item.parts).length > 1 ? ' ' + Object.entries(item.parts).map(([name, s]) => `${name}: ${statusText[s]}`).join(', ') + '.' : ''}</small>
                </span>
                {item.status !== 'granted' && item.status !== 'unavailable' &&
                  <Button type="button" onClick={() => void run('hostPermissionsOpen', { id: item.id })}>Open Settings</Button>}
              </li>
            ))}
          </ul>}
          <Button type="button" disabled={report.checking} onClick={() => void run('hostPermissionsCheck')}>
            {report.checking ? 'Waiting for macOS…' : 'Ask macOS again'}
          </Button>
          {hasReport && report.checkedAt && <small>Checked {new Date(report.checkedAt).toLocaleString()}</small>}
        </>}
        {error && <p role="alert">{error}</p>}
      </section>
    </details>
  )
}
