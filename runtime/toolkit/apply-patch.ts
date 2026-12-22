export class PatchFormatError extends Error {
  readonly hint?: string
  constructor(message: string, hint?: string) {
    super(message)
    this.hint = hint
  }
}

type Read = (path: string) => Promise<string | null>
type Hunk = { lines: string[]; anchor?: string; start?: number; end?: boolean }

const safePath = (path: string) => {
  const clean = path.trim()
  if (!clean || clean.startsWith('/') || clean.split('/').some(part => part === '..' || part === '.git'))
    throw new PatchFormatError(`The patch path ${JSON.stringify(clean)} must be relative to the homebase.`)
  return clean
}

const range = (start: number, count: number) => `${count ? start : Math.max(0, start - 1)},${count}`
const unterminated = '\\ No newline at end of file'
const plain = (line: string) => line.trimEnd()
  .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
  .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
  .replace(/[\u2010-\u2015\u2212]/g, '-')
  .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, ' ')
const comparisons = [(line: string) => line, (line: string) => line.trimEnd(), plain]

function findBlocks(lines: string[], block: string[], from: number) {
  for (const shape of comparisons) {
    const wanted = block.map(shape)
    const found: number[] = []
    for (let i = from; i + block.length <= lines.length; i++)
      if (wanted.every((line, j) => shape(lines[i + j]) === line)) found.push(i)
    if (found.length) return found
  }
  return []
}

const hintLines = 14
const hintWidth = 160

// Lines vote for where the block starts, so one changed line still points at the right place.
function closestLines(file: string[], old: string[], replacement: string[]) {
  if (replacement.join('').trim().length >= 20 && findBlocks(file, replacement, 0).length)
    return 'The new lines are already in the file, so this edit may already be applied.'
  const key = (line: string) => plain(line).replace(/\s+/g, ' ').trim()
  const distinct = (line: string) => /[\p{L}\p{N}]/u.test(line)
  const places = new Map<string, number[]>()
  file.forEach((line, i) => {
    const value = key(line)
    if (distinct(value)) places.set(value, [...(places.get(value) ?? []), i])
  })
  const votes = new Map<number, number>()
  let wanted = 0
  old.forEach((line, offset) => {
    const value = key(line)
    if (!distinct(value)) return
    wanted++
    for (const i of places.get(value) ?? []) votes.set(i - offset, (votes.get(i - offset) ?? 0) + 1)
  })
  const [start, count] = [...votes].reduce((best, vote) => vote[1] > best[1] ? vote : best, [0, 0])
  if (!count || count * 2 < wanted) return
  const from = Math.max(0, start)
  return ['The closest lines in the file now:', ...file.slice(from, Math.min(start + old.length, from + hintLines))
    .map((line, i) => `${from + i + 1}: ${line.length > hintWidth ? line.slice(0, hintWidth) + '…' : line}`)].join('\n')
}

