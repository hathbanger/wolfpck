import { createHash } from 'node:crypto'
import { remotePathAllowed } from './path-policy.ts'
import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { userInfo } from 'node:os'
import { basename, dirname, extname, resolve, sep } from 'node:path'
import { z } from 'zod'
import type { Pack } from './store.ts'
import { notePackInstructed } from './taught-stops.ts'

const modes = z.enum(['none', 'inline', 'file'])
export type PackWorkspace = {
  homebase: string
  location?: 'none' | 'local' | 'server'
  repository?: string
  instructionMode: z.infer<typeof modes>
  instructionText: string
  instructionFile: string
}
export type RunWorkspace = {
  homebase: string | null
  instructionMode: PackWorkspace['instructionMode']
  instructionFile: string | null
  instructionHash: string | null
}
export class PackSetupError extends Error {}
const limit = 16384
export const workspaceMigration = `
  CREATE TABLE IF NOT EXISTS pack_workspace (
    id INTEGER PRIMARY KEY CHECK(id=1), homebase TEXT NOT NULL DEFAULT '',
    instructionMode TEXT NOT NULL DEFAULT 'none' CHECK(instructionMode IN ('none','inline','file')),
    instructionText TEXT NOT NULL DEFAULT '', instructionFile TEXT NOT NULL DEFAULT ''
  );
  INSERT OR IGNORE INTO pack_workspace(id) VALUES(1);
  PRAGMA user_version=25;
`
export function storedWorkspace(p: Pack): PackWorkspace {
  return p.one(
    'SELECT homebase,instructionMode,instructionText,instructionFile,location,repository FROM pack_workspace WHERE id=1',
  ) as PackWorkspace
}

export function migrateWorkspaceLocation(p: Pack) {
  const columns = new Set(p.rows('PRAGMA table_info(pack_workspace)').map(row => row.name))
  if (!columns.has('location')) p.db.exec(`
    ALTER TABLE pack_workspace ADD COLUMN location TEXT NOT NULL DEFAULT 'none'
      CHECK(location IN ('none','local','server'));
    UPDATE pack_workspace SET location='local' WHERE homebase<>'';
  `)
  if (!columns.has('repository')) p.db.exec("ALTER TABLE pack_workspace ADD COLUMN repository TEXT NOT NULL DEFAULT ''")
  p.db.exec('PRAGMA user_version=76')
}

export function managedHomebase(packsDir: string, id: string) {
  if (!z.uuid().safeParse(id).success) throw new PackSetupError('Invalid Pack workspace.')
  return resolve(dirname(realpathSync(packsDir)), 'workspaces', id)
}

export function storedManagedHomebase(p: Pack): string | undefined {
  const saved = storedWorkspace(p)
  if (saved.location !== 'server' || !saved.repository) return
  const expected = managedHomebase(dirname(p.dir), p.id)
  if (saved.homebase !== expected) throw new PackSetupError('The Pack repository location needs repair.')
  return expected
}

export function inManagedHomebase(actual: string, managed: string | undefined) {
  if (!managed || (actual !== managed && !actual.startsWith(managed + sep))) return false
  try {
    return realpathSync(managed) === managed && statSync(managed).isDirectory()
  } catch {
    return false
  }
}

