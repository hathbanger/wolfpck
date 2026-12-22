import type { PackSnapshotView } from '../runtime/pack-snapshot'
import { api, type Row } from './cards'

type Saved = { values: Record<string, string>; builderRevision?: string }
type OwnerInputs = { values: Map<string, string> | null; report: (error: string) => void }
const ready = new Map<string, OwnerInputs>()
const revisions = new Map<string, symbol>()
const opening = new Map<string, Promise<void>>()
const pendingPrefix = (pack: string) => 'pending-owner-input/' + pack + '/'

function pendingValue(stored: string): string | null {
  const { value } = JSON.parse(stored)
  if (value !== null && typeof value !== 'string') throw Error('Invalid edit')
  return value
}

async function load(pack: string, snapshot: PackSnapshotView, report: OwnerInputs['report'], readOnly: boolean) {
  let saved: Saved
  try {
    saved = await api.command('ownerInputState', { pack })
  } catch (error) {
    // Reopening a development window can load a newer renderer while agents
    // are still working in a desktop process that predates Pack input storage.
    if (!(error instanceof Error)) throw error
    if (error.message !== 'Unavailable operation' && error.message !== 'Unknown action') throw error
    ready.set(pack, { values: null, report })
    return
  }
  const values = new Map(Object.entries(saved.values))
  const threads = new Set(snapshot.threads.map((t: Row) => t.id))
  const legacy = Object.keys(localStorage).filter(key =>
    (key.startsWith('draft:') && threads.has(key.slice(6))) ||
    key.startsWith('model.intent:' + pack + ':') ||
    key.startsWith('message-reaction/' + pack + '/') ||
    (saved.builderRevision && key === 'pack-builder-brief:' + saved.builderRevision),
  ).map(key => ({ key, store: localStorage }))
  const knowledge = 'knowledge-draft:' + pack
  if (sessionStorage.getItem(knowledge) !== null) legacy.push({key: knowledge, store: sessionStorage})
  for (let i = 0; i < legacy.length; i += 100) {
    const batch = legacy.slice(i, i + 100).map(({key, store}) => ({key, store, value: store.getItem(key)}))
    if (readOnly) {
      for (const {key, value} of batch) if (value !== null && !values.has(key)) values.set(key, value)
      continue
    }
    const accepted: string[] = await api.command('importOwnerInputs', {pack, entries: batch.map(({key, value}) => ({key, value}))})
    for (const {key, store, value} of batch) {
      if (value === null || !accepted.includes(key)) continue
      if (!values.has(key)) values.set(key, value)
      if (store.getItem(key) === value) store.removeItem(key)
    }
  }
  // An edit can outlive its window while the writer is restarting.
  const prefix = pendingPrefix(pack)
  for (const slot of Object.keys(localStorage).filter(key => key.startsWith(prefix))) {
    const stored = localStorage.getItem(slot)
    if (!stored) continue
    const key = slot.slice(prefix.length)
    let value: string | null
    try {
      value = pendingValue(stored)
    } catch {
      report('A saved edit could not be read. Your other drafts are available.')
      continue
    }
    if (key.startsWith('pack-builder-brief:') && key !== 'pack-builder-brief:' + saved.builderRevision) {
      if (!readOnly) localStorage.removeItem(slot)
      continue
    }
    if (value === null) values.delete(key)
    else values.set(key, value)
    // A navigation retry may restore the value, but must not replay its save.
    if (readOnly) continue
    try {
      await api.command('saveOwnerInput', {pack, entry: {key, value}})
      if (localStorage.getItem(slot) === stored) localStorage.removeItem(slot)
    } catch {
      report('A pending edit is still saved in this window. Wolfpack will retry when you reopen it.')
    }
  }
  // Pending native drafts are overlays, not a queue of writes to replay.
  for (const {thread, value} of api.maintenanceStorage?.('readDrafts', {pack}) ?? []) {
    if (!threads.has(thread)) continue
    if (value === null) values.delete('draft:' + thread)
    else values.set('draft:' + thread, value)
  }
  ready.set(pack, {values, report})
}

export function openOwnerInputs(pack: string, snapshot: PackSnapshotView, report: OwnerInputs['report'], { readOnly = false } = {}) {
  if (ready.has(pack)) return
  const started = opening.get(pack)
  if (started) return started
  const request = load(pack, snapshot, report, readOnly).finally(() => opening.delete(pack))
  opening.set(pack, request)
  return request
}

export function ownerInput(pack: string, key: string) {
  const state = ready.get(pack)
  if (!state) return null
  if (state.values) return state.values.get(key) ?? null
  const pending = localStorage.getItem(pendingPrefix(pack) + key)
  if (pending !== null) {
    try { return pendingValue(pending) } catch { /* Keep the original draft available. */ }
  }
  const legacy = key === 'knowledge-draft:' + pack ? sessionStorage : localStorage
  return legacy.getItem(key)
}

export function ownerInputRevision(pack: string, key: string) {
  return revisions.get(pack + '/' + key)
}

export function setOwnerInput(pack: string, key: string, value: string | null) {
  const state = ready.get(pack)
  if (!state) throw Error('Open this Pack before editing its saved inputs.')
  if (ownerInput(pack, key) === (value || null)) return
  const update = () => {
    revisions.set(pack + '/' + key, Symbol())
    if (value) state.values?.set(key, value)
    else state.values?.delete(key)
  }
  if (key.startsWith('draft:') && api.maintenanceStorage && state.values) {
    const edit = {pack, thread: key.slice(6), edit: crypto.randomUUID(), value: value || null}
    try {
      api.maintenanceStorage('saveDraft', edit)
      // Retire a legacy pending copy only after the replacement is committed.
      localStorage.removeItem(pendingPrefix(pack) + key)
    } catch {
      state.report('Desktop could not save this recovery draft. Keep this window open or copy your text.')
      return false
    }
    update()
    void api.command('saveOwnerInput', {pack, entry: {key, value: edit.value}}).then(() => {
      api.maintenanceStorage?.('finishDraft', edit)
    }).catch(error => state.report('Could not save this edit to the Pack. ' + error.message))
    return
  }
  update()
  const slot = pendingPrefix(pack) + key
  const pending = JSON.stringify({value: value || null, id: crypto.randomUUID()})
  // Only unacknowledged edits use browser storage. Committed values live with the Pack.
  try { localStorage.setItem(slot, pending) } catch {
    if (!state.values) state.report('This window could not save your edit. Keep it open and copy the text before closing.')
  }
  if (!state.values) return
  void api.command('saveOwnerInput', {pack, entry: {key, value: value || null}}).then(() => {
    if (localStorage.getItem(slot) === pending) localStorage.removeItem(slot)
  }).catch(error => state.report('Could not save this edit to the Pack. ' + error.message))
}
