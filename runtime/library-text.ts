import { scrub } from './credential-redaction.ts'

export const terms = (text: string) =>
  [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].filter(
    (w) =>
      ![
        'the',
        'for',
        'and',
        'how',
        'what',
        'with',
        'does',
        'that',
        'this',
        'which',
        'from',
        'about',
        'can',
        'you',
        'are',
        'into',
        'through',
        'would',
        'should',
        'then',
        'they',
      ].includes(w),
  )
export function matches(text: string, words: string[]) {
  const body = text.toLowerCase()
  return words.reduce((n, w) => n + Number(body.includes(w)), 0)
}
export function excerpts(raw: string, words: string[]) {
  const blocks = scrub(raw).match(/[\s\S]{1,1200}(?:\n|$)|[\s\S]{1,1200}/g) ?? []
  return blocks
    .map((text, index) => ({ text, index, score: matches(text, words) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 3)
    .sort((a, b) => a.index - b.index)
    .map((b) => b.text)
    .join('\n…\n')
}
