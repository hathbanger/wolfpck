const fold = text => text.toLowerCase().replace(/([a-z0-9])([A-Z])/g, '$1 $2').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
const stop = new Set(['a', 'an', 'and', 'the', 'to', 'of', 'in', 'on', 'is', 'it', 'do', 'i', 'my', 'how', 'can', 'for', 'with', 'what'])

export function terms(query) {
  const all = fold(query).split(/[^a-z0-9.@#/_-]+/).filter(Boolean)
  const useful = all.filter(term => !stop.has(term))
  return useful.length ? useful : all
}

function points(field, term, weight) {
  const at = field.indexOf(term)
  if (at < 0) return 0
  const starts = at === 0 || !/[a-z0-9]/.test(field[at - 1])
  return weight * (field === term ? 3 : starts ? 1.6 : 0.6)
}

export function search(entries, query, limit = 8) {
  const wanted = terms(query)
  if (!wanted.length) return []
  const scored = []
  for (const entry of entries) {
    entry.folded ??= { title: fold(entry.title), page: fold(entry.page), text: fold(entry.text) }
    let score = 0
    let found = 0
    for (const term of wanted) {
      const stem = term.length > 4 ? term.replace(/(ing|ed|es|s)$/, '') : term
      const hit = points(entry.folded.title, stem, 8) + points(entry.folded.page, stem, 3) + points(entry.folded.text, stem, 2)
      if (hit) { found++; score += hit }
    }
    if (!found) continue
    scored.push({ entry, score: score * (found / wanted.length) ** 2 * (entry.kind === 'guide' ? 1.5 : 1) })
  }
  return scored.sort((a, b) => b.score - a.score || a.entry.title.localeCompare(b.entry.title)).slice(0, limit).map(({ entry }) => entry)
}
