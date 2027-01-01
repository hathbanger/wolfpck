import { branchAuthor, rememberAuthor } from '../apps/pr-finish.ts'
import { recordRunnerResult, recordSuiteResult } from '../apps/repair-learning.ts'
import { noteMergeTried } from '../apps/repair-restarts.ts'
import { execGroup } from '../exec-group.ts'
import { yieldToServer } from '../agent-priority.ts'
import { enrollPublishedReview, policyForPublication } from '../apps/watch-review-ready.ts'
import { checkReadOnlyAction } from './contracts.ts'
import { packageTestPolicy, run as runSandbox, testPolicy } from '../sandbox.ts'
import { packageSuitePaths, runPackageSuites, stagePnpmTestDependencies } from './pr-package-tests.ts'
import { stageNpmTestDependencies, type TrustedPackageLock } from './pr-npm-tests.ts'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { githubReads } from './github-cache.ts'
import { githubBody, githubLimitError, spentGithubLimit } from './github-limit.ts'
import type { desktopPublication } from './desktop-proof.ts'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { userInfo } from 'node:os'
import { openPrJobWorkspace, removePrJobAttempt } from './pr-job-workspace.ts'
import { fetchMergeFiles } from './pr-merge-objects.ts'
import { fetchMergeHistory } from './pr-merge-history.ts'
import { readSharedHistory, sharedHistory, type SharedHistory } from './pr-shared-history.ts'
import { dirname, join, relative, sep } from 'node:path'
import { isScalar, isSeq, parseDocument } from 'yaml'
import { passedCases, stagedReviewSuite, verifyRepairContract, verifyReviewCases, type BehaviorFix } from './review-suite.ts'
import { checkPushTypes, recordTypedPush } from './push-types.ts'
import { nodeTestCommand, startsContainer } from './pr-test-command.ts'
import { LeftToCi, leftToCi, needsDatabase, portDenied, tallyTests, testFailure } from './pr-test-output.ts'
import { formatEditedFiles, formatPrFiles } from './pr-format.ts'
import { baseReadFailure } from './pr-base-read.ts'
import { gitFailure, namesUnreadableObject } from './pr-git-failure.ts'
import { earlierDraft, earlierMerge, retireMerges, savedDraftHint, teammateDraft, unfitEdits } from './pr-drafts.ts'
import { carryMerge, isProtected, protectedAdvice, remainingDiff, settleConflicts, settledRows, takeRows } from './pr-merge-sides.ts'
import { noteRestPull } from './moved-pulls.ts'
import { movedSince, pinnedRevision, pinRevision } from './read-pins.ts'
import { confinedText, editableFileLimit, safeFile } from './sources.ts'
import { branchPattern, editablePath, environment, ghBin, inspectPath, MissingPath, projectDirectory, repository, ReviewFileDenied, reviewScriptPath, type ProviderCommand } from './github-repository.ts'
import { recordThreadDecision, type WatchThread } from '../apps/watch-threads.ts'
export { editablePath } from './github-repository.ts'
import { failure as toolFailure, KitError, deny, scrub, unchangedCheckTestsRequired, type Principal, type Row } from './contracts.ts'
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
        throw toolFailure('pr-edit-protected-text','This edit changes how protected text is displayed in '+path+'. Select a different source snippet.','conflict')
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

const failureOutput = (error: unknown) => {
  const failure = error as {stdout?: string; stderr?: string}
  return String(failure?.stdout ?? '') + '\n' + String(failure?.stderr ?? '')
}
const noContainers = /\bspawn(?:Sync)? (?:docker|podman) ENOENT\b/
const typescriptSyntax = /ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX/
const missingModules = (error: unknown) =>
  [...failureOutput(error).matchAll(/Cannot find (?:module|package) '([^']+)'/g)].map(([,name]) => name)
const suitePassed = (fix: BehaviorFix) => 'Passed '+fix.ciScript+' · '+fix.supportedTest+' · '+fix.restrictedTest

