import { execFileSync } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { commandPolicy, socketFiles } from '../../runtime/sandbox/seatbelt.ts'
import { codeRoot, def, inside, repo, run, tools, useCodeRoot } from './tools.ts'
import { plainGit } from '../../runtime/process-hygiene.ts'

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const protectedBranch = /^(main|master|dev)$/
const credential = /(^ANTHROPIC_|TOKEN|SECRET|PASSWORD|API_KEY|_KEY$|^GH_|^GITHUB_|^OPENROUTER|^OPENAI|^AWS_|^NPM_CONFIG__AUTH)/i
const attribution = 'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>'
const prFooter = '🤖 Generated with [Claude Code](https://claude.com/claude-code)'

export type Deploy = { from: string; to: string; at: number }

const git = async (cwd: string, args: string[], timeout = 60_000) => {
  const r = await run('git', [...plainGit, ...args], timeout, 60_000, cwd)
  if (r.code !== 0) throw Error(`git ${args[0]} failed: ${r.output.trim().slice(-2000)}`)
  return r.output.trim()
}

export function engineerPolicy(workspace: string, scratch: string, gitDir: string) {
  const testServers = '(regex #"^/private/tmp/wolfpack-[0-9a-f-]+[.]sock$")'
  const tree = (p: string) => '(subpath ' + JSON.stringify(p) + ')'
  return [
    commandPolicy(process.execPath, scratch, { root: workspace, excluded: [] }),
    '(allow file-read* ' + tree(gitDir) + ' (literal "/dev/null") (literal "/dev/urandom") (literal "/private/etc/hosts") (literal "/private/etc/resolv.conf"))',
    '(allow file-write* (literal "/dev/null"))',
    '(allow file-read* file-write* ' + testServers + ')',
    '(allow network-bind network-inbound (local unix-socket))',
    '(allow network-bind network-inbound (local ip "localhost:*"))',
    '(allow network-outbound (remote ip "localhost:*") ' + testServers + ')' + socketFiles(workspace, scratch),
  ].join('\n')
}

