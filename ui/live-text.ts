export type Piece = { kind: 'same' | 'added' | 'removed'; text: string }

const words = (text: string) => text.match(/\s*\S+|\s+$/g) ?? []

/** A word or two in common inside a rewritten phrase reads better as part of the old and the new phrase. */
function phrases(pieces: Piece[]): Piece[] {
  const out: Piece[] = []
  let removed = ''
  let added = ''
  const flush = () => {
    if (removed) out.push({ kind: 'removed', text: removed })
    if (added) out.push({ kind: 'added', text: added })
    removed = added = ''
  }
  pieces.forEach((piece, i) => {
    const inside = i > 0 && i < pieces.length - 1 && (removed || added)
    if (piece.kind === 'removed') removed += piece.text
    else if (piece.kind === 'added') added += piece.text
    else if (inside && words(piece.text).length < 3) {
      removed += piece.text
      added += piece.text
    } else {
      flush()
      out.push(piece)
    }
  })
  flush()
  return out
}

/** What changed between two texts, phrase by phrase. */
export function changes(before: string, after: string): Piece[] {
  const a = words(before)
  const b = words(after)
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const x = a.slice(head, a.length - tail)
  const y = b.slice(head, b.length - tail)
  const width = y.length + 1
  const same = new Uint16Array((x.length + 1) * width)
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      same[i * width + j] =
        x[i] === y[j] ? same[(i + 1) * width + j + 1] + 1 : Math.max(same[(i + 1) * width + j], same[i * width + j + 1])
  const pieces: Piece[] = []
  const add = (kind: Piece['kind'], text: string) => {
    if (!text) return
    const last = pieces.at(-1)
    if (last?.kind === kind) last.text += text
    else pieces.push({ kind, text })
  }
  add('same', a.slice(0, head).join(''))
  let i = 0
  let j = 0
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      add('same', x[i++])
      j++
    } else if (i < x.length && (j === y.length || same[(i + 1) * width + j] >= same[i * width + j + 1]))
      add('removed', x[i++])
    else add('added', y[j++])
  }
  add('same', a.slice(a.length - tail).join(''))
  return phrases(pieces)
}

/** One keystroke from the text on screen towards the text it should be, and where the cursor is. */
export function keystroke(shown: string, target: string, size: number) {
  let head = 0
  while (head < shown.length && head < target.length && shown[head] === target[head]) head++
  let tail = 0
  while (
    tail < shown.length - head &&
    tail < target.length - head &&
    shown[shown.length - 1 - tail] === target[target.length - 1 - tail]
  )
    tail++
  const old = shown.length - head - tail
  if (old > 0) {
    const cut = Math.min(old, size)
    const at = shown.length - tail - cut
    return { text: shown.slice(0, at) + shown.slice(at + cut), cursor: at }
  }
  const typed = target.slice(head, Math.min(target.length - tail, head + size))
  return { text: shown.slice(0, head) + typed + shown.slice(head), cursor: head + typed.length }
}
/** Large enough that any rewrite is done in about two seconds. */
export const strokeSize = (from: string, to: string) => Math.max(2, Math.ceil((from.length + to.length) / 150))

/** Long parts that stay the same shrink to their edges, so the change itself is in view. */
export function shorten(text: string, first: boolean, last: boolean, edge = 90) {
  if (text.length <= edge * 2 + 40) return text
  const start = first ? '' : text.slice(0, edge)
  const end = last ? '' : text.slice(-edge)
  return `${start} … ${end}`
}
