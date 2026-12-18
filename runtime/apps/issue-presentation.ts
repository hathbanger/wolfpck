import { fromMarkdown } from 'mdast-util-from-markdown'
import type { Nodes } from 'mdast'

function plain(node: Nodes): string {
  if (
    node.type === 'text' ||
    node.type === 'inlineCode' ||
    node.type === 'code'
  )
    return node.value
  if (node.type === 'break') return ' '
  if ('children' in node)
    return node.children
      .map(plain)
      .join(['list', 'listItem', 'blockquote'].includes(node.type) ? ' ' : '')
  return ''
}

// Some review bots publish the finding, severity and fix in separate HTML blocks.
// Read those boundaries before GitHub's plain-text rendering joins them together.
export function reviewExcerpt(markdown: string, fallback: string) {
  const body = markdown.slice(0, 12000).replace(/<!--[\s\S]*?(?:-->|$)/g, '')
  const firstDetails = body.search(/<details\b/i)
  const lead = firstDetails < 0 ? body : body.slice(0, firstDetails)
  const severity =
    /<sub>\s*Severity:\s*(low|medium|high|critical|info)\s*<\/sub>/i.exec(lead)
  const fix = Array.from(
    body.matchAll(
      /<summary\b[^>]*>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/gi,
    ),
  ).find(([, heading]) =>
    /^suggested fix$/i.test(heading.replace(/<[^>]+>/g, '').trim()),
  )
  const asText = (source: string) =>
    fromMarkdown(source.replace(/<br\s*\/?\s*>/gi, '\n\n'))
      .children.map(plain)
      .filter(Boolean)
      .join('\n\n')
      .trim()
  const bounded = (source: string) =>
    source.length <= 720
      ? source
      : source
          .slice(0, 718)
          .replace(/\s+\S*$/, '')
          .trimEnd() + '…'
  const excerpt = asText(severity ? lead.replace(severity[0], '') : lead)
  return {
    excerpt: bounded(excerpt || fallback.trim()),
    ...(severity && { severity: severity[1].toLowerCase() }),
    ...(fix && { suggestion: bounded(asText(fix[2])) }),
  }
}

export function issueEvidence(raw: string, legacyExcerpt = false) {
  const project = /<!--\s*sentry-case\s+([\w.-]+):\d+:[\w.-]+\s*-->/i.exec(
    raw,
  )?.[1]
  let body = raw
    .slice(0, 6000)
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .trim()
  if (legacyExcerpt && raw.length === 260 && body.includes('\n'))
    body = body.slice(0, body.lastIndexOf('\n'))
  const blocks = fromMarkdown(body)
    .children.filter((node) => node.type !== 'html')
    .map((node) => ({
      node,
      type: node.type,
      text: plain(node).replace(/\s+/g, ' ').trim(),
    }))
  const levelHeading = blocks.find(
    (b) => b.type === 'heading' && /^Triage:\s*level\s+\d+\b/i.test(b.text),
  )
  const assessment = levelHeading?.text.match(
    /^Triage:\s*level\s+(\d{1,2})\b(?:\s*\(([^)]+)\))?/i,
  )
  const needsPerson = blocks.some(
    (b) => b.type === 'paragraph' && /^Needs a person\.(?:\s|$)/i.test(b.text),
  )
  const why = blocks.findIndex(
    (b) =>
      ['heading', 'paragraph'].includes(b.type) && /^Why[:?]?$/i.test(b.text),
  )
  const next = why < 0 ? undefined : blocks[why + 1]
  const reasons =
    next?.node.type === 'list'
      ? next.node.children.map((item) => plain(item).trim())
      : next?.type === 'paragraph'
        ? [next.text]
        : []
  const facts = reasons
    .map((reason) => reason.replace(/^(?:level|raised)\s+\d+:\s*/i, '').trim())
    .filter(Boolean)
  const impact = facts
    .map((fact) =>
      /^(\d{1,9}) (?:people|users|person|user) affected\.?$/i.exec(fact),
    )
    .find(Boolean)
  const affected = impact ? Number(impact[1]) : undefined
  const first = blocks.find(
    (b) =>
      ['list', 'paragraph'].includes(b.type) &&
      b.text &&
      !/^(Needs a person\.|Why[:?]?$)/i.test(b.text),
  )
  const summary = facts.length ? facts.join(' · ') : first?.text || ''
  return {
    project,
    affected,
    level: assessment ? Number(assessment[1]) : undefined,
    needsPerson,
    reason: assessment?.[2],
    summary:
      summary.length > 270
        ? summary.slice(0, 267).replace(/\s+\S*$/, '') + '…'
        : summary,
  }
}

type Issue = {
  id: string
  title: string
  source: string
  detail?: string
  label?: string
  assessment?: ReturnType<typeof issueEvidence>
}
export function presentIssue(r: Issue) {
  const evidence = r.assessment ?? issueEvidence(r.detail || '', true)
  const wrapper =
    (r.source === 'GitHub' &&
      /^Sentry\s+\[([^/\]]+)\/([^\]]+)\]:\s*(.+)$/i.exec(r.title)) ||
    undefined
  const sentryId =
    wrapper || r.source === 'Sentry'
      ? /\b([A-Z][A-Z\d_]*(?:-[A-Z\d_]+)+)\s*(?:·|$)/.exec(r.title)?.[1]
      : undefined
  const sentryFields =
    r.source === 'Sentry' ? (r.detail || '').split(' · ') : []
  const timestamp = sentryFields.at(-1)
  const observed =
    timestamp &&
    /^\d{4}-\d\d-\d\dT/.test(timestamp) &&
    Number.isFinite(Date.parse(timestamp))
  const project =
    evidence.project || wrapper?.[1] || (observed ? sentryFields[0] : '')
  const subject = wrapper
    ? wrapper[3].replace(/\s+—\s+[A-Z][\w-]*-[A-Z0-9]+$/, '').trim()
    : r.source === 'Sentry'
      ? r.title.replace(/^[A-Z][\w-]*-[A-Z0-9]+\s*·\s*/, '').trim()
      : r.title
  // A provider's named signal groups related reports. Generic exceptions need their full message.
  const candidate =
    (wrapper || r.source === 'Sentry') && project
      ? /^(\w+?)(?=\s+on\s|:|$)/.exec(subject)?.[1]
      : undefined
  const signature =
    candidate &&
    !/^(?:error|exception|typeerror|runtimeerror|unknown|unhandledrejection)$/i.test(
      candidate,
    )
      ? candidate
      : undefined
  const names: Record<string, string> = {
    SignInFailure: 'Sign-in failure',
    ConsoleFailure: 'Console failure',
  }
  const label = signature
    ? Object.hasOwn(names, signature)
      ? names[signature]
      : signature.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2')
    : subject
  return {
    ...evidence,
    summary: observed ? '' : evidence.summary,
    project,
    environment: wrapper?.[2] ?? '',
    sourceState: observed ? sentryFields[1] : undefined,
    lastSeen: observed ? timestamp : undefined,
    signal: label.charAt(0).toUpperCase() + label.slice(1),
    subject,
    key: signature ? JSON.stringify([project.toLowerCase(), signature]) : r.id,
    reference: r.source === 'Sentry' && sentryId ? sentryId : r.label,
    sentryId,
  }
}
