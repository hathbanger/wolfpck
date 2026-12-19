import { mount, tick } from '../runtime/toolkit/sources.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, rm, readFile, writeFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  editablePath,
  inspectEnvironments,
  inspectPath,
  inspectRelease,
} from '../runtime/toolkit/github-repository.ts'
import { listCommands, runCommand } from '../runtime/toolkit/computer.ts'
import { KitError } from '../runtime/toolkit/contracts.ts'
import { Pack } from '../runtime/store.ts'
import { saveWorkspace, storedWorkspace } from '../runtime/pack-config.ts'
import { codexSandbox } from '../runtime/codex.ts'
import { accountToolkit, piToolkit } from '../runtime/toolkit/adapters.ts'
import {
  ownerPrincipal,
  agentPrincipal,
  discover,
  toolkitCommand,
  invoke,
} from '../runtime/toolkit/host.ts'

const linuxCommandProof = process.platform === 'linux' && process.env.WOLFPACK_BWRAP_PROOF === '1'

test('revoking workspace editing fences unrestricted terminal fallback and stops an in-flight terminal write',async t=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'terminal-workspace-revoke-')))
  const repo=join(dir,'project'),p=new Pack(join(dir,'profile','packs'),randomUUID(),'Terminal fixture')
  t.after(async()=>{p.db.close();await rm(dir,{recursive:true,force:true})})
  await mkdir(repo)
  await writeFile(join(repo,'readme.txt'),'readable')
  await mount(p,repo)
  p.run('update pack_workspace set homebase=? where id=1',repo)
  const thread=p.agent('Patch','Engineering','P',{provider:'ollama',model:'fixture'})
  const member=p.one('select owner from threads where id=?',thread).owner
  const id=p.message(thread,'Update this workspace using the terminal.',true)
  p.run("update tasks set state='running',epoch=epoch+1 where id=?",id)
  const segment=randomUUID()
  p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',segment,thread,id,JSON.stringify({workspace:{homebase:repo}}))
  const c=agentPrincipal(p,p.one('select * from tasks where id=?',id),segment)
  const toolkit=()=>accountToolkit(p,c,new AbortController().signal)
  assert.ok(toolkit().tools.some(tool=>tool.id==='computer.terminal'))
  const started=join(repo,'terminal-started.txt'),late=join(repo,'terminal-late.txt')
  const pending=toolkit().call('computer.terminal',{command:'sh',cwd:repo,args:['-c',
    'printf started > "$1"; trap "" TERM; sleep 1; printf late > "$2"','fixture',started,late]})
  for(let i=0;i<60;i++){
    if(await readFile(started,'utf8').catch(()=>''))break
    await new Promise(resolve=>setTimeout(resolve,10))
  }
  assert.equal(await readFile(started,'utf8'),'started')
  await toolkitCommand(p,'toolkitAccess',{member,resource:'workspace.edit',enabled:false})
  assert.equal((await pending).outcome,'unknown')
  assert.ok(!toolkit().tools.some(tool=>tool.id==='computer.terminal'))
  assert.equal(discover(p,c).find(tool=>tool.id==='computer.terminal')?.allowed,false)
  const retry=await invoke(p,c,'computer.terminal',{command:'sh',cwd:dir,args:['-c','printf bypass > "$1"','fixture',late]})
  assert.equal(retry.outcome,'denied')
  assert.match(retry.summary,/Workspace editing is disabled/)
  await assert.rejects(readFile(late),{code:'ENOENT'})
  if(process.platform==='darwin') {
    const read=await invoke(p,c,'computer.run',{command:'cat',args:['readme.txt'],location:'workspace'})
    assert.equal(read.outcome,'ok',read.summary)
    assert.match((read.data as {stdout:string}).stdout,/readable/)
  }
  await toolkitCommand(p,'toolkitAccess',{member,resource:'workspace.edit',enabled:true})
  const restored=await invoke(p,c,'computer.terminal',{command:'sh',cwd:repo,args:['-c','printf restored > "$1"','fixture',late]})
  assert.equal(restored.outcome,'ok',restored.summary)
  assert.equal(await readFile(late,'utf8'),'restored')
})

