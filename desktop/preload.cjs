const { contextBridge, ipcRenderer } = require('electron')
async function invoke(channel, ...args) {
  let reply
  try {
    reply = await ipcRenderer.invoke(channel, ...args)
  } catch {
    throw Error('The desktop connection is unavailable. Reopen Wolfpack.')
  }
  if (reply?.ok === true) return reply.value
  throw Error(reply?.message ?? 'The desktop could not complete the request.')
}
contextBridge.exposeInMainWorld('wolfpack', {
  macWindowControls: process.platform === 'darwin',
  maintenanceStorage: (action, args) => {
    const reply = ipcRenderer.sendSync('wolfpack:maintenance-storage', action, args)
    if (reply?.ok === true) return reply.value
    throw Error(reply?.message ?? 'Desktop could not save recovery state.')
  },
  connectionStatus: (refreshRole) => invoke('wolfpack:connection-status', refreshRole),
  pairServer: (url, code) => invoke('wolfpack:pair-server', url, code),
  useEmbedded: () => invoke('wolfpack:use-embedded'),
  relaunch: () => invoke('wolfpack:relaunch'),
  openVault: (scope, pack) => invoke('wolfpack:open-vault', scope, pack),
  onPointSelection: (callback) => {
    const receive = (_event, selection) => callback(selection)
    ipcRenderer.on('wolfpack:point-result', receive)
    return () => ipcRenderer.removeListener('wolfpack:point-result', receive)
  },
  onOpenConversation: (callback) => {
    const open = () => callback()
    ipcRenderer.on('wolfpack:open-conversation', open)
    return () => ipcRenderer.removeListener('wolfpack:open-conversation', open)
  },
  onChanged: (callback) => {
    const changed = (_event, change) => callback(change)
    ipcRenderer.on('wolfpack:changed', changed)
    return () => ipcRenderer.removeListener('wolfpack:changed', changed)
  },
  command: (action, args = {}) =>
    invoke('wolfpack:command', action, args),
  checkSavedKey: (pack, id) =>
    invoke('wolfpack:check-saved-key', { pack, id }),
  verifyKey: (pack, id, value) =>
    invoke('wolfpack:verify-key', { pack, id }, value),
  envKeys: (action, args) => invoke('wolfpack:env', action, args),
  storeSecret: (pack, id, value) =>
    invoke('wolfpack:secret', { pack, id }, value),
})
