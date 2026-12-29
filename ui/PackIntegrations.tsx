import { useEffect, useState } from 'react'
import {
  Activity,
  AtSign,
  ChevronDown,
  GitPullRequest,
  HardDrive,
  Plug,
} from 'lucide-react'
import { api, type Row } from './cards'
import { Button } from './Button'
import './pack-integrations.css'

const entries = {
  'sentry.mcp': {
    name: 'Sentry MCP tools',
    icon: Activity,
    label: 'Sentry organization or project MCP URL',
    placeholder: 'https://mcp.sentry.dev/mcp/your-org',
    description: 'Sentry’s full tool catalog. Changes require a private owner task and a Sentry account with write access.',
  },
  'sentry.issues': {
    name: 'Sentry',
    icon: Activity,
    label: 'Sentry issues or MCP URL',
    placeholder: 'https://your-org.sentry.io/issues/',
    description:
      'Read live issues through the bundled Sentry MCP server using your local Sentry CLI sign-in.',
  },
  'gog.mail': {name:'Gmail',icon:HardDrive,label:'Google account',placeholder:'you@example.com',description:'Search thread subjects, senders and dates in this account.'},
  'gog.calendar': {name:'Google Calendar',icon:HardDrive,label:'Google account',placeholder:'you@example.com',description:'Read upcoming event names and times from the primary calendar.'},
  'gog.drive': {
    name: 'Google Drive',
    icon: HardDrive,
    label: 'Google account',
    placeholder: 'you@example.com',
    description:
      'List and search file names and metadata through gog using this account’s Drive access.',
  },
  'bird.posts': {
    name: 'Bird',
    icon: AtSign,
    label: 'X handle',
    placeholder: '@yourteam',
    description:
      'Read authored posts for one handle. Bird uses its local sign-in. Birdclaw reads its local cache.',
  },
  'github.create_issue': {
    name: 'File GitHub issues', icon: GitPullRequest, label: '', placeholder: '',
    description: 'File an issue in the Pack repository and return its GitHub link. Test connection reads the tracker.',
  },
  'github.issue_update': {
    name:'GitHub conversations', icon:GitPullRequest, label:'', placeholder:'',
    description:'Agents can comment on issues and PRs, reply in review threads and close Pack issues. The connection test reads the tracker.',
  },
  'github.repository': {
    name: 'GitHub Actions and files',
    icon: GitPullRequest,
    label: '',
    placeholder: '',
    description: 'Read workflow definitions, run history, deployment environments and Actions settings using the GitHub account connected to this Mac.',
  },
  'github.pull_request': {
    name: 'GitHub pull requests',
    icon: GitPullRequest,
    label: '',
    placeholder: '',
    description:
      'Agents can prepare changes, run checks and open a pull request on their own branch. The Pack homebase supplies the repository. Test connection inspects the default branch.',
  },
  'github.issues': {
    name: 'GitHub',
    icon: GitPullRequest,
    label: '',
    placeholder: '',
    description:
      'Read issues and pull requests through gh using the Git remote in this Pack’s homebase.',
  },
} as const

