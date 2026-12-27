/** The first web link in a message, without the punctuation that ends a sentence. */
export function firstLink(text: string) {
  const prose = text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g, ' ')
  const found = /https:\/\/[^\s<>"'`]+/i.exec(prose)?.[0].replace(/[.,;:!?\])}*_]+$/, '')
  return found && URL.canParse(found) ? found : undefined
}
