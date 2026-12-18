import { startVisibleInterval } from '../visible-interval'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { api, type Row } from '../cards'

export type Placement = 'inline' | 'side' | 'expanded'
type Display = {
  app: string
  title: string
  version?: string
  preview?: boolean
  template?: string
  itemUrl?: string
  placement: Placement
  returnTo?: Placement
}
type Requested = Display & {
  scope: string
  page: string
  key: number
  automatic?: boolean
}
type Installation = {
  system?: boolean
  id: string
  title: string
  description: string
  version: string
  enabled: boolean
  builder: string
  capabilities: string[]
  versions: { id: string; created: number; blocked?: string }[]
  pins: string[]
  jobs: number
  watches: number
  activity: { event: string; at: number; version: string }[]
}
type Draft = {
  id: string
  app: string
  title: string
  version: string
  status: string
  diagnostics: string
  thread: string
}
type Inventory = {
  apps: Installation[]
  templates: { id: string; title: string }[]
  drafts: Draft[]
}
export type View = {
  token: string
  app: string
  version: string
  title: string
  src: string
  preferences: Row
  preview: boolean
  pollMinutes?: number
  watchInspector?: boolean
  watchRowActions?: boolean
  watchList?: boolean
  selected?: { id: string; revision: string } | null
}
export type Selected = {
  id: string
  title: string
  revision: string
  source: string
  context: string
  feedbackId?: number
  actions: string[]
  displayTitle?: string
  reference?: string
  url?: string
}
type DraftItem = {
  app: string
  version: string
  id: string
  title: string
  revision: string
  source: string
}
export type Destination = { id: string; title: string }

export const message = (e: unknown) =>
  String(e instanceof Error ? e.message : e)
