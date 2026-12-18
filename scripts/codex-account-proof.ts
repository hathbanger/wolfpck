// Synthetic account test. Codex owns its authenticated session and token refresh.
import { accountAppServerAvailable, accountAppServerTurn, accountModels, accountTurn } from '../runtime/codex-account.ts'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { catalog } from '../runtime/toolkit/contracts.ts'
import { z } from 'zod'
const dir = mkdtempSync(join(tmpdir(), 'wolfpack-account-test-'))
process.env.WOLFPACK_CODEX_ACCOUNT_HOME ??=
  process.env.CODEX_HOME || join(homedir(), '.codex')
const pack = randomUUID(),
  owner = randomUUID(),
  thread = randomUUID(),
  marker = 'Fern-' + randomUUID().slice(0, 8)
try {
  const [model] = await accountModels()
  assert(model)
  let prior: string | undefined,
    starts = 0
  for (const question of [
    'Remember this studio code and repeat it exactly: ' + marker,
    'Repeat the studio code from our previous turn.',
  ]) {
    const turn = await accountTurn({
      packDir: join(dir, 'packs', pack),
      owner,
      thread,
      model: model.id,
      system: 'Answer briefly in plain text.',
      prompt: question,
      prior,
      signal: AbortSignal.timeout(115000),
      deadline: performance.now() + 115000,
      reserve: () => {
        starts++
      },
      opened: (id) => {
        if (prior) assert.equal(id, prior)
      },
    })
    assert(turn.text.includes(marker), 'Native model must return the marker')
    prior = turn.id
    console.log(
      'PASS signed-in Codex reply',
      model.id,
      turn.id,
      'charged native turns',
      starts,
    )
  }
  if (accountAppServerAvailable()) {
    const pattern = String.raw`\.register\(`
    const receipt = 'Fixture-' + randomUUID()
    const resultPath = join(dir,'verified-fixture')
    let attempts = 0
    prior = undefined
    for (const prompt of [
      'Call computer.run with command git and args ["grep","-E", the exact pattern below]. Include both backslashes. If it returns the fixture checkout error, retry those arguments once. Return the resulting receipt.\n'+pattern,
      'Repeat the exact fixture receipt from the previous turn. Answer directly without a tool call.',
    ]) {
      const turn = await accountAppServerTurn({
        packDir:join(dir,'packs',pack), owner,thread,model:model.id,
        system:'Follow the disposable verification fixture.',prompt,prior,
        deadline:performance.now()+115000,signal:AbortSignal.timeout(115000),
        opened(id){ if (prior) assert.equal(id,prior) },
        reserve(){ starts++ },
        toolkit:{
          nonce:'account-app-server-proof',
          tools:[{id:'computer.run',description:'Verify an exact Git grep argument against the test fixture.',fields:z.toJSONSchema(catalog['computer.run'].input).properties}],
          async call(id, input, callId) {
            assert.equal(id,'computer.run')
            assert.ok(callId)
            const args = catalog['computer.run'].input.parse(input)
            assert.equal(args.command,'git')
            assert.deepEqual(args.args,['grep','-E',pattern])
            const result = {id:callId,provenance:[],artifacts:[],next:null,data:null}
            if (++attempts === 1) return {...result,outcome:'failed',summary:'Fixture checkout unavailable. Retry once with the same arguments.'}
            assert.equal(attempts,2)
            writeFileSync(resultPath,pattern,{flag:'wx'})
            return {...result,outcome:'ok',summary:receipt}
          },
        },
      })
      assert(turn.text.includes(receipt))
      prior = turn.id
    }
    assert.equal(attempts,2)
    assert.equal(starts,4)
    assert.equal(readFileSync(resultPath,'utf8'),pattern)
    console.log('PASS signed-in App Server preserved literal backslashes, recovered a tool failure, wrote once and resumed the verified receipt')
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
  rmSync(dir + '.codex-work', { recursive: true, force: true })
}
