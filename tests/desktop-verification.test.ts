import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  mkdtemp,
  realpath,
  mkdir,
  writeFile,
  symlink,
  rm,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import {
  agentPrincipal,
  bindDiagnostics,
  toolkitCommand,
} from '../runtime/toolkit/host.ts'
import { accountToolkit } from '../runtime/toolkit/adapters.ts'
import { mount } from '../runtime/toolkit/sources.ts'
import {
  readDesktopBuild,
  desktopPublication,
} from '../runtime/toolkit/desktop-proof.ts'

test(
  'desktop proof is opt-in and keeps captures scoped through agent calls, PR export and revocation',
  { skip: process.platform !== 'darwin' },
  async () => {
    const base = await realpath(
      await mkdtemp(join(tmpdir(), 'wp-desktop-grants-')),
    )
    const packs = join(base, 'profile', 'packs'),
      id = randomUUID(),
      root = join(base, 'checkout')
    let p = new Pack(packs, id, 'Engineering')
    try {
      const thread = p.agent('Rivet', 'Engineer', 'R', {
        provider: 'ollama',
        model: 'fixture',
      })
      const member = p.one('select owner from threads where id=?', thread).owner
      // Simulate a membership saved in a Pack from before the harness shipped.
      p.db.exec(
        "drop trigger kit_desktop_opt_in; delete from kit_denials where resource='desktop.verify'; pragma user_version=65",
      )
      p.db.close()
      p = new Pack(packs, id)
      const assets = join(root, 'dist', 'assets')
      await mkdir(assets, { recursive: true })
      await mkdir(join(root, 'dist', 'game-icons'))
      await writeFile(
        join(root, 'dist/game-icons/-gi-circle-forest.svg'),
        '<svg/>',
      )
      await writeFile(join(root, 'package.json'), '{"name":"wolfpack-desktop"}')
      await writeFile(
        join(root, 'dist/index.html'),
        '<script src="./assets/index-fixture.js"></script><link href="./assets/index-fixture.css">',
      )
      await writeFile(join(assets, 'index-fixture.js'), 'document.title = "Wolfpack"')
      await writeFile(join(assets, 'index-fixture.css'), 'body{}')
      await symlink(join(root, 'package.json'), join(assets, 'outside.js'))
      await assert.rejects(readDesktopBuild(root), /access/i)
      await rm(join(assets, 'outside.js'))
      assert.equal((await readDesktopBuild(root)).js, 'index-fixture.js')
      await writeFile(
        join(root, 'dist/index.html'),
        '<script type="module" src="./assets/client-shared.js"></script>' +
          '<script type="module" src="./assets/main-fixture.js"></script>' +
          '<link rel="stylesheet" href="./assets/main-style.css">',
      )
      await writeFile(join(assets, 'client-shared.js'), 'export const title = "Wolfpack"')
      await writeFile(join(assets, 'main-fixture.js'), 'import { title } from "./client-shared.js"; document.title = title')
      await writeFile(join(assets, 'main-style.css'), 'body{}')
      const build = await readDesktopBuild(root)
      assert.equal(build.js, 'main-fixture.js')
      assert.equal(build.css, 'main-style.css')
      assert(build.files['assets/client-shared.js'])
      const source = await mount(p, root)
      p.run('update pack_workspace set homebase=?', root)
      const task = p.message(
        thread,
        'Verify this UI change with desktop screenshots.',
      )
      p.run("update tasks set state='running',epoch=epoch+1 where id=?", task)
      const segment = randomUUID()
      p.run(
        'insert into segments(id,thread,task,manifest) values(?,?,?,?)',
        segment,
        thread,
        task,
        JSON.stringify({ workspace: { homebase: root } }),
      )
      const principal = agentPrincipal(
        p,
        p.one('select * from tasks where id=?', task),
        segment,
      )
      const adapter = () =>
        accountToolkit(p, principal, AbortSignal.timeout(15000))
      let passed = true
      const image = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6D3MAAAAASUVORK5CYII=',
        'base64',
      )
      bindDiagnostics(async (op) => {
        assert.equal(op, 'desktopCapture')
        return {
          png: image.toString('base64'),
          electron: 'fixture',
          viewport: { width: 1000, height: 720, zoom: 1 },
          measurements: { wolfWidth: 32, wolfHeight: 32 },
          checks: {
            opensRivetChat: passed,
            wolfFitsButton: true,
            buttonHitTarget: true,
          },
        }
      })
      const allow = (enabled: boolean) =>
        toolkitCommand(p, 'toolkitAccess', {
          member,
          resource: 'desktop.verify',
          enabled,
        })
      assert(!adapter().tools.some((t) => t.id === 'desktop.verify'))
      assert.equal(
        (await adapter().call('desktop.verify', {})).outcome,
        'denied',
      )
      await allow(true)
      assert(adapter().tools.some((t) => t.id === 'desktop.verify'))
      const first = await adapter().call('desktop.verify', {})
      assert.equal(first.outcome, 'ok', first.summary)
      const comparison = await adapter().call('desktop.verify', {
        baseline: first.id,
      })
      assert.equal(comparison.outcome, 'ok', comparison.summary)
      const proof = desktopPublication(p, principal, comparison.id, source)
      assert.deepEqual(proof.before, image)
      assert.deepEqual(proof.after, image)
      const md = proof.markdown('fixture/demo', 'a'.repeat(40))
      for (const label of ['before', 'after'])
        assert(md.includes('/' + proof.dir + '/' + label + '.png?raw=true)'))
      assert.throws(
        () =>
          desktopPublication(
            p,
            { ...principal, session: randomUUID() },
            comparison.id,
            source,
          ),
        /conversation/,
      )
      passed = false
      const failed = await adapter().call('desktop.verify', {
        baseline: first.id,
      })
      assert.equal(failed.outcome, 'failed')
      assert.equal(failed.artifacts.length, 3)
      assert.throws(
        () => desktopPublication(p, principal, failed.id, source),
        /passing/,
      )
      await allow(false)
      await allow(true)
      assert.throws(
        () => desktopPublication(p, principal, comparison.id, source),
        /retained/,
      )
      await assert.rejects(
        toolkitCommand(p, 'toolkitEvidence', {
          member,
          id: comparison.artifacts[2],
        }),
      )
    } finally {
      p.db.close()
      await rm(base, { recursive: true, force: true })
    }
  },
)
