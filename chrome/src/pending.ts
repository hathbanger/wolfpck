/** What the owner clicked in Chrome, waiting for the side panel to pick it up. */
export type Pending = {
  id: string
  kind: 'page' | 'selection' | 'link' | 'image' | 'point'
  windowId: number
  tabId: number
  text?: string
}
