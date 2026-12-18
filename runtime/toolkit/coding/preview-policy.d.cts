import type { BrowserContext } from 'playwright-core'
export function restrictPreview(
  context: BrowserContext,
  origin: string,
  interact: boolean | (() => boolean),
): Promise<void>
