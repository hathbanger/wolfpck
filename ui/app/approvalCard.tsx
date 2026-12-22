import type { Row } from '../cards'
import { CodingResult } from '../CodingTools'
import { Button } from '../Button'
import { DocumentReview } from '../DocumentReview'
import { sourceName } from '../ModelPicker'
import type { ShellState } from './useShell'
import type { ActionsState } from './useActions'
import type { NavigationState } from './useNavigation'

export function approvalCard({
  shell,
  navigation,
  actions,
  e,
}: {
  shell: ShellState
  navigation: NavigationState
  actions: ActionsState
  e: Row
}) {
  const { data, pack, member } = shell
  const { goWorkspace } = navigation
  const { act } = actions

  const o = data?.operations.find((x: Row) => x.id === e.body.id)
  if (!o) return null
  if (o.kind === 'coding.edit')
    return <CodingResult pack={pack} member={e.author} id={o.id} label={'Review proposed edit to ' + o.args.path} />
  if (o.kind === 'team.assignment') {
    const name = member(o.args.member)?.name ?? 'Teammate'
    const pending = o.state === 'pending'
    const approved = o.state === 'completed'
    const saved = o.args.decision === 'rule'
    const decide = (decision: string) => act('approve', { id: o.id, decision })
    return (
      <section className="card assignment-approval" aria-label="Background assignment approval">
        <span className="eyebrow">
          {pending
            ? 'Approval requested'
            : approved
              ? saved
                ? 'Allowed by your rule'
                : 'Approved'
              : o.state === 'denied'
                ? 'Denied'
                : 'Approval closed'}
        </span>
        <h3>
          {pending
            ? 'Start background work with ' + name
            : approved
              ? 'Assignment queued for ' + name
              : 'Background assignment for ' + name}
        </h3>
        <p>{o.args.question}</p>
        <details>
          <summary>Assignment details</summary>
          <p>{o.args.criteria}</p>
          {o.args.homebase && (
            <p>
              Workspace <code>{o.args.homebase}</code>
            </p>
          )}
          <p>A saved rule applies to the same teammate, workspace, and exact assignment.</p>
        </details>
        {pending && (
          <div className="assignment-approval-actions">
            <Button variant="default" onClick={() => decide('once')}>
              Allow once
            </Button>
            <Button onClick={() => decide('always')}>Always allow this assignment</Button>
            <Button onClick={() => decide('deny')}>Deny</Button>
          </div>
        )}
        {o.args.child && <Button onClick={() => goWorkspace('Tasks', o.args.child)}>View assignment</Button>}
        {o.args.rule && <Button onClick={() => decide('forget')}>Remove saved rule</Button>}
      </section>
    )
  }
  if (o?.kind === 'note.edit')
    return (
      <DocumentReview
        operation={o}
        pack={pack}
        thread={e.thread}
        act={act}
        openNote={(id) => {
          goWorkspace('Knowledge', id)
        }}
      />
    )
  return (
    <section className="card">
      <span className="eyebrow">Action approval · {o.state}</span>
      <h3>{o.kind === 'note.create' ? 'Create shared note' : 'Allow credential use'}</h3>
      {o.kind === 'grant.use' ? (
        <p>
          Allow {member(o.args.member)?.name ?? member(e.author)?.name ?? 'Agent'} in {data?.pack.name} to use this
          credential for {o.args.authority} with {sourceName(o.args.destination)} on this Mac.
        </p>
      ) : (
        <pre>{JSON.stringify(o.args, null, 2)}</pre>
      )}
      {o.state === 'pending' && (
        <>
          <p className="handoff-next">
            <strong>After approval</strong>
            <br />
            {o.kind === 'note.create'
              ? 'Create the shared note and resume the assignment.'
              : 'Resume the assignment with permission for the credential use shown here.'}
          </p>
          <Button variant="default" onClick={() => act('approve', { id: o.id, allow: true })}>
            Approve exact action
          </Button>{' '}
          <Button onClick={() => act('approve', { id: o.id, allow: false })}>Deny</Button>
        </>
      )}
    </section>
  )
}
