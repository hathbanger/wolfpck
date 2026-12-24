import type { CSSProperties } from 'react'
import { packColors } from '../runtime/pack-colors.ts'

export const palettes = [
  ['light', 'Light', 'light'],
  ['linen', 'Linen', 'light', ['#fbf3e5', '#ecdec6', '#fff9ee', '#322719', '#66553f', '#d7c4a6', '#f1e2c9', '#e8d5b6', '#794810']],
  ['mint', 'Mint', 'light', ['#edf8ef', '#d6ebdb', '#f7fff9', '#192d23', '#456150', '#bacebf', '#dfefe3', '#cfe7d6', '#20633f']],
  ['sky', 'Sky', 'light', ['#eef6ff', '#d8e7f8', '#f9fcff', '#1c2a3e', '#435973', '#bdcfe5', '#e1edfa', '#d1e2f4', '#275990']],
  ['lilac', 'Lilac', 'light', ['#f6effc', '#e8daf5', '#fcf8ff', '#2e2139', '#615073', '#d7c4e6', '#eee2f7', '#e4d3f1', '#704698']],
  ['rose', 'Rose', 'light', ['#fcf0f1', '#f2dce1', '#fff9fa', '#382328', '#704e57', '#e4c5cd', '#f6e3e7', '#eed3d9', '#943954']],
  ['dark', 'Dark', 'dark'],
  ['coffee', 'Coffee', 'dark', ['#251b15', '#1b130f', '#32251d', '#f7eadf', '#cbb5a0', '#604b3c', '#3a2a20', '#463226', '#eab37b']],
  ['forest', 'Forest', 'dark', ['#172820', '#111d17', '#22372a', '#e5f5ea', '#acceba', '#415d4b', '#293e31', '#334c3c', '#89dab0']],
  ['midnight', 'Midnight', 'dark', ['#151e32', '#0e1728', '#1e2a44', '#eef3ff', '#b0c2e0', '#405370', '#253550', '#2c4160', '#a3c8ff']],
  ['plum', 'Plum', 'dark', ['#251a31', '#1c1327', '#32243f', '#f6ebff', '#d0b7df', '#594466', '#3a2949', '#49345a', '#ddadfb']],
  ['ember', 'Ember', 'dark', ['#301d23', '#241419', '#3d252d', '#ffedf1', '#dfb5c0', '#684751', '#492d36', '#573744', '#ffacc0']],
] as const

export const paletteTokens = ['canvas', 'rail', 'surface', 'ink', 'quiet', 'line', 'bubble', 'hover', 'blue'] as const
export type Theme = 'system' | (typeof palettes)[number][0]
export type ColorMode = 'system' | 'light' | 'dark'

export function colorMode(theme: Theme): ColorMode {
  return palettes.find(([id]) => id === theme)?.[2] ?? 'system'
}

export function selectedTheme(mode: ColorMode, stored: string | null): Theme {
  return palettes.find(([id, , group]) => id === stored && group === mode)?.[0] ?? mode
}

export type PaletteChoices = Record<'light' | 'dark', Theme>
export type Appearance = { theme: Theme; choices: PaletteChoices }

/** The palette System shows in each mode. `last` covers preferences saved before each mode had one. */
export function paletteChoices(
  light: string | null,
  dark: string | null,
  last: string | null,
): PaletteChoices {
  return { light: selectedTheme('light', light ?? last), dark: selectedTheme('dark', dark ?? last) }
}

export function shownTheme({ theme, choices }: Appearance, osDark: boolean): Theme {
  return theme === 'system' ? choices[osDark ? 'dark' : 'light'] : theme
}

/** System toggles; a palette picked while it is on only changes that mode's choice. */
export function pickTheme(current: Appearance, value: Theme, osDark: boolean): Appearance {
  const { theme, choices } = current
  const mode = colorMode(value)
  if (mode === 'system')
    return { theme: theme === 'system' ? shownTheme(current, osDark) : 'system', choices }
  return { theme: theme === 'system' ? theme : value, choices: { ...choices, [mode]: value } }
}

/** Scoped accents only; text and message surfaces keep the owner's appearance. */
export function packColorStyle(value: unknown): CSSProperties {
  const color = packColors.find(option => option.id === value)
  if (!color || color.id === 'neutral') return {
    '--pack-avatar': 'var(--surface)', '--pack-accent': 'var(--blue)',
  } as CSSProperties
  const light = palettes.find(([id]) => id === color.light)?.[3]
  const dark = palettes.find(([id]) => id === color.dark)?.[3]
  if (!light || !dark) return {}
  return {
    '--pack-avatar': `light-dark(${light[7]}, ${dark[7]})`,
    '--pack-accent': `light-dark(${light[8]}, ${dark[8]})`,
  } as CSSProperties
}

/** Desktop chat surfaces, derived from the existing saved Pack color. */
export function packChatPalette(value: unknown, mode: 'light' | 'dark') {
  const color = packColors.find(option => option.id === value)
  const colors = palettes.find(([id]) => id === color?.[mode])?.[3]
  if (!colors) return mode === 'light'
    ? { menu: '#efeeeb', transcript: '#fcfcfb', composer: '#f5f4f1', bubble: '#f0f0ee', hover: '#e4e3df', line: '#d3d1ca', quiet: '#595751', accent: '#245ab5' }
    : { menu: '#191918', transcript: '#20201f', composer: '#292928', bubble: '#2c2c2a', hover: '#373736', line: '#484845', quiet: '#b7b6b0', accent: '#a3c4ff' }
  const [canvas, menu, surface, , quiet, line, bubble, hover, accent] = colors
  return { menu, transcript: mode === 'light' ? surface : canvas,
    composer: mode === 'light' ? canvas : surface, bubble, hover, line, quiet, accent }
}

export function packChatStyle(value: unknown): CSSProperties {
  const light = packChatPalette(value, 'light')
  const dark = packChatPalette(value, 'dark')
  return Object.fromEntries((Object.keys(light) as (keyof typeof light)[])
    .map(key => [`--pack-chat-${key}`, `light-dark(${light[key]}, ${dark[key]})`])) as CSSProperties
}