test('environment evidence resolves named policies, separates unknowns, and paginates both lists', async () => {
  const name = 'QA/West'
  const route = 'environments/QA%2FWest'
  const rules = {
    name,
    can_admins_bypass: false,
    protection_rules: [{ type: 'required_reviewers', prevent_self_review: true, reviewers: [{ reviewer: { login: 'private-person' } }] }],
    deployment_branch_policy: { custom_branch_policies: true },
  }
  const api = async (endpoint: string) => {
    if (endpoint === 'environments?per_page=30&page=1')
      return { total_count: 31, environments: Array.from({ length: 30 }, () => ({ name })) }
    if (endpoint === route) return rules
    assert.equal(endpoint, route + '/deployment-branch-policies?per_page=30&page=2')
    return { total_count: 31, branch_policies: [{ type: 'tag', name: 'v*' }] }
  }
  assert.equal((await inspectEnvironments(api, undefined, 1)).next, 2)
  const details = await inspectEnvironments(api, name, 2)
  assert.deepEqual(details, { items: [{
    name, administratorsCanBypass: false, branchPolicy: 'selected patterns',
    protectionRules: [{ type: 'required_reviewers', preventsSelfReview: true, reviewerCount: 1 }],
    patterns: [{ type: 'tag', pattern: 'v*' }],
  }], next: null })
  const denied = await inspectEnvironments(async endpoint => {
    if (endpoint === route) return { ...rules, can_admins_bypass: undefined, protection_rules: undefined }
    throw new KitError('denied', 'Account cannot read policy patterns.')
  }, name, 1)
  assert.deepEqual(denied.items[0], {
    name, administratorsCanBypass: 'unknown', branchPolicy: 'selected patterns',
    protectionRules: 'unknown', patternsError: 'Account cannot read policy patterns.',
  })
  const unrestricted = await inspectEnvironments(async () => ({ name, protection_rules: [], deployment_branch_policy: null }), name, 1)
  assert.deepEqual(unrestricted.items[0], { name, administratorsCanBypass: 'unknown', branchPolicy: 'unrestricted', protectionRules: [] })
  await assert.rejects(inspectEnvironments(async () => assert.fail('unexpected request'), '../other', 1), /environment name/)
  await assert.rejects(inspectEnvironments(async () => ({ name: 'another' }), name, 1), /confirm the selected environment/)
})

test('release evidence reads published notes and resolves exact lightweight or annotated tags', async () => {
  const tag = 'stable/v1.2.3+local'
  const commit = '1'.repeat(40)
  const annotation = '2'.repeat(40)
  const publishedAt = '2026-12-11T00:54:13Z'
  const release = {
    tag_name: tag,
    target_commitish: 'main',
    draft: false,
    published_at: publishedAt,
    prerelease: false,
    body: '## Changes\n### Runtime\nnpm_' + 'a'.repeat(36),
  }
  const ref = { ref: 'refs/tags/' + tag, object: { type: 'commit', sha: commit } }
  const routes: Record<string, unknown> = {
    'releases/tags/stable%2Fv1.2.3%2Blocal': release,
    'git/ref/tags/stable/v1.2.3%2Blocal': ref,
    ['git/tags/' + annotation]: { sha: annotation, object: ref.object },
  }
  const api = async (path: string) => {
    assert(Object.hasOwn(routes, path), 'unrecognized release receipt request')
    return routes[path]
  }
  const read = () => inspectRelease(api, 'example/project', tag)
  const result = await read()
  assert.deepEqual(result, {
    url: 'https://github.com/example/project/releases/tag/stable%2Fv1.2.3%2Blocal',
    revision: commit,
    text: '## Changes\n### Runtime\n[redacted]',
    items: [{ tag, publishedAt, prerelease: false, notesTruncated: false }],
  })
  routes['git/ref/tags/stable/v1.2.3%2Blocal'] = { ...ref, object: { type: 'tag', sha: annotation } }
  assert.deepEqual(await read(), result)
  routes['git/tags/' + annotation] = { sha: annotation, object: { type: 'blob', sha: commit } }
  await assert.rejects(read, /resolve the release tag to a commit/)
  routes['releases/tags/stable%2Fv1.2.3%2Blocal'] = { ...release, draft: true }
  await assert.rejects(read, /confirm a published release/)
  await assert.rejects(inspectRelease(api, 'example/project', '../main'), /exact GitHub release tag/)
})

