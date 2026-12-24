import { githubItemLink } from '../../runtime/toolkit/evidence-url.ts'

export type IssueDescription = { url: string; body: string } | { url: string; unavailable: true }

type Command = (name: 'issueRemote' | 'repositoryIssueDetail', args: Record<string, unknown>) => Promise<any>

// The item record only carries a short summary. Read the whole description through
// the same commands as the Issues page, which serve the homebase repository only.
export async function readIssueDescription(pack: string, url: string, command: Command): Promise<IssueDescription> {
  const unavailable = { url, unavailable: true as const }
  try {
    const item = githubItemLink(url)
    const remote = await command('issueRemote', { pack })
    if (!item || remote?.repository?.toLowerCase() !== item.repo) return unavailable
    const issue = await command('repositoryIssueDetail', {
      pack,
      repository: remote.repository,
      number: item.number,
    })
    if (typeof issue?.body !== 'string') return unavailable
    // Hidden markers alone are not a description.
    const visible = issue.body.replace(/<!--[\s\S]*?(?:-->|$)/g, '').trim()
    return { url, body: visible ? issue.body : '' }
  } catch {
    return unavailable
  }
}
