import { noteInstructed } from '../taught-stops.ts'
import { signedIn } from '../mcp-connections.ts'
import { setTaskTier } from '../model-usage.ts'
import { decideAssignmentApproval } from '../assignment-approval.ts'
import {conversationTaskEvents, conversationTasks} from '../conversation-work.ts'
import {enableCleanup} from '../library-cleanup.ts'
import {visitLibrary} from '../library-visits.ts'
import { libraryGarden, gardenStatus, tendLibrary, codeGardenRound, codeGardenPreview, runbookCleanupRound, librarySweep, scanCleanupWins, verifyCleanupWins } from '../library-garden.ts'
import { scanGarden } from '../garden-scan.ts'
import { runbookInput } from '../runbooks.ts'
import {runbookPlan, libraryRuns, startRunbook, lastRunStates, saveRunbookSchema} from '../library-runs.ts'
import { librarianDesk, librarianQuestions, librarianAsk, librarianHistory } from '../librarian.ts'
import { projectLibrary, libraryDocument, libraryImage, summarizeDocuments, maxCardBatch } from '../project-library.ts'
import { projectDocs } from '../project-docs.ts'
import { packGuide, guideSource } from '../knowledge-guide.ts'
import { terminalChat } from '../terminal-chat.ts'
import { workBrief, publicBrief } from '../work-handoffs.ts'
import { agentStillWorking, answerPublicIssue, isPublicIssueAnswer } from '../public-issue-handoff.ts'
import { type Row } from '../toolkit/contracts.ts'
import { workExamples } from '../teammate-profile.ts'
import {
  captureAgentWorkspace,
  linkedContext,
} from '../agent-instructions.ts'
import {
  storedWorkspace
} from '../pack-config.ts'
import { documentReview, decideDocument } from '../document-proposals.ts'
import { queue as queueToolkitIndex } from '../toolkit/sources.ts'
import { access, agentPrincipal, toolkitCommand } from '../toolkit/host.ts'
import { readWorking, editWorking } from '../working-note.ts'
import { citationDetails } from '../source-context.ts'
import { readMemory, saveMemory, shareMemory } from '../private-memory.ts'
import { attachCouncilIssues } from '../council-issues.ts'
import { opensRound, startAssessment } from '../council.ts'
import { randomUUID as uuid } from 'node:crypto'
import {
  mkdirSync
} from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { Pack, bindingSchema, uid, digest } from '../store.ts'
import { importDesigns } from '../interactions.ts'
import { isXAccountSecret } from '../secrets.ts'
import { localChatModels, supportedEfforts } from '../providers.ts'
import { catalogModel, catalogProvider, tokenPassModels } from '../token-pass.ts'
import { checkClaudeCodeModel, claudeCodeModels } from '../claude-code.ts'
import { antigravityModels, checkAntigravityModel } from '../antigravity.ts'
import { accountModels, assertAccountIdle, guardedCodexVersion } from '../codex-account.ts'
import { realignRecoveryPolicyOnBind } from '../subscription-recovery.ts'
import { accountReadUnavailable, canRetryAccountError } from '../account-errors.ts'
import { codexServer, includesInstruction, workspaceFlags } from '../codex.ts'
import { unhandled, type RuntimeContext } from './context.ts'

