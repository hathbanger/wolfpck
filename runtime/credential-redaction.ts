export function scrub(s: string) {
  return redactCredentials(s, false)
}

export function scrubSource(s: string) {
  return redactCredentials(s, true)
}

const placeholder = String.raw`(?:<[a-z][a-z _-]*>|\$\{[a-z_$][\w$.]*\})(?![\w-])`
const bearerMention = String.raw`['"](?:[\s,;)}\]]|$|\+\s*[a-z_$])|(?:tokens?|auth|authentication|headers?|schemes?|credentials?)(?![\w=/+-]|\.\w)|${placeholder}`
const bearer = new RegExp(
  String.raw`\b(?:Bearer\s+(?!${bearerMention})\S+|(?:ctx7sk-|sk-|gh[pousr]_|github_pat_|npm_|sntry[uso]_|AKIA|xox[baprs]-)[A-Za-z0-9_-]{10,})`,
  'gi',
)
// Authorization text that names the header or its scheme but holds no value:
// 'Bearer ' + token, Bearer <token>, or the bare header name in backticks.
const emptyAuthorization = new RegExp(
  '^(?:' +
    [
      String.raw`(["'])(?:Bearer|Basic) \1(?=\s*(?:[,;)}\]]|$|\+\s*[a-z_$]))`,
      '`?Bearer\\s+' + placeholder,
      '`(?=[\\s.,;)]|$)(?!\\W*(?:(?:basic|bearer|digest|token|apikey)\\b|\\S*\\d|\\S{16,}))',
    ].join('|') +
    ')',
  'i',
)

function redactCredentials(s: string, preserveLines: boolean) {
  const redact = (match: string) => '[redacted]' + (preserveLines ? match.replace(/[^\n]/g, '') : '')
  return s
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g, redact)
    .replace(bearer, redact)
    .replace(
      // Starting only where a word starts keeps this linear on a long unbroken string, such as encoded image data.
      /(["']?(?<![\w-])[\w-]*(?:password|secret|api[_-]?key|access[_-]?token|credential|authorization)["']?\s*[:=]\s*)(["'][^"'\n]+["']|[^,\s;]+)/gi,
      (match, name: string, _value: string, at: number, text: string) =>
        /authorization["']?\s*[:=]\s*$/i.test(name) && emptyAuthorization.test(text.slice(at + name.length, at + name.length + 400))
          ? match
          : name + '[redacted]',
    )
}
