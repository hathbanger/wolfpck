import { execFile } from 'node:child_process'
import { accountReadiness } from './codex-account.ts'
import { ollamaOrigin } from './ollama-url.ts'
import { binEnv, executable } from './toolkit/integrations.ts'

export type SetupAction = 'codexLogin' | 'githubLogin' | 'githubInstall' | 'ollamaStart' | 'chooseHomebase' | 'refresh'
export type SetupItem = {
  id: 'codex' | 'github' | 'ollama' | 'homebase'
  label: string
  status: string
  ready: boolean
  required: boolean
  action: SetupAction | null
}

function githubReadiness(): Promise<'ready' | 'sign-in' | 'missing' | 'unavailable'> {
  const gh = executable('gh')
  if (!gh) return Promise.resolve('missing')
  return new Promise((resolve) => {
    execFile(gh, ['auth', 'status', '--hostname', 'github.com', '--active', '--no-refresh'], {
      env: { ...binEnv(), GH_PROMPT_DISABLED: '1' }, timeout: 4_000, maxBuffer: 64 * 1024,
    }, (error) => resolve(!error ? 'ready' : error.code === 1 ? 'sign-in' : 'unavailable'))
  })
}

async function ollamaReady() {
  try {
    const response = await fetch(ollamaOrigin + '/api/version', { signal: AbortSignal.timeout(1_500), redirect: 'error' })
    const version = response.ok && (await response.json()).version
    return typeof version === 'string' && version.length > 0
  } catch { return false }
}

export type FirstRunState = { stage: 'connect'; model: SetupItem } | { stage: 'alpha' } | { stage: 'done'; pack?: string; thread?: string }

function modelItem(codex: Awaited<ReturnType<typeof accountReadiness>>): SetupItem {
  return { id: 'codex', label: 'Codex', status: codex === 'ready' ? 'Signed in with ChatGPT' : codex === 'sign-in' ? 'Not signed in' : 'Could not check Codex on this host',
    ready: codex === 'ready', required: true, action: codex === 'ready' ? null : codex === 'sign-in' ? 'codexLogin' : 'refresh' }
}

export async function firstRunState(otherPacks: string[], probe = accountReadiness, buildChat: (pack: string) => string | undefined = () => undefined): Promise<FirstRunState> {
  if (otherPacks.length > 1) return { stage: 'done' }
  if (otherPacks.length) {
    const thread = buildChat(otherPacks[0])
    return thread ? { stage: 'done', pack: otherPacks[0], thread } : { stage: 'done', pack: otherPacks[0] }
  }
  const model = modelItem(await probe())
  return model.ready ? { stage: 'alpha' } : { stage: 'connect', model }
}

export async function firstRunChecklist(homebase: boolean, probes = {
  codex: accountReadiness, github: githubReadiness, ollama: ollamaReady,
}): Promise<SetupItem[]> {
  const [codex, github, ollama] = await Promise.all([probes.codex(), probes.github(), probes.ollama()])
  return [
    modelItem(codex),
    { id: 'github', label: 'GitHub CLI', status: github === 'ready' ? 'Installed and signed in' : github === 'missing' ? 'Not installed' : github === 'sign-in' ? 'Installed, not signed in' : 'Could not check GitHub sign-in',
      ready: github === 'ready', required: false, action: github === 'ready' ? null : github === 'missing' ? 'githubInstall' : github === 'sign-in' ? 'githubLogin' : 'refresh' },
    { id: 'ollama', label: 'Ollama', status: ollama ? 'Reachable' : 'Not reachable',
      ready: ollama, required: false, action: ollama ? null : 'ollamaStart' },
    { id: 'homebase', label: 'Homebase', status: homebase ? 'Project folder chosen' : 'No project folder chosen',
      ready: homebase, required: true, action: homebase ? null : 'chooseHomebase' },
  ]
}