function placeHunks(path: string, current: string, hunks: Hunk[]) {
  const terminated = current.endsWith('\n')
  const file = !current ? [] : terminated ? current.slice(0, -1).split('\n') : current.split('\n')
  const carriage = current.includes('\r\n') ? '\r' : ''
  const edits: string[] = []
  let read = 0, n = 0
  for (const hunk of hunks.filter(h => h.lines.some(line => line.startsWith('+') || line.startsWith('-')))) {
    n++
    const lines = hunk.lines.map(line => line === '' ? ' ' : line)
    if (lines.some(line => !/^[ +-]/.test(line))) throw new PatchFormatError(`Hunk ${n} in ${path} has a line without a space, + or - prefix.`)
    const old = lines.filter(line => !line.startsWith('+')).map(line => line.slice(1))
    let at = file.length
    if (old.length) {
      const anchor = hunk.anchor ? file.findIndex((line, i) => i >= read && plain(line).trim() === plain(hunk.anchor!).trim()) : -1
      const anywhere = findBlocks(file, old, read)
      const after = anchor < 0 ? [] : anywhere.filter(i => i >= anchor)
      const exact = anywhere.find(i => hunk.end ? i + old.length === file.length : i + 1 === hunk.start)
      if (!anywhere.length)
        throw new PatchFormatError(`Hunk ${n} in ${path} does not match the current file. Read the file again and include its exact surrounding lines.`,
          closestLines(file, old, lines.filter(line => !line.startsWith('-')).map(line => line.slice(1))))
      if (exact === undefined && !after.length && anywhere.length > 1)
        throw new PatchFormatError(`Hunk ${n} in ${path} matches ${anywhere.length} places. Include more surrounding lines so it matches one.`,
          'Matching lines start at ' + anywhere.slice(0, 8).join(', ').replace(/\d+/g, i => String(+i + 1)) + '.')
      at = exact ?? after[0] ?? anywhere[0]
    }
    while (read < at) edits.push(' ' + file[read++])
    for (const line of lines) {
      if (line.startsWith('+')) edits.push('+' + line.slice(1).replace(/\r$/, '') + carriage)
      else edits.push(line[0] + file[read++])
    }
  }
  if (!n) return []
  while (read < file.length) edits.push(' ' + file[read++])
  // Git marks a missing final newline on the last line, so adding lines after it rewrites that line.
  if (!terminated && file.length) {
    const last = edits.findLastIndex(line => !line.startsWith('+'))
    if (edits[last].startsWith(' ') && last < edits.length - 1)
      edits.splice(last, 1, '-' + edits[last].slice(1), unterminated, '+' + edits[last].slice(1))
    else edits.splice(last + 1, 0, unterminated)
  }
  return writeHunks(edits)
}

const context = 3

function writeHunks(edits: string[]) {
  const changed = edits.flatMap((line, i) => /^[+-]/.test(line) ? [i] : [])
  const out: string[] = []
  let before = 0, after = 0, done = 0
  const count = (lines: string[]) => {
    const removed = lines.filter(line => /^[ -]/.test(line)).length
    const added = lines.filter(line => /^[ +]/.test(line)).length
    return [removed, added]
  }
  for (let c = 0; c < changed.length; c++) {
    const first = Math.max(done, changed[c] - context)
    while (c + 1 < changed.length && changed[c + 1] - changed[c] <= context * 2) c++
    let end = Math.min(edits.length, changed[c] + context + 1)
    if (edits[end] === unterminated) end++
    const [skippedOld, skippedNew] = count(edits.slice(done, first))
    before += skippedOld
    after += skippedNew
    const body = edits.slice(first, end)
    const [removed, added] = count(body)
    out.push(`@@ -${range(before + 1, removed)} +${range(after + 1, added)} @@`, ...body)
    before += removed
    after += added
    done = end
  }
  return out
}

export function isApplyPatch(patch: string) {
  return /^\s*\*\*\* Begin Patch\b/.test(patch)
}

