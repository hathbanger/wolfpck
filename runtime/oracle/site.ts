/**
 * An app's own site: its host, or what is above a host that starts with mcp or api, as app.example is for
 * mcp.app.example. Any other host stands for itself, since hosts like one.shared.example and two.shared.example
 * can belong to different people.
 */
function siteOf(host: string) {
  const above = /^(?:mcp|api)\.(.+\..+)$/.exec(host)?.[1]
  // Something like co.uk is no one's site.
  return above && !/^[a-z]{1,3}\.[a-z]{2}$/.test(above) ? above : host
}

/** Whether a link leads to the site of the app at this host. */
export function onSite(link: string, host: string) {
  // Programs disagree about where a link with a backslash leads.
  if (link.includes('\\') || !URL.canParse(link)) return false
  const url = new URL(link)
  const site = siteOf(host)
  return (
    url.protocol === 'https:' && !url.username && !url.password && (url.host === site || url.host.endsWith('.' + site))
  )
}

function* texts(value: unknown): Generator<string> {
  if (typeof value === 'string') yield value
  else if (value && typeof value === 'object')
    for (const [key, inner] of Object.entries(value)) {
      yield key
      yield* texts(inner)
    }
}

/** The text as sent, with the look-alike characters a browser would read as plain ones, and with its percent signs read. */
function readings(text: string) {
  const plain = text.normalize('NFKC').replaceAll('。', '.')
  try {
    return [...new Set([text, plain, decodeURIComponent(plain)])]
  } catch {
    return [...new Set([text, plain])]
  }
}

const started = /[a-z][a-z0-9+.-]*:\/\/|(?<![a-z0-9+.-])(?:https?|wss?|ftps?):(?=\S)/gi
const scheme = /^(?:https?|wss?|ftps?|mailto|javascript|data|blob|tel|sms):\S|^file:[\\/]|^[\\/]{2}/i
const bareHost =
  /^(?:[^\s/@]*@(?=[^\s/]*[/:?#]))?(?:(?:[\p{L}\p{N}_-]+\.)+\p{L}[\p{L}\p{N}-]+|\d+(?:\.\d+){3}|\[[\da-f:.]+\]|localhost(?=[:/]))\.?(?::\d+)?(?:[/?#]\S*)?$/iu

/**
 * The first web address in a tool's input that does not lead to the app's own site. A tool that only reads may
 * still open an address it is given, and an address can carry anything out.
 */
export function outsideAddress(input: unknown, host: string) {
  for (const sent of texts(input))
    for (const text of readings(sent)) {
      for (const { index } of text.matchAll(started)) {
        const address = /^\S+/.exec(text.slice(index))![0]
        if (!onSite(address, host) && !onSite(address.replace(/[).,;:!?'"\]>]+$/, ''), host)) return address
      }
      // Links ignore line breaks and tabs in the middle, so a whole value is read without them.
      const whole = text.trim().replace(/[\t\r\n]/g, '')
      if (scheme.test(whole) && !onSite(whole, host)) return whole
      if (bareHost.test(whole) && !onSite('https://' + whole, host)) return whole
    }
}
