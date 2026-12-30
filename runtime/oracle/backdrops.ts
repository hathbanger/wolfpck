/** What the Mind Room can look like behind its map. The first is the plain one it opens with. */
export const backdrops = ['plain', 'paper', 'chalkboard', 'drafting', 'night', 'sphere', 'ink'] as const
export type Backdrop = (typeof backdrops)[number]
