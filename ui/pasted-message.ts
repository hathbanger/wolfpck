// Render the plain-text flavor, never clipboard HTML.
export function pastedMessage(data: Pick<DataTransfer, 'getData'>) {
  const marker = /<blockquote data-wolfpack-sender="([^"]+)">/i.exec(data.getData('text/html'))
  const text = data.getData('text/plain')
  if (!marker || !text || text.length > 1000000) return
  try {
    const sender = decodeURIComponent(marker[1])
    if (sender.trim() && sender.length <= 256) return { sender, text }
  } catch { /* malformed marker: leave normal paste alone */ }
}
