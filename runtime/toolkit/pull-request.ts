import { branchAuthor, rememberAuthor } from '../apps/pr-finish.ts'
import { execGroup } from '../exec-group.ts'
import { yieldToServer } from '../agent-priority.ts'
import { enrollPublishedReview, policyForPublication } from '../apps/watch-review-ready.ts'
import { checkReadOnlyAction } from './contracts.ts'
import { packageTestPolicy, run as runSandbox, testPolicy } from '../sandbox.ts'
import { packageSuitePaths, runPackageSuites, stagePnpmTestDependencies } from './pr-package-tests.ts'
import { stageNpmTestDependencies, type TrustedPackageLock } from './pr-npm-tests.ts'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { githubLimitError, spentGithubLimit } from './github-limit.ts'
import type { desktopPublication } from './desktop-proof.ts'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { userInfo } from 'node:os'
import { openPrJobWorkspace, removePrJobAttempt } from './pr-job-workspace.ts'
import { fetchMergeFiles } from './pr-merge-objects.ts'
import { dirname, join, relative, sep } from 'node:path'
import { isScalar, isSeq, parseDocument } from 'yaml'
import { stagedReviewSuite, verifyRepairContract, verifyReviewCases, type BehaviorFix } from './review-suite.ts'
import { formatEditedFiles, formatPrFiles } from './pr-format.ts'
import { baseReadFailure } from './pr-base-read.ts'
import { gitFailure } from './pr-git-failure.ts'
import { movedSince, pinnedRevision, pinRevision } from './read-pins.ts'
import { confinedText, editableFileLimit, safeFile } from './sources.ts'
import { branchPattern, editablePath, environment, ghBin, inspectPath, MissingPath, projectDirectory, repository, ReviewFileDenied, reviewScriptPath, type ProviderCommand } from './github-repository.ts'
import { recordThreadDecision, type WatchThread } from '../apps/watch-threads.ts'
export { editablePath } from './github-repository.ts'
import { KitError, deny, scrub, unchangedCheckTestsRequired, type Principal, type Row } from './contracts.ts'
import type { Pack } from '../store.ts'
import { watchBuildOutput, type BuildOutput } from '../issue-builder-view.ts'
import { githubItemLink } from './evidence-url.ts'
import { appleDeveloperGit } from './host-executable.ts'
import { assertCiCapacity } from './ci-backlog.ts'
import { assertSeparateWork, knownPulls, type KnownPull } from './pr-overlap.ts'
import { fixtureCases, FixtureBindDenied, fixturePins, fixtureRequestAllowed, hostedCheckRequired,
  registeredFixture, sameFixtureDenial, scopedFixtureTests } from './pr-hosted-fixture.ts'

const exec = promisify(execFile)
const gitBin = '/usr/bin/git'
const publisherWriteFlags = new Set(['-X','--method','-f','-F','--field','--raw-field','--input'])
const oid = /^[a-f0-9]{40}$/
const leaseWait = 60_000
const activePublications = new Set<string>()

function literalPrTrigger(text: string) {
  const document = parseDocument(text)
  const branches = document.getIn(['on', 'pull_request', 'branches'], true)
  if (document.errors.length || !isSeq(branches) || branches.anchor || branches.tag || !branches.range)
    return undefined
  const names = branches.items.map(item => isScalar(item) && !item.anchor && !item.tag ? item.value : undefined)
  if (!names.length || !names.every((name): name is string => typeof name === 'string' && branchPattern.test(name)))
    return undefined
  const [start, end] = branches.range
  return { names, prefix: text.slice(0, start), suffix: text.slice(end) }
}

function narrowsPrTrigger(base: string, head: string, targetBranch: string) {
  const previous = literalPrTrigger(base)
  const proposed = literalPrTrigger(head)
  return previous && proposed && proposed.prefix === previous.prefix && proposed.suffix === previous.suffix &&
    proposed.names.includes(targetBranch) && proposed.names.length < previous.names.length &&
    proposed.names.every(name => previous.names.includes(name))
}

export async function applyEdits(repo: string, edits: Row[], reviewed?: ReadonlySet<string>) {
  for (const edit of edits) {
    const path = editablePath(edit.path,reviewed),
      file = join(repo, path)
    // Reject symlinked directories and prefix collisions before creating anything.
    let dir = repo
    for (const part of path.split('/').slice(0, -1)) {
      dir = join(dir, part)
      await fs.mkdir(dir, { mode: 0o700 }).catch((e) => {
        if (e.code !== 'EEXIST') throw e
      })
      if (
        (await fs.realpath(dir)) !== dir ||
        !(await fs.lstat(dir)).isDirectory()
      )
        throw new ReviewFileDenied(path,'The reviewed path must stay inside a regular checkout directory.')
    }
    if (!edit.before) {
      if (reviewed?.has(path)) throw new KitError('failed','Edit the existing reviewed source using exact before text.')
      if (!edit.after) throw new KitError('failed', 'A new file needs content.')
      await fs
        .writeFile(file, edit.after, { flag: 'wx', mode: 0o644 })
        .catch(() => {
          throw new KitError(
            'conflict',
            'A new file already exists at ' +
              path +
              '. Read the base version first.',
          )
        })
    } else {
      const { body } = await confinedText(repo, file, editableFileLimit).catch(error => {
        if (error instanceof KitError && error.outcome === 'denied')
          throw new ReviewFileDenied(path,'The reviewed path must be a regular file in the checkout.')
        throw error
      })
      const first = body.indexOf(edit.before)
      const visible = scrub(body)
      // A match in both views can only touch visible bytes if it contains no redaction marker.
      const visibleMatch = visible === body ||
        (!edit.before.includes('[redacted]') && visible.includes(edit.before))
      if (!visibleMatch || first === -1 || body.indexOf(edit.before, first + 1) !== -1)
        throw new KitError(
          'conflict',
          'The original text must match exactly once in ' +
            path +
            '. Read the base version and select visible source text.',
        )
      const updated = body.slice(0,first) + edit.after + body.slice(first+edit.before.length)
      if (visible !== body && scrub(scrub(updated)) !== scrub(visible.replace(edit.before,()=>edit.after)))
        throw new KitError('conflict','This edit changes how protected text is displayed in '+path+'. Select a different source snippet.')
      await fs.writeFile(file,updated)
    }
  }
}

function missingTestDependency(error: unknown, scratch: string) {
  const failure = error as {stdout?: string; stderr?: string}
  const output = String(failure?.stdout ?? '') + '\n' + String(failure?.stderr ?? '')
  if (/(?:ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|ModuleNotFoundError|Cannot find module)/.test(output)) return true
  // Node can find an ambient package before it discovers the sandbox will not
  // let it open that file. Installing the locked copy keeps the test in its checkout.
  return [...output.matchAll(/(?:EPERM|EACCES): [^\r\n]*?\bopen '([^'\r\n]+)'/g)].some(([, path]) => {
    const fromCheckout = relative(scratch,path)
    return path.startsWith(sep) && fromCheckout.startsWith('..'+sep) && path.split(sep).includes('node_modules')
  })
}

// Run selected tests against a disposable copy of the staged tree. The test process
// cannot read user accounts, access the network, or alter the commit being published.
const isolatedTestLimit = 90_000

