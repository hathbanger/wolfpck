import { validateChiefIntakeDraft } from '../runtime/chief-intake-wire.ts'

export async function browserChiefHandoffDraft(device: string, args: {
  action?: string; pack?: string; key?: string; request?: unknown
}) {
  const { action, pack, key } = args
  const request = action === 'stage' ? validateChiefIntakeDraft(args.request) : undefined
  if (!pack || !['read','stage','finish'].includes(action ?? '') ||
      (action !== 'read' && !key) || (action === 'stage' && (request?.key !== key || request?.pack !== pack)))
    throw Error('Invalid Chief handoff draft.')

  const db = await new Promise<IDBDatabase>((resolve,reject) => {
    const opening = indexedDB.open('wolfpack-chief-handoffs',1)
    opening.onupgradeneeded = () => opening.result.createObjectStore('drafts')
    opening.onsuccess = () => resolve(opening.result)
    opening.onerror = () => reject(opening.error)
  })
  try {
    return await new Promise((resolve,reject) => {
      const transaction = db.transaction('drafts',action === 'read' ? 'readonly' : 'readwrite',{durability:'strict'})
      const store = transaction.objectStore('drafts')
      const address = [device,pack]
      let saved: typeof request
      transaction.oncomplete = () => resolve(saved ?? null)
      transaction.onerror = transaction.onabort = () => reject(transaction.error)
      const read = store.get(address)
      read.onsuccess = () => {
        saved = read.result
        if (action === 'stage' && !saved) { store.add(request,address); saved = request }
        if (action === 'finish' && saved?.key === key) { store.delete(address); saved = undefined }
      }
    })
  } finally { db.close() }
}