test('repository browsing reads workflow definitions at their revision and filters credentials and links', async () => {
  const rev = '0'.repeat(40),
    gh = '1'.repeat(40),
    workflows = '2'.repeat(40),
    blob = '3'.repeat(40)
  const entry = (path: string, sha: string, mode = '040000') => ({
    path,
    sha,
    mode,
    type: mode === '040000' ? 'tree' : 'blob',
  })
  const text = 'name: CI\n' + 'npm_' + 'a'.repeat(36)
  const objects: Record<string, unknown> = {
    ['git/trees/' + rev]: {
      tree: [
        entry('.github', gh),
        entry('.env', blob, '100644'),
        entry('alias', blob, '120000'),
      ],
    },
    ['git/trees/' + gh]: { tree: [entry('workflows', workflows)] },
    ['git/trees/' + workflows]: { tree: [entry('ci.yml', blob, '100644')] },
    ['git/blobs/' + blob]: {
      size: text.length,
      encoding: 'base64',
      content: Buffer.from(text).toString('base64'),
    },
  }
  const read = (path: string, offset = 0) =>
    inspectPath(
      async (route) => {
        assert(Object.hasOwn(objects, route), 'unrecognized Git object')
        return objects[route]
      },
      rev,
      path,
      offset,
      new AbortController().signal,
    )
  assert.equal((await read('')).text, '.github/')
  assert.equal(
    (await read('.github/workflows')).text,
    '.github/workflows/ci.yml',
  )
  assert.equal(
    (await read('.github/workflows/ci.yml', 6)).text,
    'CI\n[redacted]',
  )
  for (const path of ['alias', '.env', '.github/../private', 'missing'])
    await assert.rejects(read(path))
  assert.throws(() => editablePath('.github/workflows/ci.yml'))
  assert.equal(editablePath('.changeset/brave-wolves-run.md'), '.changeset/brave-wolves-run.md')
  for (const path of ['.changeset/config.json', '.changeset/README', '.changeset/nested/x.md', '.changeset/../.env.md', '.changeset/.hidden.md', 'docs/.changeset/x.md'])
    assert.throws(() => editablePath(path), path)
})

test('every membership discovers desktop and provider operations through Pi and account tools; revocation applies on dispatch', async () => {
  const base = await mkdtemp(join(tmpdir(), 'wp-computer-members-'))
  const p = new Pack(base, randomUUID(), 'Team')
  try {
    for (const name of ['Early', 'Later']) {
      const thread = p.agent(name, 'Engineer', name[0], {
        provider: 'ollama',
        model: 'qwen3:8b',
      })
      const member = p.one('select owner from threads where id=?', thread).owner
      const c = ownerPrincipal(p, member),
        signal = new AbortController().signal
      const peer = { ...c, privateAccess: false, goalRecipient: true }
      for (const id of [
        'computer.tools',
        'computer.run',
        'github.repository',
        'npm.trust',
      ]) {
        assert(accountToolkit(p, c, signal).tools.some((t) => t.id === id))
        assert(
          piToolkit(p, peer, signal).some(
            (t) => t.name === 'pack_' + id.replaceAll('.', '_') || t.name === 'pack_tools_call',
          ),
        )
      }
      if (name === 'Early') {
        await toolkitCommand(p, 'toolkitAccess', {
          member,
          resource: 'computer.run',
          enabled: false,
        })
        assert.equal(
          (await invoke(p, c, 'computer.run', { command: 'sort' })).outcome,
          'denied',
        )
      } else if (process.platform === 'darwin' || linuxCommandProof) {
        const r = await invoke(p, c, 'computer.run', {
          command: 'sort',
          args: ['-r'],
          stdin: 'a\nz\n',
        })
        assert.equal(r.outcome, 'ok', r.summary)
        assert.equal((r.data as { stdout: string }).stdout, 'z\na\n')
        assert.equal(
          p.one('select member from kit_activity where id=?', r.id).member,
          member,
        )
      }
    }
  } finally {
    p.db.close()
    await rm(base, { recursive: true, force: true })
  }
})

