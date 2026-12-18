export class PatchFormatError extends Error {}

type Read = (path: string) => Promise<string | null>

const safePath = (path: string) => {
  const clean = path.trim()
  if (!clean || clean.startsWith('/') || clean.split('/').some(part => part === '..' || part === '.git'))
    throw new PatchFormatError(`The patch path ${JSON.stringify(clean)} must be relative to the homebase.`)
  return clean
}

const range = (start: number, count: number) => `${count ? start : Math.max(0, start - 1)},${count}`

function findBlock(lines: string[], block: string[], from: number) {
  if (!block.length) return from
  for (let i = from; i + block.length <= lines.length; i++)
    if (block.every((line, j) => lines[i + j] === line)) return i
  for (let i = from; i + block.length <= lines.length; i++)
    if (block.every((line, j) => lines[i + j].trimEnd() === line.trimEnd())) return i
  return -1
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
      if (!current.endsWith('\n')) out.push('\\ No newline at end of file')
      continue
    }
    const path = safePath(upd![1])
    const current = await read(path)
    if (current === null) throw new PatchFormatError(`${path} does not exist. Use *** Add File to create it.`)
    let target = path
    if (body[0]?.startsWith('*** Move to: ')) target = safePath(body.shift()!.slice('*** Move to: '.length))
    const file = current.endsWith('\n') ? current.slice(0, -1).split('\n') : current.split('\n')
    const hunks: string[][] = []
    for (const line of body) {
      if (line === '*** End of File') continue
      if (line.startsWith('@@')) { hunks.push([]); continue }
      if (!hunks.length) hunks.push([])
      hunks[hunks.length - 1].push(line)
    }
    out.push(`diff --git a/${path} b/${target}`)
    if (target !== path) out.push(`rename from ${path}`, `rename to ${target}`)
    out.push(`--- a/${path}`, `+++ b/${target}`)
    let cursor = 0, shift = 0, n = 0
    for (const hunk of hunks.filter(h => h.some(line => line.startsWith('+') || line.startsWith('-')))) {
      n++
      const lines = hunk.map(line => line === '' ? ' ' : line)
      if (lines.some(line => !/^[ +-]/.test(line))) throw new PatchFormatError(`Hunk ${n} in ${path} has a line without a space, + or - prefix.`)
      const old = lines.filter(line => !line.startsWith('+')).map(line => line.slice(1))
      const added = lines.filter(line => !line.startsWith('-')).length
      const at = old.length ? findBlock(file, old, cursor) : file.length
      if (at < 0) throw new PatchFormatError(`Hunk ${n} in ${path} does not match the current file. Read the file again and include its exact surrounding lines.`)
      out.push(`@@ -${range(at + 1, old.length)} +${range(at + 1 + shift, added)} @@`, ...lines)
      cursor = at + old.length
      shift += added - old.length
    }
    if (!n && target === path) throw new PatchFormatError(`The update for ${path} has no changed lines.`)
  }
  if (!out.length) throw new PatchFormatError('The patch has no file changes.')
  return out.join('\n') + '\n'
}
