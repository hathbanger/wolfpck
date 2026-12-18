import type { Pack } from '../store.ts'
import { access } from '../toolkit/host.ts'
import type { Principal, Row } from '../toolkit/contracts.ts'
import { execute, type Package } from '../apps/compiler.ts'
import { templates } from '../apps/templates.ts'
import { appsCommand, publishReviewedApp } from '../apps/runtime.ts'
import { authorized, validateReviewEvidence } from './reviews.ts'
import { workshopIdentity, workshopPack } from './workspace.ts'
import { log } from './skills.ts'

// An incident authorizes only the observed package version. Preview tests run against package fixtures.
export async function improveMiniapp(
  w: Pack,
  c: Principal,
  a: Row,
  signal: AbortSignal,
) {
  const review = authorized(w, c, a.review)
  const snapshot = JSON.parse(review.snapshot)
  const target = snapshot.apps?.find((app: Row) => app.id === a.app)
  const source = snapshot.incident && workshopPack(w, review.pack)
  const checkAccess = () => {
    if (
      !target ||
      !w.rows('select 1 from dexter_review_access where task=?', review.task)
        .length ||
      (snapshot.incident &&
        (!source ||
          target.id !== 'babysitting' ||
          source.one('select paused from pack').paused))
    )
      throw Error('Choose the installed miniapp in this active review.')
  }
  checkAccess()
  if (source) reconcileBabysittingReleases(w, review.id)
  const prior = w.rows(
    'select app,version from dexter_app_releases where review=?',
    review.id,
  )[0]
  if (prior && prior.app === a.app) return { ...prior, status: 'published' }
  if (review.status !== 'submitted')
    throw Error('This review already has a decision.')
  access(w, { ...c, reviewId: undefined }, 'apps.author')
  const active = (source || w).one(
    'select v.package,v.compiled,v.preview from app_installs i join app_versions v on v.id=i.version and v.app=i.app where i.enabled=1 and i.app=? and i.version=?',
    target.id,
    target.version,
  )
  const pkg: Package = JSON.parse(active.package)
  const sources = new Map<string, string>([
    ['View.tsx', pkg.ui],
    ['tests.json', JSON.stringify(pkg.tests)],
    ['fixtures.json', JSON.stringify(pkg.fixtures)],
  ])
  for (const tool of pkg.tools)
    sources.set('handlers/' + tool.name + '.ts', tool.code)
  if (a.action === 'inspect') {
    if (!a.file)
      return {
        app: target.id,
        version: target.version,
        files: [...sources.keys()],
        tools: pkg.tools.map(({ code, ...tool }) => tool),
      }
    const body = sources.get(a.file)
    if (body === undefined)
      throw Error('Choose a file in the reviewed package.')
    const start = a.offset ?? 0,
      end = start + 6000
    return {
      app: target.id,
      version: target.version,
      file: a.file,
      content: body.slice(start, end),
      next: end < body.length ? end : null,
    }
  }
  if (
    a.version !== target.version ||
    !a.evidence?.length ||
    !a.summary ||
    (!a.expectedText && !a.test)
  )
    throw Error(
      'Supply the inspected version, source evidence, release summary and a new fixture test or expected visible text.',
    )
  validateReviewEvidence(w, c, review, a)
  const visible = (html: string) =>
    html
      .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  if (a.expectedText && visible(active.preview).includes(a.expectedText))
    throw Error('The baseline already renders that text.')
  const compiled = JSON.parse(active.compiled)
  if (a.test && compiled[a.test.tool]) {
    let original
    try {
      original = await execute(
        compiled[a.test.tool],
        { state: pkg.initialState, records: pkg.fixtures },
        a.test.input,
        signal,
      )
    } catch {
      signal.throwIfAborted()
    }
    if (
      original &&
      JSON.stringify(original.value) === JSON.stringify(a.test.expected)
    )
      throw Error('The original handler already passes this verification.')
  }
  for (const edit of a.edits ?? []) {
    const handler = pkg.tools.find(
      (tool) => 'handlers/' + tool.name + '.ts' === edit.file,
    )
    if (!handler && edit.file !== 'View.tsx')
      throw Error('Edit View.tsx or an existing handler.')
    if (handler && a.test?.tool !== handler.name)
      throw Error('Include a regression test for the changed handler.')
    const source = handler ? handler.code : pkg.ui
    if (!edit.before || source.split(edit.before).length !== 2)
      throw Error('Match one exact source passage in ' + edit.file + '.')
    const next = source.replace(edit.before, () => edit.after)
    if (handler) handler.code = next
    else pkg.ui = next
  }
  if (a.newTool) {
    if (
      pkg.tools.some((tool) => tool.name === a.newTool.name) ||
      ['babysit', 'watch_status'].includes(a.newTool.name)
    )
      throw Error('This tool name is already in use.')
    if (a.test?.tool !== a.newTool.name)
      throw Error('Supply a fixture test for the new tool.')
    pkg.tools.push({
      ...a.newTool,
      writes: false,
      visibility: 'both',
    } as Package['tools'][number])
  }
  if (a.test) pkg.tests.push(a.test)
  const verification = a.test
    ? 'Fixture test passed for ' + a.test.tool
    : 'Verified new preview text “' + a.expectedText + '”'
  const result = await publishReviewedApp(
    source || w,
    c,
    a.app,
    a.version,
    pkg,
    signal,
    (html) => {
      if (a.expectedText && !visible(html).includes(a.expectedText))
        throw Error('The resulting preview does not contain the expected text.')
    },
    (version) => {
      const fresh = authorized(w, c, a.review)
      checkAccess()
      if (fresh.status !== 'submitted')
        throw Error('The review is no longer active.')
      const receipt = {
        title: 'Updated ' + pkg.title,
        summary: a.summary,
        verification,
        evidence: a.evidence,
        app: a.app,
        base: a.version,
        version,
      }
      if (source)
        source.run(
          'insert into dexter_babysitting_releases values(?,?)',
          review.id,
          JSON.stringify(receipt),
        )
      else recordRelease(w, review, receipt, 'Workshop')
    },
    source ? { workshop: w, guard: checkAccess } : undefined,
  )
  if (source) reconcileBabysittingReleases(w, review.id)
  return result
}