export async function runSelectedTests(
  scratch: string,
  paths: string[],
  signal: AbortSignal,
  behavior?: BehaviorFix,
  reviewed?: ReadonlySet<string>,
  record?: (path: string, outcome: string) => void,
  trustedLock?: TrustedPackageLock,
  output?: BuildOutput,
  fixturePath?: string,
) {
  if (!paths.length && !behavior) return []
  if (process.platform !== 'darwin')
    throw new KitError(
      'setup_required',
      'Isolated test execution currently requires macOS.',
    )
  for (const path of paths) {
    editablePath(path,reviewed)
    await safeFile(scratch, join(scratch, path), editableFileLimit).catch((error: unknown) => {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
      throw new KitError('failed', 'Isolated test failed: '+path+
        '. The selected test file is absent from the exact checkout. Choose an existing test path from the assigned PR.')
    })
    if (!/\.(?:[cm]?[jt]s|py)$/.test(path) && !(trustedLock && (await packageSuitePaths(scratch, [path])).length))
      throw new KitError(
        'failed',
        'Select Node or Python test files for the isolated runner.',
      )
  }
  const node = await fs.realpath(process.execPath)
  const py = '/usr/bin/python3'
  const git = appleDeveloperGit()
  const writable = behavior ? await fs.mkdtemp(join(dirname(scratch),'test-output-')) : scratch
  const policy = testPolicy(node, py, scratch, writable)
  const results: string[] = []
  const packagePaths = trustedLock ? await packageSuitePaths(scratch, paths) : []
  const packageSuites = async () => {
    if (!trustedLock || !packagePaths.length) return
    const passed = await runPackageSuites(scratch, packagePaths, signal, trustedLock, record,output)
    results.push(...passed.map(path=>'Passed '+path))
  }
  // Package tests can write to the checkout. A behavior suite must see it unmodified, so it runs first.
  if (!behavior) await packageSuites()
  const runs = paths.filter(path=>!packagePaths.includes(path)).map(path => ({label:path,command:path.endsWith('.py')
    ? [py,'-B','./'+path] : [node,'--test','--test-reporter=tap','./'+path],suite:false}))
  if (behavior) {
    const selectors = await stagedReviewSuite(scratch,behavior,reviewed)
    runs.unshift({label:behavior.ciScript,command:[node,'--test','--test-reporter=tap',...selectors],suite:true})
  }
  // The package suites above already installed the locked packages.
  let prepared = !behavior && packagePaths.length > 0
  for (const run of runs) {
    signal.throwIfAborted()
    try {
      output?.('status','Running '+run.label)
      const execute = (rules = policy, argv = run.command) => {
        const running = runSandbox(rules, {
          argv,
          launch: (command, args) => execGroup(command, args, {
            cwd: scratch,
            env: {
              HOME: writable,
              TMPDIR: writable,
              PATH: git ? dirname(git) + ':/usr/bin:/bin' : '/usr/bin:/bin',
              CI: '1',
              ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
            },
            signal,
            timeout: isolatedTestLimit,
            maxBuffer: 160000,
          }),
        })
        yieldToServer(running.child)
        watchBuildOutput(running.child,output)
        return running
      }
      const {stdout}=await execute().catch(async (error) => {
        if (!trustedLock || prepared || run.label.endsWith('.py') || !missingTestDependency(error,scratch)) throw error
        const has = (file: string) => fs.lstat(join(scratch, file)).then(() => true, () => false)
        const npm = await has('package-lock.json')
        if (!npm && !await has('pnpm-lock.yaml')) throw error
        output?.('status','Preparing locked packages')
        try {
          if (npm) await stageNpmTestDependencies(scratch, signal, trustedLock)
          else await stagePnpmTestDependencies(scratch, run.label, signal, trustedLock, output)
        } catch (error) {
          signal.throwIfAborted()
          record?.(run.label, 'missing-dependency')
          throw error
        }
        prepared = true
        return execute().catch(async (error) => {
          // The repository's own locked TypeScript loader resolves imports that Node alone does not.
          const loader = join(scratch,'node_modules/tsx/dist/loader.mjs')
          if (npm || !missingTestDependency(error,scratch) || !await has('node_modules/tsx/dist/loader.mjs')) throw error
          const tools = git ? [dirname(dirname(git))] : []
          return execute(packageTestPolicy(node, scratch, [scratch,writable,'/System','/usr/lib','/usr/share','/bin','/usr/bin',...tools],[writable],false),
            [node,'--import',loader,...run.command.slice(1)])
        })
      })
      if (run.suite && behavior) verifyReviewCases(stdout,behavior)
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof KitError) throw error
      const failure = error as {killed?:boolean;code?:number;stdout?:string;stderr?:string}
      const output = String(failure.stdout ?? '')+'\n'+String(failure.stderr ?? '')
      const missing = missingTestDependency(error,scratch)
      if (!run.suite) record?.(run.label, missing ? 'missing-dependency' : 'failed')
      const denied = !missing && !run.suite && fixturePath === run.label && fixtureCases(error)
      if (denied) throw new FixtureBindDenied(run.label,denied)
      // Child test output may describe a denial, but never changes the runner's policy.
      const detail = !missing && !failure.killed && !run.label.endsWith('.py') &&
        /^  error: 'listen EPERM: operation not permitted 127\.0\.0\.1(?::\d+)?'$/m.test(failure.stdout ?? '')
        ? ' Node reported a denied IPv4 loopback listen (EPERM); no local pass.' : ''
      const cause = failure.killed ? `Reached the ${isolatedTestLimit/1000}-second test limit. Select fewer test files, or rely on this repository’s CI for this one.` :
        missing ? 'A dependency is missing in the isolated checkout.' :
        /(?:EPERM|Operation not permitted|PermissionError)/.test(output) ? 'The test requested an operation outside its sandbox.' :
        /(?:ERR_ASSERTION|AssertionError)/.test(output) ? 'An assertion failed.' :
        'The test process exited with '+(failure.code ?? 'an error')+'.'
      throw new KitError(
        'failed',
        'Isolated test failed: '+run.label+'. '+cause+' Compare with the same test on the unmodified revision.'+detail,
      )
    }
    if (!run.suite) record?.(run.label, 'passed')
    results.push('Passed ' + run.label + (run.suite && behavior ? ' · '+behavior.supportedTest+' · '+behavior.restrictedTest : ''))
    output?.('status','Passed '+run.label)
  }
  if (behavior) await packageSuites()
  return results
}
// Agents often write #17 for a pull request in the Pack's own repository. A read can follow that; a write needs the full URL.
function shortPullRequest(c: Principal, input: Row) {
  if ((input.action ?? 'inspect') !== 'inspect' || input.base || c.authenticatedIssue || c.issueBuild) return
  return /^#([1-9]\d{0,8})$/.exec(String(input.target ?? '').trim())?.[1]
}

export function checkPullRequestScope(p: Pack,c: Principal,input: Row) {
  checkReadOnlyAction(c,'github.pull_request',input)
  if (!c.privateAccess && (!c.workHandoff || c.readOnlyTask || (input.directory && input.directory !== '.') || input.remote))
    throw new KitError('denied','Use a writable work handoff in the Pack’s homebase or a personal assignment.','context')
  const action = input.action ?? 'inspect'
  const target = githubItemLink(input.target)
  if (target?.kind === 'PR' && input.base && action === 'inspect')
    throw new KitError('failed','Leave out base when target names a pull request: inspect already reads its own branch. To read another branch, supply base without target.')
  if (shortPullRequest(c,input)) return {action,target}
  if ((input.target || action === 'update') && (target?.kind !== 'PR' || input.base || action === 'open'))
    throw new KitError('failed','Supply the existing pull request URL in the Pack repository for inspect, check or update.')
  if (c.authenticatedIssue) {
    const issue=githubItemLink(c.authenticatedIssue.url)
    if (!issue || issue.kind!=='Issue') throw new KitError('denied','Use the assigned issue.','context')
    if (c.authenticatedIssue.role==='qa' && !['inspect','check'].includes(action))
      throw new KitError('denied','The independent QA assignment can inspect or check only.','context')
    if (target && !p.rows(`select 1 from consultation_pr_targets x join tasks t on t.id=x.task
      where x.url=? and x.opened=1 and x.home_repo=1 and
      (x.task=? or (?='qa' and t.parent=(select parent from tasks where id=?)))`,
      target.url,c.authenticatedIssue.child,c.authenticatedIssue.role,c.authenticatedIssue.child).length)
      throw new KitError('denied','Use the draft PR created for this issue handoff.','context')
    if (action==='open' && (input.draft!==true || !new RegExp('^Closes #'+issue.number+'\\s*$', 'im').test(input.body??'')))
      throw new KitError('denied','Open a draft PR linked to the assigned issue and keep it draft for independent review.','context')
  }
  if (c.issueBuild) {
    const build = c.issueBuild
    if (build.base && input.base && input.base!==build.base)
      throw new KitError('denied','Use the base assigned to this build.','context')
    if (action==='update' && !p.rows(`select 1 from consultation_pr_targets
      where task=? and url=? and opened=1 and home_repo=1`,build.task,target?.url ?? '').length)
      throw new KitError('denied','Update the pull request opened by this build in the Pack repository.','context')
    if (action==='open') {
      const issue = githubItemLink(build.url)
      if (!issue || build.base && input.base!==build.base ||
        !new RegExp('^Closes #'+issue.number+'\\s*$', 'im').test(input.body ?? ''))
        throw new KitError('denied','Use the assigned base and include Closes #'+issue?.number+' on its own line.','context')
    }
  }
  return {action,target}
}

