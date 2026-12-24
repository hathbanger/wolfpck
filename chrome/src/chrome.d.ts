// Only the parts of the Chrome extension API this extension uses.
type ChromeEvent<T extends (...args: any[]) => void> = { addListener(fn: T): void; removeListener(fn: T): void }
type ChromeTab = { id?: number; windowId: number; url?: string; title?: string; active?: boolean }
type ChromeStorageArea = {
  get(key: string): Promise<Record<string, any>>
  set(items: Record<string, unknown>): Promise<void>
  remove(key: string): Promise<void>
  setAccessLevel(level: { accessLevel: 'TRUSTED_CONTEXTS' }): Promise<void>
  onChanged: ChromeEvent<(changes: Record<string, { newValue?: any }>) => void>
}
declare const chrome: {
  action: { onClicked: ChromeEvent<(tab: ChromeTab) => void> }
  commands: { onCommand: ChromeEvent<(command: string, tab?: ChromeTab) => void> }
  contextMenus: {
    create(item: { id: string; title: string; contexts: string[] }): void
    removeAll(): Promise<void>
    onClicked: ChromeEvent<
      (info: { menuItemId: string; selectionText?: string; linkUrl?: string; srcUrl?: string }, tab?: ChromeTab) => void
    >
  }
  permissions: {
    contains(p: { origins: string[] }): Promise<boolean>
    request(p: { origins: string[] }): Promise<boolean>
    remove(p: { origins: string[] }): Promise<boolean>
  }
  runtime: { onInstalled: ChromeEvent<() => void> }
  scripting: {
    executeScript<A extends unknown[], R>(o: {
      target: { tabId: number }
      func: (...args: A) => R
      args?: A
    }): Promise<{ result?: Awaited<R> }[]>
  }
  sidePanel: { open(o: { windowId: number }): Promise<void> }
  storage: { local: ChromeStorageArea; session: ChromeStorageArea }
  tabs: {
    query(o: { active: boolean; currentWindow: boolean }): Promise<ChromeTab[]>
    captureVisibleTab(windowId: number, o: { format: 'png' }): Promise<string>
    onActivated: ChromeEvent<(info: { tabId: number; windowId: number }) => void>
    onUpdated: ChromeEvent<(id: number, change: { status?: string; url?: string }, tab: ChromeTab) => void>
  }
  windows: { getCurrent(): Promise<{ id: number }> }
}
