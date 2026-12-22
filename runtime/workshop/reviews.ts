import { canaryShapes, recordSkillCanary } from './skill-canary.ts'
import { installAegis } from './crew.ts'
import { workshopEngineer } from './watch-engineering.ts'
import { installFeed } from './operational-feed.ts'
import { installMemoryReviews } from './memory-reviews.ts'
import { installSkillScout } from './skill-scout.ts'
import { createHash, randomUUID } from 'node:crypto'
import type { Pack } from '../store.ts'
import { scrub, type Principal, type Row } from '../toolkit/contracts.ts'
import {
  dexterRole,
  previousDexterRole,
  skillReviewerRole,
  workshopOf,
  workshopIdentity,
  updateDexterProfile,
} from './workspace.ts'
import {
  inspectVersion,
  packageFile,
  packageInfo,
  memberScope,
  releaseSkill,
  skillCatalog,
  stageSkill,
  log,
} from './skills.ts'

export function installReviews(w: Pack) {
  installSkillScout(w)
  installMemoryReviews(w)
  installFeed(w)
  w.db.exec(`
    create table if not exists improvement_reviews(id text primary key, pack text not null, source text not null, member text not null, digest text not null, snapshot text not null, task text not null references tasks, status text not null, created integer not null, unique(pack,source,digest));
    create table if not exists improvement_proposals(id text primary key, review text not null references improvement_reviews, task text not null unique, problem text not null, evidence text not null, package text not null, scope text not null, owner text not null, name text not null, base integer not null, benefit text not null, verification text not null, status text not null, created integer not null, resolved integer);
    create table if not exists skill_canary_receipts(proposal text primary key references improvement_proposals, receipt text not null);
    create table if not exists skill_canary_jobs(proposal text primary key references improvement_proposals,
      task text not null unique references tasks, baseline text, candidate text not null, created integer not null);
    create table if not exists workshop_evaluation_receipts(task text primary key references tasks,
      source_event text not null references events, destination_event text not null references events);
    create table if not exists dexter_sources(pack text primary key);
    create table if not exists dexter_babysitting_paused(pack text primary key);
    create table if not exists dexter_babysitting_sources(pack text primary key, next_scan integer not null default 0, checked integer);
    create table if not exists dexter_watch_incidents(id text primary key, pack text not null, episode text not null, watch text not null, resolved integer, version text not null, facts text not null, detected integer not null, review text unique references improvement_reviews, unique(pack,episode));
    create table if not exists dexter_engineering(incident text primary key references dexter_watch_incidents, task text not null references tasks,
      source_task text, origin_task text, opened integer not null, signature text not null, state text not null, attempts integer not null, checked integer not null);
    create table if not exists dexter_replay_blockers(incident text primary key references dexter_engineering(incident), reason text not null);
    create table if not exists workshop_engineer(id integer primary key check(id=1), member text not null references agents);
    create table if not exists dexter_jobs(task text primary key references tasks,retries integer not null default 0,retry_after integer not null);
    create table if not exists dexter_news(proposal text primary key references improvement_proposals,event text not null unique references events);
    create table if not exists dexter_app_releases(review text primary key references improvement_reviews, app text not null, base text not null, version text not null, evidence text not null, verification text not null,event text not null unique references events);
    create view if not exists dexter_review_access as select r.task,r.pack from improvement_reviews r join dexter_jobs j on j.task=r.task where
      (json_type(r.snapshot,'$.incident') is null and exists(select 1 from dexter_sources s where s.pack=r.pack))
      or (exists(select 1 from dexter_watch_incidents i join dexter_babysitting_sources s on s.pack=i.pack where i.review=r.id and i.pack=r.pack));
    create table if not exists dexter_handoff_incidents(
      pack text not null, routine text not null, issue text not null, first_slot integer not null, last_slot integer not null,
      source_task text not null, engineering_task text references tasks, event text unique references events,
      primary key(pack,routine,issue,first_slot));
    create table if not exists dexter_watch_recoveries(event text primary key references events);
    create view if not exists dexter_all_updates as select event from dexter_updates union all select event from dexter_watch_recoveries;
    create view if not exists dexter_updates as select event from dexter_news union all select event from dexter_app_releases;
    create table if not exists homebase_audit_updates(event text primary key references events);
    drop view if exists workshop_inbox_updates;
    create view workshop_inbox_updates as select event from dexter_all_updates union all
      select a.event from homebase_audit_updates a join events e on e.id=a.event join active_threads h on h.id=e.thread
      union all select event from dexter_skill_scout_news
      union all select event from workshop_memory_news;
    create index if not exists improvement_review_source on improvement_reviews(pack,source);
    create index if not exists improvement_review_task on improvement_reviews(task);
    create index if not exists improvement_review_request on improvement_reviews(pack,member,json_extract(snapshot,'$.messages[0].text'));
    create index if not exists improvement_proposal_status on improvement_proposals(status,name);
    create table if not exists improvement_feedback(id integer primary key, invocation text references skill_uses, detail text not null, at integer not null);
  `)
  const identity = workshopIdentity(w)
  if (identity) {
    installAegis(w, identity.thread)
    workshopEngineer(w)
  }
  w.run(
    'update agents set role=? where id=(select dexter from workshop_identity) and role in (?,?,?)',
    dexterRole,
    previousDexterRole,
    'Improve team procedures and Workshop miniapps, including Babysitting. Review authorized executions, inspect existing skills and app versions, and choose a tested functional fix, a reusable procedure, or no change. Follow each review’s release policy. In direct chat, use apps.list, apps.invoke and apps.author to work with the installed miniapps. Base release news on the observed results.',
    skillReviewerRole,
  )
  // Withdraw only the old poll-only delivery, not the event or its Activity history.
  // All Inbox lists and badge counts share this delivery index.
  w.run(`delete from dexter_watch_recoveries where event in (
    select e.id from dexter_watch_recoveries n join events e on e.id=n.event
    join workshop_identity i on i.dexter=e.author and i.thread=e.thread
    where e.kind='text' and e.task is null
      and json_extract(e.body,'$.skillRelease') glob 'Babysitting recovered in ?*'
      and json_extract(e.body,'$.releaseDetail') = printf(
        'PR #%d · Babysitting successfully refreshed the watch again.',
        cast(substr(json_extract(e.body,'$.releaseDetail'),5) as integer))
  )`)
  if (
    identity &&
    w.rows('select 1 from active_agents where id=?', identity.dexter).length
  )
    updateDexterProfile(w, identity.dexter)
}
export function previewReview(p: Pack, source: string) {
  const t = p.rows(
    `select t.id,t.thread,t.owner,t.parent,a.name from tasks t join agents a on a.id=t.owner join active_threads h on h.id=t.thread
    where t.id=? and t.state='completed'`,
    source,
  )[0]
  if (!t)
    throw Error('Choose a completed assignment from an available conversation.')
  const messages = p
    .rows(
      `select e.id,e.author,e.kind,e.at,json_extract(e.body,'$.text') text from events e
    where e.task=? and e.kind in ('text','error') and json_type(e.body,'$.text')='text'
    and not exists(select 1 from hidden_messages h where h.event=e.id) order by e.rowid`,
      source,
    )
    .map((r): Row => ({ ...r, text: scrub(r.text) }))
  if (!messages.length)
    throw Error('This assignment has no visible messages to review.')
  const calls = p.rows(
    `select k.id,k.tool,k.outcome,k.at,k.finished from kit_activity k join segments s on s.id=k.run where s.task=? order by k.rowid`,
    source,
  )
  const manifests = p.rows(
    'select id,manifest from segments where task=? order by rowid',
    source,
  )
  const recorded = manifests
    .map((m) => ({
      run: m.id,
      ...(JSON.parse(m.manifest ?? '{}')?.skillGuidanceVersion === 1 && {ranked:true}),
      skills: JSON.parse(m.manifest ?? '{}')?.effectiveSkills,
    }))
    .filter((x) => Array.isArray(x.skills))
  const audience = [
    ...new Set([
      t.owner,
      ...p
        .rows(
          'select peer from threads where id=? and peer is not null',
          t.thread,
        )
        .map((r) => r.peer),
      ...JSON.parse(
        p.rows('select members from groups where id=?', t.thread)[0]?.members ??
          '[]',
      ),
    ]),
  ]
  const catalog =
    recorded.at(-1)?.skills ??
    skillCatalog(p, t.owner, audience, audience.length > 1 || !!t.parent)
  const w = workshopOf(p)
  const visible = messages
    .filter((m) => m.author === 'owner')
    .map((m) => String(m.text).toLowerCase())
    .join(' ')
  const words = (value: string) =>
    ' ' +
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim() +
    ' '
  const ownerText = words(visible)
  const selected = p.rows(
    `select json_extract(e.body,'$.appContext.app') ref from events e where e.task=? and e.author='owner' and e.kind in ('text','upload') and not exists(select 1 from hidden_messages h where h.event=e.id)
     union select app from app_requests where task=?
     union select app from app_builds where task=?`,
    source,
    source,
    source,
  )
  const apps = (
    w?.rows(
      'select a.id,a.title,i.version from apps a join app_installs i on i.app=a.id where i.enabled=1 and i.version is not null',
    ) ?? []
  ).filter(
    (a) =>
      selected.some((s) => s.ref === a.title || s.ref === a.id) ||
      [a.id, a.title, ...(a.id === 'babysitting' ? ['babysitter'] : [])].some(
        (label) => ownerText.includes(words(label)),
      ),
  )
  const snapshot = {
    ...(apps.length ? { apps } : {}),
    pack: p.id,
    packName: p.one('select name from pack').name,
    session: t.thread,
    task: t.id,
    agent: t.owner,
    agentName: t.name,
    messages,
    calls,
    catalog,
    catalogOrigin: recorded.length
      ? 'recorded at execution'
      : 'reconstructed at submission',
    recorded,
    metrics: {
      calls: calls.length,
      failures: calls.filter((x) => !['ok', 'partial'].includes(x.outcome))
        .length,
      elapsedMs: Math.max(0, messages.at(-1)!.at - messages[0].at),
    },
  }
  const digest = createHash('sha256')
    .update(JSON.stringify(snapshot))
    .digest('hex')
  return { snapshot, digest }
}
// A structured assignment must not route quoted proposal contents through chat intent detection.
export function queueReview(w: Pack, identity: Row, input: string, automatic = false) {
  const root = randomUUID()
  w.run(
    'insert into roots(id,objective,request_limit) values(?,?,null)',
    root,
    input,
  )
  if (!automatic)
    w.run('update threads set root=? where id=?', root, identity.thread)
  const task = w.task(root, identity.dexter, identity.thread, input)
  if (automatic)
    w.run(
      'insert into dexter_jobs(task,retry_after) values(?,?)',
      task,
      Date.now() + 60_000,
    )
  else w.event(identity.thread, task, 'owner', 'text', { text: input, composed: true })
  return task
}
export function submitReview(
  p: Pack,
  source: string,
  expected: string,
  prepared?: ReturnType<typeof previewReview>,
) {
  const w = workshopOf(p)
  if (!w) throw Error('Set up Workshop before submitting a review.')
  const existing = w.rows(
    'select id,task from improvement_reviews where pack=? and source=? and digest=?',
    p.id,
    source,
    expected,
  )[0]
  if (existing) return { id: String(existing.id), task: String(existing.task) }
  const { snapshot, digest } = prepared ?? previewReview(p, source)
  if (expected !== digest)
    throw Error('The shared evidence changed. Preview it again.')
  const identity = workshopIdentity(w)!
  if (
    !skillCatalog(w, identity.dexter, [identity.dexter]).some(
      (k) => k.name === 'review-execution',
    )
  )
    throw Error(
      'Activate review-execution in Dexter’s Improvements → Skills first.',
    )
  return w.tx(() => {
    const id = randomUUID()
    const automatic =
      w.rows('select 1 from dexter_sources where pack=?', p.id).length > 0
    const appInstructions =
      automatic && snapshot.apps?.length
        ? ' For a miniapp product defect or missing feature, use apps.improve to inspect and publish the tested change in the Workshop copy. Available app versions: ' +
          JSON.stringify(snapshot.apps) +
          '. Prefer a functional fix over documenting a workaround.'
        : ''
    const task = queueReview(
      w,
      identity,
      'Review the submitted execution ' +
        id +
        '. Load review-execution, inspect this review, check the available skills and record an evidence-backed proposal or no change.' +
        ('nomination' in snapshot ? ' This is an agent nomination. Read the proposed lesson and reproducible verification with sessions.inspect.' : '') +
        (automatic
          ? ' The owner enabled autonomous reviews for this Pack. Publish a useful Pack or agent procedure through skills.propose. Use no-change for routine successes, a disabled procedure, or an existing skill that already covers the work. Wolfpack delivers release news.'
          : ' The owner will review your proposal.') +
        appInstructions,
      automatic,
    )
    w.run(
      'insert into improvement_reviews values(?,?,?,?,?,?,?,?,?)',
      id,
      p.id,
      source,
      snapshot.agent,
      digest,
      JSON.stringify(snapshot),
      task,
      'submitted',
      Date.now(),
    )
    log(w, 'submitted', id, snapshot.packName + ' · ' + snapshot.agentName)
    return { id, task }
  })
}
export function reviewForTask(w: Pack, task: string) {
  return w.rows('select id from improvement_reviews where task=?', task)[0]
    ?.id as string | undefined
}
export function authorized(w: Pack, c: Principal, id: string) {
  c.guard()
  if (!c.dexter || !c.privateAccess || c.reviewId !== id || workshopOf(w) !== w)
    throw Error('This review is outside the assignment.')
  return w.one(
    'select * from improvement_reviews where id=? and task=(select task from segments where id=?)',
    id,
    c.run,
  )
}
export function inspectReview(
  w: Pack,
  c: Principal,
  id: string,
  page: number,
  skill?: string,
  path?: string,
  previousProposal = false,
) {
  const review = authorized(w, c, id)
  const data = JSON.parse(review.snapshot)
  if (previousProposal) {
    const previous = w.one(
      "select id,problem,scope,package,benefit,verification from improvement_proposals where review=? and status='changes-requested' order by resolved desc limit 1",
      id,
    )
    const pkg = JSON.parse(previous.package)
    return {
      id: previous.id,
      problem: previous.problem,
      scope: previous.scope,
      benefit: previous.benefit,
      verification: previous.verification,
      ...packageFile(pkg, path),
    }
  }
  if (skill) {
    const entry = data.catalog.find((k: Row) => k.name === skill)
    if (!entry) throw Error('The selected session did not include this skill.')
    return {
      skill: entry,
      ...packageFile(inspectVersion(w, entry).package, path),
    }
  }
  const entries = [
    ...data.messages.map((x: Row) => ({ ...x, kind: 'message' })),
    ...data.calls.map((x: Row) => ({ ...x, kind: 'tool' })),
  ].sort((a, b) => a.at - b.at)
  return {
    review: id,
    ...(data.incident && { incident: data.incident }),
    ...(data.nomination && { nomination: data.nomination }),
    sourceSession: data.session,
    sourceTask: data.task,
    agent: data.agentName,
    metrics: data.metrics,
    catalog: data.catalog,
    catalogOrigin: data.catalogOrigin,
    workshopApps: data.apps ?? [],
    entries: entries.slice(page * 12, page * 12 + 12),
    next: entries.length > (page + 1) * 12 ? page + 1 : null,
  }
}
export function validateReviewEvidence(w: Pack, c: Principal, r: Row, a: Row) {
  const calls = w
    .rows(
      `select distinct tool from kit_activity where run in(select id from segments where task=?) and outcome='ok'`,
      r.task,
    )
    .map((x) => x.tool)
  if (
    !calls.includes('sessions.inspect') ||
    !calls.includes('skills.list') ||
    !w.rows(
      "select 1 from skill_uses where pack=? and agent=? and task=? and name='review-execution'",
      w.id,
      c.member,
      r.task,
    ).length
  )
    throw Error(
      'Read review-execution, inspect the selected session and check skills.list before deciding.',
    )
  const snapshot = JSON.parse(r.snapshot)
  const ids = new Set(
    [...snapshot.messages, ...snapshot.calls].map((x) => x.id),
  )
  if (!a.evidence.every((id: string) => ids.has(id)))
    throw Error('Cite event or tool IDs from the selected execution.')
  if (scrub(JSON.stringify(a)) !== JSON.stringify(a))
    throw Error('Remove credential-like material before publishing.')
}
export function propose(w: Pack, c: Principal, a: Row) {
  const r = authorized(w, c, a.review)
  const snapshot = JSON.parse(r.snapshot)
  const previous = w.rows(
    'select id,status from improvement_proposals where task=?',
    r.task,
  )[0]
  if (previous) return previous
  if (['engineering','no-change'].includes(r.status)) return { review: r.id, status: r.status }
  if (r.status !== 'submitted' && r.status !== 'changes-requested')
    throw Error('This review is already resolved.')
  validateReviewEvidence(w, c, r, a)
  return w.tx(() => {
    if (a.decision === 'engineering') {
      if (!snapshot.incident) throw Error('Engineering handoffs require a Babysitting incident.')
      w.run("update improvement_reviews set status='engineering' where id=?",r.id)
      log(w,'engineering-requested',r.id,JSON.stringify({ reason: a.problem, evidence: a.evidence }))
      return { review: r.id, status: 'engineering' }
    }
    if (a.decision === 'no-change') {
      w.run(
        "update improvement_reviews set status='no-change' where id=?",
        r.id,
      )
      log(
        w,
        'no-change',
        r.id,
        JSON.stringify({ reason: a.problem, evidence: a.evidence }),
      )
      return { review: r.id, status: 'no-change' }
    }
    if (snapshot.incident) throw Error('This assignment covers Babysitting functionality. Use apps.improve for a tested change or record a no-change diagnosis with evidence.')
    if (!a.scope || !a.package || !a.benefit || !a.verification)
      throw Error(
        'Include the package, scope, benefit and verification method.',
      )
    const { name, body, ref } = packageInfo(a.package)
    const automatic =
      w.rows('select 1 from dexter_jobs where task=?', r.task).length > 0
    if (automatic && (name === 'review-execution' || a.scope === 'global'))
      throw Error(
        'An autonomous release must address the source agent or its Pack. Keep the review policy owner-managed.',
      )
    const owner =
      a.scope === 'global'
        ? ''
        : a.scope === 'pack'
          ? r.pack
          : memberScope(r.pack, r.member)
    const current = w.rows(
      'select h.status,h.generation,v.ref from skill_heads h join skill_versions v using(scope,owner,name,version) where scope=? and owner=? and name=?',
      a.scope,
      owner,
      name,
    )[0]
    if (automatic && (current?.status === 'disabled' || current?.ref === ref))
      throw Error(
        'The owner disabled this procedure or its contents are already current. Record no change.',
      )
    if (
      automatic &&
      current &&
      !snapshot.catalog.some(
        (entry: Row) =>
          entry.name === name &&
          entry.owner === owner &&
          entry.scope === a.scope &&
          entry.ref === current.ref,
      )
    )
      throw Error(
        'This procedure changed since the source execution or was outside its catalog. Keep the current revision and record no change.',
      )
    const base = current?.generation ?? 0
    const id = randomUUID()
    w.run(
      'insert into improvement_proposals values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,null)',
      id,
      r.id,
      r.task,
      a.problem,
      JSON.stringify(a.evidence),
      body,
      a.scope,
      owner,
      name,
      base,
      a.benefit,
      a.verification,
      'pending',
      Date.now(),
    )
    w.run("update improvement_reviews set status='proposed' where id=?", r.id)
    log(w, 'proposed', id, name)
    if (automatic && !canaryShapes(name)) {
      if (!w.rows('select 1 from dexter_sources where pack=?', r.pack).length)
        throw Error('Autonomous releases are paused for this Pack.')
      const proposal = w.one(
        'select * from improvement_proposals where id=?',
        id,
      )
      const identity = workshopIdentity(w)!
      const skill = publishProposal(w, proposal, identity.dexter)
      w.run(
        "update improvement_reviews set status='published' where id=?",
        r.id,
      )
      w.run(
        "update improvement_proposals set status='published',resolved=? where id=?",
        Date.now(),
        id,
      )
      const title = 'Published ' + name + ' v' + skill.version
      const target =
        a.scope === 'pack'
          ? snapshot.packName
          : snapshot.agentName + ' in ' + snapshot.packName
      const event = w.event(identity.thread, r.task, identity.dexter, 'text', {
        text: title + ' for ' + target + '. ' + skill.description,
        skillRelease: title,
        releaseDetail: target + ' · ' + skill.description,
      })
      w.run('insert into dexter_news values(?,?)', id, event)
      log(w, 'published', id, title + ' · ' + target)
      return { id, status: 'published', version: skill.version }
    }
    return { id, status: 'pending' }
  })
}
function publishProposal(w: Pack, p: Row, dexter: string) {
  const now =
    w.rows(
      'select generation from skill_heads where scope=? and owner=? and name=?',
      p.scope,
      p.owner,
      p.name,
    )[0]?.generation ?? 0
  if (now !== p.base)
    throw Error(
      'A different revision is now current. Request changes to review it against the new baseline.',
    )
  const k = stageSkill(w, p.scope, p.owner, dexter, JSON.parse(p.package))
  releaseSkill(w, k, now || 1, 'active')
  return { ...k, description: inspectVersion(w, k).description }
}
export function decide(
  w: Pack,
  id: string,
  action: 'approve' | 'reject' | 'changes',
  note: string,
  canary?: unknown,
) {
  return w.tx(() => {
    const p = w.one('select * from improvement_proposals where id=?', id)
    const status =
      action === 'approve'
        ? 'approved'
        : action === 'changes'
          ? 'changes-requested'
          : 'rejected'
    if (p.status === status) return { status }
    if (p.status !== 'pending')
      throw Error('This proposal has already been decided.')
    const identity = workshopIdentity(w)!
    if (action === 'approve') {
      if (canaryShapes(p.name) && w.rows('select 1 from dexter_jobs where task=?',p.task).length && !w.rows('select 1 from dexter_review_access where task=?',p.task).length) throw Error('The review source is no longer enrolled.')
      recordSkillCanary(w,p,canary)
      publishProposal(w, p, identity.dexter)
    }
    if (action === 'changes') {
      if (!note.trim()) throw Error('Describe the requested changes.')
      const task = queueReview(
        w,
        identity,
        'Revise review ' +
          p.review +
          '. The owner requested: ' +
          note +
          '. Consult sessions.inspect with previousProposal=true for the earlier draft. Inspect the source and current skills before submitting the revision.',
      )
      w.run('update improvement_reviews set task=? where id=?', task, p.review)
    }
    w.run(
      'update improvement_reviews set status=? where id=?',
      status,
      p.review,
    )
    w.run(
      'update improvement_proposals set status=?,resolved=? where id=?',
      status,
      Date.now(),
      id,
    )
    log(w, status, id, note || p.name)
    return { status }
  })
}
