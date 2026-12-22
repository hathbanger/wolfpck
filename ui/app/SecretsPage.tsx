import { Button } from '../Button'
import { commandCenterPack } from '../../runtime/command-center-id'
import { type Row, api } from '../cards'
import type { ActionsState } from './useActions'
import type { ShellState } from './useShell'
import type { OverlaysState } from './useOverlays'

export function SecretsPage({
  shell,
  overlays,
  actions,
}: {
  shell: ShellState
  overlays: OverlaysState
  actions: ActionsState
}) {
  const { pack, data, member } = shell
  const { keyChecks, setKeyChecks } = overlays
  const { openVault, act } = actions
  return (
    <>
      <section className="card">
        <h3>Personal vaults</h3>
        <p>Save cards, phone numbers, addresses and other secrets behind your Mac’s biometric lock.</p>
        <div className="env-actions">
          <Button onClick={() => void openVault('global')}>Open global secrets</Button>
          {pack !== commandCenterPack && (
            <Button onClick={() => void openVault('pack')}>Open {data?.pack.name} secrets</Button>
          )}
        </div>
      </section>
      <h3>Agent credentials</h3>
      {!data?.grants.length && <p>Request a credential from an agent’s conversation.</p>}
      {data?.grants.map((g: Row) => (
        <section className="card" key={g.ref}>
          <h3>{g.scope}</h3>
          <p>
            {member(g.member)?.name} · {g.enabled ? 'Authorized' : 'No standing grant'}
          </p>
          {!!g.enabled && ['openai', 'anthropic', 'openrouter', 'vercel-token-pass'].includes(g.scope) && (
            <div className="env-actions">
              <Button
                disabled={keyChecks[g.ref] === 'Checking…'}
                onClick={async () => {
                  setKeyChecks((x) => ({
                    ...x,
                    [g.ref]: 'Checking…',
                  }))
                  try {
                    const result = await api.checkSavedKey(pack, g.ref)
                    setKeyChecks((x) => ({ ...x, [g.ref]: result }))
                  } catch {
                    setKeyChecks((x) => ({
                      ...x,
                      [g.ref]: 'Couldn’t verify',
                    }))
                  }
                }}
              >
                Check with provider
              </Button>
              <small role="status">{keyChecks[g.ref]}</small>
            </div>
          )}
          {!!g.enabled && <Button onClick={() => act('revoke', { id: g.ref })}>Revoke</Button>}
        </section>
      ))}
    </>
  )
}