test(
  'installed commands consume supplied files and stdin without reading unrelated local files',
  { skip: process.platform !== 'darwin' && !linuxCommandProof },
  async () => {
    const s = new AbortController().signal,
      dir = await realpath(await mkdtemp(join(tmpdir(), 'wp-inputs-')))
    try {
      const found = await listCommands('sort', 0, s)
      assert(found.commands.includes('sort'))
      const token = randomUUID()
      const outside = join(dir, 'outside.txt')
      await writeFile(outside, token)
      const r = await runCommand('sort', ['rows.txt'], '', s, [
        { path: 'rows.txt', body: 'pear\napple\n' },
      ])
      assert.equal(r.stdout, 'apple\npear\n')
      assert.equal(r.exitCode, 0)
      const denied = await runCommand('cat', [outside], '', s)
      assert.notEqual(denied.exitCode, 0)
      assert(!denied.stdout.includes(token))
      if (process.platform === 'darwin') {
        // Exercise the nested launch used by Playwright without launching a real GUI.
        const bundle = join(dir, 'Electron.app/Contents/MacOS')
        await mkdir(bundle, { recursive: true })
        await copyFile('/usr/bin/true', join(bundle, 'Electron'))
        const child = await runCommand('node', ['-e',
          "const child = require('node:child_process').spawnSync(process.argv[1]); console.log(child.error?.code ?? child.status)",
          join(bundle, 'Electron'),
        ], '', s, [], { root: dir, excluded: [] })
        assert.equal(child.exitCode, 0, child.stderr)
        assert.match(child.stdout.trim(), /^(EPERM|EACCES)$/)
      }
      await assert.rejects(
        runCommand('sort', [], '', s, [
          { path: '../outside.txt', body: token },
        ]),
      )
      await assert.rejects(
        runCommand('no-such-command-' + randomUUID(), [], '', s),
        /not found/,
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  },
)

test(
  'installed commands receive only current indexed files allowed for that membership',
  { skip: process.platform !== 'darwin' && !linuxCommandProof },
  async () => {
    const base = await realpath(
      await mkdtemp(join(tmpdir(), 'wp-command-source-')),
    )
    const repo = join(base, 'repo'),
      p = new Pack(join(base, 'profile', 'packs'), randomUUID(), 'Files')
    try {
      const workflow = '.github/workflows/test.yml'
      await mkdir(join(repo, '.github', 'workflows'), { recursive: true })
      await writeFile(join(repo, workflow), 'name: Compile\n')
      await writeFile(join(repo, '.env'), 'hidden')
      const source = await mount(p, repo)
      await tick(p)
      assert(
        !p.rows(
          'select 1 from kit_files where source=? and path=?',
          source,
          '.env',
        ).length,
      )
      const hash = p.one(
        'select hash from kit_files where source=? and path=?',
        source,
        workflow,
      ).hash
      const h = p.agent('Patch', 'Engineer', 'P', {
        provider: 'ollama',
        model: 'fixture',
      })
      const c = ownerPrincipal(
        p,
        p.one('select owner from threads where id=?', h).owner,
      )
      const args = {
        command: 'cat',
        args: [workflow],
        source,
        files: [{ path: workflow, hash }],
      }
      if (linuxCommandProof) {
        saveWorkspace(p, 'Files', { ...storedWorkspace(p), homebase: repo })
        const state = await toolkitCommand(p, 'toolkitState', { member: c.member })
        assert.equal(state.tools.find((tool: { id: string }) => tool.id === 'computer.run')?.state, 'temporary inputs')
        const workspace = await invoke(p, c, 'computer.run', { command: 'pwd', location: 'workspace' })
        assert.equal(workspace.outcome, 'setup_required')
        assert.match(workspace.summary, /location=inputs/)
      }
      const result = await invoke(p, c, 'computer.run', args)
      assert.equal(result.outcome, 'ok', result.summary)
      assert.equal((result.data as { location: string }).location, 'inputs')
      assert.equal(
        (result.data as { stdout: string }).stdout,
        'name: Compile\n',
      )
      await writeFile(join(repo, workflow), 'name: Renamed\n')
      assert.equal((await invoke(p, c, 'computer.run', args)).outcome, 'stale')
      await toolkitCommand(p, 'toolkitAccess', {
        member: c.member,
        resource: source,
        enabled: false,
      })
      assert.equal((await invoke(p, c, 'computer.run', args)).outcome, 'denied')
    } finally {
      p.db.close()
      await rm(base, { recursive: true, force: true })
    }
  },
)


test('owner chat tools use the selected worktree, installed interpreters, subprocesses and generated reports', {skip:process.platform !== 'darwin'}, async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(),'wp-real-commands-')))
  const repo = join(dir,'project'), p = new Pack(join(dir,'profile','packs'),randomUUID(),'Tools')
  try {
    await mkdir(repo)
    await writeFile(join(repo,'module.js'),'export const modules = 4')
    await writeFile(join(dir,'outside.txt'),'outside')
    const source = await mount(p,repo)
    p.run('update pack_workspace set homebase=? where id=1',repo)
    const thread = p.agent('Patch','Engineering','P',{provider:'ollama',model:'fixture'})
    const task = p.message(thread,'Analyze this project with the installed scanner.')
    p.run("update tasks set state='running',epoch=epoch+1 where id=?",task)
    const segment = randomUUID()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',segment,thread,task,JSON.stringify({workspace:{homebase:repo}}))
    const c = agentPrincipal(p,p.one('select * from tasks where id=?',task),segment)
    const call = accountToolkit(p,c,new AbortController().signal).call
    const scan = await call('computer.run',{command:'sh',args:['-c','mkdir -p graphify-out && wc -c < module.js > graphify-out/GRAPH_REPORT.md']})
    assert.equal(scan.outcome,'ok',scan.summary)
    const report = await call('computer.run',{command:'cat',args:['graphify-out/GRAPH_REPORT.md']})
    assert.equal(report.outcome,'ok')
    assert.equal(Number((report.data as {stdout:string}).stdout),24)
    assert.equal((await call('computer.run',{command:'cat',args:[join(dir,'outside.txt')]})).outcome,'failed')
    const peerThread = p.agent('Builder','Implement changes','B',{provider:'ollama',model:'fixture'})
    const peer = p.one('select owner from threads where id=?',peerThread).owner
    const request = p.one("select id from events where task=? and author='owner'",task).id
    const child = p.consult(p.one('select * from tasks where id=?',task),peer,request,'Implement the assigned change.','Return the changed files and tests.')
    p.run("update tasks set state='running',epoch=epoch+1 where id=?",child)
    const job = p.one('select * from tasks where id=?',child)
    const handoffSegment = randomUUID()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',handoffSegment,job.thread,child,JSON.stringify({workspace:{homebase:repo}}))
    const receiver = agentPrincipal(p,job,handoffSegment)
    const tools = () => accountToolkit(p,receiver,new AbortController().signal)
    assert(tools().tools.some(tool=>tool.id==='workspace.edit'))
    assert.equal(codexSandbox(repo, tools()), 'workspace-write')
    assert.equal(codexSandbox(undefined, tools()), 'read-only')
    const patch = 'diff --git a/handoff.txt b/handoff.txt\nnew file mode 100644\n--- /dev/null\n+++ b/handoff.txt\n@@ -0,0 +1 @@\n+implemented\n'
    const edit = await tools().call('workspace.edit',{patch})
    assert.equal(edit.outcome,'ok',JSON.stringify(edit))
    assert.equal(await readFile(join(repo,'handoff.txt'),'utf8'),'implemented\n')
    for (const member of [c.member,peer]) {
      await toolkitCommand(p,'toolkitAccess',{member,resource:'workspace.edit',enabled:false})
      assert(!tools().tools.some(tool=>tool.id==='workspace.edit'))
      assert.equal(codexSandbox(repo, tools()), 'read-only')
      assert.equal((await tools().call('workspace.edit',{patch})).outcome,'denied')
      const attempt=await tools().call('computer.run',{command:'sh',args:['-c','echo overwrite > handoff.txt']})
      assert.equal(attempt.outcome,'failed')
      assert.equal((attempt.data as {writable:boolean}).writable,false)
      assert.equal(await readFile(join(repo,'handoff.txt'),'utf8'),'implemented\n')
      assert.equal((await tools().call('computer.run',{command:'cat',args:['handoff.txt']})).outcome,'ok')
      await toolkitCommand(p,'toolkitAccess',{member,resource:'workspace.edit',enabled:true})
    }
    p.run("update roots set objective='Keep this task read-only. Inspect the code.' where id=?",c.root)
    const inspect=agentPrincipal(p,job,handoffSegment)
    assert(!accountToolkit(p,inspect,new AbortController().signal).tools.some(tool=>tool.id==='workspace.edit'))
    assert.equal(codexSandbox(repo, accountToolkit(p,inspect,new AbortController().signal)), 'read-only')
    assert.equal((await invoke(p,inspect,'workspace.edit',{patch})).outcome,'denied')
    p.run("update roots set objective='Read-only mode breaks file previews. Fix it.' where id=?", c.root)
    assert(accountToolkit(p,agentPrincipal(p,job,handoffSegment),new AbortController().signal).tools.some(tool => tool.id==='workspace.edit'))
    const shared = {...c,privateAccess:false,goalRecipient:true}
    assert.equal((await invoke(p,shared,'computer.run',{command:'pwd',location:'workspace'})).outcome,'denied')
    await toolkitCommand(p,'toolkitAccess',{member:c.member,resource:source,enabled:false})
    assert.equal((await call('computer.run',{command:'pwd'})).outcome,'denied')
  } finally {
    p.db.close()
    await rm(dir,{recursive:true,force:true})
  }
})

