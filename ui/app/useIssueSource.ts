import { useIssueRemote } from '../RepositoryIssues'
import type { ShellState } from './useShell'

export function useIssueSource({ shell }: { shell: ShellState }) {
  const { pack, data } = shell
  const issueSource = useIssueRemote(pack, data?.pack.workspace.homebase ?? '')
  return { issueSource }
}

export type IssueSourceState = ReturnType<typeof useIssueSource>