function selectedPath(raw: string, anchor: string) {
  const home = userInfo().homedir
  if (raw === '~') return home
  return raw.startsWith('~/')
    ? resolve(home, raw.slice(2))
    : resolve(anchor, raw)
}
export function checkedPath(
  raw: string,
  anchor: string,
  packsDir: string,
  directory: boolean,
  managed?: string,
) {
  const label = directory ? 'Homebase' : 'Instructions file'
  const path = selectedPath(raw, anchor)
  try {
    const actual = realpathSync(path)
    const data = realpathSync(packsDir)
    const profile = basename(data) === 'packs' ? dirname(data) : data
    const protectedRoots = [profile, profile + '.codex-work']
    const insideManaged = inManagedHomebase(actual, managed)
    if (managed && !insideManaged)
      throw new PackSetupError('Choose a location inside this Pack’s server checkout.')
    if (
      !insideManaged && protectedRoots.some(
        (root) => actual === root || actual.startsWith(root + sep),
      )
    )
      throw new PackSetupError(
        'Choose a project location outside Wolfpack’s application data.',
      )
    if (directory) {
      if (!statSync(actual).isDirectory())
        throw new PackSetupError(
          'Homebase must be a folder. Choose its containing folder instead.',
        )
      accessSync(actual, constants.R_OK | constants.X_OK)
    } else if (
      !['.md', '.markdown'].includes(extname(actual).toLowerCase()) ||
      !statSync(actual).isFile()
    ) {
      throw new PackSetupError(
        'Choose a regular Markdown file (.md or .markdown).',
      )
    }
    if (!insideManaged && !remotePathAllowed(actual))
      throw new PackSetupError('This location is outside the folders this server lets browsers and phones use.')
    return actual
  } catch (e) {
    if (e instanceof PackSetupError) throw e
    throw new PackSetupError(
      label + ' is missing or inaccessible. Choose a replacement in Edit Pack.',
    )
  }
}
export function markdown(path: string) {
  let fd: number | undefined
  try {
    fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > limit)
      throw new PackSetupError(
        'Choose a regular Markdown file of 16 KB or less.',
      )
    const bytes = Buffer.alloc(limit + 1)
    let length = 0
    while (length < bytes.length) {
      const read = readSync(fd, bytes, length, bytes.length - length, null)
      if (!read) break
      length += read
    }
    if (length > limit)
      throw new PackSetupError('Pack instructions must fit in 16 KB.')
    const content = bytes.subarray(0, length)
    return {
      text: new TextDecoder('utf-8', { fatal: true }).decode(content),
      hash: hash(content),
    }
  } catch (e) {
    if (e instanceof PackSetupError) throw e
    throw new PackSetupError(
      'Instructions file could not be read as UTF-8 Markdown. Choose a replacement in Edit Pack.',
    )
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
const hash = (content: string | Buffer) =>
  createHash('sha256').update(content).digest('hex')

export function resolveWorkspace(raw: unknown, packsDir: string, managed?: { path: string; repository: string }) {
  const input = z
    .object({
      homebase: z.string().trim().max(4096).default(''),
      instructionMode: modes.default('none'),
      instructionText: z.string().default(''),
      instructionFile: z.string().trim().max(4096).default(''),
    })
    .parse(raw)
  // Only a server-selected path or the exact persisted managed homebase has this exception.
  const clone = managed && input.homebase === managed.path ? managed : undefined
  const homebase = input.homebase
    ? checkedPath(input.homebase, userInfo().homedir, packsDir, true, clone?.path)
    : ''
  const settings: PackWorkspace = {
    homebase,
    location: clone ? 'server' : homebase ? 'local' : 'none',
    repository: clone?.repository ?? '',
    instructionMode: input.instructionMode,
    instructionFile: '',
    instructionText: '',
  }
  let text = '',
    instructionHash: string | null = null
  if (settings.instructionMode === 'file') {
    if (!input.instructionFile)
      throw new PackSetupError(
        'Choose a Markdown file or switch instruction mode.',
      )
    settings.instructionFile = checkedPath(
      input.instructionFile,
      homebase || userInfo().homedir,
      packsDir,
      false,
      clone?.path,
    )
    const file = markdown(settings.instructionFile)
    text = file.text
    instructionHash = file.hash
  } else if (settings.instructionMode === 'inline') {
    text = input.instructionText
    if (!text.trim())
      throw new PackSetupError('Write an operating brief or select None.')
    if (Buffer.byteLength(text) > limit)
      throw new PackSetupError('Pack instructions must fit in 16 KB.')
    settings.instructionText = text
    instructionHash = hash(text)
  }
  const manifest: RunWorkspace = {
    homebase: homebase || null,
    instructionMode: settings.instructionMode,
    instructionFile: settings.instructionFile || null,
    instructionHash,
  }
  return { settings, manifest, text }
}

export function saveWorkspace(p: Pack, name: string, settings: PackWorkspace, creation?: string) {
  p.tx(() => {
    const before = storedWorkspace(p)
    const told = (workspace: PackWorkspace) => JSON.stringify(Object.values(instructionFields(workspace)))
    if (told(before) !== told(settings)) notePackInstructed(p)
    p.run('UPDATE pack SET name=?', name)
    p.run(
      'UPDATE pack_workspace SET homebase=?,instructionMode=?,instructionText=?,instructionFile=?,location=?,repository=? WHERE id=1',
      settings.homebase,
      settings.instructionMode,
      settings.instructionText,
      settings.instructionFile,
      settings.location ?? (settings.homebase ? 'local' : 'none'),
      settings.repository ?? '',
    )
    if (creation) p.run("insert into commands values('pack:creation',?)", creation)
  })
}

export function workspaceForPack(p: Pack, raw: unknown) {
  const path = storedManagedHomebase(p)
  return resolveWorkspace(raw, dirname(p.dir), path ? { path, repository: storedWorkspace(p).repository! } : undefined)
}

const instructions = z.strictObject({
  instructionMode: modes,
  instructionText: z.string().max(limit),
  instructionFile: z.string().max(4096),
})
const edit = <T>(schema: z.ZodType<T>) => z.strictObject({ base: schema, value: schema }).optional()
const workspaceEdits = z.strictObject({
  name: edit(z.string().trim().min(1).max(80)),
  homebase: edit(z.string().trim().max(4096)),
  instructions: edit(instructions),
})
const instructionFields = (workspace: PackWorkspace) => ({
  instructionMode: workspace.instructionMode,
  instructionText: workspace.instructionText,
  instructionFile: workspace.instructionFile,
})

export function patchPackWorkspace(p: Pack, input: unknown, validateHomebase: (folder: string) => void) {
  const changes = workspaceEdits.parse(input)
  const name = p.one('select name from pack').name as string
  const workspace = storedWorkspace(p)
  const current = { name, homebase: workspace.homebase, instructions: instructionFields(workspace) }
  const conflicts = (['name', 'homebase', 'instructions'] as const).filter(field => {
    const change = changes[field]
    if (!change) return false
    const currentValue = JSON.stringify(current[field])
    return currentValue !== JSON.stringify(change.base) && currentValue !== JSON.stringify(change.value)
  })
  if (conflicts.length) return { settings: { name, workspace }, conflicts }

  const updatedName = changes.name?.value ?? name
  const homebase = changes.homebase?.value ?? workspace.homebase
  const nextInstructions = changes.instructions?.value ?? current.instructions
  let updated = workspace
  if (homebase !== workspace.homebase || (changes.instructions && nextInstructions.instructionMode === 'file')) {
    updated = workspaceForPack(p, { homebase, ...nextInstructions }).settings
    if (homebase !== workspace.homebase) validateHomebase(updated.homebase)
  } else if (changes.instructions) {
    // Renames and written briefs can be saved even if the existing folder is temporarily offline.
    const checked = resolveWorkspace(nextInstructions, dirname(p.dir)).settings
    updated = { ...workspace, ...instructionFields(checked) }
  }
  if (updatedName !== name || updated !== workspace) saveWorkspace(p, updatedName, updated)
  return { settings: { name: updatedName, workspace: updated }, conflicts }
}

export function captureWorkspace(p: Pack) {
  return workspaceForPack(p, storedWorkspace(p))
}
export function workspaceContext(homebase: string | null, brief: string) {
  return (
    (homebase
      ? '\nPack homebase for relative paths: ' +
        JSON.stringify(homebase) +
        '. Existing tool permissions apply.\n'
      : '') +
    (brief
      ? '\nOwner’s operating brief for this Pack:\n' +
        brief +
        '\nEnd of Pack brief.\n'
      : '')
  )
}
