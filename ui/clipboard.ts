import { api, browser } from './api'

/** Desktop writes through Electron, even when getting the text needed an async request. */
export async function copyText(text: string): Promise<void> {
  if (browser) {
    await navigator.clipboard.writeText(text)
  } else if ((await api.command('copyText', { text })) !== true) {
    throw Error('Couldn’t copy to the clipboard.')
  }
}
