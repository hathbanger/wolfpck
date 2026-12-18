export function packOpeningFailure(message: string, unreachableMessage: string) {
  if (message === unreachableMessage || /^Runtime (?:unavailable|restarted|disconnected)\b/.test(message))
    return 'The server didn’t respond. Check your connection, then try again.'
  if (message === 'remote_disabled') return 'Remote access is off. Open Wolfpack on the server’s Mac or ask an administrator.'
  if (message === 'lockdown' || /^This device's role \((viewer|member|operator|admin)\) cannot (?:do that|run \w+)$/.test(message))
    return 'This device can’t open the Pack. Check access with your administrator.'
  return 'The Pack couldn’t load. Try again.'
}
