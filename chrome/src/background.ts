import type { Pending } from './pending.ts'

// Content scripts can read extension storage by default. Keep the server connection out of web pages.
void chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })

const menus = [
  { id: 'page', title: 'Ask your Pack about this page', contexts: ['page'] },
  { id: 'selection', title: 'Ask your Pack about “%s”', contexts: ['selection'] },
  { id: 'link', title: 'Ask your Pack about this link', contexts: ['link'] },
  { id: 'image', title: 'Ask your Pack about this image', contexts: ['image'] },
  { id: 'point', title: 'Point at something for your Pack', contexts: ['page', 'image', 'link'] },
]
chrome.runtime.onInstalled.addListener(() => {
  void chrome.contextMenus.removeAll().then(() => menus.forEach((menu) => chrome.contextMenus.create(menu)))
})

// Chrome opens the panel only inside the click itself, so open it before anything asynchronous.
function open(tab: ChromeTab | undefined, request: Omit<Pending, 'windowId' | 'tabId' | 'id'>) {
  if (!tab?.id) return
  void chrome.sidePanel.open({ windowId: tab.windowId })
  void chrome.storage.session.set({
    pending: { ...request, id: crypto.randomUUID(), windowId: tab.windowId, tabId: tab.id } satisfies Pending,
  })
}
chrome.action.onClicked.addListener((tab) => open(tab, { kind: 'page' }))
chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'point') open(tab, { kind: 'point' })
})
chrome.contextMenus.onClicked.addListener((info, tab) =>
  open(tab, {
    kind: info.menuItemId as Pending['kind'],
    ...(info.menuItemId === 'selection' && { text: info.selectionText }),
    ...(info.menuItemId === 'link' && { text: info.linkUrl }),
    ...(info.menuItemId === 'image' && { text: info.srcUrl }),
  }),
)
