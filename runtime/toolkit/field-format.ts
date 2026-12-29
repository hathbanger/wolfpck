// Plain descriptions for formats the host enforces. Models never see the expressions themselves.
export function formatMeaning(rule: { format?: string; pattern?: string }) {
  if (rule.format === 'uuid') return 'UUID'
  const pattern = rule.pattern?.replace(/^\/|\/[a-z]*$/g, '')
  const hex = /^\^\[(?:0-9a-f|a-f0-9|0-9a-fA-F)\]\{(\d+)\}\$$/.exec(pattern ?? '')
  if (hex?.[1] === '40') return '40-character commit SHA'
  if (pattern === '^[0-9a-f]{7,40}$') return 'commit SHA of 7 to 40 characters'
  if (hex) return hex[1] + ' lowercase hex characters'
  if (rule.pattern?.includes('[\\w@-][\\w.@ -]*')) return 'repo-relative path'
  if (pattern && /^\^\[\^(?:\\x00|\\u0000|\\r)/.test(pattern)) return 'text without control characters'
}