export async function applyPatchToUnifiedDiff(patch: string, read: Read) {
  const input = patch.replace(/\r\n/g, '\n').split('\n')
  let i = input.findIndex(line => line.trim() === '*** Begin Patch')
  const end = input.findIndex(line => line.trim() === '*** End Patch')
  if (i < 0 || end < i) throw new PatchFormatError('The patch needs *** Begin Patch and *** End Patch lines.')
  const out: string[] = []
  i++
  while (i < end) {
    const header = input[i]
    const add = /^\*\*\* Add File: (.+)$/.exec(header)
    const del = /^\*\*\* Delete File: (.+)$/.exec(header)
    const upd = /^\*\*\* Update File: (.+)$/.exec(header)
    if (!add && !del && !upd) {
      if (!header.trim()) { i++; continue }
      throw new PatchFormatError(`Unexpected patch line ${i + 1}: ${JSON.stringify(header.slice(0, 80))}. Start each file with *** Add File, *** Update File or *** Delete File.`)
    }
    i++
    const body: string[] = []
    while (i < end && !/^\*\*\* (Add|Delete|Update) File: /.test(input[i])) body.push(input[i++])
    if (add) {
      const path = safePath(add[1])
      if (await read(path) !== null) throw new PatchFormatError(`${path} already exists. Use *** Update File to change it.`)
      const lines = body.filter(line => line !== '*** End of File')
      if (lines.some(line => !line.startsWith('+'))) throw new PatchFormatError(`Every line added to ${path} must start with +.`)
      out.push(`diff --git a/${path} b/${path}`, 'new file mode 100644', '--- /dev/null', `+++ b/${path}`, `@@ -0,0 +${range(1, lines.length)} @@`, ...lines)
      continue
    }
    if (del) {
      const path = safePath(del[1])
      const current = await read(path)
      if (current === null) throw new PatchFormatError(`${path} does not exist.`)
      const lines = current.endsWith('\n') ? current.slice(0, -1).split('\n') : current.split('\n')
      out.push(`diff --git a/${path} b/${path}`, 'deleted file mode 100644', `--- a/${path}`, '+++ /dev/null', `@@ -${range(1, lines.length)} +0,0 @@`, ...lines.map(line => '-' + line))
      if (!current.endsWith('\n')) out.push(unterminated)
      continue
    }
    const path = safePath(upd![1])
    const current = await read(path)
    if (current === null) throw new PatchFormatError(`${path} does not exist. Use *** Add File to create it.`)
    let target = path
    if (body[0]?.startsWith('*** Move to: ')) target = safePath(body.shift()!.slice('*** Move to: '.length))
    const hunks: Hunk[] = []
    for (const line of body) {
      if (line === '*** End of File') {
        if (hunks.length) hunks[hunks.length - 1].end = true
        continue
      }
      if (line.startsWith('@@')) { hunks.push({ lines: [], anchor: line.slice(2).replace(/@@\s*$/, '').trim() }); continue }
      if (!hunks.length) hunks.push({ lines: [] })
      hunks[hunks.length - 1].lines.push(line)
    }
    const placed = placeHunks(path, current, hunks)
    if (!placed.length && target === path) throw new PatchFormatError(`The update for ${path} has no changed lines.`)
    out.push(`diff --git a/${path} b/${target}`)
    if (target !== path) out.push(`rename from ${path}`, `rename to ${target}`)
    if (placed.length) out.push(`--- a/${path}`, `+++ b/${target}`, ...placed)
  }
  if (!out.length) throw new PatchFormatError('The patch has no file changes.')
  return out.join('\n') + '\n'
}

const headerPath = (line: string) => line.slice(4).split('\t')[0].trim()

// Models often miscount lines or drop trailing spaces. Place each edit by its text, then let git apply the exact result.
export async function alignUnifiedDiff(diff: string, read: Read) {
  if (/^(GIT binary patch|Binary files |(---|\+\+\+) ")/m.test(diff)) return diff
  const input = diff.replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n')
  const opensFile = (i: number) => input[i]?.startsWith('--- ') && input[i + 1]?.startsWith('+++ ')
  const out: string[] = []
  let i = 0
  while (i < input.length) {
    if (!opensFile(i)) { out.push(input[i++]); continue }
    const from = headerPath(input[i]), to = headerPath(input[i + 1])
    const header = i
    i += 2
    const first = i
    const hunks: Hunk[] = []
    while (i < input.length && !input[i].startsWith('diff --git ') && !opensFile(i)) {
      const at = /^@@+(?: -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@)?(.*)$/.exec(input[i])
      if (at) hunks.push({ lines: [], ...(at[1] ? { start: +at[1] } : {}), anchor: at[2].replace(/@@\s*$/, '').trim() })
      else if (hunks.length && !input[i].startsWith('\\')) hunks[hunks.length - 1].lines.push(input[i])
      i++
    }
    const git = from.startsWith('a/') && to.startsWith('b/')
    const path = git ? from.slice(2) : from
    const current = from === '/dev/null' || to === '/dev/null' || !hunks.length ? undefined : await read(safePath(path))
    if (current === null) throw new PatchFormatError(`${path} does not exist. To create it, use --- /dev/null.`)
    const editable = current !== undefined && !current.includes('\uFFFD') &&
      hunks.every(hunk => hunk.lines.some(line => !line.startsWith('+')))
    if (!editable) { out.push(...input.slice(header, i)); continue }
    for (const hunk of hunks) while (hunk.lines.at(-1) === '') hunk.lines.pop()
    const placed = placeHunks(path, current!, hunks)
    if (!placed.length) { out.push(...input.slice(header, first)); continue }
    out.push('--- a/' + path, '+++ b/' + (git ? to.slice(2) : safePath(to)), ...placed)
  }
  return out.join('\n') + '\n'
}
