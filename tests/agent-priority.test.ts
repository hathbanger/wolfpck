import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { getPriority, tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import test from 'node:test'
import { agentNice, lowPriority } from '../runtime/agent-priority.ts'
import { codexServer } from '../runtime/codex.ts'

const ceiling = process.platform === 'darwin' ? 20 : 19

test('agent commands start under nice and keep their own pid and arguments', () => {
  assert.deepEqual(lowPriority('/bin/codex', ['app-server', '--x'], true), ['/usr/bin/nice', ['-n', String(agentNice), '/bin/codex', 'app-server', '--x']])
  assert.deepEqual(lowPriority('/bin/codex', ['app-server'], false), ['/bin/codex', ['app-server']])
})

test('the Codex app-server and the shells it starts run below wolfpackd', { timeout: 10_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-agent-priority-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const report = join(dir, 'nice.json')
  const executable = join(dir, 'codex')
  writeFileSync(executable, `#!${process.execPath}
    const { getPriority } = require('node:os');
    const shell = require('node:child_process').execFileSync('/bin/sh', ['-c', 'ps -o nice= -p $$'], { encoding: 'utf8' }).trim();
    require('node:fs').writeFileSync(${JSON.stringify(report)}, JSON.stringify({ server: getPriority(), shell: Number(shell) }));
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const request = JSON.parse(line);
      if (request.id) console.log(JSON.stringify({ id: request.id, result: {} }));
    });
  `, { mode: 0o700 })
  const server = codexServer(executable, dir, dir)
  t.after(() => server.close())
  await server.init()
  const expected = Math.min(getPriority() + agentNice, ceiling)
  assert.deepEqual(JSON.parse(readFileSync(report, 'utf8')), { server: expected, shell: expected })
})
