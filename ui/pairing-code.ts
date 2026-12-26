// Codes from `wolfpackctl pair` are 8 characters, shown as XXXX-XXXX.
export const pairingCodeLength = 8

const strip = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]/g, '')

export const pairingCode = (text: string) => strip(text).slice(0, pairingCodeLength)

// A pasted full code replaces whatever is in the boxes. Text that is too long is not a code, so it
// is ignored instead of being cut down and submitted. A shorter fragment is left to the input.
export function pastedPairingCode(text: string): string | null | undefined {
  const clean = strip(text)
  if (clean.length === pairingCodeLength) return clean
  return clean.length > pairingCodeLength ? null : undefined
}
