/** Shared Pack accent choices. The two palettes follow the client's light/dark mode. */
export const packColors = [
  { id: 'sky', name: 'Sky', light: 'sky', dark: 'midnight' },
  { id: 'mint', name: 'Mint', light: 'mint', dark: 'forest' },
  { id: 'lilac', name: 'Lilac', light: 'lilac', dark: 'plum' },
  { id: 'rose', name: 'Rose', light: 'rose', dark: 'ember' },
  { id: 'amber', name: 'Amber', light: 'linen', dark: 'coffee' },
  { id: 'neutral', name: 'Neutral', light: 'light', dark: 'dark' },
] as const

export type PackColor = typeof packColors[number]['id']

export function defaultPackColor(id: string): PackColor {
  // Stable across renames and clients. The neutral choice remains available explicitly.
  let hash = 0
  for (const character of id) hash = (Math.imul(hash, 31) + character.charCodeAt(0)) >>> 0
  return packColors[hash % (packColors.length - 1)].id
}

export function validPackColor(value: unknown): value is PackColor {
  return packColors.some(color => color.id === value)
}
