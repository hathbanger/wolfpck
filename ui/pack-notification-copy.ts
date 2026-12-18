import { quoteSnippet } from './reply-preview.ts'

// Keep the first useful outcome; the exact event in chat has the full text.
export function notificationLine(value?: string) {
  for (const line of (value ?? '').split(/\r?\n/u)) {
    if (!line.trim() || /^\s*(?:```|~~~)/u.test(line)) continue
    const words = quoteSnippet(line.replace(/~~.+?~~/gu, ''))
      .replace(/(?:https?:\/\/|www\.)[^\s<>]+/giu, '')
      .replace(/<>|\(\s*\)/gu, '')
      .replace(/\s+([,.;!?])/gu, '$1')
      .replace(/\s{2,}/gu, ' ')
      .trim()
    if (!/[\p{L}\p{N}]/u.test(words)) continue
    if (words.length <= 180) return words
    const boundary = words.lastIndexOf(' ', 180)
    return words.slice(0, boundary >= 120 ? boundary : 180).trimEnd() + '…'
  }
  return ''
}