export function PackIntegrations({
  pack,
  agents,
}: {
  pack: string
  agents: Row[]
}) {
  const [list, setList] = useState<Row[]>([])
  const [error, setError] = useState('')
  const [retry, reload] = useState(0)
  useEffect(() => {
    let live = true
    api
      .command('toolkitIntegrations', { pack })
      .then((v) => {
        if (live) {
          setList(v)
          setError('')
        }
      })
      .catch(() => {
        if (live) setError('Could not load Pack integrations.')
      })
    return () => {
      live = false
    }
  }, [pack, retry])
  return (
    <section
      className="pack-management-card pack-integrations"
      id="kit-integrations"
      aria-label="Pack integrations"
    >
      <header>
        <h2>
          <Plug size={17} /> Integrations
        </h2>
      </header>
      <p>
        Connect once for this Pack. Each agent uses its own tool permissions.
      </p>
      <button type="button" className="button btn-secondary" onClick={async()=>{try{setList(await api.command('toolkitConnectGoogle',{pack}));setError('')}catch(e){setError(String(e).replace(/^.*?Error: (?:Error: )?/,''))}}}>Connect signed-in Google services</button>
      {error && (
        <p role="alert">
          {error} <button onClick={() => reload((v) => v + 1)}>Retry</button>
        </p>
      )}
      {(['GitHub','Google','Sentry','Bird'] as const).map(service=>{
        const group=list.filter(row=>row.tool.startsWith(({GitHub:'github.',Google:'gog.',Sentry:'sentry.',Bird:'bird.'})[service]))
        if(!group.length)return null
        const rows=group.map(row=><IntegrationRow key={pack+row.tool} pack={pack} agents={agents} row={row} update={setList}/>)
        if(group.length===1) return rows
        return <details className="integration-family" key={service}><summary>{service}<small>{group.length} tools</small><ChevronDown size={14}/></summary>{rows}</details>
      })}
      <Connections pack={pack} />
    </section>
  )
}
function Connections({ pack }: { pack: string }) {
  const [rows, setRows] = useState<Row[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const run = async (action: string, args: Row = {}) => {
    setBusy(true)
    try {
      setRows(await api.command(action, { pack, ...args }))
      setError('')
    } catch {
      setError('Could not update connected services.')
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => void run('toolkitConnections'), [pack])
  const states: Record<string, string> = { connected: 'Connected', needs_sign_in: 'Needs sign-in', signing_in: 'Waiting for sign-in' }
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {rows.map((row) => (
        <details className="pack-integration" key={row.id}>
          <summary><Plug size={17} /><strong>{row.name}</strong><small>{states[row.state]}</small><ChevronDown size={14} /></summary>
          <p>{row.host} · {row.tools} {row.tools === 1 ? 'tool' : 'tools'}. Agents ask before changing anything, except with tools you always allow.</p>
          {row.allowed.map((tool: string) => (
            <p key={tool}>Always allowed: {tool}{' '}
              <Button type="button" variant="outline" disabled={busy} onClick={() => void run('toolkitDisallow', { id: row.id, tool })}>Ask me again</Button>
            </p>
          ))}
          <div className="integration-actions">
            <Button type="button" variant="outline" disabled={busy} onClick={() => void run('toolkitDisconnect', { id: row.id })}>Disconnect</Button>
          </div>
        </details>
      ))}
    </>
  )
}
function IntegrationRow({
  pack,
  agents,
  row,
  update,
}: {
  pack: string
  agents: Row[]
  row: Row
  update: (list: Row[]) => void
}) {
  const entry = entries[row.tool as keyof typeof entries]
  const [target, setTarget] = useState(row.target)
  const [member, setMember] = useState(agents[0]?.id ?? '')
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [problem, setProblem] = useState(false)
  const current = agents.some((a) => a.id === member) ? member : agents[0]?.id
  const connected = row.configured && row.enabled
  const changed = target.trim() !== row.target
  const status = !row.enabled
    ? 'Disabled'
    : !row.configured
      ? 'Add'
      : !row.installed
        ? 'Install CLI'
        : row.health === 'ok'
          ? (['github.issue_update', 'github.create_issue'].includes(row.tool) && row.detail?.includes('tracker available')) || row.tool === 'github.pull_request' &&
            !row.detail?.startsWith('Pull request ·')
            ? 'Read verified'
            : 'Verified'
          : row.health === 'failed' || row.health === 'setup_required'
            ? 'Needs attention'
            : row.tool === 'github.issue_update' ? 'Signed-in account'
          : row.tool.startsWith('github.')
              ? 'From homebase'
              : 'Configured'
  async function run(action: 'save' | 'test' | 'remove') {
    if (busy) return
    setBusy(action)
    setMessage('')
    setProblem(false)
    try {
      if (action !== 'test') {
        const list = await api.command('toolkitConfigureIntegration', {
          pack,
          tool: row.tool,
          target,
          remove: action === 'remove',
        })
        update(list)
        setTarget(list.find((r: Row) => r.tool === row.tool)?.target ?? '')
      }
      if (action !== 'remove' && current) {
        const result = await api.command('toolkitTest', {
          pack,
          member: current,
          tool: row.tool,
          input: {},
        })
        setProblem(result.outcome !== 'ok')
        setMessage(
          result.outcome !== 'ok'
            ? result.summary
            : row.tool === 'github.pull_request'
              ? 'Read ' +
                result.data.repository +
                ' at ' +
                result.data.base +
                '. Publishing uses the same gh account.'
              : row.tool === 'github.create_issue' ? 'GitHub Issues is enabled for ' + result.data.repository + '. A filing is confirmed when GitHub returns an issue number.'
              : row.tool === 'github.issue_update' ? 'Issue tracker available. Comments, PR replies and issue closures use the signed-in GitHub account.'
              : row.tool === 'github.repository'
                ? result.data.repository + ' · ' + result.data.items.length + ' workflows on the first page.'
              : row.tool === 'github.issues'
                ? 'Verified ' +
                  result.data.repository +
                  ' · ' +
                  result.data.issues.length +
                  ' issues returned.'
                : result.data.provider +
                  ' verified · ' +
                  result.data.scope +
                  ' · ' +
                  result.data.items.length +
                  ' results.',
        )
        update(await api.command('toolkitIntegrations', { pack }))
      } else
        setMessage(
          action === 'remove'
            ? 'Disconnected.'
            : 'Saved. Add an agent to test its access.',
        )
    } catch (e) {
      setProblem(true)
      setMessage(String(e instanceof Error ? e.message : e))
    } finally {
      setBusy('')
    }
  }
  return (
    <details className="pack-integration">
      <summary>
        <entry.icon size={17} />
        <strong>{entry.name}</strong>
        <small>{status}</small>
        <ChevronDown size={14} />
      </summary>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void run(!connected || changed ? 'save' : 'test')
        }}
      >
        <p>{entry.description}</p>
        {entry.label && (
          <label>
            {entry.label}
            <input
              required
              value={target}
              placeholder={entry.placeholder}
              onChange={(e) => {
                setTarget(e.target.value)
                setMessage('')
              }}
              autoCapitalize="off"
              spellCheck={false}
              disabled={!!busy}
            />
          </label>
        )}
        {row.provider && <small>Installed provider · {row.provider}</small>}
        {!row.installed && (
          <small>
            Install{' '}
            {row.tool.startsWith('gog.')
              ? 'gogcli'
              : row.tool === 'bird.posts'
                ? 'Bird or Birdclaw'
                : 'GitHub CLI'}{' '}
            on this Mac to run this tool.
          </small>
        )}
        {agents.length > 0 && (
          <label>
            Test as agent
            <select
              value={current}
              onChange={(e) => {
                setMember(e.target.value)
                setMessage('')
              }}
              disabled={!!busy}
            >
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="integration-actions">
          <Button
            type="submit"
            disabled={!!busy || (connected && !changed && !current)}
          >
            {busy === 'test'
              ? 'Testing…'
              : busy === 'save'
                ? 'Connecting…'
                : connected && !changed
                  ? 'Test connection'
                  : current
                    ? 'Connect & test'
                    : 'Connect'}
          </Button>
          {connected && (
            <button
              type="button"
              disabled={!!busy}
              onClick={() => void run('remove')}
            >
              Disconnect
            </button>
          )}
        </div>
        {(message || row.detail) && (
          <p
            className={
              problem || (!message && row.health !== 'ok') ? 'failure' : ''
            }
            role="status"
          >
            {message || row.detail}
          </p>
        )}
      </form>
    </details>
  )
}
