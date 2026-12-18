import { realpathSync } from 'node:fs'
import { ceremonyTurn } from './codex-account.ts'
import { cleanupAvailability, librarianAsk, type LibraryAccess } from './librarian.ts'
import { storedWorkspace } from './pack-config.ts'
import { JobBudgetError, type Pack } from './store.ts'
import { access } from './toolkit/host.ts'
import { currentSlackOwnerDM } from './slack-dm.ts'
import { KitError, scrub, type Principal, type Row } from './toolkit/contracts.ts'
import { allowedSources, checkSourcePath, deniedSourcePaths, nestedSourceMounts } from './toolkit/sources.ts'

type LibraryRequest = {
  id: string
  question: string
  signal: AbortSignal
  owner: string
  guard: () => void
  reserve: () => void
  permitCleanup?: boolean
  access?: LibraryAccess
}

function libraryRoot(p: Pack) {
  const home = storedWorkspace(p).homebase
  if (!home) return ''
  try { return realpathSync(home) } catch { return '' }
}

export async function consultSharedLibrary(p: Pack, request: LibraryRequest, turn = ceremonyTurn) {
  const { id, question, signal } = request
  const home = libraryRoot(p)
  const guard = () => {
    signal.throwIfAborted()
    request.guard()
    if (!home || home !== libraryRoot(p) || !p.rows(
      "select 1 from kit_sources where owner is null and kind='disk' and location=? and (state in ('ready','degraded') or state in ('queued','indexing') and indexed is not null and revision is not null)", home,
    ).length)
      throw new KitError('setup_required', 'The Librarian needs an indexed Pack homebase.')
  }
  try {
    guard()
    const cleanup = request.permitCleanup && /\b(?:prune|duplicate|duplicates|cleanup|clean up|stale|obsolete)\b/i.test(question) &&
      cleanupAvailability(p) === 'ready'
    const [answer] = await librarianAsk(p, { id, question: question.slice(0, 3_000), cleanup }, input => {
      guard()
      return turn({
        ...input,
        owner: 'library-consultation-' + request.owner,
        signal: AbortSignal.any([signal, input.signal]),
        reserve: () => { guard(); request.reserve() },
      })
    }, signal,request.access)
    guard()
    return {
      state: 'answered' as const,
      answer: scrub(answer.answer).slice(0, 3_200),
      sources: answer.sources.slice(0, 8).map(source => ({
        title: source.title.slice(0, 160), paths: source.paths.slice(0, 3).map(path => path.slice(0, 350)),
      })),
    }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof JobBudgetError || error instanceof KitError && ['denied', 'stale'].includes(error.outcome)) throw error
    return {
      state: 'unavailable' as const,
      reason: error instanceof KitError ? error.message : 'The Librarian could not answer this time. Check the Pack’s Library and Codex account.',
    }
  }
}

export function consultPackLibrarian(
  p: Pack, task: Row, principal: Principal, question: string, signal: AbortSignal, turn = ceremonyTurn, id = task.id,
  expose?: (source: string) => void,
) {
  const home = libraryRoot(p)
  let scope: {source:Row;denied:string[];signature:string} | undefined
  const dependencies = new Set<string>()
  const guard = () => {
    access(p,principal,'knowledge.librarian')
    if (principal.externalConversation && principal.slackOwnerDM && !currentSlackOwnerDM(p,principal.slackOwnerDM))
      throw new KitError('denied','The paired Slack owner or original DM is no longer available.')
    access(p,principal,'knowledge.search')
    access(p,principal,'source.read')
    const source = p.rows(`select * from kit_sources where owner is null and kind='disk' and location=?
      and (state in ('ready','degraded') or state in ('queued','indexing') and indexed is not null and revision is not null)`,home)[0]
    if (!source) throw new KitError('setup_required','The Librarian needs an indexed Pack homebase this agent can read.')
    if (!allowedSources(p,principal).some(allowed=>allowed.id===source.id))
      throw new KitError('denied','This agent cannot read the Pack Library source.','grant')
    const denied = deniedSourcePaths(p,principal,source)
    const signature = JSON.stringify([source.id,source.device,source.inode,denied,nestedSourceMounts(p,source)])
    if (scope && scope.signature!==signature)
      throw new KitError('stale','The Pack Library source access changed. Retry with current access.')
    scope = {source,denied,signature}
    dependencies.add(source.id)
  }
  return consultSharedLibrary(p, {
    id, question, signal, owner: principal.member,
    reserve: () => p.reserve(task, true),
    permitCleanup: !principal.externalConversation && !p.rows(`select 1 from kit_denials where resource in ('skills.read','skills.list')
      and member in (select value from json_each(?))`, JSON.stringify(principal.audience)).length,
    guard,
    access: {
      excluded:()=>scope!.denied,
      observe:paths=>{
        guard()
        for (const path of paths) checkSourcePath(p,principal,scope!.source,path,dependencies)
      },
    },
  }, turn).then(result => {
    if (result.state === 'answered') for(const id of dependencies) expose?.(id)
    return result
  })
}
