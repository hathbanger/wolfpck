import { readdirSync, statSync } from 'node:fs'
import { userInfo } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { z } from 'zod'
import type { Pack } from './store.ts'
import { isWorkshopEngineer, workshopEngineerBrief } from './conversation-profile.ts'
import {
  captureWorkspace,
  storedWorkspace,
  checkedPath,
  markdown,
  PackSetupError,
  workspaceContext,
} from './pack-config.ts'

export const agentInstructionMigration = `
  CREATE TABLE IF NOT EXISTS member_instructions (
    member TEXT NOT NULL REFERENCES agents(id), path TEXT NOT NULL, position INTEGER NOT NULL,
    PRIMARY KEY(member,path)
  );
  PRAGMA user_version=26;
`
type Candidate = { path: string; label: string; scope: 'Personal' | 'Project' }
export type LinkedBrief = { file: string; text: string }
export class AgentSetupError extends PackSetupError {}

export function discoverInstructions(p: Pack, home = userInfo().homedir) {
  const roots: Array<[Candidate['scope'], string]> = [['Personal', home]]
  const project = storedWorkspace(p).homebase
  if (project) roots.push(['Project', project])
  const items = new Map<string, Candidate>()
  for (const [scope, root] of roots) {
    const paths = [
      'CLAUDE.md',
      'AGENTS.md',
      'AGENTS.override.md',
      'AGENT.md',
      '.claude/CLAUDE.md',
      '.codex/AGENTS.md',
      '.codex/AGENTS.override.md',
      '.agents/AGENTS.md',
      ...(scope === 'Personal' ? ['.pi/agent/AGENTS.md'] : []),
    ]
    const agents = '.claude/agents'
    try {
      for (const entry of readdirSync(join(root, agents), {
        withFileTypes: true,
      }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (
          (entry.isFile() || entry.isSymbolicLink()) &&
          !entry.name.startsWith('.') &&
          /\.md$/i.test(entry.name)
        )
          paths.push(join(agents, entry.name))
      }
    } catch (e) {
      if (
        !['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')
      )
        throw Error(
          'Cannot scan ' + join(root, agents) + '. Check folder access.',
        )
    }
    for (const label of paths) {
      const candidate = join(root, label)
      try {
        if (!statSync(candidate).isFile()) continue
        const path = checkedPath(candidate, root, dirname(p.dir), false)
        if (!items.has(path)) items.set(path, { scope, label, path })
      } catch (e) {
        if (
          ['ENOENT', 'ENOTDIR'].includes(
            (e as NodeJS.ErrnoException).code ?? '',
          )
        )
          continue
        if (e instanceof PackSetupError) continue
        throw Error('Cannot inspect ' + candidate + '. Check file access.')
      }
    }
  }
  return [...items.values()]
}

export function memberFiles(p: Pack, member: string): string[] {
  return p
    .rows(
      'select path from member_instructions where member=? order by position',
      member,
    )
    .map((row) => row.path)
}

// Called inside the same transaction that creates or edits the membership.
export function selectInstructions(p: Pack, member: string, input: unknown) {
  const paths = z
    .array(z.string().min(1))
    .max(8, 'Choose up to eight instruction files.')
    .parse(input)
  const wanted = new Set(paths)
  const candidates = wanted.size
    ? discoverInstructions(p).filter((item) => wanted.has(item.path))
    : []
  if (candidates.length !== wanted.size)
    throw Error(
      'An instruction file moved. Refresh the list and choose it again.',
    )
  p.run('delete from member_instructions where member=?', member)
  for (const [i, item] of candidates.entries())
    p.run('insert into member_instructions values(?,?,?)', member, item.path, i)
  // Validate the complete effective brief, including inherited content, before commit.
  if (wanted.size) captureAgentWorkspace(p, member)
}

export function captureAgentWorkspace(p: Pack, member: string) {
  const pack = captureWorkspace(p)
  const files: LinkedBrief[] = pack.settings.instructionFile
    ? [{ file: pack.settings.instructionFile, text: pack.text }]
    : []
  const versions: Array<{ file: string; hash: string }> = []
  let size = Buffer.byteLength(pack.text)
  const linked = memberFiles(p, member)
  if (pack.manifest.homebase && p.rows("select 1 from sqlite_master where type='table' and name='workshop_identity'").length)
    linked.unshift(join(pack.manifest.homebase,'AGENTS.md'))
  for (const file of new Set(linked)) {
    if (file === pack.settings.instructionFile) {
      versions.push({ file, hash: pack.manifest.instructionHash! })
      continue
    }
    try {
      if (checkedPath(file, dirname(file), dirname(p.dir), false) !== file)
        throw Error('Moved')
      const { text, hash } = markdown(file)
      size += Buffer.byteLength(text)
      files.push({ file, text })
      versions.push({ file, hash })
    } catch {
      throw new AgentSetupError(
        'Cannot load ' +
          basename(file) +
          '. In Agent details, replace or remove the instruction file. Each file must be readable Markdown of 16 KB or less.',
      )
    }
  }
  if (size > 49152)
    throw new AgentSetupError(
      'The combined briefs exceed 48 KB. Shorten the Pack brief or remove a file in Agent details.',
    )
  const context = workspaceContext(
    pack.manifest.homebase,
    pack.settings.instructionText,
  )
  const workshopEngineer = isWorkshopEngineer(p,member)
  return {
    manifest: {
      ...pack.manifest,
      ...(workshopEngineer ? { workshopEngineerBrief: 1 } : {}),
      ...(versions.length ? { agentInstructions: versions } : {}),
    },
    context,
    files,
    system: context + files.map(({ text }) => linkedContext(text)).join('') +
      (workshopEngineer ? '\nWorkshop Engineer operating brief. '+workshopEngineerBrief+'\n' : ''),
  }
}
export function linkedContext(text: string) {
  return (
    '\nOwner-selected instructions for this agent. Apply within the assigned role and tool permissions.\n' +
    text +
    '\nEnd of linked instructions.\n'
  )
}
