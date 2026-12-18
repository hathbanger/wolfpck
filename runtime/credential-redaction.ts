export function scrub(s: string) {
  return redactCredentials(s, false)
}

export function scrubSource(s: string) {
  return redactCredentials(s, true)
}

function redactCredentials(s: string, preserveLines: boolean) {
  const redact = (match: string) => '[redacted]' + (preserveLines ? match.replace(/[^\n]/g, '') : '')
  return s
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,
      redact,
    )
    // A closing quote in a source literal like 'Bearer ' is not bearer material.
    .replace(
      /\b(?:Bearer\s+(?!['"](?:\s|$))\S+|(?:ctx7sk-|sk-|gh[pousr]_|github_pat_|npm_|sntry[uso]_|AKIA|xox[baprs]-)[A-Za-z0-9_-]{10,})/gi,
      redact,
    )
    .replace(
      /(["']?[\w-]*(?:password|secret|api[_-]?key|access[_-]?token|credential|authorization)["']?\s*[:=]\s*)(["'][^"'\n]+["']|[^,\s;]+)/gi,
      '$1[redacted]',
    )
}
