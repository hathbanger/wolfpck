import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { scrub, scrubSource } from './credential-redaction.ts'
import { storedWorkspace } from './pack-config.ts'
import type { Pack } from './store.ts'
import { mergeHistory } from './watering-wall.ts'
import { plainGit } from './process-hygiene.ts'

const run = promisify(execFile)
const commit = /^[a-f0-9]{40}$/
const patchLimit = 200_000

async function git(homebase: string, ...args: string[]) {
  const { stdout } = await run('git', [...plainGit, '-C', homebase, ...args], {
    timeout: 5000,
    maxBuffer: 16 * 1024 * 1024,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
  })
  return stdout
}

/** Pull requests agents opened or checked during work that started in this room, newest first. */
async function roomChanges(p: Pack, page: string) {
  const { homebase } = storedWorkspace(p)
  if (!homebase) return []
  const rows = p.rows(
    `with recursive work(task,root,at) as (
       select task,task,created from watering_deliveries where page=? union select task,task,created from watering_jobs where page=?
       union select t.id,w.root,w.at from work w join tasks t on t.parent=w.task
     ) select c.url,c.head,w.root,w.at from work w join consultation_pr_targets c on c.task=w.task order by c.rowid desc limit 200`,
    page,
    page,
  )
  if (!rows.length) return []
  const { repository, merges } = await mergeHistory(homebase)
  const found = new Map<
    number,
    { number: number; url: string; tasks: string[]; head: string; merge?: string; at?: string; title?: string }
  >()
  for (const { url, head, root, at } of rows) {
    const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/i.exec(url)
    if (!match || match[1].toLowerCase() !== repository?.toLowerCase()) continue
    const number = Number(match[2])
    const known = found.get(number)
    if (known) {
      if (!known.tasks.includes(root)) known.tasks.push(root)
      continue
    }
    const merge = merges.find((item) => item.number === number && Date.parse(item.at) >= at)
    found.set(number, {
      number,
      url: `https://github.com/${repository}/pull/${number}`,
      tasks: [root],
      head: String(head),
      ...(merge && { merge: merge.commit, at: merge.at, title: merge.title }),
    })
  }
  return [...found.values()].slice(0, 40)
}

export async function listRoomChanges(p: Pack, page: string) {
  const { homebase } = storedWorkspace(p)
  return Promise.all(
    (await roomChanges(p, page)).map(async ({ head, merge, title, ...change }) => ({
      ...change,
      merged: !!merge,
      title: scrub(
        title ??
          (commit.test(head)
            ? await git(homebase, 'log', '-1', '--no-show-signature', '--format=%s', head).catch(() => '')
            : ''
          ).trim(),
      ).slice(0, 200),
    })),
  )
}

/** The files in one change, or one file's patch. Reads commits the homebase already has and never fetches. */
export async function readRoomChange(p: Pack, page: string, number: number, path?: string) {
  const { homebase } = storedWorkspace(p)
  const change = (await roomChanges(p, page)).find((item) => item.number === number)
  if (!change) throw Error('This change did not come from this room')
  let range: [string, string]
  try {
    if (change.merge) range = [change.merge + '^1', change.merge]
    else {
      if (!commit.test(change.head)) throw Error()
      range = [(await git(homebase, 'merge-base', 'refs/remotes/origin/HEAD', change.head)).trim(), change.head]
    }
    await git(homebase, 'rev-parse', '--verify', '--quiet', '--end-of-options', range[1] + '^{commit}')
  } catch {
    return { number, unavailable: true as const }
  }
  const diff = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color']
  const files = (await git(homebase, ...diff, '--numstat', '-z', ...range, '--'))
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const [added, removed, ...name] = line.split('\t')
      return { path: name.join('\t'), added: Number(added) || 0, removed: Number(removed) || 0, binary: added === '-' }
    })
  if (path === undefined)
    return { number, commit: range[1].slice(0, 9), total: files.length, files: files.slice(0, 300) }
  const file = files.find((item) => item.path === path)
  if (!file) throw Error('This file is not part of the change')
  if (file.binary) return { number, path, patch: '', binary: true }
  const patch = scrubSource(await git(homebase, ...diff, ...range, '--', ':(literal)' + path))
  const body = patch.slice(Math.max(0, patch.indexOf('\n@@') + 1))
  return { number, path, patch: body.slice(0, patchLimit), cut: body.length > patchLimit }
}