export async function threadCommands(rt: RuntimeContext, p: Pack, action: string, a: Record<string, any>): Promise<any> {
  if (a.thread !== undefined)
    p.one('select id from active_threads where id=?', uid(a.thread))
  if (action === 'modelOptions') {
    const provider = bindingSchema.shape.provider.parse(a.provider)
    if (provider === 'antigravity') {
      try { return { models: await antigravityModels() } }
      catch (e) {
        const message = e instanceof Error ? e.message : ''
        return { models: [], issue: /^(Install Antigravity|Antigravity is available)/.test(message)
          ? message : 'Couldn’t load the Antigravity model catalog. Check the CLI and sign-in on the Wolfpack host, then refresh.' }
      }
    }
    if (provider === 'claude-code') {
      try { return { models: await claudeCodeModels() } }
      catch (e) {
        const message = e instanceof Error ? e.message : ''
        return { models: [], issue: /^(Install Claude Code|Sign in to Claude Code|Update Claude Code|Claude Code is available)/.test(message)
          ? message : 'Couldn’t check Claude Code on the Wolfpack host. Try refreshing.' }
      }
    }
    if (provider === 'codex-account') {
      try {
        return { models: await accountModels() }
      } catch (e) {
        return {
          models: [],
          issue:
            e instanceof Error &&
            (canRetryAccountError(e.message) || /^(Install Codex|Codex account chat|This Mac’s managed)/.test(e.message))
              ? e.message
              : accountReadUnavailable,
        }
      }
    }
    if (
      provider === 'codex-local' &&
      !(rt.discovery ??= rt.assistantPaths()).some(
        (x) => x.name === 'codex' && x.tier === 'Explicit native checkpoint',
      )
    )
      return {
        models: [],
        issue: `This Mac needs the supported Codex ${guardedCodexVersion} app-server.`,
      }
    if (provider === 'ollama' || provider === 'codex-local') {
      try {
        return { models: await localChatModels() }
      } catch {
        return {
          models: [],
          issue:
            'Couldn’t reach the Ollama model library. Start Ollama, then refresh.',
        }
      }
    }
    const library = await rt.catalog()
    const models = (provider === 'vercel-token-pass'
      ? tokenPassModels.flatMap(id => {
        const model = library.getModel(catalogProvider(provider), catalogModel(provider, id))
        return model ? [{...model,id}] : []
      })
      : library.getModels(provider))
      .filter((m) => bindingSchema.shape.model.safeParse(m.id).success)
    return {
      models: models.map((m) => ({
        id: m.id,
        name: m.name,
        efforts: supportedEfforts(m),
        detail: m.contextWindow
          ? Intl.NumberFormat('en', {
              notation: 'compact',
              maximumFractionDigits: 1,
            }).format(m.contextWindow) + ' context'
          : '',
      })),
    }
  }
  if (action === 'workHandoff') {
    const question = p.one(`select e.task from events e join active_threads h on h.id=e.thread
      where e.id=? and e.thread=? and json_extract(e.body,'$.workBrief')=1`,uid(a.id),uid(a.thread))
    const brief = workBrief(p,question.task)
    if (!brief) throw Error('This handoff is no longer available.')
    return publicBrief(brief)
  }
  if (action === 'agentWorkExamples') {
    const member = uid(a.id)
    p.one('select id from active_agents where id=?', member)
    return workExamples(p, member, [member])
  }
  if (action === 'snapshot') {
    const known = z.number().int().positive().optional().parse(a.rev)
    const history = z.enum(['window','full','list']).optional().parse(a.history)
    const windowed = history === 'window'
    const current = await rt.refreshing.read(p, windowed ? known : undefined)
    const snapshot = windowed ? current
      : known === current.rev ? { unchanged: true, rev: current.rev }
      : history === 'list' ? rt.listSnapshot(current) : await rt.fullSnapshot(p, current.rev)
    // Drain state is process-wide and can change without a Pack revision. Do not cache it.
    return rt.draining() ? { ...snapshot, deploymentMaintenance: true } : snapshot
  }
  if (action === 'sync') return rt.syncChanges(p, a)
  if (action === 'history') return rt.threadHistory(p, a)
  if (action === 'messageSearch') return rt.messageSearch(p, a)
  if (action === 'taskHistory') return rt.taskHistory(p)
  if (action === 'personalChat') return terminalChat(p, uid(a.thread), a.operation, (name: string, args: Record<string, unknown>): Promise<unknown> => rt.command(name, args), 'operator', a.operatorHere === true)
  if (action === 'conversationState') {
    const thread=uid(a.thread)
    return {tasks:conversationTasks(p,thread),events:conversationTaskEvents(p,thread,z.number().int().nonnegative().optional().parse(a.after) ?? 0,a.id===undefined ? undefined : uid(a.id))}
  }
  if (action === 'importDesigns' || action === 'createDesignReview')
    return importDesigns(p, a, action === 'createDesignReview')
  if (action === 'readMemory')
    return (a.working === true ? readWorking : readMemory)(
      p,
      uid(a.id),
      a.version,
    )
  if (action === 'saveMemory')
    return p.tx(() => {
      const saved = (a.working === true ? editWorking : saveMemory)(
        p,
        uid(a.id),
        a.base,
        a.text,
      )
      noteInstructed(p, uid(a.id))
      return saved
    })
  if (action === 'shareMemory')
    return shareMemory(
      p,
      uid(a.id),
      a.version,
      a.name,
      a.key,
      a.working === true,
    )
  if (action === 'citationDetails')
    return citationDetails(p, uid(a.id), uid(a.thread))
  if (action === 'enableLibraryCleanup') return enableCleanup(p)
  if (action === 'libraryGarden') return libraryGarden(p,a.review ? uid(a.review) : undefined)
  if (action === 'libraryGardenStatus') return gardenStatus(p,storedWorkspace(p).homebase,a.review ? uid(a.review) : '')
  if (action === 'tendLibrary') return tendLibrary(p,a)
  if (action === 'codeGardenRound')
    return codeGardenRound(p, new Date(), a.request === undefined ? undefined : { id: uid(a.request), home: rt.str(a.home,4096) })
  if (action === 'librarySweep') {
    if (a.mode === 'findWins') return scanCleanupWins(p, rt.str(a.home,4096), z.string().max(4096).parse(a.folder))
    if (a.mode === 'verifyWins') return verifyCleanupWins(p, rt.str(a.home,4096), uid(a.review))
    return librarySweep(p).then((r) => ({ id: r.id }))
  }
  if (action === 'codeGardenPreview') return codeGardenPreview(p)
  if (action === 'runbookCleanupRound') return runbookCleanupRound(p)
  if (action === 'runbookCatalog') {
    const home = storedWorkspace(p).homebase
    if (!home) return { home: '', runbooks: [], skipped: [], runs: {} }
    return { ...(await scanGarden('runbooks', home)), runs: lastRunStates(p, home) }
  }
  if (action === 'saveRunbookSchema') return saveRunbookSchema(p, rt.str(a.path,4096), rt.str(a.revision,64), z.object({ title: z.string().max(110).optional(), summary: z.string().max(300).optional(), status: z.enum(['active','retired']).optional(), owner: z.string().max(80).optional(), inputs: z.array(runbookInput).max(30) }).parse(a.meta))
  if (action === 'reindexGarden') {
    const expected=rt.str(a.home,4096)
    if (storedWorkspace(p).homebase!==expected) throw Error('The homebase changed. Reopen the garden.')
    const source=p.rows("select id from kit_sources where kind='disk' and owner is null and location=?",expected)[0]?.id ??
      await toolkitCommand(p,'toolkitHomebase',{expected})
    if (storedWorkspace(p).homebase!==expected) throw Error('The homebase changed. Reopen the garden.')
    return queueToolkitIndex(p,source)
  }
  if (action === 'librarianDesk') return librarianDesk(p)
  if (action === 'librarianQuestions') return librarianQuestions(p)
  if (action === 'librarianHistory') return librarianHistory(p)
  if (action === 'librarianAsk')
    return librarianAsk(p,a,undefined,undefined,undefined,a.librarianTravels===true ? [...rt.packs].filter(other=>other!==p && other!==rt.commandCenter) : [])
  if (action === 'projectLibrary') return a.visit ? visitLibrary(p,uid(a.visit)) : projectLibrary(p)
  if (action === 'runbookPlan') return runbookPlan(p,rt.str(a.path,4096))
  if (action === 'libraryRuns') return libraryRuns(p,rt.str(a.path,4096))
  if (action === 'startRunbook') return startRunbook(p,rt.str(a.path,4096),rt.str(a.revision,64),uid(a.member),uid(a.request),a.inputs)
  if (action === 'summarizeDocuments') return summarizeDocuments(p,z.array(z.string().max(4096)).min(1).max(maxCardBatch).parse(a.paths))
  if (action === 'libraryDocument') return libraryDocument(p,z.string().max(4096).parse(a.path))
  if (action === 'libraryImage') return libraryImage(p,z.string().max(4096).parse(a.path))
  if (action === 'projectDocs') return projectDocs(storedWorkspace(p).homebase, z.string().max(4096).parse(a.path))
  if (action === 'knowledgeGuideSource') return guideSource(p,a)
  if (action === 'knowledgeList')
    return { ...p.knowledge.list(), searchIndex: p.semantic.status(), guide: packGuide(p) }
  if (action === 'embeddingModels') return p.semantic.models()
  if (action === 'configureSearch') {
    p.run("update kit_preferences set search_mode='manual'")
    await p.semantic.configure(
      a.model === null ? null : rt.str(a.model, 120),
      a.rebuild === true,
    )
    p.run('update kit_settings set revision=revision+1')
    for (const src of p.rows('select id from kit_sources'))
      queueToolkitIndex(p, src.id)
    return p.semantic.status()
  }
  if (action === 'documentReview')
    return documentReview(p, uid(a.id), uid(a.thread))
  if (action === 'decideDocument') return decideDocument(p, a)
  if (action === 'knowledgeConflict') return p.knowledge.review(a.id)
  if (action === 'knowledgeDetail')
    return p.knowledge.detail(uid(a.id), a.revision)
  if (action === 'knowledgeSearch') return p.semantic.search(a.query, 100)
  if (action === 'knowledgeSave') return p.knowledge.save(a)
  if (action === 'knowledgeDismiss') return p.knowledge.dismiss(a.id)
  if (action === 'notes') return p.notes()
  if (action === 'messageText')
    return p.one(
      "select json_extract(e.body,'$.text') text from events e join active_threads h on h.id=e.thread where e.thread=? and e.id=? and e.kind='text' and not exists(select 1 from hidden_messages m where m.event=e.id)",
      uid(a.thread),
      uid(a.id),
    ).text
  if (action === 'artifact' || action === 'choiceArtifact') {
    const id = uid(a.id), version = rt.str(a.version, 64)
    if (action === 'choiceArtifact' && !p.rows(`
      select 1 from cards c join tasks t on t.id=c.task join active_threads h on h.id=t.thread
      join events e on e.task=t.id and e.thread=t.thread and e.kind='card' and json_extract(e.body,'$.id')=c.id
      join json_each(c.scope,'$.options') as option
      where c.id=? and c.version=? and c.kind='choice' and e.id=? and t.thread=?
        and not exists(select 1 from hidden_messages m where m.event=e.id)
        and json_extract(option.value,'$.id')=? and json_extract(option.value,'$.version')=?`,
      uid(a.card), z.number().int().positive().parse(a.cardVersion), uid(a.event), uid(a.thread), id, version).length)
      throw Error('This image is unavailable in the design decision.')
    const row = p.one(
      'select bytes from artifacts where id=? and version=?',
      id,
      version,
    )
    if (digest(Buffer.from(row.bytes)) !== a.version)
      throw Error('Artifact version changed')
    return 'data:image/png;base64,' + Buffer.from(row.bytes).toString('base64')
  }
  if (action === 'credentialCheckGrant') {
    return p.one(
      "select ref,member,scope from grants where member in (select id from active_agents) and ref=? and enabled=1 and scope in ('openai','anthropic','openrouter','vercel-token-pass')",
      uid(a.id),
    )
  }
  // Only the included Token Pass can be shared. Pay-per-call keys stay with
  // the wolf the owner approved them for.
  if (action === 'tokenPassSharePlan') {
    const grant = p.rows(
      "select ref,member,scope from grants where enabled=1 and scope='vercel-token-pass' and member in (select id from active_agents) order by rowid limit 1",
    )[0]
    if (!grant) throw Error('Connect Vercel Token Pass for one wolf in this Pack first.')
    const members = p.rows(
      `select a.id from active_agents a where not exists(
        select 1 from grants g where g.member=a.id and g.scope=? and g.enabled=1)`,
      grant.scope,
    )
    return { grant, members: members.map((row) => row.id) }
  }
  if (action === 'mcpSignedIn') return signedIn(p, uid(a.id), a.tools)
  if (action === 'tokenPassShared') {
    const from = uid(a.from)
    const shares = z.array(z.strictObject({ ref: z.uuid(), member: z.uuid() })).max(500).parse(a.shares)
    return p.tx(() => {
      p.one("select ref from grants where ref=? and enabled=1 and scope='vercel-token-pass'", from)
      for (const { ref, member } of shares) {
        p.one('select id from active_agents where id=?', member)
        p.run("insert into grants values(?,?,'vercel-token-pass',1)", ref, member)
      }
      return shares.length
    })
  }
  if (action === 'secretMetadata' || action === 'secretStored') {
    const c = p.one(
      "select c.*,t.owner,t.thread,r.cancelled from cards c join tasks t on t.id=c.task join roots r on r.id=t.root where c.id=? and c.kind='secret' and t.thread in (select id from active_threads)",
      uid(a.id),
    )
    const scope = JSON.parse(c.scope)
    if (c.cancelled || scope.expires < Date.now() || c.state !== 'pending')
      throw Error('Credential request is closed or expired')
    const ref = c.id
    if (action === 'secretMetadata')
      return { pack: p.id, ref, member: c.owner, scope: scope.operation }
    p.tx(() => {
      p.run(
        "update cards set state='submitted',answer=? where id=?",
        JSON.stringify({ ref }),
        ref,
      )
      p.run('insert into grants values(?,?,?,0)', ref, c.owner, scope.operation)
      if (isXAccountSecret(scope.operation)) {
        p.run("update tasks set state='completed' where id=?", c.task)
        return
      }

      const id = uuid()
      p.run(
        "insert into operations values(?,?,?,?, 'pending')",
        id,
        c.task,
        'grant.use',
        JSON.stringify({
          ref,
          scope: scope.operation,
          member: c.owner,
          machine: 'local',
          pack: p.id,
          destination:
            scope.operation === 'connector.verify'
              ? 'local challenge verifier'
              : scope.operation,
          authority:
            scope.operation === 'connector.verify'
              ? 'one verification'
              : scope.operation === 'toolkit.context7' ? 'Retrieve public library documentation until revoked' : scope.operation === 'toolkit.sentry'
                ? 'Read project issue metadata for permitted Pack agents until revoked'
              : scope.operation === 'toolkit.railway' ? 'Read deployment metadata for the selected Railway project and environment until revoked'
                : 'model requests until revoked',
        }),
      )
      p.event(c.thread, c.task, c.owner, 'approval', { id })
      p.run("update tasks set state='waiting_for_approval' where id=?", c.task)
    })
    return { ref, status: 'saved' }
  }
  if (action === 'codexCheckpoint') {
    const ch = p.one('select * from threads where id=?', uid(a.thread))
    const cli = (rt.discovery ??= rt.assistantPaths()).find((x) => x.name === 'codex')
    if (cli?.tier !== 'Explicit native checkpoint' || !cli.path)
      throw Error('The tested Codex app-server is unavailable')
    const dir = join(p.dir, 'codex', ch.id)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const workspace = captureAgentWorkspace(p, ch.owner)
    const cwd = workspace.manifest.homebase ?? dir
    const server = codexServer(
      cli.path,
      dir,
      cwd,
      workspaceFlags(workspace.manifest.homebase ?? undefined),
    )
    try {
      await server.init()
      const prev = p.rows(
        "select native, manifest from segments where thread=? and binding='codex-checkpoint' order by rowid desc limit 1",
        ch.id,
      )[0]
      const recorded = prev && JSON.parse(prev.manifest).workspace
      const sameWorkspace = recorded
        ? JSON.stringify(recorded) === JSON.stringify(workspace.manifest)
        : !workspace.manifest.homebase &&
          workspace.manifest.instructionMode === 'none' &&
          !workspace.files.length
      const prior = sameWorkspace ? prev?.native : undefined
      const opts = { cwd, approvalPolicy: 'never', sandbox: 'read-only' }
      const r = await server.rpc(
        prior ? 'thread/resume' : 'thread/start',
        prior ? { ...opts, threadId: prior } : opts,
      )
      await server.rpc('thread/inject_items', {
        threadId: r.thread.id,
        items: [
          {
            type: 'message',
            role: 'user',
            content: [
              {
                type: 'input_text',
                text:
                  'Wolfpack owner requested a session checkpoint.' +
                  (!prior
                    ? workspace.context +
                      workspace.files
                        .filter(
                          (f) =>
                            !includesInstruction(r.instructionSources, f.file),
                        )
                        .map((f) => linkedContext(f.text))
                        .join('')
                    : ''),
              },
            ],
          },
        ],
      })
      p.tx(() => {
        p.run(
          "insert into segments values(?,?,NULL,'codex-checkpoint',?,NULL,NULL,?)",
          uuid(),
          ch.id,
          r.thread.id,
          JSON.stringify({ workspace: workspace.manifest }),
        )
        p.event(ch.id, null, 'system', 'native', {
          text: 'Codex checkpoint · ' + r.thread.id,
        })
      })
      return r.thread.id
    } finally {
      await server.close()
    }
  }
  if (action === 'approve') {
    const op = p.one(
      'select o.*,t.thread,t.owner,r.cancelled from operations o join tasks t on t.id=o.task join roots r on r.id=t.root where o.id=?',
      uid(a.id),
    )
    if (op.kind === 'team.assignment') {
      const decision = z.enum(['once', 'always', 'deny', 'forget']).parse(a.decision)
      return decideAssignmentApproval(p, op, decision, (task, run, member) => {
        const { id, name } = p.one('select id,name from active_agents where id=?', member)
        return agentPrincipal(p, task, run, [{ id, name }])
      }, principal => access(p, principal, 'team.consult'), (child, tier) => setTaskTier(p, child, tier))
    }
    if(op.kind==='coding.edit')throw Error('Open the proposed patch in the conversation to review this exact change.')
    if (op.kind === 'note.edit')
      throw Error('Use the versioned document review to decide this change.')
    if (op.state !== 'pending' || op.cancelled) throw Error('Approval closed')
    const args = JSON.parse(op.args)
    if (a.allow !== true) {
      p.tx(() => {
        p.run("update operations set state='denied' where id=?", op.id)
        p.run("update tasks set state='blocked' where id=?", op.task)
      })
      return
    }
    p.run("update operations set state='executing' where id=?", op.id)
    try {
      if (op.kind === 'note.create') p.writeNote(op)
      else if (op.kind === 'grant.use') {
        p.one(
          'select ref from grants where ref=? and scope=? and member=?',
          args.ref,
          args.scope,
          op.owner,
        )
        if (args.scope === 'connector.verify')
          await rt.broker('verify', {
            pack: p.id,
            member: op.owner,
            ref: args.ref,
          })
        else p.run('update grants set enabled=1 where ref=?', args.ref)
      } else throw Error('Unsupported operation')
      p.tx(() => {
        p.run("update operations set state='completed' where id=?", op.id)
        p.event(op.thread, op.task, 'system', 'outcome', {
          text: 'Approved operation completed',
          operation: op.id,
        })
        p.run(
          "update tasks set state='completed' where id=? and state='waiting_for_approval'",
          op.task,
        )
      })
    } catch (e) {
      p.run("update operations set state='unknown' where id=?", op.id)
      throw e
    }
    return
  }
  if (action === 'bind') {
    const b = bindingSchema.parse(a.binding),
      ch = p.one('select * from threads where id=?', uid(a.thread))
    await rt.checkWorkEffort(b)
    if (
      b.provider === 'codex-local' &&
      (rt.discovery ??= rt.assistantPaths()).find((x) => x.name === 'codex')?.tier !==
        'Explicit native checkpoint'
    )
      throw Error('Incompatible Codex version')
    const local = ['ollama', 'codex-local', 'codex-account', 'claude-code', 'antigravity'].includes(
      b.provider,
    )
    const ref = local
      ? ''
      : p.rows(
          'select ref from grants where member=? and scope=? and enabled=1 order by rowid desc limit 1',
          ch.owner,
          b.provider,
        )[0]?.ref
    if (!local && !ref)
      throw Error('Save and authorize this provider credential first')
    if (!local) {
      if (!(await rt.catalog()).getModel(catalogProvider(b.provider), catalogModel(b.provider, b.model)))
        throw Error('Model ID unavailable in the pinned Pi catalog')
    }
    if (b.provider === 'codex-account') {
      if (!(await accountModels()).some((model) => model.id === b.model))
        throw Error('This model is unavailable for your Codex account.')
    } else if (b.provider === 'claude-code') {
      await checkClaudeCodeModel(b.model)
    } else if (b.provider === 'antigravity') {
      await checkAntigravityModel(b.model)
    } else
      await rt.broker('checkBinding', {
        pack: p.id,
        ref,
        binding: b,
        member: ch.owner,
      })
    return p.tx(() => {
      if (
        p.one('select binding from active_threads where id=?', ch.id)
          .binding !== ch.binding
      )
        throw Error('Binding changed during validation')
      if (ref) p.one('select ref from grants where ref=? and enabled=1', ref)
      if (
        p.rows(
          "select o.id from operations o join tasks t on o.task=t.id where t.thread=? and o.state='unknown'",
          ch.id,
        ).length
      )
        throw Error('Reconcile the unknown operation before switching')
      const active =
        [...rt.engine.active.values()].some(
          (r) => r.p === p && r.t.thread === ch.id,
        ) ||
        p.rows(
          "select o.id from operations o join tasks t on o.task=t.id where t.thread=? and o.state='executing'",
          ch.id,
        ).length
      if (active) {
        p.run(
          'insert or replace into switches values(?,?,?)',
          ch.id,
          JSON.stringify(b),
          ref,
        )
        p.event(ch.id, null, 'owner', 'outcome', {
          text: 'Binding switch queued after the current run',
        })
      } else {
        assertAccountIdle(p.dir, ch.owner)
        p.applySwitch(ch, JSON.stringify(b))
        realignRecoveryPolicyOnBind(p, ch.owner, b)
      }
    })
  }
  if (action === 'answerInput' && typeof a.answer === 'string' && isPublicIssueAnswer(a.answer) && !agentStillWorking(p, uid(a.id))) {
    if (a.connectedOwner !== true) throw Error('Only the authenticated owner can authorize or recover an issue-scoped handoff.')
    return answerPublicIssue(p, uid(a.id), z.number().int().parse(a.version), rt.str(a.answer, 2000))
  }
  if (action === 'message' && a.den!==undefined && a.thread!==undefined) throw Error('Choose a Den or a chat, not both.')
  if (action === 'message' && typeof a.text === 'string' && typeof a.thread === 'string') {
    await attachCouncilIssues(p, a.thread, a.text)
    if (!a.replyTo && !a.copiedQuote && !a.recipient && !a.draft && a.text.trim() && opensRound(p, a.thread, a.text))
      return startAssessment(p, a.thread, a.text, { suppressLinkPreview: a.suppressLinkPreview === true })
  }
  if (action === 'agent' && a.binding?.effort) {
    const key = a.request === undefined ? undefined : 'agent:' + uid(a.request).toLowerCase()
    if (!key || !p.rows('select 1 from commands where id=?', key).length)
      await rt.checkWorkEffort(bindingSchema.parse(a.binding))
  }
  if (action === 'agent' && a.binding?.provider === 'antigravity') {
    const key = a.request === undefined ? undefined : 'agent:' + uid(a.request).toLowerCase()
    if (!key || !p.rows('select 1 from commands where id=?', key).length)
      await checkAntigravityModel(bindingSchema.parse(a.binding).model)
  }
  return unhandled
}
