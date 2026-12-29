import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  mkdtemp,
  cp,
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
import { catalog } from '../runtime/toolkit/contracts.ts'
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
      bindDiagnostics(async (op, args) => {
        assert.equal(op, 'desktopCapture')
        return {
          png: image.toString('base64'),
          electron: 'fixture',
          viewport: { width: 1000, height: 720, zoom: 1 },
          measurements: { wolfWidth: 32, wolfHeight: 32 },
          checks: args.flow ? { buttonsClicked: false, headingVisible: false } : {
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
      const missing = await adapter().call('desktop.verify', {
        flow: { buttons: ['Allow once'], heading: 'Waiting for merge conditions' },
      })
      assert.equal(missing.outcome, 'failed')
      assert.match(missing.summary, /not a permission denial/)
      assert.match(missing.summary, /disposable test that sets up that state/)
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
      // The desktop owner path may build a candidate worktree inside the mounted homebase.
      // Its built bytes and receipt must describe that candidate, and cannot escape grants.
      passed = true
      const candidate = join(root, 'preview-candidate')
      await mkdir(candidate)
      await cp(join(root,'dist'),join(candidate,'dist'),{recursive:true})
      await cp(join(root,'package.json'),join(candidate,'package.json'))
      await writeFile(join(candidate,'dist/assets/main-fixture.js'),'document.title = "Candidate"')
      const candidateSegment=randomUUID()
      p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',candidateSegment,thread,task,
        JSON.stringify({workspace:{homebase:root}}))
      const candidatePrincipal=agentPrincipal(p,p.one('select * from tasks where id=?',task),candidateSegment)
      const candidateAdapter=()=>accountToolkit(p,candidatePrincipal,AbortSignal.timeout(15000))
      const candidateBuild = await readDesktopBuild(candidate)
      assert.notEqual(candidateBuild.digest,build.digest)
      const candidateProof = await candidateAdapter().call('desktop.verify',{directory:'preview-candidate'})
      assert.equal(candidateProof.outcome,'ok',candidateProof.summary)
      const candidateReport = candidateProof.data as {directory:string;build:string}
      assert.equal(candidateReport.directory,'preview-candidate')
      assert.equal(candidateReport.build,candidateBuild.digest)
      assert.equal((await candidateAdapter().call('desktop.verify',{baseline:candidateProof.id})).outcome,'conflict')
      assert.equal((await candidateAdapter().call('desktop.verify',{directory:'preview-candidate',baseline:candidateProof.id})).outcome,'ok')
      const scratch = join(root, '.build/scratch')
      await mkdir(join(scratch, 'secrets'), { recursive: true })
      await cp(candidate, join(scratch, 'my-fix'), { recursive: true })
      await cp(candidate, join(scratch, 'secrets/copy'), { recursive: true })
      await cp(candidate, join(root, '.hidden'), { recursive: true })
      await symlink(candidate, join(scratch, 'linked'))
      const verify = (directory: string) => candidateAdapter().call('desktop.verify', { directory })
      const fromScratch = await verify('.build/scratch/my-fix')
      assert.equal(fromScratch.outcome, 'ok', fromScratch.summary)
      assert.equal((fromScratch.data as { directory: string }).directory, '.build/scratch/my-fix')
      const preflight = await candidateAdapter().call('toolkit.check', { tool: 'desktop.verify', input: { directory: '.build/scratch/my-fix' } })
      assert.equal((preflight.data as { status: string }).status, 'available', JSON.stringify(preflight.data))
      for (const directory of ['.build/scratch/linked', '.build/scratch/secrets/copy', '.hidden'])
        assert.equal((await verify(directory)).outcome, 'denied', directory)
      const candidateSource = await mount(p,candidate)
      await toolkitCommand(p,'toolkitAccess',{member,resource:candidateSource,enabled:false})
      assert.equal((await candidateAdapter().call('desktop.verify',{directory:'preview-candidate'})).outcome,'denied')
      const deniedPreflight=await candidateAdapter().call('toolkit.check',{tool:'desktop.verify',input:{directory:'preview-candidate'}})
      assert.equal((deniedPreflight.data as {status:string}).status,'denied')
      await toolkitCommand(p,'toolkitAccess',{member,resource:candidateSource,enabled:true})

      // A regular agent without authenticated owner provenance can still capture
      // offscreen, but cannot open a visible preview. The owner test can.
      assert.equal((await candidateAdapter().call('desktop.verify',{directory:'preview-candidate',showPreview:true})).outcome,'denied')
      const previewId=randomUUID()
      let calls:string[]=[]
      let revokeDuringCapture=false, revokeDuringReveal=false, loseRevealReply=false, walkthroughPassed=true
      bindDiagnostics(async (op,args)=>{
        calls.push(op)
        if (op==='desktopPreviewShow') {
          if (revokeDuringReveal) p.run('insert or ignore into kit_denials values(?,?)',member,candidateSource)
          if (loseRevealReply) throw Error('No desktop connected')
          return {id:args.id,title:'Wolfpack Preview — sample data',visible:true}
        }
        if (op==='desktopPreviewConfirm') return {id:args.id,visible:true}
        if (op==='desktopPreviewClose') return {id:args.id,closed:true}
        assert.equal(op,'desktopCapture')
        assert.equal(args.showPreview,true)
        if (revokeDuringCapture) p.run('insert or ignore into kit_denials values(?,?)',member,candidateSource)
        return {png:image.toString('base64'),pendingPreview:previewId,electron:'fixture',viewport:{width:1000,height:720,zoom:1},measurements:{},checks:{sevenRows:walkthroughPassed}}
      })
      const previewTest=()=>toolkitCommand(p,'toolkitTest',{member,tool:'desktop.verify',input:{directory:'preview-candidate',scene:'task-activity',showPreview:true}})
      const shown=await previewTest()
      assert.equal(shown.outcome,'ok',shown.summary)
      assert.deepEqual(shown.data.preview,{id:previewId,title:'Wolfpack Preview — sample data',visible:true})
      assert.deepEqual(calls,['desktopCapture','desktopPreviewShow','desktopPreviewConfirm'])
      calls=[]
      walkthroughPassed=false
      const failedWalkthrough=await previewTest()
      assert.equal(failedWalkthrough.outcome,'failed')
      assert.equal(failedWalkthrough.data.preview,undefined)
      assert.ok(failedWalkthrough.artifacts.length>0)
      assert.deepEqual(calls,['desktopCapture','desktopPreviewClose'])
      calls=[]
      walkthroughPassed=true
      revokeDuringCapture=true
      const revoked=await previewTest()
      assert.equal(revoked.outcome,'denied')
      assert.deepEqual(calls,['desktopCapture','desktopPreviewClose'])
      p.run('delete from kit_denials where member=? and resource=?',member,candidateSource)
      calls=[]
      revokeDuringCapture=false
      revokeDuringReveal=true
      assert.equal((await previewTest()).outcome,'denied')
      assert.deepEqual(calls,['desktopCapture','desktopPreviewShow','desktopPreviewClose'])
      p.run('delete from kit_denials where member=? and resource=?',member,candidateSource)
      calls=[]
      revokeDuringReveal=false
      loseRevealReply=true
      assert.notEqual((await previewTest()).outcome,'ok')
      assert.deepEqual(calls,['desktopCapture','desktopPreviewShow','desktopPreviewClose'])
    } finally {
      p.db.close()
      await rm(base, { recursive: true, force: true })
    }
  },
)

test('a checkout under .build/scratch can be verified, but git internals and parent folders cannot', () => {
  const input = catalog['desktop.verify'].input
  for (const directory of ['.', 'preview-candidate', '.build/scratch/my-fix', 'apps/.cache/site'])
    assert.equal(input.safeParse({ directory }).success, true, directory)
  for (const directory of ['..', '../other', '.build/../..', '.build/./x', '.git', '.git/worktrees', 'apps/.git/hooks', '/tmp', '.build//x'])
    assert.equal(input.safeParse({ directory }).success, false, directory)
})