export function engineer(o: { root: string; live?: string; packs: string; supervised?: () => boolean; restart?: () => void }) {
  const live = realpathSync(o.live ?? repo)
  const home = join(o.root, 'console', 'engineer')
  const workspace = join(home, 'wolfpack')
  const scratch = join(home, 'tmp')
  const deploys = join(home, 'deploys.jsonl')
  let ready: Promise<string> | undefined
  let busy = false

  async function prepare() {
    mkdirSync(scratch, { recursive: true, mode: 0o700 })
    mkdirSync(join(home, 'home'), { recursive: true, mode: 0o700 })
    if (!existsSync(join(workspace, '.git'))) {
      const head = await git(live, ['rev-parse', 'HEAD'])
      await git(live, ['worktree', 'add', '-B', 'engineer/workspace', workspace, head], 120_000)
      if (existsSync(join(live, 'node_modules')) && !existsSync(join(workspace, 'node_modules'))) {
        const r = await run('cp', ['-c', '-R', join(live, 'node_modules'), join(workspace, 'node_modules')], 600_000, 4_000, live)
        if (r.code !== 0) cpSync(join(live, 'node_modules'), join(workspace, 'node_modules'), { recursive: true })
      }
    }
    useCodeRoot(workspace)
    return realpathSync(await git(workspace, ['rev-parse', '--git-common-dir']).then((d) => (d.startsWith('/') ? d : join(workspace, d))))
  }
  const ensure = () => (ready ??= prepare().catch((e) => ((ready = undefined), Promise.reject(e))))

  async function sandboxed(command: string, timeoutMs: number) {
    const gitDir = await ensure()
    const env: NodeJS.ProcessEnv = { FORCE_COLOR: '0', NO_COLOR: '1', CI: '1' }
    for (const [k, v] of Object.entries(process.env)) if (!credential.test(k) && !k.startsWith('WOLFPACK_')) env[k] = v
    Object.assign(env, { HOME: join(home, 'home'), TMPDIR: scratch, npm_config_cache: join(scratch, 'npm-cache') })
    return run('/usr/bin/sandbox-exec', ['-p', engineerPolicy(realpathSync(workspace), realpathSync(scratch), gitDir), '/bin/bash', '-c', command], timeoutMs, 60_000, workspace, env)
  }

  async function checks() {
    const tsc = await sandboxed(`"${process.execPath}" node_modules/typescript/bin/tsc --noEmit`, 600_000)
    if (tsc.code !== 0) return { ok: false, step: 'typecheck', output: tsc.output.slice(-6000) }
    const tests = await sandboxed('npm run -s test:server', 900_000)
    if (tests.code !== 0) return { ok: false, step: 'test:server', output: tests.output.slice(-6000) }
    return { ok: true, typecheckMs: tsc.ms, testsMs: tests.ms, tail: tests.output.split('\n').filter((l) => /^ℹ (tests|pass|fail)/.test(l)).join('\n') }
  }

  const engineerTools = [
    def('workspace', 'Your own git worktree of Wolfpack: its path, branch, HEAD, uncommitted changes and how it relates to the live server checkout. Call this first; it creates the workspace on first use.', z.object({}), async () => {
      await ensure()
      const [branch, head, status, liveHead] = await Promise.all([
        git(workspace, ['rev-parse', '--abbrev-ref', 'HEAD']),
        git(workspace, ['log', '-1', '--format=%h %s']),
        git(workspace, ['status', '--short']),
        git(live, ['log', '-1', '--format=%h %s']),
      ])
      return { workspace, branch, head, uncommitted: status || 'clean', live: { checkout: live, head: liveHead } }
    }),
    def('write_file', 'Create or overwrite a file in your workspace with the full content given.', z.object({ path: z.string().min(1).max(400), content: z.string().max(2_000_000) }), async (i) => {
      await ensure()
      const { real, rel } = inside(i.path, true)
      mkdirSync(join(real, '..'), { recursive: true })
      writeFileSync(real, i.content)
      return { path: rel, bytes: Buffer.byteLength(i.content) }
    }),
    def(
      'edit_file',
      'Replace exact text in a workspace file. old_text must match exactly once unless all is true. Read the file first.',
      z.object({ path: z.string().min(1).max(400), old_text: z.string().min(1).max(200_000), new_text: z.string().max(200_000), all: z.boolean().optional() }),
      async (i) => {
        await ensure()
        const { real, rel } = inside(i.path)
        const text = readFileSync(real, 'utf8')
        const count = text.split(i.old_text).length - 1
        if (!count) throw Error(`old_text was not found in ${rel}`)
        if (count > 1 && !i.all) throw Error(`old_text occurs ${count} times in ${rel}; add context or set all`)
        writeFileSync(real, i.all ? text.replaceAll(i.old_text, i.new_text) : text.replace(i.old_text, () => i.new_text))
        return { path: rel, replaced: i.all ? count : 1 }
      },
    ),
    def(
      'shell',
      'Run a bash command in your workspace under a macOS sandbox: it reads the workspace, installed toolchains and its own temp folder, writes only the workspace and temp, reaches only localhost, and gets no credentials. Use it for npm scripts, node, tsc, tests, cargo builds with vendored crates, grep, ls and the like. Default timeout 300 s, max 1800 s.',
      z.object({ command: z.string().min(1).max(8000), timeout_s: z.number().int().min(5).max(1800).optional() }),
      async (i) => sandboxed(i.command, (i.timeout_s ?? 300) * 1000),
    ),
    def('git_fetch', 'Fetch origin into the shared repository so you can branch from origin/main.', z.object({}), async () => {
      await ensure()
      return git(workspace, ['fetch', '--prune', 'origin'], 180_000).then(() => git(workspace, ['log', '-1', '--format=%h %s', 'origin/main']))
    }),
    def(
      'git_branch',
      'Create a new branch in your workspace from a ref (default: current HEAD) and switch to it, or switch to an existing branch. Uncommitted changes carry over.',
      z.object({ name: z.string().regex(/^[\w./-]{1,100}$/), from: z.string().regex(/^[\w./~^-]{1,100}$/).optional(), create: z.boolean().default(true) }),
      async (i) => {
        await ensure()
        if (protectedBranch.test(i.name)) throw Error('Work on a feature branch, not ' + i.name)
        await git(workspace, i.create ? ['switch', '-c', i.name, ...(i.from ? [i.from] : [])] : ['switch', i.name])
        return git(workspace, ['log', '-1', '--format=%D %h %s'])
      },
    ),
    def(
      'git_commit',
      'Stage changes in your workspace (all of them, or the paths given) and commit with this message. Write the message as: a short subject line, a blank line, then why the change was made.',
      z.object({ message: z.string().min(3).max(8000), paths: z.array(z.string().max(400)).max(200).optional() }),
      async (i) => {
        await ensure()
        const branch = await git(workspace, ['rev-parse', '--abbrev-ref', 'HEAD'])
        if (protectedBranch.test(branch)) throw Error(`Create a feature branch before committing; you are on ${branch}`)
        await git(workspace, ['add', ...(i.paths?.length ? ['--', ...i.paths.map((p) => inside(p, true).rel)] : ['-A'])])
        const message = i.message.includes(attribution) ? i.message : i.message.trimEnd() + '\n\n' + attribution
        await git(workspace, ['commit', '-m', message])
        return git(workspace, ['log', '-1', '--stat', '--format=%h %s'])
      },
    ),
    def('git_push', 'Push a workspace branch to GitHub (origin). Needs the owner’s approval in the console. Never main.', z.object({ branch: z.string().regex(/^[\w./-]{1,100}$/) }), async (i, _d, ctx) => {
      await ensure()
      if (protectedBranch.test(i.branch)) throw Error('Pushing to ' + i.branch + ' is not allowed; open a pull request instead')
      const log = await git(workspace, ['log', '--oneline', '-n', '10', i.branch])
      const origin = await git(workspace, ['remote', 'get-url', 'origin']).catch(() => 'origin')
      await ctx.approve(`Push branch \`${i.branch}\` to ${origin.trim()}.\n\nLatest commits:\n${log}`)
      return (await git(workspace, ['push', '-u', 'origin', i.branch], 300_000)) || 'Pushed ' + i.branch
    }),
    def(
      'open_pr',
      'Open a pull request on GitHub from a pushed branch. Base is main. Needs the owner’s approval. Someone else reviews and merges; you never merge.',
      z.object({ head: z.string().regex(/^[\w./-]{1,100}$/), title: z.string().min(5).max(200), body: z.string().min(10).max(20_000), base: z.literal('main').default('main') }),
      async (i, _d, ctx) => {
        await ensure()
        const body = i.body.includes(prFooter) ? i.body : i.body.trimEnd() + '\n\n' + prFooter
        await ctx.approve(`Open a pull request \`${i.head}\` → \`${i.base}\`.\n\n**${i.title}**\n\n${body}`)
        const r = await run('gh', ['pr', 'create', '--base', i.base, '--head', i.head, '--title', i.title, '--body', body], 120_000, 8_000, workspace)
        if (r.code !== 0) throw Error(r.output.trim().slice(-2000))
        return r.output.trim().split('\n').at(-1)
      },
    ),
    def('install_dependencies', 'Run npm ci in your workspace with network access, for when package.json or package-lock.json changed. Needs the owner’s approval.', z.object({}), async (_i, _d, ctx) => {
      await ensure()
      await ctx.approve('Run `npm ci` in the engineer workspace. This downloads packages from the npm registry.')
      const r = await run('npm', ['ci', '--no-audit', '--no-fund'], 900_000, 20_000, workspace)
      if (r.code !== 0) throw Error(r.output.slice(-4000))
      return { ms: r.ms, tail: r.output.slice(-1500) }
    }),
    def(
      'deploy',
      'Ship your committed workspace HEAD to the running server: runs the typecheck and server tests on it, then (after the owner approves) fast-forwards the live checkout, rebuilds the UI bundles and restarts wolfpackd when your reply ends. The workspace must be clean and its HEAD must contain the live HEAD.',
      z.object({ note: z.string().max(2000).optional() }),
      async (i, _d, ctx) => {
        await ensure()
        if (busy) throw Error('A deploy is already running')
        if (!o.supervised?.()) throw Error('wolfpackd is not running under the desktop app or its LaunchAgent, so nothing would start it again after a restart. Deploy is only available when one of them supervises the server.')
        busy = true
        try {
          if (await git(workspace, ['status', '--porcelain'])) throw Error('Commit or discard your workspace changes first')
          if (await git(live, ['status', '--porcelain', '--untracked-files=no'])) throw Error(`The live checkout ${live} has uncommitted changes; someone else is working there. Ask the owner.`)
          const to = await git(workspace, ['rev-parse', 'HEAD'])
          const from = await git(live, ['rev-parse', 'HEAD'])
          if (to === from) throw Error('The live server already runs this commit')
          const ancestor = await run('git', [...plainGit, 'merge-base', '--is-ancestor', from, to], 30_000, 2_000, workspace)
          if (ancestor.code !== 0) throw Error(`Your HEAD does not contain the live commit ${from.slice(0, 7)}. Rebase or merge it first so the deploy is a fast-forward.`)
          const verified = await checks()
          if (!verified.ok) return { deployed: false, failed: verified.step, output: verified.output }
          const log = await git(workspace, ['log', '--oneline', `${from}..${to}`])
          const files = await git(workspace, ['diff', '--stat', `${from}..${to}`])
          await ctx.approve(
            `Deploy \`${to.slice(0, 7)}\` to the live server and restart wolfpackd.${i.note ? '\n\n' + i.note : ''}\n\nTypecheck and server tests pass on this commit.\n\nCommits:\n${log}\n\n${files.split('\n').at(-1)}`,
          )
          await git(live, ['merge', '--ff-only', to])
          const build = await run('npm', ['run', 'build'], 600_000, 6_000, live)
          if (build.code !== 0) {
            await git(live, ['reset', '--hard', from])
            throw Error('The UI build failed, so the live checkout was put back on ' + from.slice(0, 7) + ':\n' + build.output.slice(-3000))
          }
          appendFileSync(deploys, JSON.stringify({ from, to, at: Date.now() } satisfies Deploy) + '\n', { mode: 0o600 })
          ctx.afterTurn(() => o.restart?.())
          return { deployed: true, from: from.slice(0, 7), to: to.slice(0, 7), restart: 'wolfpackd restarts on the new code when this reply ends. End your reply now; the owner reconnects automatically.', rollback: 'npm run ctl -- rollback' }
        } finally {
          busy = false
        }
      },
    ),
    def(
      'write_pack',
      "Run SQL that changes a live Pack's SQLite database, in one transaction. Needs the owner’s approval. Read with query_pack first and keep the change as narrow as possible.",
      z.object({ pack: z.string().regex(uuid), sql: z.string().min(6).max(20_000), why: z.string().min(5).max(2000) }),
      async (i, _d, ctx) => {
        if (/\b(attach|detach|load_extension|vacuum)\b/i.test(i.sql)) throw Error('ATTACH, DETACH, VACUUM and extensions are not allowed')
        const file = join(o.packs, i.pack, 'state.sqlite')
        if (!existsSync(file) || !statSync(file).isFile()) throw Error('No such Pack')
        await ctx.approve(`Change Pack \`${i.pack}\` data.\n\n${i.why}\n\n\`\`\`sql\n${i.sql}\n\`\`\``)
        const db = new DatabaseSync(file)
        try {
          db.exec('pragma busy_timeout = 5000')
          db.exec('begin immediate')
          try {
            db.exec(i.sql)
            const { total } = db.prepare('select total_changes() as total').get() as { total: number }
            db.exec('commit')
            return { committed: true, rowsChanged: total }
          } catch (e) {
            db.exec('rollback')
            throw e
          }
        } finally {
          db.close()
        }
      },
    ),
  ]
  for (const t of engineerTools) if (!tools.some((x) => x.name === t.name)) tools.push(t)
  return { workspace, live, deploys, prepare: ensure, codeRoot }
}

export function rollback(root: string, live = repo) {
  const file = join(root, 'console', 'engineer', 'deploys.jsonl')
  const last = existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Deploy).at(-1) : undefined
  if (!last) throw Error('No engineer deploys are recorded for this profile')
  const sh = (cmd: string, args: string[]) => execFileSync(cmd, args, { cwd: live, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const head = sh('git', [...plainGit, 'rev-parse', 'HEAD'])
  if (head !== last.to) throw Error(`The live checkout is on ${head.slice(0, 7)}, not the last deploy ${last.to.slice(0, 7)}; roll back by hand`)
  if (sh('git', [...plainGit, 'status', '--porcelain', '--untracked-files=no'])) throw Error('The live checkout has uncommitted changes; roll back by hand')
  sh('git', [...plainGit, 'reset', '--hard', last.from])
  sh('npm', ['run', 'build'])
  appendFileSync(file, JSON.stringify({ from: last.to, to: last.from, at: Date.now() } satisfies Deploy) + '\n')
  return { from: last.to.slice(0, 7), to: last.from.slice(0, 7) }
}