export async function pullRequest(
  p: Pack,
  c: Principal,
  input: Row,
  signal: AbortSignal,
  guard: () => void,
  hostCommand?: ProviderCommand,
  resources: Set<string> = new Set(),
  proof?: ReturnType<typeof desktopPublication>,
  output?: BuildOutput,
  checkpoint?: (stage: Row) => void,
) {
  const scope = checkPullRequestScope(p,c,input)
  const {action} = scope
  const publisher = action === 'open' && !c.connectorOperator ? c.connectorPublisher : undefined
  if (publisher && (hostCommand || !c.privateAccess)) deny()
  publisher?.admit(input)
  const profile = publisher ? await publisher.profile() : undefined
  const repo = await repository(p, c, input, signal, resources),
    gh = await ghBin(),
    env = profile ? {...environment(), GH_CONFIG_DIR: profile} : environment()
  const short = shortPullRequest(c,input)
  const target = short ? githubItemLink('https://github.com/'+repo+'/pull/'+short) : scope.target
  const reviewPolicy = action === 'open' && !publisher ? policyForPublication(p,c,repo) : undefined
  const draft=input.draft===true || c.draftRequested===true || !!reviewPolicy || !!publisher
  const execute = (file: string, args: string[], cwd: string) => {
    if (hostCommand) return hostCommand(file, args, cwd)
    const running = exec(file, args, {
      cwd,
      env,
      signal,
      timeout: file===gitBin && args.includes('fetch') ? 100000 : 50000,
      maxBuffer: 4 * 1024 * 1024,
    })
    yieldToServer(running.child)
    return running.then((r) => r.stdout.trimEnd(), async (error) => {
      if (file===gh && !signal.aborted && spentGithubLimit(error)) throw await githubLimitError(gh,env)
      throw error
    })
  }
  const run = async (file: string, args: string[], cwd = userInfo().homedir) => {
    const write = file===gitBin ? args.includes('push') && 'push' as const :
      file===gh && (args[0]!=='api' || args.some(arg => publisherWriteFlags.has(arg))) && 'api' as const
    if (publisher && write) {
      await publisher.authorize(write,args)
      guard()
    }
    return execute(file,args,cwd)
  }
  const api = async (endpoint: string, ...args: string[]) =>
    JSON.parse(
      await run(gh, [
        'api',
        '--hostname',
        'github.com',
        'repos/' + repo + (endpoint ? '/' + endpoint : ''),
        ...args,
      ]),
    )
  const check = async () => {
    signal.throwIfAborted()
    guard()
    if ((await repository(p, c, input, signal, resources)) !== repo) deny()
  }
  if (c.actor === 'agent' && (action === 'open' || action === 'update')) await assertCiCapacity(endpoint => api(endpoint), repo, action)
  const syncBase = input.baseRevision !== undefined
  const draftBase = input.baseRevision ?? ''
  if (c.issueBuild && repo.toLowerCase()!==c.issueBuild.repository.toLowerCase()) deny()
  if (target && target.repo !== repo.toLowerCase())
    throw new KitError('failed','Supply the existing pull request URL in the Pack repository for inspect, check or update.')
  async function pullHead() {
    const pr = await api('pulls/' + target!.number)
    if (c.authenticatedIssue && action==='update' && pr.draft!==true)
      throw new KitError('denied','Only the issue handoff’s existing draft may be updated.','context')
    if (pr.number !== target!.number || (pr.state !== 'open' && action !== 'inspect') ||
        pr.base?.repo?.full_name?.toLowerCase() !== repo.toLowerCase() ||
        pr.head?.repo?.full_name?.toLowerCase() !== repo.toLowerCase() ||
        typeof pr.head.ref !== 'string' || typeof pr.base.ref !== 'string' ||
        pr.head.ref === pr.base.ref || !branchPattern.test(pr.head.ref) || !oid.test(pr.head.sha))
      throw new KitError('conflict', 'Updating an existing PR requires an open pull request on its own branch in the Pack repository.')
    return pr
  }
  const currentPR = target ? await pullHead() : undefined
  const targetRevision = async (branch: string) => {
    if (!branchPattern.test(branch)) throw new KitError('failed','GitHub did not provide a valid target branch.')
    const tip = (await api('branches/'+encodeURIComponent(branch))).commit?.sha
    await check()
    if (typeof tip!=='string' || !oid.test(tip)) throw new KitError('failed','GitHub did not provide the current target commit.')
    return tip
  }
  if (syncBase && (!currentPR || !['check','update'].includes(action) || input.formatPaths!==undefined ||
      !branchPattern.test(currentPR.base.ref) || !oid.test(input.baseRevision)))
    throw new KitError('failed','Provide baseRevision with check or update on an existing PR, without formatPaths.')
  if (syncBase && await targetRevision(currentPR.base.ref)!==input.baseRevision)
    throw new KitError('stale','The target branch changed. Inspect the PR again for its current baseRevision.')
  const draftTask = c.actor==='agent' && !c.batchReview && !c.readOnlyTask && p.rows(`select t.id from segments s
    join tasks t on t.id=s.task where s.id=? and s.thread=? and t.owner=? and t.root=? and t.state='running'`,
    c.run,c.session,c.member,c.root)[0]?.id
  let draftScope: [string,string,string,string,string,string] | undefined
  let sourceDraft: { scope: NonNullable<typeof draftScope>; edits: string } | undefined
  if (input.draftRevision !== undefined && (!input.reuseDraft || action!=='check' || target ||
      !oid.test(input.draftRevision) || input.draftRevision===input.revision))
    throw new KitError('failed','Use draftRevision only to check an unpublished saved draft on a different base revision.')
  if (input.reuseDraft) {
    if (!draftTask || action==='inspect' || !oid.test(input.revision))
      throw new KitError('failed','Use reuseDraft with check, open or update and the full revision the draft was made for.')
    const ref = currentPR?.head.ref ?? input.base ?? (await api('')).default_branch
    if (!branchPattern.test(ref)) throw new KitError('failed','Inspect the intended branch before reusing the draft.')
    draftScope = [draftTask, repo.toLowerCase(), target?.url ?? '', ref, input.revision, draftBase]
    const sourceScope = [...draftScope] as NonNullable<typeof draftScope>
    if (input.draftRevision) sourceScope[4] = input.draftRevision
    let saved = p.rows('select edits from pr_job_drafts where task=? and repository=? and target=? and branch=? and revision=? and base_revision=?',...sourceScope)[0]
    if (!saved && action==='check' && !input.draftRevision) {
      // The host creates this continuation when an independent teammate
      // replies. Recover through verification and keep the original draft.
      saved = p.rows(`select d.edits from tasks resumed
        join consultations c on c.continuation=resumed.id and c.answer is not null and c.unavailable is null
        join background_assignments b on b.child=c.child
        join tasks prior on prior.id=b.lead and prior.owner=resumed.owner and prior.root=resumed.root and prior.thread=resumed.thread
        join pr_job_drafts d on d.task=prior.id
        where resumed.id=? and prior.state='interrupted'
          and d.repository=? and d.target=? and d.branch=? and d.revision=? and d.base_revision=?`,...draftScope)[0]
    }
    // Each repair of a pull request is a new job. The same agent picks its own saved edits back up, tested again on the same commit.
    if (!saved && action==='check' && !input.draftRevision && target)
      saved = p.rows(`select d.edits from pr_job_drafts d join tasks prior on prior.id=d.task join tasks now on now.id=?
        join roots r on r.id=prior.root
        where prior.id!=now.id and prior.owner=now.owner and prior.thread=now.thread and r.cancelled=0
          and prior.state in ('completed','blocked','failed','interrupted') and json_array_length(d.edits)>0
          and d.repository=? and d.target=? and d.branch=? and d.revision=? and d.base_revision=?
        order by d.rowid desc limit 1`,...draftScope)[0]
    if (!saved) throw new KitError('stale','This job has no staged edits for that branch and revision'+
      (syncBase ? ' and baseRevision.' : '.')+' Inspect it before preparing new edits.')
    if (input.draftRevision) sourceDraft = {scope:sourceScope,edits:saved.edits}
    input = { ...input, edits:[...JSON.parse(saved.edits),...(input.edits ?? [])], ...(currentPR ? {} : {base:ref}) }
  }
  const assigned = currentPR && c.care && p.rows(`select w.snapshot from github_watches w join watch_care a on a.watch=w.id
    where w.id=? and w.member=? and a.task=? and lower(w.url)=? and w.status='watching'`,c.care.watch,c.member,c.care.task,target!.url)[0]
  const observed = assigned && JSON.parse(assigned.snapshot)
  const threads: WatchThread[] = currentPR && observed?.head===currentPR.head.sha && observed.providerId===currentPR.node_id
    ? observed.openThreads ?? [] : []
  const requestedPaths: string[] = [input.path,input.reviewFix?.source,...(input.edits ?? []).map((e:Row)=>e.path),...(input.formatPaths ?? []),...(input.tests ?? [])].filter(Boolean)
  const scriptThreads = threads.filter(t=>reviewScriptPath(t.path) && (requestedPaths.includes(t.path) || input.formatPaths?.length===0))
  const reviewed = new Set<string>()
  function handoff(error: unknown): never {
    if (error instanceof ReviewFileDenied && c.care) {
      const matching = threads.filter(t=>t.path===error.path)
      if (matching.length) {
        guard()
        p.tx(()=>{ for (const t of matching) recordThreadDecision(p,c,currentPR.head.sha,t,'access',error.message) })
      }
    }
    throw error
  }
  async function verifyThreads() {
    for (const thread of scriptThreads) {
      const query='query($id:ID!){node(id:$id){... on PullRequestReviewThread{id path isResolved pullRequest{id headRefOid baseRefOid}}}}'
      const reply=JSON.parse(await run(gh,['api','--hostname','github.com','graphql','-f','query='+query,'-f','id='+thread.id]))
      const row=reply.data?.node
      if (reply.errors?.length || row?.id!==thread.id || row.isResolved!==false || row.path!==thread.path ||
          row.pullRequest?.id!==currentPR.node_id || row.pullRequest.headRefOid!==currentPR.head.sha ||
          row.pullRequest.baseRefOid!==currentPR.base.sha)
        throw new KitError('stale','The review thread or PR changed. Refresh the current assignment.')
    }
  }
  if (scriptThreads.length) {
    await verifyThreads()
    const wanted = new Set(scriptThreads.map(t=>t.path))
    for (let page=1; page<=30 && reviewed.size<wanted.size; page++) {
      const files=await api('pulls/'+target!.number+'/files?per_page=100&page='+page)
      if (!Array.isArray(files)) throw new KitError('failed','GitHub could not verify the changed files.')
      for (const file of files) if (wanted.has(file.filename) && ['added','modified','renamed','copied'].includes(file.status))
        reviewed.add(file.filename)
      if (files.length<100 || page*100>=currentPR.changed_files) break
    }
    for (const path of wanted) if (!reviewed.has(path)) handoff(new ReviewFileDenied(path,'The reviewed script must be a changed file on this PR.'))
  }
  const requested = input.base
  let base: string, sha: string
  let readingBranch: string | undefined
  if (currentPR) {
    base = currentPR.head.ref
    sha = currentPR.head.sha
  } else try {
    base =
      requested ??
      JSON.parse(
        await run(gh, ['api', '--hostname', 'github.com', 'repos/' + repo]),
      ).default_branch
    if (typeof base !== 'string' || !branchPattern.test(base)) throw new KitError('failed','Specify a valid base branch name for the Pack repository.')
    readingBranch = base
    sha = (await api('branches/' + encodeURIComponent(base))).commit.sha
    if (!oid.test(sha)) throw Error()
  } catch (error) {
    signal.throwIfAborted()
    throw baseReadFailure(error, repo, readingBranch)
  }
  const verifyCurrentPull = async () => {
    const fresh = await pullHead()
    await check()
    if (fresh.head.sha !== sha || fresh.head.ref !== base || fresh.base.ref !== currentPR.base.ref ||
        (syncBase && await targetRevision(fresh.base.ref) !== input.baseRevision))
      throw new KitError('stale', 'The PR or target branch moved. Inspect both revisions before retrying.')
    return fresh
  }
  const result = {
    repository: repo,
    base: currentPR?.base.ref ?? base,
    revision: sha,
    baseRevision: syncBase ? input.baseRevision as string : undefined as string | undefined,
    branch: currentPR ? base : '',
    url: target?.url ?? '',
    text: '',
    checks: [] as string[],
    draftSaved: false,
  }
  const round = c.care && p.rows(`select r.strategy,q.path,q.inspected_head from watch_repair_rounds r
    left join watch_scope_reviews q on r.task=q.task where r.task=?`,c.care.task)[0]
  const scopeReview = round?.strategy === 'scope_review'
  if (action === 'inspect') {
    const subject = ['pull', target?.url ?? repo.toLowerCase()+'/'+base, input.path ?? ''].join('/')
    const first = input.revision ?? (input.offset ? pinnedRevision(p,c,subject) : undefined)
    if (first && first !== sha) {
      result.checks.push(movedSince(base,first,sha))
      result.revision = first
      sha = first
    } else if (!input.offset) pinRevision(p,c,subject,sha)
    const [file, currentTarget] = await Promise.all([
      inspectPath(api, sha, input.path ?? '', input.offset ?? 0, signal,reviewed).catch(error=>{
        if (error instanceof MissingPath)
          throw new KitError('failed',`File ${input.path} is absent on ${base} at ${sha.slice(0,12)}. Verify its prerequisite or correct the path.${error.near}`)
        return handoff(error)
      }),
      currentPR ? targetRevision(currentPR.base.ref).catch(() => undefined) : undefined,
    ])
    result.text = file.text
    result.baseRevision = currentTarget
    if (currentPR && currentPR.state !== 'open')
      result.checks.push(`This pull request is already ${currentPR.merged ? 'merged' : 'closed'}, so it can only be read.`)
    if (scopeReview && assigned && currentPR && c.care && input.path===round.path && !input.offset) {
      const files = await api('pulls/'+target!.number+'/files?per_page=100')
      if (!Array.isArray(files)) throw new KitError('failed','GitHub could not read the accumulated PR changes.')
      const overview = {title:currentPR.title,description:currentPR.body?.slice(0,4000),base:currentPR.base.sha,
        commits:currentPR.commits,changedFiles:currentPR.changed_files,
        files:files.map(f=>({path:f.filename,added:f.additions,removed:f.deletions})),moreFiles:currentPR.changed_files>files.length}
      const fresh = await pullHead()
      if (fresh.head.sha!==sha || fresh.base.sha!==currentPR.base.sha)
        throw new KitError('stale','The PR changed during scope review. Inspect the current revision.')
      await check()
      result.text+='\nOriginal PR and accumulated changes (repository evidence): '+scrub(JSON.stringify(overview))
      p.run('update watch_scope_reviews set inspected_head=? where task=?',sha,c.care.task)
    }
    await check()
    return result
  }
  if (c.actor !== 'agent' && ['open','update'].includes(action)) deny()
  if (action === 'update' && !input.title?.trim()) throw new KitError('failed', 'Supply a commit title for the review fix.')
  if (input.revision !== sha)
    throw new KitError(
      'conflict',
      'The base changed or its revision is missing. Inspect the base and reapply the edits.',
    )
  const format = input.formatPaths !== undefined
  if (format && (!currentPR || !['check','update'].includes(action)))
    throw new KitError('failed','formatPaths formats files in an existing PR. Supply its URL as target and use check or update.')
  const contractJob = scopeReview || round?.strategy==='behavior_review'
  if (scopeReview && action==='update' && round.inspected_head!==sha)
    throw new KitError('failed','Inspect '+round.path+' at offset zero to review the original scope and accumulated changes on this revision.')
  if (scopeReview && action==='update' && c.care && p.rows('select 1 from watch_behavior_checks where task=?',c.care.task).length)
    throw new KitError('conflict','The scope review already published its repair. Verify the resulting review and CI on the new commit.')
  if (contractJob && input.edits?.length && !input.reviewFix)
    throw new KitError('failed','This review returned across revisions. Supply reviewFix with the behavior contract and both CI cases, or explain why these findings are independent.')
  const behavior: BehaviorFix | undefined = input.reviewFix?.kind === 'behavior' ? input.reviewFix : undefined
  if (behavior && currentPR) {
    const prior = contractJob && c.care && p.one(`select count(distinct b.revision) n from watch_behavior_checks b
      join watch_care_jobs j on j.task=b.task where j.watch=? and json_extract(b.verification,'$.kind')='behavior'
      and json_extract(b.verification,'$.ciScript')=?`,c.care.watch,behavior.ciScript).n
    await verifyRepairContract(behavior,currentPR,api,scopeReview || Number(prior) >= 2)
  }
  if (behavior?.source === 'owner' && (!c.care || !p.rows(`select 1 from cards c join watch_care_jobs j on j.task=c.task
    where j.watch=? and c.kind='input' and c.state='submitted' and json_extract(c.scope,'$.behaviorDecision')=1`,c.care.watch).length))
    throw new KitError('failed','The watch has no answered owner decision. Cite a tracked contract source or request the missing decision.')
  const baseline = !syncBase && !format && action==='check' && !input.edits?.length && (!!input.tests?.length || !!behavior)
  if (
    (!input.edits?.length && !baseline && !format && !syncBase) ||
    (action === 'open' && (!input.title?.trim() || !input.body?.trim()))
  )
    throw new KitError(
      'failed',
      action === 'open'
        ? 'Supply the PR title, body and exact source edits.'
        : action === 'check' ? unchangedCheckTestsRequired : 'Supply the exact source edits to update.',
    )
  const key = createHash('sha256')
    .update(JSON.stringify([p.id, c.member, c.session, c.root, repo, base]))
    .digest('hex')
    .slice(0, 20)
  if (!currentPR) result.branch = 'wolfpack/' + key
  if (action==='open' && c.actor==='agent' && !publisher) {
    let known: KnownPull[] = []
    try {
      known = await knownPulls(repo,async (query,owner,name)=>JSON.parse(await run(gh,['api','--hostname','github.com','graphql','-f','query='+query,'-f','o='+owner,'-f','r='+name])))
    } catch { signal.throwIfAborted() }
    await check()
    assertSeparateWork({title:input.title,files:input.edits?.map((edit:Row)=>edit.path) ?? [],branch:result.branch,known,separateFrom:input.separateFrom,
      sameJob:p.rows(`select distinct x.url from consultation_pr_targets x join tasks t on t.id=x.task
        where x.opened=1 and x.home_repo=1 and t.root=(select t.root from segments s join tasks t on t.id=s.task where s.id=?)`,c.run).map(row=>row.url)})
  }
  const publication = action==='open' || action==='update' ? repo.toLowerCase()+'/'+result.branch : undefined
  let ownsPublication = false
  let savedEdits: string | undefined
  const hostedBase = currentPR?.base.ref ?? base
  const capability = input.hostedFixtureFallback === true ? registeredFixture(repo,hostedBase,input.tests) : undefined
  const fixture = capability?.fixture
  if (input.hostedFixtureFallback === true && (!capability || !fixtureRequestAllowed(action,input.draft,currentPR) ||
    baseline || behavior || syncBase || format || proof || reviewPolicy || c.care || c.issueBuild ||
    c.connectorOperator || c.connectorPublisher || c.batchReview || c.batchRepair ||
    !(c.privateAccess || (c.workHandoff && c.draftRequested))))
    throw new KitError('denied','Hosted fixture fallback requires an explicitly authorized draft and one registered test at the inspected revision. An existing PR must already be a draft.','context')
  const hostedBaseRevision = capability && currentPR ? await targetRevision(hostedBase) : sha
  let hostedRequired = false
  async function verifyHostedRequirement() {
    const {workflow: expected,gate} = capability!.contract
    const [workflow,rules,classic] = await Promise.all([
      api('actions/workflows/'+expected.id),api('rules/branches/'+encodeURIComponent(hostedBase)).catch(()=>null),
      api('branches/'+encodeURIComponent(hostedBase)+'/protection/required_status_checks').catch(()=>null),
    ])
    if (workflow.id !== expected.id || workflow.path !== expected.path || workflow.state !== 'active' || !hostedCheckRequired(rules,classic,gate))
      throw new KitError('failed','Could not verify the active registered workflow and required GitHub Actions check.')
  }
  async function verifyHostedBase(pr?: Row) {
    if (pr && (pr.draft !== true || !currentPR.node_id || pr.node_id !== currentPR.node_id))
      throw new KitError('stale','The existing PR is no longer the same open draft. Inspect GitHub before retrying.')
    if (await targetRevision(hostedBase) !== hostedBaseRevision)
      throw new KitError('stale','The registered target branch moved. Recheck the draft against the current target.')
  }
  function hostedReceipt(candidateRevision?: string) {
    return { status: 'hosted-required' as const, localPass: false as const, test: fixture!.path, cases: fixture!.cases,
      base: hostedBase, baseRevision: hostedBaseRevision, reviewedRevision: sha, candidateRevision,
      workflow: capability!.contract.workflow.path, workflowId: capability!.contract.workflow.id,
      requiredCheck: capability!.contract.gate, ...(currentPR ? { pullRequest: target!.url, pullRequestId: currentPR.node_id } : {}) }
  }
  const note=(stage:string,head?:string)=>{
    if (action==='open') checkpoint?.({repository:repo,base,revision:sha,branch:result.branch,stage,head})
  }
  note('checkout')
  const workspace = await openPrJobWorkspace(p.dir, {
    pack: p.id, repository: repo, task: draftTask ?? c.run, branch: result.branch,
    revision: sha, baseRevision: input.baseRevision, publication: !!publication,
  }, removePrJobAttempt, {signal,limit:leaseWait})
  const { temp, work } = workspace
  const git = async (...args: string[]) => {
    workspace.assertOwned()
    try { return await run(
      gitBin,
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'core.alternateRefsCommand=/usr/bin/true',
        '-c',
        'init.templateDir=',
        '-c',
        'credential.helper=',
        '-c',
        'credential.helper=!' + gh + ' auth git-credential',
        '-c',
        'user.name=Wolfpack',
        '-c',
        'user.email=wolfpack@users.noreply.github.com',
        ...args,
      ],
      work,
    ) } catch (error) {
      signal.throwIfAborted()
      throw gitFailure(args[0],error,[work,userInfo().homedir])
    }
  }
  try {
    if (publication) {
      if (activePublications.has(publication))
        throw new KitError('limited','A publication is already using this branch. Inspect its current head after it finishes.')
      activePublications.add(publication)
      ownsPublication = true
    }
    output?.('status','Preparing isolated checkout at '+sha.slice(0,12))
    await git('init', '-q')
    await git('remote', 'add', 'origin', 'https://github.com/' + repo + '.git')
    // Reuse content-addressed objects from the approved checkout. GitHub still supplies
    // the branch and its exact SHA. Only the disposable repository receives writes.
    const homebase=await projectDirectory(p,c,input,resources)
    const objects=join(homebase,'.git','objects')
    const localObjects=!/[\r\n]/.test(objects) && (await fs.realpath(objects).catch(()=>''))===objects &&
      !(await fs.lstat(join(objects,'info','alternates')).catch(()=>undefined))
    if (localObjects) await fs.writeFile(join(work,'.git','objects','info','alternates'),objects+'\n')
    const filters = localObjects ? ['--filter=blob:none'] : []
    let conflicts: string[] = []
    if (syncBase) {
      const refs = ['refs/heads/'+base+':refs/wolfpack/head','refs/heads/'+currentPR.base.ref+':refs/wolfpack/base']
      await git('fetch','--no-tags','--depth=64',...filters,'origin',...refs)
      const verifyRefs = async () => {
        if (await git('rev-parse','refs/wolfpack/head')!==sha || await git('rev-parse','refs/wolfpack/base')!==input.baseRevision)
          throw new KitError('stale','The PR or target branch moved. Inspect both revisions before retrying.')
      }
      await verifyRefs()
      if (!await git('merge-base',sha,input.baseRevision).catch(() => '')) {
        await git('fetch','--no-tags','--deepen=128',...filters,'origin',...refs)
        await verifyRefs()
        if (!await git('merge-base',sha,input.baseRevision).catch(() => ''))
          throw new KitError('limited','This is not a merge conflict: the isolated checkout found no common ancestor in the history it fetched. Update the branch from its target.')
      }
      await git('checkout','--detach','-q',sha)
      if (localObjects) await fetchMergeFiles(git,sha,input.baseRevision)
      const problem = await git('merge','--no-ff','--no-commit','--no-edit',input.baseRevision).then(() => undefined,error => error)
      if (problem) {
        signal.throwIfAborted()
        conflicts = (await git('diff','--name-only','--diff-filter=U','-z')).split('\0').filter(Boolean)
        if (!conflicts.length) throw problem
      }
      const mergeHead = await git('rev-parse','--verify','MERGE_HEAD').catch(() => '')
      const resolvedTriggers = new Set<string>()
      // Preserve the PR's existing branch-filter narrowing when text outside
      // the list matches the target workflow.
      for (const path of conflicts) {
        if (!/^\.github\/workflows\/[a-zA-Z0-9][\w.-]*\.ya?ml$/.test(path)) continue
        const stages = (await git('ls-files','--unmerged','--',path)).split('\n')
        const ours = stages.find(line => line.split(/\s+/)[2] === '2')
        if (!ours || !stages.every(line => line.startsWith('100644 ')) ||
            !stages.some(line => line.split(/\s+/)[2] === '3')) continue
        const [baseWorkflow, prWorkflow] = await Promise.all([
          git('show',':3:'+path),
          git('show',':2:'+path),
        ])
        if (!narrowsPrTrigger(baseWorkflow, prWorkflow,currentPR.base.ref)) continue
        await git('checkout','--ours','--',path)
        await git('add','--',path)
        if (await git('rev-parse',':'+path) !== ours.split(/\s+/)[1])
          throw new KitError('conflict','The staged workflow differs from the existing PR version.')
        resolvedTriggers.add(path)
        result.checks.push('Verified that the existing PR only narrows pull_request branches in '+path)
      }
      conflicts = conflicts.filter(path => !resolvedTriggers.has(path))
      if (conflicts.length && action==='check' && !input.edits?.length) {
        const locked = conflicts.filter(file => { try { editablePath(file,reviewed); return false } catch { return true } })
        const path = input.path ?? conflicts.find(file => !locked.includes(file)) ?? conflicts[0]
        if (!conflicts.includes(path)) throw new KitError('failed','Choose an unresolved path from this merge.')
        const blocked = locked.length ? 'Cannot be edited here, so resolve on the branch: '+scrub(JSON.stringify(locked))+'\n' : ''
        if (locked.includes(path))
          throw new ReviewFileDenied(path,'Merge conflict. Unresolved files: '+scrub(JSON.stringify(conflicts))+'. '+blocked.trim())
        const {body} = await confinedText(work,join(work,path),editableFileLimit).catch(handoff)
        const offset = input.offset ?? 0
        const text = scrub(body)
        const end = Math.min(offset+7000,text.length)
        if (offset>text.length) throw new KitError('failed','The offset exceeds the conflict file.')
        result.text = 'Unresolved files: '+JSON.stringify(conflicts)+'\n'+blocked+path+' at offset '+offset+
          (end<text.length ? ' · next offset '+end : '')+'\n'+text.slice(offset,end)
        await verifyCurrentPull()
        return result
      }
      if (!mergeHead && !conflicts.length) {
        await verifyCurrentPull()
        result.text = 'The PR already contains the assigned base revision.'
        return result
      }
      const edits: Row[] = input.edits ?? []
      if (edits.some(edit=>!conflicts.includes(edit.path)) || conflicts.some(path=>!edits.some(edit=>edit.path===path)))
        throw new KitError('conflict','Supply a resolution for each unresolved file only: '+JSON.stringify(conflicts))
      if (edits.length) {
        await applyEdits(work,edits,reviewed).catch(handoff)
        await git('add','--',...conflicts)
        try { await git('diff','--cached','--check','--',...conflicts) }
        catch { throw new KitError('failed','The resolution contains whitespace errors or conflict markers.') }
        result.checks.push('Passed git diff --check on conflict resolutions')
      }
      // A clean merge may synthesize a protected file even when no conflict was reported.
      const stagedChanges = async (revision: string) =>
        (await git('diff','--cached','--no-renames','--name-only','-z',revision)).split('\0').filter(Boolean)
      const [fromPR, fromBase] = await Promise.all([stagedChanges(sha), stagedChanges(input.baseRevision)])
      const basePaths = new Set(fromBase)
      for (const path of fromPR) {
        if (!basePaths.has(path)) continue
        try { editablePath(path,reviewed) }
        catch (error) {
          if (!(error instanceof ReviewFileDenied)) throw error
          throw new KitError('conflict','The integration changes a protected path in both revisions: '+scrub(JSON.stringify(path))+'. Preserve one existing version.')
        }
      }
      if (action==='update' && !input.tests?.length) {
        const changes = (await git('diff','--cached','--name-only','-z',input.baseRevision)).split('\0').filter(Boolean)
        if (!changes.length || changes.some(path => !resolvedTriggers.has(path)))
          throw new KitError('failed','Supply a relevant test for the integration before updating the PR branch.')
      }
    } else {
      if (capability && currentPR) {
        await git('fetch','--no-tags','--depth=64',...filters,'origin',
          'refs/heads/'+base+':refs/wolfpack/head','refs/heads/'+hostedBase+':refs/wolfpack/base')
        if (await git('rev-parse','refs/wolfpack/head') !== sha || await git('rev-parse','refs/wolfpack/base') !== hostedBaseRevision)
          throw new KitError('stale','The draft or target moved. Inspect both revisions before retrying.')
        if (!await git('merge-base','--is-ancestor',hostedBaseRevision,sha).then(() => true, () => false))
          throw new KitError('stale','The draft must already contain the exact current target revision before using hosted fixture fallback.')
      } else {
        await git('fetch', '--no-tags', '--depth=1', ...filters, 'origin', 'refs/heads/' + base)
        if ((await git('rev-parse', 'FETCH_HEAD')) !== sha)
          throw new KitError('conflict','Base branch moved. Inspect the current revision and retry.')
      }
      await git('checkout', '--detach', '-q', sha)
    }
    const fixtureBase = join(temp,'fixture-base')
    if (capability) {
      for (const [path,blob] of Object.entries(fixturePins(capability))) {
        if (await git('ls-tree',hostedBaseRevision,'--',path) !== '100644 blob '+blob+'\t'+path)
          throw new KitError('failed','The registered hosted suite changed at '+path+'. Verify its CI contract before using the fallback.')
      }
      if (currentPR && !scopedFixtureTests(await git('diff','--raw','--no-renames','-z',hostedBaseRevision,sha),capability,false))
        throw new KitError('failed','The existing draft changes files outside the registered hosted fixture scope.')
      await fs.mkdir(fixtureBase)
      await git('checkout-index','--all','--prefix='+fixtureBase+'/')
    }
    let changed = syncBase ? 'Integrated the target branch at '+input.baseRevision : 'Tested unmodified revision '+sha
    if (!baseline && !syncBase) {
      let paths: string[] = []
      if (input.edits?.length) {
        await applyEdits(work, input.edits,reviewed).catch(handoff)
        paths = input.edits.map((e: Row) => editablePath(e.path,reviewed))
        result.checks.push(...await formatEditedFiles(work,paths,signal,homebase,reviewed))
      }
      if (format) {
        const files: Row[] = []
        for (let page=1; page<=30; page++) {
          const batch = await api('pulls/'+target!.number+'/files?per_page=100'+(page>1?'&page='+page:''))
          if (!Array.isArray(batch)) throw new KitError('failed','GitHub could not list the changed PR files.')
          files.push(...batch)
          if (batch.length<100 || files.length>=currentPR.changed_files ||
              (input.formatPaths.length && input.formatPaths.every((path:string) => files.some(f => f.filename===path)))) break
          signal.throwIfAborted()
        }
        if (!input.formatPaths.length && files.length !== currentPR.changed_files)
          throw new KitError('limited','The complete PR file list is unavailable. Select files identified by CI.')
        const outcome = await formatPrFiles(work,[...files,...paths.map(filename=>({filename,status:'modified'}))],input.formatPaths,signal,homebase,reviewed).catch(handoff)
        result.checks.push(...outcome.checks)
        paths = [...new Set([...paths,...outcome.paths])]
      }
      if (paths.length) await git('add', '--', ...paths)
      changed = await git('diff', '--cached', '--name-only')
      if (!changed && (!format || input.edits?.length)) throw new KitError('failed', 'The edits produced no staged changes.')
      try {
        await git('diff', '--cached', '--check')
      } catch {
        throw new KitError('failed','git diff --check found a whitespace or conflict-marker problem. Correct the edits.')
      }
      result.checks.push('Passed git diff --check')
      output?.('status','Passed git diff --check')
    }
    if (draftTask && input.edits?.length && !sourceDraft) {
      await check()
      draftScope ??= [draftTask, repo.toLowerCase(), target?.url ?? '', base, sha, draftBase]
      savedEdits = JSON.stringify(input.edits)
      p.run(`insert into pr_job_drafts(task,repository,target,branch,revision,base_revision,edits) values(?,?,?,?,?,?,?)
        on conflict(task,repository,target,branch,revision,base_revision) do update set edits=excluded.edits`,...draftScope,savedEdits)
      result.draftSaved = true
    }
    const checkedTree = publication ? await git('write-tree') : undefined
    if (input.tests?.length || behavior) {
      const scratch = join(temp, 'tests')
      await fs.mkdir(scratch)
      await git('checkout-index', '--all', '--prefix=' + scratch + '/')
      const additional = capability ? scopedFixtureTests(await git('diff','--cached','--raw','--no-renames','-z',hostedBaseRevision),capability,true) : []
      if (!additional) throw new KitError('failed','The complete draft changes files outside the registered hosted fixture scope.')
      const execute = (directory: string, tests = input.tests ?? [], fixturePath = fixture?.path) => runSelectedTests(directory, tests, signal, behavior, reviewed, (path, outcome) => {
          if (!c.care || (outcome==='passed' && !baseline)) return
          guard()
          p.run('insert or replace into watch_runner_checks values(?,?,?,?,?)',c.care.task,sha,path,outcome,Date.now())
        }, async (oid, file = 'pnpm-lock.yaml') => {
          const trusted = capability ? hostedBaseRevision : syncBase ? input.baseRevision : currentPR?.base.sha ?? (requested ? (await api('')).default_branch : sha)
          if (!trusted || !branchPattern.test(trusted)) return false
          // Both registered copies contain this exact trusted target, including its dependency lock.
          const lockRevision = capability || syncBase || trusted === sha ? trusted :
            (await api('compare/'+encodeURIComponent(trusted)+'...'+sha+'?per_page=1')).merge_base_commit?.sha
          return /^[a-f0-9]{40}$/.test(lockRevision) &&
            (await api('contents/'+file+'?ref='+lockRevision).catch(() => null))?.sha === oid
        },output,fixturePath)
      try { result.checks.push(...await execute(scratch)) }
      catch (error) {
        if (!fixture || !(error instanceof FixtureBindDenied)) throw error
        let before: unknown
        try { await execute(fixtureBase) } catch (failure) { before = failure }
        signal.throwIfAborted()
        if (!sameFixtureDenial(before,error,fixture)) throw error
        await verifyHostedRequirement()
        hostedRequired = true
      }
      // A test directory is writable. Never let one changed suite contaminate
      // the registered fixture or another suite's exact candidate copy.
      for (const [i,path] of additional.entries()) {
        const isolated = join(temp,'additional-test-'+i)
        await fs.mkdir(isolated)
        await git('checkout-index','--all','--prefix='+isolated+'/')
        result.checks.push(...await execute(isolated,[path]))
      }
      if (hostedRequired) output?.('status','Hosted CI required; the exact candidate did not pass the registered test locally.')
    }
    result.text = hostedRequired ? 'Hosted CI required · no local pass for '+fixture!.path : changed || 'Selected PR files already satisfy Prettier.'
    await check()
    if (sourceDraft && draftScope) {
      if (await targetRevision(base)!==sha) throw new KitError('stale','The base changed during draft checks. Inspect it again.')
      const moved = p.run(`update pr_job_drafts set revision=? where
        task=? and repository=? and target=? and branch=? and revision=? and base_revision=? and edits=?
        and not exists(select 1 from pr_job_drafts where task=? and repository=? and target=? and branch=? and revision=? and base_revision=?)`,
        sha,...sourceDraft.scope,sourceDraft.edits,...draftScope)
      if (!moved.changes) throw new KitError('conflict','A saved draft changed during checks. Inspect the current job before publishing.')
      result.draftSaved = true
    }
    if (format && (await pullHead()).head.sha !== sha) throw new KitError('stale','PR changed during formatting. Read the new revision.')
    if (action === 'check' || (format && !changed)) {
      const fresh = currentPR ? await verifyCurrentPull() : undefined
      if (capability) await verifyHostedBase(fresh)
      workspace.assertOwned()
      return hostedRequired ? {...result,hostedFixture:hostedReceipt()} : result
    }
    if (await git('rev-parse', 'HEAD') !== sha || await git('write-tree') !== checkedTree)
      throw new KitError('stale','The isolated checkout changed after verification. Recheck the exact draft before publishing.')
    if (action === 'update') {
      await verifyThreads()
      const verified = await verifyCurrentPull()
      const defaultBranch = verified.base.repo.default_branch ?? (await api('')).default_branch
      if (typeof defaultBranch !== 'string' || !branchPattern.test(defaultBranch))
        throw new KitError('failed','GitHub did not provide the repository default branch.')
      if (base === defaultBranch)
        throw new KitError('denied','Updating the repository default branch requires a separate reviewed pull request.')
      await git('commit', '-qm', input.title)
      const commit = await git('rev-parse', 'HEAD')
      if (syncBase && (await git('show','-s','--format=%P',commit))!==sha+' '+input.baseRevision)
        throw new KitError('conflict','The integration commit must preserve both the reviewed PR head and exact target revision.')
      const ref = 'refs/heads/' + base
      // This commit is a child of the reviewed head. The lease also rejects a deleted or replaced branch.
      if (hostedRequired) await verifyHostedRequirement()
      if (capability) {
        await verifyHostedBase(await verifyCurrentPull())
        if (await git('show','-s','--format=%T %P',commit) !== checkedTree+' '+sha)
          throw new KitError('stale','The commit does not contain the exact checked tree and reviewed parent.')
      }
      await check()
      let acknowledged = false
      try {
        rememberAuthor(p,target!.url,c.member)
        await git('push', '--force-with-lease=' + ref + ':' + sha, 'origin', 'HEAD:' + ref)
        acknowledged = true
      } catch {
        signal.throwIfAborted()
        // A dropped response can still mean that GitHub accepted the push.
      }
      await check()
      const after = await pullHead()
      const sameTarget = after.head.ref === base && after.base.ref === currentPR.base.ref
      if (capability && (!sameTarget || after.head.sha !== commit || after.draft !== true || after.node_id !== currentPR.node_id))
        throw new KitError('stale','Inspect '+target!.url+' before retrying. GitHub has not confirmed the same open draft at '+commit+'.')
      if (!sameTarget || after.head.sha !== commit) {
        // The PR API sometimes serves the previous SHA after Git has accepted the commit.
        // Check the exact remote ref without repeating the write.
        const remote = sameTarget && after.head.sha === sha
          ? (await git('ls-remote', '--refs', 'origin', ref)).trim()
          : ''
        if (remote !== commit+'\t'+ref)
          throw new KitError(acknowledged ? 'stale' : 'conflict',
            'Recheck '+target!.url+' before continuing. GitHub has not confirmed '+commit+' as the current PR head.')
      }
      result.revision = commit
      result.text = hostedRequired ? 'Updated the existing draft · hosted CI required for '+fixture!.path+' at '+commit+'; no local pass.' :
        'Updated the existing pull request · ' + changed
      result.draftSaved = false
      if (contractJob && c.care && input.reviewFix)
        p.run('insert or replace into watch_behavior_checks(task,revision,verification) values(?,?,?)',
          c.care.task,commit,JSON.stringify(input.reviewFix))
      return hostedRequired ? {...result,hostedFixture:hostedReceipt(commit)} : result
    }
    const find = async () => {
      const matches = await api(
        'pulls?state=all&base=' +
          encodeURIComponent(base) +
          '&head=' +
          encodeURIComponent(repo.split('/')[0] + ':' + result.branch),
      )
      return matches.find(
        (i: Row) =>
          i.head?.repo?.full_name?.toLowerCase() === repo.toLowerCase() &&
          i.head.ref === result.branch &&
          i.base.ref === base,
      )
    }
    if (proof) {
      // A fresh directory prevents a checked-in link from redirecting either image.
      const dir=join(work,proof.dir)
      await fs.mkdir(dir)
      await fs.writeFile(join(dir,'before.png'),proof.before,{flag:'wx'})
      await fs.writeFile(join(dir,'after.png'),proof.after,{flag:'wx'})
      await git('add','-f','--',proof.dir+'/before.png',proof.dir+'/after.png')
    }
    if (hostedRequired) await verifyHostedRequirement()
    const tree = await git('write-tree')
    if (hostedRequired && tree !== checkedTree) throw new KitError('stale','The hosted fixture candidate changed after verification.')
    const remoteHead = await git(
      'ls-remote',
      '--heads',
      'origin',
      'refs/heads/' + result.branch,
    )
    if (remoteHead) {
      await git(
        'fetch',
        '--no-tags',
        '--depth=1',
        'origin',
        'refs/heads/' + result.branch,
      )
      // cat-file includes the recorded parent even in a shallow checkout.
      const [treeLine, parentLine, authorLine] = (await git('cat-file','-p','FETCH_HEAD')).split('\n',3)
      if (treeLine !== 'tree '+tree || parentLine !== 'parent '+sha || !authorLine?.startsWith('author '))
        throw new KitError(
          'conflict',
          'This task’s published branch already has different changes. Inspect its pull request before updating it.',
        )
    } else {
      await git('commit', '-qm', input.title)
      await check()
      const ref = 'refs/heads/' + result.branch
      if (await targetRevision(base) !== sha)
        throw new KitError('stale','The target branch changed during verification. Inspect the new base before publishing.')
      note('pushing',await git('rev-parse','HEAD'))
      rememberAuthor(p,branchAuthor(repo,result.branch),c.member)
      await git('push', '--force-with-lease=' + ref + ':', publisher?.remote ?? 'origin', 'HEAD:' + ref)
    }
    await check()
    const evidenceCommit = await git('rev-parse',remoteHead ? 'FETCH_HEAD' : 'HEAD')
    note('pushed',evidenceCommit)
    const hostedNotice = hostedRequired ? '\n\n### Hosted CI required — not verified locally\n'+
      'Registered test `'+fixture!.path+'` hit the same direct loopback fixture denial on base `'+sha+
      '` and candidate `'+evidenceCommit+'`. Keep this draft until `'+capability!.contract.workflow.path+'` succeeds '+
      'on this exact head and the required GitHub Actions `'+capability!.contract.gate.name+'` check is green. No local test pass is recorded.' : ''
    let pr = await find()
    if (!pr) {
      const ref = 'refs/heads/' + result.branch
      if (await git('ls-remote','--refs','origin',ref) !== evidenceCommit+'\t'+ref || await targetRevision(base) !== sha)
        throw new KitError('stale','The pushed branch '+result.branch+' or its base changed. Inspect the current refs before opening the PR.')
      workspace.assertOwned()
      if (reviewPolicy && policyForPublication(p,c,repo)?.consent !== reviewPolicy.consent)
        throw new KitError('denied','Review-only policy changed before publication. Retry with the current policy.')
      try {
        pr = await api(
          'pulls',
          '-X',
          'POST',
          ...(draft ? ['-F','draft=true'] : []),
          '-f',
          'head=' + result.branch,
          '-f',
          'base=' + base,
          '-f',
          'title=' + input.title,
          '-f',
          'body=' +
            input.body +
            '\n\nVerified by Wolfpack:\n' +
            result.checks.map((s) => '- ' + s).join('\n') + hostedNotice + (proof?.markdown(repo,evidenceCommit) ?? '') + (publisher?.footer ?? ''),
        )
      } catch {
        pr = await find()
        if (!pr)
          throw new KitError(
            'failed',
            'Branch ' +
              result.branch +
              ' was pushed. GitHub could not create the PR. Check pull-request permissions and retry this task.',
          )
      }
    }
    if (!Number.isSafeInteger(pr.number) || pr.number < 1) throw Error()
    if (reviewPolicy || hostedRequired || publisher) pr = await api('pulls/'+pr.number)
    if (publisher) {
      await check()
      await publisher.confirm(pr,{repository:repo,branch:result.branch,commit:evidenceCommit})
    }
    if (hostedRequired && (pr.draft !== true || pr.state !== 'open' || !pr.body?.includes(hostedNotice.trim())))
      throw new KitError('conflict','GitHub did not confirm the exact hosted-required draft receipt. Inspect the existing PR before retrying.')
    const publishedHead = pr.head?.sha ?? (await api('pulls/' + pr.number)).head?.sha
    if (!oid.test(publishedHead)) throw new KitError('failed','GitHub did not confirm the published PR commit.')
    if (draft && !reviewPolicy && (pr.draft ?? (await api('pulls/'+pr.number)).draft)!==true) throw new KitError('conflict','The existing PR is not a draft. Inspect its current state.')
    if (publishedHead !== evidenceCommit) throw new KitError('stale','The PR head changed during publication. Inspect its current revision.')
    result.revision = publishedHead
    result.url = 'https://github.com/' + repo + '/pull/' + pr.number
    result.draftSaved = false
    note('published',publishedHead)
    result.text = (pr.draft ?? draft ? 'Draft pull request ' : 'Pull request ') + pr.state + ' · ' +
      (hostedRequired ? 'Hosted CI required for '+fixture!.path+' at '+publishedHead+'; no local pass.' : changed)
    if (!reviewPolicy) return hostedRequired ? {...result,hostedFixture:hostedReceipt(publishedHead)} : result
    try {
      // Enrollment is committed before the publication tool reports success.
      // Retry finds the task branch's existing GitHub PR before any new POST.
      await check()
      const babysitting = enrollPublishedReview(p,c,repo,base,result.branch,publishedHead,pr,resources,reviewPolicy)
      return {...result,babysitting}
    } catch (error) {
      const detail = error instanceof KitError ? error.message : 'Durable watch enrollment could not be committed.'
      return {...result,babysitting: {care: false as const, blocker: detail}}
    }
  } catch (e) {
    signal.throwIfAborted()
    if (e instanceof KitError) {
      if (result.draftSaved) e.message += ' Staged edits are saved for this job. Use reuseDraft with the same revision'+
        (syncBase ? ' and baseRevision.' : '.')
      throw e
    }
    throw new KitError(
      'failed',
      'GitHub could not finish the isolated checkout or branch operation. Check gh access and the selected base.',
    )
  } finally {
    try {
      if (savedEdits && draftScope && !result.draftSaved)
        p.run('delete from pr_job_drafts where task=? and repository=? and target=? and branch=? and revision=? and base_revision=? and edits=?',...draftScope,savedEdits)
      await workspace.close()
    } finally {
      if (publication && ownsPublication) activePublications.delete(publication)
    }
  }
}
