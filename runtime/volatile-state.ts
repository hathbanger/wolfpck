// Snapshot fields kept only in memory (streamed Council text, hearing status) touch their Pack when they change, so its cached snapshot refreshes.
const generations = new Map<string, number>()
export const touchVolatile = (pack: string) => void generations.set(pack, (generations.get(pack) ?? 0) + 1)
export const volatileGeneration = (pack: string) => generations.get(pack) ?? 0
