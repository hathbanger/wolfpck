function desktopRequestStatus(messages, { pack, thread, origin, resume, app }, epoch, now = Date.now()) {
  const requests = [origin, resume].map(id => messages.get(id))
    .filter(request => request?.pack === pack && request.thread === thread && request.expires > now)
  if (app === 'window-pilot' && requests.some(request => request.desktopAccessEpoch !== epoch)) return 'forgotten'
  if (app === 'chrome' && requests.some(request => request.chromeRevoked)) return 'denied'
  return requests.some(request => !request.chiefOnly || app === 'window-pilot' || app === 'chrome') ? 'allowed' : 'denied'
}

module.exports = { desktopRequestStatus }
