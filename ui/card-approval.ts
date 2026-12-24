/** A card button sends its proposal code so the tap can only approve that card. The owner does not need to read it. */
export function withoutCardCode(text: string) {
  return text.replace(/^(create den|open (?:it|all \d+) and continue)(?: ·)? [a-f0-9]{8}$/i, '$1')
}
