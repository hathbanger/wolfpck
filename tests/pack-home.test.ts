import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import {
  resetRecommendation,
  addRecommendedTeam,
} from '../runtime/team-audit.ts'
import { designAgent } from '../runtime/agent-design.ts'
import { invoke, ownerPrincipal } from '../runtime/toolkit/host.ts'
import { summary } from '../runtime/toolkit/toolkit-state.ts'
import { integrationSettings } from '../runtime/toolkit/integrations.ts'
import { packDashboard } from '../runtime/pack-dashboard.ts'
import { saveTeammateProfile } from '../runtime/teammate-profile.ts'
import { githubItemLink } from '../runtime/toolkit/evidence-url.ts'
import { displayTime } from '../ui/display-time.ts'

test('an existing teammate can gain a description and daily work without losing its role or expertise', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pack-profile-'))
  const id = randomUUID()
  let pack = new Pack(dir, id, 'Studio')
  try {
    const thread = pack.agent('Quill', 'Full operating brief', 'Q', {
      provider: 'ollama',
      model: 'test',
    })
    const member = pack.one(
      'select owner from threads where id=?',
      thread,
    ).owner
    saveTeammateProfile(pack, member, 'Issue intake', 'Write issues')
    pack.db.exec(
      'alter table teammate_profiles drop column description; alter table teammate_profiles drop column dayToDay; pragma user_version=64',
    )
    pack.db.close()
    pack = new Pack(dir, id)
    saveTeammateProfile(pack, member, undefined, undefined, {
      description: 'I turn ideas into issues.',
      dayToDay: 'Check for duplicates',
    })
    saveTeammateProfile(pack, member, 'Bug reports', 'Write issues')
    pack.db.close()
    pack = new Pack(dir, id)
    const row = pack.one(
      'select a.role,p.* from agents a join teammate_profiles p on p.member=a.id where a.id=?',
      member,
    )
    assert.deepEqual(
      { ...row },
      {
        member,
        role: 'Full operating brief',
        specialties: 'Bug reports',
        ownership: 'Write issues',
        description: 'I turn ideas into issues.',
        dayToDay: 'Check for duplicates',
      },
    )
  } finally {
    if (pack.db.isOpen) pack.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('starting over rotates the recommendation and archives only recruits from that generation on request', () => {
  for (const archive of [true, false]) {
    const dir = mkdtempSync(join(tmpdir(), 'pack-reset-')),
      p = new Pack(dir, randomUUID(), 'Studio')
    try {
      const revision = randomUUID(),
        model = { provider: 'ollama', model: 'test' } as const
      p.run('update pack_workspace set homebase=?', dir)
      const text = 'preserved history',
        manual = p.agent('Editor', 'Manual member', 'E', model)
      p.event(manual, null, 'owner', 'text', { text })
      const report = {
        team: [
          {
            id: 'releases',
            name: 'Releases',
            title: 'Release work',
            role: 'Write release notes.',
            firstTask: 'Draft the notes',
            evidence: ['homebase'],
          },
        ],
      }
      p.run(
        "insert into team_audit(id,revision,homebase,state,phase,report,at,questions,answers) values(1,?,?,'ready','Ready',?,?,?,?)",
        revision,
        dir,
        JSON.stringify(report),
        Date.now(),
        '[]',
        '{"goal":"Notes","answers":[]}',
      )
      const added = addRecommendedTeam(
        p,
        revision,
        [{ id: 'releases', name: 'Releases' }],
        model,
      )
      const member = p.one(
        'select owner from threads where id=?',
        added.threads[0],
      ).owner
      assert.deepEqual(
        resetRecommendation(p, revision, archive),
        archive ? [member] : [],
      )
      assert.throws(
        () => resetRecommendation(p, revision, true),
        /current recommendation/,
      )
      assert.equal(
        p.one('select count(*) n from active_agents').n,
        archive ? 1 : 2,
      )
      assert.equal(p.one('select count(*) n from team_recruits').n, 0)
      assert.equal(p.one('select state from team_audit').state, 'queued')
      assert.equal(
        p.one('select revision from first_assignments where member=?', member)
          .revision,
        revision,
      )
      assert.equal(
        JSON.parse(p.one('select body from events where thread=?', manual).body)
          .text,
        text,
      )
    } finally {
      p.db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
})
test('Network metrics stay Pack-scoped, passive, and exclude envelope contents', async () => {
  const base = mkdtempSync(join(tmpdir(), 'pack-relay-')),
    p = new Pack(base, randomUUID(), 'Studio'),
    q = new Pack(base, randomUUID(), 'Archive')
  try {
    const marker = 'never export private envelope text'
    const model = { provider: 'ollama', model: 'test' } as const
    const t = p.agent('One', 'Writer', 'W', model),
      u = p.agent('Two', 'Editor', 'E', model)
    const from = p.one('select owner from threads where id=?', t).owner,
      to = p.one('select owner from threads where id=?', u).owner
    p.run(
      "insert into outbox(id,body,state,tries) values(?,?,'persisted',2)",
      randomUUID(),
      JSON.stringify({
        from,
        to,
        thread: t,
        kind: 'question',
        text: marker,
        hold: { payload: marker },
      }),
    )
    const host = { peers: new Map() }
    const a = await packDashboard(p, host),
      b = await packDashboard(q, host)
    assert.equal(a.flow[0].retries, 1)
    assert.equal(a.routes[0].confirmed, 1)
    assert.equal(a.traffic[0].queued, null)
    assert.equal(a.week.length, 7)
    assert.equal(b.traffic.length, 0)
    assert.equal(b.routes.length, 0)
    assert.equal(host.peers.size, 0)
    assert.ok(!JSON.stringify(a).includes(marker))
  } finally {
    p.db.close()
    q.db.close()
    rmSync(base, { recursive: true, force: true })
  }
})
test('issue links retain their kind and share status across comment anchors, and timestamps include the day', () => {
  const base = 'https://github.com/org/repo/'
  assert.equal(
    githubItemLink(base + 'issues/9#issuecomment-123')?.url,
    base + 'issues/9',
  )
  assert.equal(githubItemLink(base + 'pull/12')?.kind, 'PR')
  assert.equal(githubItemLink(base + 'actions/runs/20'), undefined)
  assert.equal(
    githubItemLink('https://example.org/org/repo/pull/12'),
    undefined,
  )
  assert.match(
    displayTime(
      '2026-09-10T08:04:00Z',
      new Date('2026-09-11T08:04:00Z'),
      'UTC',
    ),
    /^Yesterday at /,
  )
})

test('the agent designer reviews actual tools, owner exclusions and unsupported capabilities', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pack-builder-tool-fit-'))
  const p = new Pack(dir,randomUUID(),'Intake')
  const draft = {name:'Scribe',role:'File issues.',description:'',specialties:'',ownership:'',dayToDay:''}
  try {
    const state = (id: string, member?: string, prospective = true) =>
      summary(p, member, prospective).tools.find(t => t.id === id)?.state
    assert.equal(state('team.consult'), 'needs teammate')
    const thread = p.agent('UI Scribe', 'File issues', 'S', { provider: 'ollama', model: 'test' })
    const member = p.one('select owner from threads where id=?', thread).owner
    assert.equal(state('team.consult', member, false), 'needs teammate')
    p.run("insert into kit_denials(member,resource) values(?,'team.consult')", member)
    assert.equal(state('team.consult'), 'access limited')
    p.run("delete from kit_denials where member=? and resource='team.consult'", member)
    p.run('update pack_workspace set homebase=?', dir)
    p.run("insert into kit_integrations(tool,target,revision,health,detail) values('github.pull_request','','r','failed','Isolated test failed: widget.test.ts')")
    assert.equal(state('github.pull_request'), 'check connection')
    assert.equal(integrationSettings(p).find(x => x.tool === 'github.pull_request')?.health, null)
    p.run("update kit_integrations set health='ok',detail='Connected' where tool='github.pull_request'")
    const invalid = await invoke(p, ownerPrincipal(p, member), 'github.pull_request', { action: 'unknown' })
    assert.equal(invalid.outcome, 'failed')
    assert.equal(state('github.pull_request'), 'ready')
    const result = await designAgent(p,{draft, messages:[{role:'owner',text:'File issues and mail me the link.'}],
      excludedTools:['github.create_issue'], provider:'codex-account'}, async input => {
        const prompt = JSON.parse(input.prompt)
        assert.equal(prompt.tools.find((t: {id:string})=>t.id==='github.create_issue').included,false)
        assert.equal(prompt.tools.find((t: {id:string})=>t.id==='github.issues').included,true)
        assert.equal(prompt.homebase.path, dir)
        assert.equal(prompt.tools.find((t: {id:string})=>t.id==='team.consult').state,'ready')
        assert.match(prompt.tools.find((t: {id:string})=>t.id==='github.pull_request').operation,/open a new PR/)
        assert.match(prompt.tools.find((t: {id:string})=>t.id==='computer.run').operation,/persistent project reads and writes/)
        return {id:randomUUID(),text:JSON.stringify({reply:'Email sending needs a tool.',draft,
          requiredTools:['github.create_issue','github.issues','mail.send'],missingCapabilities:['Send email']})}
    })
    assert.deepEqual(result.requiredTools,['github.create_issue','github.issues'])
    assert.deepEqual(result.missingCapabilities,['Send email','Unavailable tool: mail.send'])
    const access = async (text: string, mode: string, quote: string) =>
      (await designAgent(p, { draft, messages: [{ role: 'owner', text }] }, async () => ({
        id: randomUUID(), text: JSON.stringify({ reply: 'Updated.', draft, workspaceAccess: mode,
          accessInstruction: quote, requiredTools: [], missingCapabilities: [] }),
      }))).workspaceAccess
    assert.equal(await access('Make it read-only.', 'read-only', 'Make it read-only'), 'read-only')
    assert.equal(await access('Let this agent edit files again.', 'editable', 'edit files again'), 'editable')
    assert.equal(await access('Create a code reviewer.', 'read-only', 'Create a code reviewer'), undefined)
    assert.equal(await access('Create a code reviewer.', 'read-only', 'Keep it read-only'), undefined)
  } finally {p.db.close();rmSync(dir,{recursive:true,force:true})}
})
