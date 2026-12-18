exports.restrictPreview = async function restrictPreview(
  context,
  origin,
  interact,
) {
  // Playwright routing cannot intercept all redirect hops of a continued request.
  // Fetch one hop at a time and refuse redirects before any new request is sent.
  await context.route('**/*', async (route) => {
    const req = route.request()
    try {
      if (
        new URL(req.url()).origin !== origin ||
        !(
          (typeof interact === 'function' ? interact() : interact)
            ? ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']
            : ['GET', 'HEAD']
        ).includes(req.method())
      )
        return await route.abort()
      const res = await route.fetch({ maxRedirects: 0, timeout: 5000 })
      try {
        if (res.status() >= 300 && res.status() < 400) {
          return await route.abort()
        }
        // Limit workers, frames, sockets, and subresources to this fixture.
        await route.fulfill({
          response: res,
          headers: {
            ...res.headers(),
            'content-security-policy':
              "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-src 'none'; object-src 'none'; worker-src 'none'; form-action 'self'; base-uri 'self'",
          },
        })
      } finally {
        await res.dispose()
      }
    } catch {
      await route.abort().catch(() => {})
    }
  })
  await context.routeWebSocket('**/*', (ws) => ws.close())
}