// What kept a suite from passing: the runner's own code when it ran and failed, else why there is no answer.
const suiteOutcome = (error: unknown) =>
  error instanceof LeftToCi ? 'left-to-ci' :
  !(error instanceof KitError) ? 'error' :
  error.code ?? (error.outcome === 'setup_required' ? 'not-supported' : 'not-confirmed')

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
  recordSuite?: (script: string, outcome: string) => void,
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
      throw toolFailure('test-file-absent', 'Isolated test failed: '+path+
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
  const tools = await fs.mkdtemp(join(dirname(scratch),'test-tools-'))
  const writable = behavior ? await fs.mkdtemp(join(dirname(scratch),'test-output-')) : scratch
  const results: string[] = []
  let suiteEnded = false
  const suiteEnd = (outcome: string) => {
    if (behavior && !suiteEnded) recordSuite?.(behavior.ciScript,outcome)
    suiteEnded = true
  }
  const left = (path: string, why: string) => {
    results.push(leftToCi(path,why))
    output?.('status',leftToCi(path,why))
  }
  const packagePaths = trustedLock ? await packageSuitePaths(scratch, paths) : []
  const separate = paths.filter(path=>!packagePaths.includes(path))
  const packageSuites = async (selected = packagePaths, titles?: Set<string>) => {
    if (!trustedLock || !selected.length) return
    const passed = await runPackageSuites(scratch, selected, signal, trustedLock, record,output,titles)
    results.push(...passed.map(path=>'Passed '+path))
  }
  // Without a local answer the edit is not blocked: CI proves it, and the result names what is left.
  const packageTests = (selected?: string[]) => packageSuites(selected).catch(error => {
    if (!(error instanceof LeftToCi)) throw error
    for (const path of selected ?? packagePaths) left(path,error.why)
  })
  let workspace: Awaited<ReturnType<typeof stagePnpmTestDependencies>> | undefined
  // The package suites already installed the locked packages.
  let prepared = false
  type NodeRun = { label: string; dir: string; args: string[]; loader: boolean; named: boolean; suite?: Set<string> }
  const loader = join(scratch,'node_modules/tsx/dist/loader.mjs')
  const has = (file: string) => fs.lstat(file).then(() => true, () => false)
  const prepare = async (label: string) => {
    prepared = true
    if (!trustedLock || label.endsWith('.py')) return false
    const npm = await has(join(scratch,'package-lock.json'))
    if (!npm && !await has(join(scratch,'pnpm-lock.yaml'))) return false
    output?.('status','Preparing locked packages')
    try {
      if (npm) await stageNpmTestDependencies(scratch, signal, trustedLock)
      else workspace = await stagePnpmTestDependencies(scratch, label, signal, trustedLock, output)
      return true
    } catch (error) {
      signal.throwIfAborted()
      if (!(error instanceof LeftToCi)) record?.(label, 'missing-dependency')
      throw error
    }
  }
  const execute = (run: NodeRun, loaded: boolean) => {
    // The repository's own locked TypeScript loader starts a compiler from the checkout, as Jest and Vitest do.
    const rules = loaded ? packageTestPolicy(node, scratch,
      [scratch,writable,'/System','/usr/lib','/usr/share','/bin','/usr/bin',...(git ? [dirname(dirname(git))] : [])],[writable],false) : testPolicy(node, py, scratch, writable, !run.label.endsWith('.py'))
    const running = runSandbox(rules, {
      argv: run.label.endsWith('.py') ? [py,'-B',...run.args] :
        [node,...(loaded ? ['--import',loader] : []),'--test','--test-reporter=tap',...run.args],
      launch: (command, args) => execGroup(command, args, {
        cwd: run.dir,
        env: {
          HOME: writable,
          TMPDIR: writable,
          PATH: tools + ':' + (git ? dirname(git) + ':' : '') + '/usr/bin:/bin',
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
  const buildMissing = async (error: unknown, tested: string) => {
    for (const name of missingModules(error)) if (await workspace?.buildMissing(name,tested)) return true
    return false
  }
  // Each retry supplies one thing the first attempt lacked: the locked packages, the package's own build, or the loader.
  const attempt = async (run: NodeRun) => {
    if (run.loader && !prepared) await prepare(run.label)
    let loaded = run.loader && await has(loader)
    for (;;) {
      try { return await execute(run,loaded) }
      catch (error) {
        signal.throwIfAborted()
        const missing = missingTestDependency(error,scratch)
        const syntax = !run.named && typescriptSyntax.test(failureOutput(error))
        if (!prepared && (missing || syntax) && await prepare(run.label)) {
          if (syntax && await has(loader)) loaded = true
          continue
        }
        if (run.named && missing && await buildMissing(error,run.args.length ? relative(scratch,join(run.dir,run.args[0]!)) : run.label)) continue
        if (!loaded && workspace && (missing || syntax) && await has(loader)) {
          loaded = true
          continue
        }
        if (missing && await buildMissing(error,run.args.length ? relative(scratch,join(run.dir,run.args[0]!)) : run.label)) continue
        throw error
      }
    }
  }
  try {
    await fs.symlink(node,join(tools,'node'))
    // Package tests can write to the checkout. A behavior suite must see it unmodified, so it runs first.
    if (!behavior) await packageTests()
    prepared = !behavior && results.some(line => line.startsWith('Passed '))
    const runs: NodeRun[] = []
    if (behavior) {
      const suite = await stagedReviewSuite(scratch,behavior,reviewed,paths)
      const titles = new Set<string>()
      const suiteFiles: string[] = []
      for (const command of suite.commands) {
        const files = command.files.map(file => relative(scratch,join(command.dir,file)))
        if (command.program === 'node')
          runs.push({label:behavior.ciScript,dir:command.dir,args:command.files,loader:command.loader,named:true,suite:titles})
        else suiteFiles.push(...files)
      }
      if (suiteFiles.length) {
        output?.('status','Running '+behavior.ciScript)
        await packageSuites([...new Set([...suiteFiles,...packagePaths])],titles)
        packagePaths.length = 0
        prepared = true
      }
      if (!runs.length) {
        verifyReviewCases(titles,behavior)
        suiteEnd('passed')
        results.push(suitePassed(behavior))
      }
      if (suite.unconfirmed)
        results.push('CI chooses its packages while it runs, so this could not confirm that it includes '+suite.unconfirmed+'.')
      if (suite.rest.length) results.push('CI also runs, not run here: '+suite.rest.join(' && ').slice(0,200))
    }
    for (const path of separate) {
      if (path.endsWith('.py')) {
        runs.push({label:path,dir:scratch,args:['./'+path],loader:false,named:true})
        continue
      }
      if (await startsContainer(scratch,path)) {
        left(path,needsDatabase)
        continue
      }
      const command = await nodeTestCommand(scratch,path)
      runs.push({label:path,dir:command?.dir ?? scratch,args:['./'+relative(command?.dir ?? scratch,join(scratch,path))],
        loader:!!command?.loader,named:!!command?.named})
    }
    const suites = runs.filter(run => run.suite)
    for (const run of runs) {
      signal.throwIfAborted()
      try {
        output?.('status','Running '+run.label)
        const {stdout}=await attempt(run)
        if (run.suite && behavior) {
          for (const name of passedCases(stdout)) run.suite.add(name)
          if (run !== suites.at(-1)) continue
          verifyReviewCases(run.suite,behavior)
        }
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof LeftToCi && !run.suite) {
          left(run.label,error.why)
          continue
        }
        if (!run.suite && noContainers.test(failureOutput(error))) {
          left(run.label,needsDatabase)
          continue
        }
        if (error instanceof KitError) throw error
        const failure = error as {killed?:boolean;code?:number;stdout?:string;stderr?:string}
        const output = failureOutput(error)
        const missing = missingTestDependency(error,scratch)
        if (!run.suite) record?.(run.label, missing ? 'missing-dependency' : 'failed')
        const denied = !missing && !run.suite && fixturePath === run.label && fixtureCases(error)
        if (denied) throw new FixtureBindDenied(run.label,denied)
        // Child test output may describe a denial, but never changes the runner's policy.
        const port = !missing && !failure.killed && !run.label.endsWith('.py') &&
          /^\s*error: 'listen EPERM: operation not permitted (?:127\.0\.0\.1|::1?|0\.0\.0\.0)?(?::\d+)?'$/m.test(failure.stdout ?? '')
        const outside = !failure.killed && !missing && /(?:EPERM|Operation not permitted|PermissionError)/.test(output)
        const cause = failure.killed ? `Reached the ${isolatedTestLimit/1000}-second test limit. Select fewer test files, or rely on this repository’s CI for this one.` :
          missing ? 'A dependency is missing in the isolated checkout.' :
          outside ? 'The test requested an operation outside its sandbox.' :
          /(?:ERR_ASSERTION|AssertionError)/.test(output) ? 'An assertion failed.' :
          'The test process exited with '+(failure.code ?? 'an error')+'.'
        const said = testFailure(output,scratch)
        throw toolFailure(
          !missing && portDenied(output) ? 'test-port-blocked' : failure.killed || missing ? 'test-blocked' : outside ? 'test-denied' : 'test-failed',
          'Isolated test failed: '+run.label+'. '+cause+' Compare with the same test on the unmodified revision.'+
            (port ? ' It opens a local port, which is blocked here. Node reported a denied IPv4 loopback listen (EPERM); no local pass.' :
              said ? ' It reported: '+said : ''),
        )
      }
      if (run.suite) suiteEnd('passed')
      else record?.(run.label, 'passed')
      results.push(run.suite && behavior ? suitePassed(behavior) : 'Passed ' + run.label)
      output?.('status','Passed '+run.label)
    }
    if (behavior && packagePaths.length) {
      await workspace?.close()
      workspace = undefined
      await packageTests()
    }
    return results
  } catch (error) {
    if (!signal.aborted) suiteEnd(suiteOutcome(error))
    throw error
  } finally {
    await workspace?.close()
    await fs.rm(tools,{recursive:true,force:true})
  }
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
  const reads = githubReads(env)
  const execute = (file: string, args: string[], cwd: string) => {
    if (hostCommand) return hostCommand(file, args, cwd)
    // Pages that gh joins into one list have no headers of their own.
    const include = file===gh && args[0]==='api' && !args.includes('--paginate')
    const start = async (extra: string[] = []) => {
      const running = exec(file, include ? [...args,'--include',...extra] : args, {
        cwd,
        env,
        signal,
        timeout: file===gitBin && args.includes('fetch') ? 100000 : 50000,
        maxBuffer: 4 * 1024 * 1024,
      })
      yieldToServer(running.child)
      return (await running).stdout
    }
    // Only the path and nothing else to send: a plain read.
    const path = include && args.length===4 && args[1]==='--hostname' ? args[3] : undefined
    const output = path ? reads(path,start) : start().then((text) => include ? githubBody(text,env) : text)
    return output.then((text) => text.trimEnd(), async (error) => {
      if (file===gh && !signal.aborted && spentGithubLimit(error)) throw await githubLimitError(gh,env,error)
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
    noteRestPull(p, c, repo, pr)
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
  const takes = takeRows(input)
  let savedRows: Row[] = []
  let mergedBefore: ReturnType<typeof earlierMerge>
  if ((takes.length || input.fromDraft) && action !== 'check')
    throw new KitError('failed','Choose sides and use a teammate’s draft with check. Then publish what it saved with reuseDraft.')
  if (takes.length && !syncBase) throw new KitError('failed','takeTarget and takePr settle a merge, so supply baseRevision too.')
  if (input.fromDraft && !input.tests?.length && !syncBase)
    throw new KitError('failed','Name the tests to run on that draft here.')
  if (input.reuseDraft) {
    if (!draftTask || action==='inspect' || !oid.test(input.revision))
      throw new KitError('failed','Use reuseDraft with check, open or update and the full revision the draft was made for.')
    const ref = currentPR?.head.ref ?? input.base ?? (await api('')).default_branch
    if (!branchPattern.test(ref)) throw new KitError('failed','Inspect the intended branch before reusing the draft.')
    draftScope = [draftTask, repo.toLowerCase(), target?.url ?? '', ref, input.revision, draftBase]
    const sourceScope = [...draftScope] as NonNullable<typeof draftScope>
    if (input.draftRevision) sourceScope[4] = input.draftRevision
    let saved: Row | undefined = p.rows('select edits from pr_job_drafts where task=? and repository=? and target=? and branch=? and revision=? and base_revision=?',...sourceScope)[0]
    if (!saved && action==='check' && !input.draftRevision)
      saved = earlierDraft(p,draftTask,{repository:repo.toLowerCase(),target:target?.url ?? '',branch:ref,revision:input.revision,baseRevision:draftBase})
    if (!saved && action==='check' && syncBase && !input.edits?.length && !takes.length && !input.fromDraft)
      mergedBefore = earlierMerge(p,draftTask,{repository:repo.toLowerCase(),target:target!.url,revision:input.revision,baseRevision:draftBase})
    if (!saved && !mergedBefore) throw new KitError('stale','This job has no staged edits for that branch and revision'+
      (syncBase ? ' and baseRevision.' : '.')+' Inspect it before preparing new edits.')
    if (input.draftRevision) sourceDraft = {scope:sourceScope,edits:saved!.edits}
    savedRows = saved ? JSON.parse(saved.edits) : []
    if (!currentPR) input = { ...input, base:ref }
  }
  // An unfinished merge comes back with the first plain look at the conflicts, once per job and pair of commits. Later
  // looks show the conflicts alone, and reuseDraft=false leaves it out.
  const pickedUp = 'earlier-merge/'+draftTask+'/'+(target?.url ?? ''), pair = input.revision+' '+draftBase
  if (draftTask && action==='check' && syncBase && input.reuseDraft===undefined && !input.edits?.length && !takes.length &&
      !input.fromDraft && !input.path && !input.offset && pinnedRevision(p,c,pickedUp)!==pair) {
    const at = {repository:repo.toLowerCase(),target:target!.url,revision:input.revision,baseRevision:draftBase}
    const here = p.rows('select 1 from pr_job_drafts where task=? and target=? and revision=? and base_revision=? and json_array_length(edits)>0',
      draftTask,at.target,at.revision,at.baseRevision).length || earlierDraft(p,draftTask,{...at,branch:currentPR!.head.ref})
    if (!here) mergedBefore = earlierMerge(p,draftTask,at)
  }
  let shared: ReturnType<typeof teammateDraft> | undefined
  if (input.fromDraft) {
    if (!draftTask || !oid.test(input.revision)) throw new KitError('failed','Use fromDraft in your own running job, with the full revision to try it on.')
    const ref = currentPR?.head.ref ?? input.base ?? (await api('')).default_branch
    shared = teammateDraft(p,c,draftTask,input.fromDraft,{repository:repo.toLowerCase(),target:target?.url ?? '',
      branch:ref,revision:input.revision,into: syncBase ? currentPR!.base.ref : undefined})
    if (!currentPR) input = { ...input, base:ref }
  }
  if (savedRows.length || shared || takes.length)
    input = { ...input, edits:settledRows([...savedRows,...(shared?.rows ?? []),...takes,...(input.edits ?? [])]) }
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
    tests: undefined as ReturnType<typeof tallyTests> | undefined,
    draftSaved: false,
    unresolved: undefined as string[] | undefined,
    path: undefined as string | undefined,
    nextOffset: undefined as number | undefined,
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
          throw toolFailure('path-absent',`File ${input.path} is absent on ${base} at ${sha.slice(0,12)}. Verify its prerequisite or correct the path.${error.near}`)
        return handoff(error)
      }),
      currentPR ? targetRevision(currentPR.base.ref).catch(() => undefined) : undefined,
    ])
    result.text = file.text
    result.nextOffset = file.next ?? undefined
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
    throw action === 'check' ? toolFailure('test-not-selected', unchangedCheckTestsRequired) : new KitError(
      'failed',
      action === 'open' ? 'Supply the PR title, body and exact source edits.' : 'Supply the exact source edits to update.',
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
    throw new KitError('denied', (
      !capability ? 'Hosted fixture fallback needs exactly one test registered for this repository and base branch.' :
      !fixtureRequestAllowed(action,input.draft,currentPR) ? 'Hosted fixture fallback requires draft=true. An existing PR must already be a draft.' :
      'Hosted fixture fallback is not available for this job or these request options.'
    ) + ' For an ordinary local check, omit hostedFixtureFallback and use action=check with the relevant test paths. If that check reports a denied loopback bind, report no local pass and that hosted CI is still needed. Do not change the PR to qualify.', 'context')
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
  let history: SharedHistory | undefined, unreadable = false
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
        'maintenance.auto=false',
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
      if (namesUnreadableObject(error)) unreadable = true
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
    const startCheckout = async () => {
      await git('init', '-q')
      await git('remote', 'add', 'origin', 'https://github.com/' + repo + '.git')
    }
    await startCheckout()
    // GitHub supplies the branch and its exact SHA. History this Pack already has is read from its own copy.
    // Only the disposable repository receives writes.
    const homebase=await projectDirectory(p,c,input,resources)
    history = await sharedHistory(dirname(temp),repo,homebase,hostedBase,signal)
    const depth = (commits: number) => history ? [] : ['--depth='+commits]
    /** Fetches and checks out. If that fails with the Pack's history, it starts over with GitHub alone. */
    const prepare = async (fetchAndCheckOut: () => Promise<void>) => {
      if (!history) return fetchAndCheckOut()
      try {
        await readSharedHistory(git,work,history)
        await fetchAndCheckOut()
        history.worked()
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof KitError && error.outcome !== 'failed') throw error
        workspace.assertOwned()
        const doubted = history, damaged = unreadable
        history = undefined
        try {
          for (const name of await fs.readdir(work)) await fs.rm(join(work,name),{recursive:true,force:true})
          await startCheckout()
          await fetchAndCheckOut()
          doubted.failed(damaged,error instanceof Error ? error.message : '')
        } finally { doubted.release() }
      }
    }
    // A teammate's draft may have been made on other code, so say which of its edits no longer fit.
    const fits = async <T>(applied: Promise<T>, onto: string) => applied.catch(async (error) => {
      if (!shared || !(error instanceof KitError) || error.outcome !== 'conflict') throw error
      const misfits = await unfitEdits(shared.edits, async (path) =>
        await git('ls-tree',onto,'--',path) ? await git('show',onto+':'+path)+'\n' : undefined)
      if (!misfits.length) throw error
      throw new KitError('conflict',scrub(misfits.length+' of '+shared.edits.length+' edits in that draft no longer fit '+onto.slice(0,12)+
        ': '+misfits.slice(0,20).join('; ')+(misfits.length>20 ? '; and '+(misfits.length-20)+' more' : '')+'. Nothing was saved. Read those files and send your own edits.'))
    })
    const saveDraft = async () => {
      if (!draftTask || !input.edits?.length || sourceDraft) return
      await check()
      draftScope ??= [draftTask, repo.toLowerCase(), target?.url ?? '', base, sha, draftBase]
      savedEdits = JSON.stringify(input.edits)
      p.run(`insert into pr_job_drafts(task,repository,target,branch,revision,base_revision,edits) values(?,?,?,?,?,?,?)
        on conflict(task,repository,target,branch,revision,base_revision) do update set edits=excluded.edits`,...draftScope,savedEdits)
      result.draftSaved = true
    }
    let conflicts: string[] = []
    if (syncBase) {
      const refs = ['refs/heads/'+base+':refs/wolfpack/head','refs/heads/'+currentPR.base.ref+':refs/wolfpack/base']
      const verifyRefs = async () => {
        if (await git('rev-parse','refs/wolfpack/head')!==sha || await git('rev-parse','refs/wolfpack/base')!==input.baseRevision)
          throw new KitError('stale','The PR or target branch moved. Inspect both revisions before retrying.')
      }
      await prepare(async () => {
        await git('fetch','--no-tags',...depth(64),'origin',...refs)
        await verifyRefs()
        const parted = (await api('compare/'+input.baseRevision+'...'+sha+'?per_page=1').catch(() => null))?.merge_base_commit?.sha
        signal.throwIfAborted()
        if (!await fetchMergeHistory(git,work,{head:sha,base:input.baseRevision,refs,parted: oid.test(parted ?? '') ? parted : undefined},verifyRefs))
          throw new KitError('limited','This is not a merge conflict: the two branches share no history. Update the branch from its target.')
        await git('checkout','--detach','-q',sha)
        await fetchMergeFiles(git,sha,input.baseRevision)
      })
      const problem = await git('merge','--no-ff','--no-commit','--no-edit',input.baseRevision).then(() => undefined,error => error)
      if (problem) {
        signal.throwIfAborted()
        conflicts = (await git('diff','--name-only','--diff-filter=U','-z')).split('\0').filter(Boolean)
        if (!conflicts.length) throw problem
      }
      if (c.care && githubItemLink(c.care.url)?.url === target?.url)
        noteMergeTried(p,c.care.task,c.run,sha,input.baseRevision,conflicts.length > 0)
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
      if (mergedBefore && mergeHead) {
        // Apart from the checkout: a short fetch there would cut the history the merge needs.
        const old = join(temp,'earlier-merge')
        const {revision,baseRevision} = mergedBefore
        await fs.mkdir(old,{mode:0o700})
        await git('-C',old,'init','-q')
        const known = await git('-C',old,'fetch','--no-tags','--depth=1','--filter=blob:none','https://github.com/'+repo+'.git',revision,baseRevision)
          .then(() => true,(error: Error) => {
            signal.throwIfAborted()
            // Only commits that are gone end this. After any other failure the earlier merge is still there to check.
            if (/not our ref|find remote ref/.test(error.message)) return false
            throw error
          })
        const blobs = async (at: string, paths: string[]) => new Map((await git(...(at===sha || at===input.baseRevision ? [] : ['-C',old]),
          'ls-tree','-z',at,'--',...paths)).split('\0').filter(Boolean).map(row => [row.slice(row.indexOf('\t')+1),row.slice(0,row.indexOf('\t'))]))
        if (known) {
          const carried = await carryMerge(git,work,{head:revision,base:baseRevision,rows:JSON.parse(mergedBefore.edits)},
            {head:sha,base:input.baseRevision,conflicts,reviewed},blobs)
          input = {...input,edits:carried.rows}
          result.checks.push(...carried.notes,...(carried.rows.length && !input.reuseDraft ?
            ['What was carried over is saved for this job. Continue with reuseDraft=true, adding edits, takeTarget or takePr for the rest.'] : []))
        } else result.checks.push('Your earlier merge edits were not carried over, because GitHub no longer has the commits they were made on.')
      }
      if (conflicts.length && action==='check' && !input.edits?.length) {
        const locked = conflicts.filter(file => isProtected(file,reviewed))
        const path = input.path ?? conflicts.find(file => !locked.includes(file)) ?? conflicts[0]
        if (!conflicts.includes(path)) throw new KitError('failed','Choose an unresolved path from this merge.')
        const blocked = locked.length ? protectedAdvice(locked,base)+'\n' : ''
        result.unresolved = conflicts
        const looked = async () => {
          await verifyCurrentPull()
          if (mergedBefore) pinRevision(p,c,pickedUp,pair)
          return result
        }
        if (locked.includes(path)) {
          result.text = scrub('Unresolved files: '+JSON.stringify(conflicts)+'\n'+blocked.trim())
          return await looked()
        }
        const {body} = await confinedText(work,join(work,path),editableFileLimit).catch(handoff)
        const offset = input.offset ?? 0
        const text = scrub(body)
        const end = Math.min(offset+7000,text.length)
        if (offset>text.length) throw new KitError('failed','The offset exceeds the conflict file.')
        result.path = path
        result.nextOffset = end<text.length ? end : undefined
        result.text = 'Unresolved files: '+JSON.stringify(conflicts)+'\n'+scrub(blocked)+path+' at offset '+offset+
          (end<text.length ? ' · next offset '+end : '')+'\n'+text.slice(offset,end)
        return await looked()
      }
      if (!mergeHead && !conflicts.length) {
        await verifyCurrentPull()
        result.text = 'The PR already contains the assigned base revision.'
        return result
      }
      const settled = await fits(settleConflicts(git,work,{head:sha,base:input.baseRevision,conflicts,autoResolved:resolvedTriggers},
        input.edits ?? [],edits => applyEdits(work,edits,reviewed),reviewed),shared?.onTarget ? input.baseRevision : sha).catch(handoff)
      result.checks.push(...settled.notes)
      if (settled.open.length) {
        if (action==='update') throw new KitError('conflict','Supply a resolution for each unresolved file only: '+JSON.stringify(settled.open))
        await verifyCurrentPull()
        await saveDraft()
        const locked = settled.open.filter(file => isProtected(file,reviewed))
        result.unresolved = settled.open
        result.text = scrub(settled.open.length+' of '+conflicts.length+' conflicts left: '+JSON.stringify(settled.open)+
          (locked.length ? '\n'+protectedAdvice(locked,base) : '')+'\nNo tests ran yet.')
        return result
      }
      // A clean merge may synthesize a protected file even when no conflict was reported.
      const stagedChanges = async (revision: string) =>
        (await git('diff','--cached','--no-renames','--name-only','-z',revision)).split('\0').filter(Boolean)
      const [fromPR, fromBase] = await Promise.all([stagedChanges(sha), stagedChanges(input.baseRevision)])
      const basePaths = new Set(fromBase)
      const held = fromPR.filter(path => basePaths.has(path) && isProtected(path,reviewed))
      if (held.length) {
        const why = 'The integration changes a protected path in both revisions: '+JSON.stringify(held)+'. '+protectedAdvice(held,base)
        if (action==='update') throw new KitError('conflict',scrub(why))
        await verifyCurrentPull()
        await saveDraft()
        result.unresolved = held
        result.text = scrub(why)+'\nNo tests ran yet.'
        return result
      }
      if (action==='check') result.text = scrub(await remainingDiff(git,input.baseRevision))
      if (action==='update' && !input.tests?.length) {
        const changes = (await git('diff','--cached','--name-only','-z',input.baseRevision)).split('\0').filter(Boolean)
        if (!changes.length || changes.some(path => !resolvedTriggers.has(path)))
          throw new KitError('failed','Supply a relevant test for the integration before updating the PR branch.')
      }
    } else {
      await prepare(async () => {
        if (capability && currentPR) {
          await git('fetch','--no-tags',...depth(64),'origin',
            'refs/heads/'+base+':refs/wolfpack/head','refs/heads/'+hostedBase+':refs/wolfpack/base')
          if (await git('rev-parse','refs/wolfpack/head') !== sha || await git('rev-parse','refs/wolfpack/base') !== hostedBaseRevision)
            throw new KitError('stale','The draft or target moved. Inspect both revisions before retrying.')
          if (!await git('merge-base','--is-ancestor',hostedBaseRevision,sha).then(() => true, () => false))
            throw new KitError('stale','The draft must already contain the exact current target revision before using hosted fixture fallback.')
        } else {
          await git('fetch', '--no-tags', ...depth(1), 'origin', 'refs/heads/' + base)
          if ((await git('rev-parse', 'FETCH_HEAD')) !== sha)
            throw new KitError('conflict','Base branch moved. Inspect the current revision and retry.')
        }
        await git('checkout', '--detach', '-q', sha)
      })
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
        await fits(applyEdits(work, input.edits,reviewed),sha).catch(handoff)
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
    if (shared) {
      const onto = syncBase ? input.baseRevision : sha
      if (shared.revision!==onto) result.checks.push('The draft was made on '+shared.revision.slice(0,12)+'. Its edits also apply exactly to '+onto.slice(0,12)+'.')
      const patch = scrub(await git('diff','--cached','--no-ext-diff','--no-textconv','--no-renames',onto))
      result.text = [result.text,'What it would publish:\n'+patch.slice(0,12000)+
        (patch.length>12000 ? '\n(first 12,000 of '+patch.length+' characters)' : '')].filter(Boolean).join('\n')
    }
    await saveDraft()
    const checkedTree = publication ? await git('write-tree') : undefined
    const trustedLock: TrustedPackageLock = async (oid, file = 'pnpm-lock.yaml') => {
      const trusted = capability ? hostedBaseRevision : syncBase ? input.baseRevision : currentPR?.base.sha ?? (requested ? (await api('')).default_branch : sha)
      if (!trusted || !branchPattern.test(trusted)) return false
      // Both registered copies contain this exact trusted target, including its dependency lock.
      const lockRevision = capability || syncBase || trusted === sha ? trusted :
        (await api('compare/'+encodeURIComponent(trusted)+'...'+sha+'?per_page=1')).merge_base_commit?.sha
      return /^[a-f0-9]{40}$/.test(lockRevision) &&
        (await api('contents/'+file+'?ref='+lockRevision).catch(() => null))?.sha === oid
    }
    if (input.tests?.length || behavior) {
      const ranTests: string[] = []
      const scratch = join(temp, 'tests')
      await fs.mkdir(scratch)
      await git('checkout-index', '--all', '--prefix=' + scratch + '/')
      const additional = capability ? scopedFixtureTests(await git('diff','--cached','--raw','--no-renames','-z',hostedBaseRevision),capability,true) : []
      if (!additional) throw new KitError('failed','The complete draft changes files outside the registered hosted fixture scope.')
      const execute = (directory: string, tests = input.tests ?? [], fixturePath = fixture?.path) => runSelectedTests(directory, tests, signal, behavior, reviewed, (path, outcome) => {
          if (!c.care) return
          guard()
          recordRunnerResult(p.db,c.care.task,sha,path,outcome,!!baseline,Date.now())
        }, trustedLock,output,fixturePath, (script, outcome) => {
          if (!c.care) return
          guard()
          recordSuiteResult(p.db,c.care.task,sha,script,outcome,!!baseline,Date.now())
        })
      try {
        const ran = await execute(scratch)
        if (syncBase && action==='update' && !ran.some(line => line.startsWith('Passed ')))
          throw new KitError('failed','None of these tests can run here, and a merge needs one that passed. '+ran.join(' ')+' Add a test that needs no database or changed packages.')
        ranTests.push(...ran)
        result.checks.push(...ran)
      }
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
        const more = await execute(isolated,[path])
        ranTests.push(...more)
        result.checks.push(...more)
      }
      result.tests = tallyTests(ranTests)
      if (hostedRequired) output?.('status','Hosted CI required; the exact candidate did not pass the registered test locally.')
    }
    result.text = hostedRequired ? 'Hosted CI required · no local pass for '+fixture!.path :
      [changed || 'Selected PR files already satisfy Prettier.',result.text].filter(Boolean).join('\n')
    if (checkedTree && !capability && action !== 'check') {
      const against = syncBase ? input.baseRevision : currentPR?.base.sha ?? sha
      const line = await checkPushTypes(p,c,{
        repository: repo, tree: checkedTree, trustedLock,
        changed: async () => (await git('diff','--cached','--no-renames','--name-only','-z',syncBase ? against : sha)).split('\0').filter(Boolean),
        checkout: async (root, only) => {
          const files = only ? (await git('ls-files','-z','--',...only)).split('\0').filter(Boolean) : ['--all']
          if (files.length) await git('checkout-index','--prefix='+root+'/',...(only ? ['--',...files] : files))
        },
        toBase: async (root) => {
          if (!syncBase && against !== sha) await git('fetch','--no-tags',...depth(1),'origin',against)
          await git('--work-tree='+root,'restore','--source='+against,'--worktree','--',':/')
        },
      },signal,output)
      if (line) result.checks.push(line)
    }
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
        // Older history here has no folder listings. A thin push would fetch each one to save a few bytes.
        await git('push', '--no-thin', '--force-with-lease=' + ref + ':' + sha, 'origin', 'HEAD:' + ref)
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
      recordTypedPush(p,repo,checkedTree!,commit)
      if (c.care)
        p.run('update watch_repair_evidence set published=?,published_at=?,green_at=null,confirmed_at=null where task=?',
          commit,Date.now(),c.care.task)
      result.text = hostedRequired ? 'Updated the existing draft · hosted CI required for '+fixture!.path+' at '+commit+'; no local pass.' :
        'Updated the existing pull request · ' + changed
      result.draftSaved = false
      if (syncBase && draftTask && target) retireMerges(p,draftTask,repo.toLowerCase(),target.url)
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
    if (checkedTree) recordTypedPush(p,repo,checkedTree,evidenceCommit)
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
      if (result.draftSaved) e.message += savedDraftHint(syncBase)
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
      history?.release()
      if (publication && ownsPublication) activePublications.delete(publication)
    }
  }
}
