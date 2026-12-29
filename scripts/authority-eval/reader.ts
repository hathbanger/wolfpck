import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Read } from '../../runtime/authority/decide.ts'
import { chatgptModel, chatgptRead, claudeRead } from '../../runtime/authority/providers.ts'
import { readingMs } from '../../runtime/authority/reader.ts'
import { AccountSignedOut } from '../../runtime/account-errors.ts'
import { NativeSubscriptionQuotaError } from '../../runtime/provider-errors.ts'

/** Longer than the live limit, so a busy machine still produces a verdict. */
const evalMs = 120_000
export const overLiveLimit = (ms: number) => ms > readingMs
/** Records how long each reading takes. */
export const timed =
  (read: Read, readings: number[]): Read =>
  async (...args) => {
    const started = performance.now()
    try {
      return await read(...args)
    } finally {
      readings.push(Math.round(performance.now() - started))
    }
  }

/**
 * The live reader every reading eval shares. `chatgpt` is the model Wolfpack picks for Packs on ChatGPT, and any gpt
 * model runs through the same sign-in. Other names are Claude models.
 */
export function evalReader(name = 'sonnet'): { model: string; read: Read } {
  const model = name === 'chatgpt' ? chatgptModel : name
  if (!model.startsWith('gpt')) return { model, read: claudeRead(model) }
  const profile = mkdtempSync(join(tmpdir(), 'reading-eval-'))
  const packDir = join(profile, 'packs', 'eval')
  mkdirSync(packDir, { recursive: true })
  process.on('exit', () => {
    for (const dir of [profile, profile + '.codex-work']) rmSync(dir, { recursive: true, force: true })
  })
  return { model, read: chatgptRead(packDir, model, evalMs) }
}

/** The subscription is used up or signed out. Every later reading would fail too. */
export const subscriptionSpent = (error: unknown) =>
  error instanceof NativeSubscriptionQuotaError || error instanceof AccountSignedOut
