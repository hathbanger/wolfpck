// Exercises the real SDK, one narrow command tool, native Codex and local Ollama.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
  realpathSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Type } from 'typebox'
import { randomUUID } from 'node:crypto'
import { accountModels, accountTurn } from '../runtime/codex-account.ts'
import {
  captureWorkspace,
  resolveWorkspace,
  saveWorkspace,
  workspaceContext,
} from '../runtime/pack-config.ts'
import { runPi } from '../runtime/pi.ts'
import { nativeTurn } from '../runtime/codex-turn.ts'
import { providerRequest } from '../runtime/providers.ts'
import { Pack } from '../runtime/store.ts'

const root = realpathSync(
  mkdtempSync(join(tmpdir(), 'wolfpack-homebase-live-')),
)
const repo = join(root, 'Example Project'),
  packs = join(root, 'profile', 'packs')
mkdirSync(repo)
const p = new Pack(packs, randomUUID())
try {
  const marker = 'River-' + randomUUID().slice(0, 8)
  const file = join(repo, 'AGENTS.md')
  writeFileSync(file, 'The Pack verification word is ' + marker + '.')
  saveWorkspace(
    p,
    'Studio',
    resolveWorkspace(
      { homebase: repo, instructionMode: 'file', instructionFile: file },
      packs,
    ).settings,
  )
  const { manifest, text } = captureWorkspace(p)
  const binding = { provider: 'ollama' as const, model: 'qwen2.5:14b' }
  let actualCwd = ''
  const pi = await runPi({
    binding,
    cwd: repo,
    dir: join(p.dir, 'pi-proof'),
    instructions:
      workspaceContext(manifest.homebase, text) +
      'Use the provided tool when asked for the working directory.',
    prompt:
      'Call current_directory once. Then say the exact verification word from the Pack brief and the returned path.',
    tools: [
      {
        name: 'current_directory',
        label: 'Current directory',
        description: 'Return the physical working directory.',
        parameters: Type.Object({}),
        async execute(_id, _params, _signal, _update, ctx) {
          actualCwd = execFileSync('/bin/pwd', ['-P'], {
            cwd: ctx.cwd,
            encoding: 'utf8',
          }).trim()
          return { content: [{ type: 'text', text: actualCwd }], details: {} }
        },
      },
    ],
    request: (body) => providerRequest(binding, body, ''),
  })
  assert.equal(actualCwd, repo)
  assert(pi.text.includes(marker), pi.text)
  console.log(
    'PASS managed Pi invoked /bin/pwd in its selected homebase and used the Pack brief.',
  )
  const native = await nativeTurn({
    dir: join(p.dir, 'codex-proof'),
    cwd: repo,
    executable: 'codex',
    model: binding.model,
    linkedBriefs: [{ file, text }],
    system: 'Answer briefly. ' + workspaceContext(repo, ''),
    prompt: 'What is the Pack verification word? Return it exactly.',
    opened: () => {},
    reserve: () => {},
    signal: AbortSignal.timeout(90000),
  })
  assert(native.text.includes(marker), native.text)
  if (process.argv.includes('--account')) {
    process.env.WOLFPACK_CODEX_ACCOUNT_HOME ??=
      process.env.CODEX_HOME || join(homedir(), '.codex')
    const models = await accountModels()
    const model = models.find((m) => m.id === 'gpt-6.2-sol') ?? models[0]
    assert(model)
    const answer = await accountTurn({
      packDir: p.dir,
      cwd: repo,
      owner: randomUUID(),
      thread: randomUUID(),
      model: model.id,
      workspaceInstructions: workspaceContext(repo, text),
      system: 'Answer briefly.',
      prompt: 'Return the exact Pack verification word.',
      reserve: () => {},
      opened: () => {},
      signal: AbortSignal.timeout(115000),
      deadline: performance.now() + 115000,
    })
    assert(answer.text.includes(marker), answer.text)
    console.log(
      'PASS signed-in Codex account received the operating brief through its native model instructions.',
    )
  }
  assert.deepEqual(readdirSync(repo), ['AGENTS.md'])
  console.log(
    'PASS native Codex used the linked AGENTS.md and left the homebase clean.',
  )
} finally {
  p.db.close()
  rmSync(root, { force: true, recursive: true })
}
