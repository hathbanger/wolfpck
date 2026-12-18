// This function is serialized into a blank page; keep it self-contained.
// The Electron reference backend is preserved independently for parity checks.
exports.measure = async function measure({ views, baseStyles }) {
  for (const [index, html] of views.entries()) {
    const frame = document.createElement('iframe')
    frame.setAttribute('sandbox', 'allow-same-origin')
    frame.style.border = '0'
    frame.style.height = '680px'
    const loaded = new Promise((resolve) => {
      frame.onload = resolve
    })
    frame.srcdoc =
      "<!doctype html><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'\"><body></body>"
    document.body.append(frame)
    await loaded
    const doc = frame.contentDocument
    const style = doc.createElement('style')
    style.textContent = baseStyles
    doc.head.append(style)
    const content = doc.createElement('template')
    content.innerHTML = html
    content.content
      .querySelectorAll('base,script,meta,iframe,object,embed,link')
      .forEach((el) => el.remove())
    doc.body.append(content.content)
    for (const width of [320, 640]) {
      frame.style.width = width + 'px'
      if (
        doc.documentElement.scrollWidth >
        doc.documentElement.clientWidth + 1
      ) {
        return {
          problem:
            'The ' +
            (index ? 'empty' : 'fixture') +
            ' panel overflows at ' +
            width +
            'px. Wrap or constrain wide content and rebuild.',
        }
      }
      for (const el of doc.querySelectorAll(
        'button,input:not([type=hidden]),select,textarea',
      )) {
        if (!el.getClientRects().length) continue
        const labelled = (el.getAttribute('aria-labelledby') || '')
          .split(/\s+/)
          .some((id) => doc.getElementById(id)?.textContent.trim())
        if (
          !el.innerText.trim() &&
          !el.getAttribute('aria-label')?.trim() &&
          !el.title &&
          !el.placeholder &&
          !Array.from(el.labels || []).some((label) =>
            label.textContent.trim(),
          ) &&
          !labelled
        ) {
          return {
            problem:
              'A visible ' +
              el.tagName.toLowerCase() +
              ' has no accessible name. Give it a label before pinning.',
          }
        }
      }
    }
    frame.remove()
  }
  return { ok: true }
}