export const shortVersion = (v: string) => (v || '').slice(0, 10)
export function useAgentApps(
  pack: string,
  thread: string,
  page: string,
  allowed: boolean,
  build?: { id: string; app: string; title?: string; version: string },
) {
  const scope = pack + '/' + thread
  const [inventory, setInventory] = useState<{
    scope: string
    data: Inventory
  } | null>(null)
  const [problem, setProblem] = useState('')
  const [tick, bump] = useState(0)
  const [requested, setRequested] = useState<Requested | null>(null)
  const [selection, setSelection] = useState<{
    key: number
    view: View
    record: Selected
  } | null>(null)
  const [draftItems, setDraftItems] = useState<Record<string, DraftItem>>({})
  const [clearSequence, setClearSequence] = useState(0)
  const [collapsed, collapse] = useState('')
  const origin = useRef<HTMLElement | null>(null)
  const generation = useRef(0)
  const reload = useCallback(() => bump((n) => n + 1), [])
  const list = inventory?.scope === scope ? inventory.data : null
  const current =
    allowed && requested?.scope === scope && requested.page === page
      ? requested
      : null
  const pins =
    list?.apps.filter((a) => a.enabled && a.pins.includes(thread)) ?? []
  useEffect(() => {
    if (!pack || (page !== 'Chats' && page !== 'Apps')) return
    let live = true,
      pending = false
    const load = async () => {
      if (pending) return
      pending = true
      try {
        const data: Inventory = await api.command('appsList', { pack, thread })
        if (live) {
          setInventory({ scope, data })
          setProblem('')
        }
      } catch (e) {
        if (live) setProblem(message(e))
      } finally {
        pending = false
      }
    }
    void load()
    const stopPolling = startVisibleInterval(load, 6000, { pack })
    return () => {
      live = false
      stopPolling()
    }
  }, [pack, thread, page, scope, tick])
  useLayoutEffect(() => {
    setRequested((r) => (r?.scope === scope && r.page === page ? r : null))
    collapse('')
    setProblem('')
  }, [scope, page])
  function open(display: Display, targetPage = page) {
    origin.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    setRequested({
      ...display,
      scope,
      page: targetPage,
      key: ++generation.current,
    })
    collapse('')
  }
  const previousView = useRef<Requested | null>(null)
  const itemTrigger = useRef<HTMLElement | null>(null)
  function openItem(url: string) {
    if (!current?.itemUrl) {
      previousView.current = current
      itemTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    }
    open({ app:'', title:'Item details', itemUrl:url, placement:'side' })
  }
  function closeItem() {
    const previous = previousView.current
    previousView.current = null
    if (previous?.scope === scope && previous.page === page) {
      setRequested(previous)
    } else close()
    const trigger = itemTrigger.current
    if (trigger?.isConnected) requestAnimationFrame(() => trigger.focus({preventScroll:true}))
  }
  function close() {
    setRequested(null)
    collapse(scope)
    requestAnimationFrame(() => {
      const trigger = origin.current
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
      else
        document
          .querySelector<HTMLElement>('.chat-app-launch, .composer textarea')
          ?.focus({ preventScroll: true })
    })
  }
  // A saved pin opens when its conversation returns. Collapsing it only hides this visit.
  const firstPin = pins[0]
  const observedBuild = useRef({ scope: '', id: '' })
  const [pendingBuild, setPendingBuild] = useState<typeof build>()
  useEffect(() => {
    const visit = scope + '/' + page
    if (observedBuild.current.scope !== visit || !allowed) {
      observedBuild.current = { scope: visit, id: build?.id ?? '' }
      setPendingBuild(undefined)
    } else if (
      page === 'Chats' &&
      build &&
      observedBuild.current.id !== build.id
    ) {
      observedBuild.current.id = build.id
      setPendingBuild(build)
      reload()
    }
  }, [scope, page, allowed, build?.id, reload])
  useEffect(() => {
    if (!pendingBuild || !allowed || page !== 'Chats' || !list) return
    const draft = list.drafts.find(
      (d) =>
        d.app === pendingBuild.app &&
        d.thread === thread &&
        d.version === pendingBuild.version &&
        ['built', 'previewed'].includes(d.status),
    )
    if (!draft) return
    setPendingBuild(undefined)
    if (!requested && collapsed !== scope)
      setRequested({
        scope,
        page,
        app: draft.app,
        title: draft.title,
        version: draft.version,
        preview: true,
        placement: 'side',
        key: ++generation.current,
        automatic: true,
      })
  }, [pendingBuild, allowed, page, list, requested, collapsed, scope])
  useEffect(() => {
    if (
      page === 'Chats' &&
      allowed &&
      firstPin &&
      !requested &&
      collapsed !== scope
    )
      setRequested({
        app: firstPin.id,
        title: firstPin.title,
        placement: 'side',
        scope,
        page,
        key: ++generation.current,
        automatic: true,
      })
  }, [allowed, firstPin?.id, requested, collapsed, scope, page])
  useEffect(() => {
    if (!current || !list || current.preview || current.template) return
    const install = list.apps.find((a) => a.id === current.app)
    if (install && !install.enabled) {
      setRequested(null)
      collapse(scope)
    }
  }, [list, current, scope])
  async function manage(app: string, action: string, version?: string) {
    await api.command('appsManage', { pack, thread, app, action, version })
    reload()
  }
  const activeItem =
    current && selection?.key === current.key && !selection.view.preview
      ? selection
      : null
  const attachment =
    draftItems[scope] ??
    (activeItem && {
      ...activeItem.record,
      app: activeItem.view.app,
      version: activeItem.view.version,
    })
  function attachToDraft(view: View, item: Selected) {
    setDraftItems((items) => ({
      ...items,
      [scope]: {
        app: view.app,
        version: view.version,
        id: item.id,
        revision: item.revision,
        title: item.title,
        source: item.source,
      },
    }))
  }
  function clearDraftItem() {
    setDraftItems((items) => {
      const copy = { ...items }
      delete copy[scope]
      return copy
    })
  }
  async function resolveAttachment() {
    if (!attachment) return { selector: undefined, close: () => {} }
    const { app, version, id, revision } = attachment
    const open =
      activeItem?.view.app === app && activeItem.view.version === version
        ? activeItem.view
        : undefined
    // Discuss can leave a draft after its original view closes. Re-open the exact version to check access before send.
    const { token } =
      open ?? (await api.command('appsOpen', { pack, thread, app, version }))
    const close = () => {
      if (!open)
        void api.command('appsClose', { pack, thread, token }).catch(() => {})
    }
    try {
      const data = await api.command('appsCall', {
        pack,
        thread,
        token,
        method: 'select',
        args: { id, revision },
      })
      if (!data || data.revision !== revision)
        throw Error(
          'The selected item changed. Select it again before sending.',
        )
      return { selector: { token, id, revision }, close }
    } catch (e) {
      close()
      throw e
    }
  }
  function detach() {
    clearDraftItem()
    setSelection(null)
    setClearSequence((n) => n + 1)
    if (activeItem)
      void api
        .command('appsCall', {
          pack,
          thread,
          token: activeItem.view.token,
          method: 'select',
          args: { id: null },
        })
        .catch(() => {})
  }
  return {
    list,
    problem,
    pins,
    current,
    open,
    openItem,
    closeItem,
    close,
    manage,
    reload,
    attachment,
    setSelection,
    attachToDraft,
    clearDraftItem,
    resolveAttachment,
    detach,
    clearSequence,
  }
}
export type Controller = ReturnType<typeof useAgentApps>