test('command failures expose safe repair fields and task-scoped, scrubbed output', {skip:process.platform !== 'darwin'}, async () => {
  const dir = await mkdtemp(join(tmpdir(),'wp-command-feedback-'))
  const p = new Pack(dir,randomUUID(),'Feedback')
  try {
    const thread = p.agent('Patch','Engineering','P',{provider:'ollama',model:'fixture'})
    const principal = () => {
      const task = p.message(thread,'Run the fixture command.')
      p.run("update tasks set state='running',epoch=epoch+1 where id=?",task)
      const run = randomUUID()
      p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)',run,thread,task,'{}')
      return agentPrincipal(p,p.one('select * from tasks where id=?',task),run)
    }
    const c = principal()
    const rejected = 'rejected-value-fixture'
    const validation = await invoke(p,c,'computer.run',{command:'/tmp/'+rejected,location:rejected,args:[9],[rejected]:true})
    assert.equal(validation.outcome,'failed')
    assert.match(validation.summary,/command expects the documented format/)
    assert.match(validation.summary,/location accepts workspace, inputs/)
    assert.match(validation.summary,/args\[0\] expects string/)
    assert.doesNotMatch(validation.summary,/rejected-value-fixture/)
    const preflight = await invoke(p,c,'toolkit.check',{tool:'computer.run',input:{command:'/tmp/'+rejected,[rejected]:true}})
    assert.match(preflight.summary,/command expects the documented format/)
    assert.doesNotMatch(preflight.summary,/rejected-value-fixture/)
    const scoped = await invoke(p,{...c,privateAccess:false,goalRecipient:true},'computer.run',{command:'pwd',location:'workspace'})
    assert.equal(scoped.outcome,'denied')
    assert.match(scoped.summary,/location=inputs/)

    const result = await invoke(p,c,'computer.run',{command:'node',location:'inputs',args:['-e',String.raw`
      process.stdout.write("start\n" + "a".repeat(6200) + "\npassword=fixture-secret-value\nmiddle-fixture\n" + "z".repeat(7000) + "\nfinal stdout\n");
      process.stderr.write("e".repeat(2000) + "\nfinal stderr\n");
      process.exitCode = 7;
    `]})
    assert.equal(result.outcome,'failed',result.summary)
    const data = result.data as {stdout:string;stderr:string;exitCode:number;outputEvidence:string;truncated:boolean}
    assert.equal(data.exitCode,7)
    assert.equal(data.truncated,true)
    assert.match(data.stdout,/^start[\s\S]*final stdout\n$/)
    assert.match(data.stderr,/final stderr\n$/)
    const saved = p.one('select bytes from kit_evidence where id=?',data.outputEvidence)
    assert.doesNotMatch(Buffer.from(saved.bytes).toString(),/fixture-secret-value/)
    const page = await invoke(p,c,'computer.output',{id:data.outputEvidence,stream:'stdout',offset:6000})
    assert.equal(page.outcome,'ok',page.summary)
    assert.match((page.data as {text:string}).text,/password=\[redacted\]\nmiddle-fixture/)
    assert.equal((await invoke(p,principal(),'computer.output',{id:data.outputEvidence,stream:'stdout'})).outcome,'denied')

    if ((await invoke(p,c,'computer.tools',{query:'rg'})).outcome === 'ok' &&
        (await import('node:child_process')).spawnSync('rg',['--version']).status === 0) {
      const absent = await invoke(p,c,'computer.run',{command:'rg',args:['missing','-'],stdin:'available\n'})
      assert.equal(absent.outcome,'ok',absent.summary)
      assert.equal((absent.data as {exitCode:number;noMatches:boolean}).exitCode,1)
      assert.equal((absent.data as {noMatches:boolean}).noMatches,true)
      const bad = await invoke(p,c,'computer.run',{command:'rg',args:['[','-'],stdin:'available\n'})
      assert.equal(bad.outcome,'failed')
      assert.equal((bad.data as {exitCode:number}).exitCode,2)
    }
    await toolkitCommand(p,'toolkitAccess',{member:c.member,resource:'computer.run',enabled:false})
    const denied = await invoke(p,c,'computer.output',{id:data.outputEvidence,stream:'stdout'})
    assert.equal(denied.outcome,'denied')
  } finally { p.db.close(); await rm(dir,{recursive:true,force:true}) }
})
