import { nativeTurn } from '../runtime/codex-turn.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
const dir = mkdtempSync(join(tmpdir(), 'wolfpack-native-')),
  marker = randomBytes(3).toString('hex')
let prior: string | undefined,
  count = 0
try {
  for (const prompt of [
    'Remember this marker: ' + marker,
    'Repeat just the earlier marker.',
  ]) {
    const r = await nativeTurn({
      dir,
      executable: 'codex',
      model: 'llama3.2:3b',
      system: 'Answer briefly in plain text.',
      prompt,
      prior,
      signal: AbortSignal.timeout(60000),
      opened: () => {},
      reserve: () => {
        count++
      },
    })
    if (prior) {
      assert.equal(r.id, prior)
      assert(r.text.includes(marker))
    }
    prior = r.id
    console.log('PASS native Codex turn', r.id, count)
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
