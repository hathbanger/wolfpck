import { useSharingReader, type OwnerWords, type SharingRequest, type SharingVerdict } from '../../runtime/authority/sharing.ts'
import type { Pack } from '../../runtime/store.ts'

/**
 * A stand-in for the model: a limit applies while the owner's messages contain its exact words. How real wording is
 * read is measured against the live model by scripts/sharing-eval.
 */
export function ownerLimit(p: Pack, quote?: string, decision: SharingVerdict['decision'] = 'restricted') {
  const calls: { words: readonly OwnerWords[]; request: SharingRequest }[] = []
  useSharingReader(p, async (words, request) => {
    calls.push({ words, request })
    return quote && words.some(({ text }) => text.includes(quote)) ? { decision, quote } : { decision: 'allowed', quote: '' }
  })
  return calls
}
