export type Issue = {
  title: string
  url: string
  rank?: number
  reason?: string
}
type Digest = { issues: Issue[]; pulls: number; limitation: string }

// Older receipts kept three Markdown links. Show exactly what was saved.
export function triageDigest(body: { digest?: Digest; text?: string }) {
  const saved = body.digest
  if (saved && Array.isArray(saved.issues))
    return { ...saved, count: saved.issues.length }
  const text = body.text ?? ''
  const header =
    /^(\d+) newly flagged Sentry issues? (?:has|have) no explicit reference in the (\d+) open PRs? checked\./.exec(
      text,
    )
  if (!header) return
  const issues: Issue[] = []
  for (const line of text.split('\n').filter((line) => line.startsWith('• '))) {
    const link = /^• \[(.*)\]\((https:\/\/[^\s)]+)\)$/.exec(line)
    const title = (link?.[1] ?? line.slice(2)).replace(
      /\\([\\`*_\[\]<>])/g,
      '$1',
    )
    issues.push({
      title: title.length === 145 ? title + '…' : title,
      url: link?.[2] ?? '',
    })
  }
  return {
    issues,
    count: Number(header[1]),
    pulls: Number(header[2]),
    limitation:
      text.match(
        /(?:PR comparison limited to|Sentry returned the 50-issue limit\.)[^\n]*$/,
      )?.[0] ?? '',
  }
}

export { githubHeadline } from '../runtime/github-triage-model.ts'