function recordRelease(w: Pack, review: Row, r: Row, destination: string) {
  const identity = workshopIdentity(w)!
  const detail = destination + ' · ' + r.summary + ' ' + r.verification + '.'
  const event = w.event(identity.thread, review.task, identity.dexter, 'text', {
    text:
      r.title +
      ' in ' +
      destination +
      '. ' +
      r.summary +
      ' ' +
      r.verification +
      '.',
    skillRelease: r.title,
    releaseDetail: detail,
    ...(destination === 'Workshop' && { appBuild: true }),
    app: r.app,
    version: r.version,
  })
  w.run(
    'insert into dexter_app_releases values(?,?,?,?,?,?,?)',
    review.id,
    r.app,
    r.base,
    r.version,
    JSON.stringify(r.evidence),
    r.verification,
    event,
  )
  w.run(
    "update improvement_reviews set status='published' where id=?",
    review.id,
  )
  log(w, 'app-published', review.id, detail)
}

// The installation receipt commits with activation in the source Pack. Complete a missed Workshop notification after restart.
export function reconcileBabysittingReleases(w: Pack, id?: string) {
  const pending = w.rows(
    `select r.* from dexter_watch_incidents i join improvement_reviews r on r.id=i.review
    where r.status in ('submitted','cancelled') and not exists(select 1 from dexter_app_releases q where q.review=r.id) and (? is null or r.id=?)`,
    id ?? null,
    id ?? null,
  )
  for (const review of pending) {
    const source = workshopPack(w, review.pack)
    if (!source) continue
    const receipt = source.rows(
      'select receipt from dexter_babysitting_releases where review=?',
      review.id,
    )[0]
    if (receipt)
      w.tx(() =>
        recordRelease(
          w,
          review,
          JSON.parse(receipt.receipt),
          source.one('select name from pack').name,
        ),
      )
  }
}

export async function installWorkshopBabysitting(w: Pack) {
  const identity = workshopIdentity(w)
  if (!identity) return
  const thread = identity.thread
  const installed = w.rows(
    "select version,enabled from app_installs where app='babysitting'",
  )[0]
  if (installed?.version || installed?.enabled === 0) return
  let version
  if (installed) {
    const draft = w.rows(
      "select builder,thread,task,package,status,version from app_builds where app='babysitting' order by created desc limit 1",
    )[0]
    if (
      !draft ||
      draft.thread !== thread ||
      draft.builder !== identity.dexter ||
      draft.task ||
      JSON.stringify(JSON.parse(draft.package)) !==
        JSON.stringify(templates.babysitting)
    )
      return
    if (draft.status === 'previewed') version = draft.version
  }
  if (!version) {
    const preview = await appsCommand(w, 'appsInstall', {
      thread,
      template: 'babysitting',
    })
    version = preview.version
  }
  return appsCommand(w, 'appsManage', {
    thread,
    app: 'babysitting',
    action: 'activate',
    version,
  })
}
