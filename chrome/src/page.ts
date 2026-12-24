import type { PickedElement, SharedPage } from './message.ts'

// Chrome copies each function into the page by itself, so none may use anything declared outside it.

export function readPage(limit: number): SharedPage & { selection: string } {
  const main = document.querySelector<HTMLElement>('main, [role="main"], article')
  const text = (element: HTMLElement | null) =>
    (element?.innerText ?? '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  const focused = text(main)
  const secret = document.activeElement instanceof HTMLInputElement && document.activeElement.type === 'password'
  return {
    title: document.title || location.hostname,
    url: location.href,
    text: (focused.length > 200 ? focused : text(document.body)).slice(0, limit),
    selection: secret
      ? ''
      : String(getSelection() ?? '')
          .trim()
          .slice(0, 6000),
  }
}

export function pickElement(): Promise<PickedElement | null> {
  window.dispatchEvent(new Event('wolfpack-stop-pointing'))
  return new Promise((resolve) => {
    const host = document.createElement('div')
    host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;cursor:crosshair'
    const shade = host.attachShadow({ mode: 'closed' })
    const frame = document.createElement('div')
    frame.style.cssText =
      'position:fixed;pointer-events:none;border:2px solid #ff5759;border-radius:6px;background:#ff575922;box-shadow:0 0 0 1px #fff8;transition:all .08s ease-out;opacity:0'
    const hint = document.createElement('div')
    hint.textContent = 'Click what you want your agent to look at. Esc to cancel.'
    hint.style.cssText =
      'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);padding:9px 15px;border-radius:99px;background:#20201f;color:#fff;font:500 13px system-ui,sans-serif;pointer-events:none;white-space:nowrap'
    shade.append(frame, hint)
    const under = (event: MouseEvent) => {
      host.style.pointerEvents = 'none'
      let found = document.elementFromPoint(event.clientX, event.clientY)
      while (found?.shadowRoot) {
        const inner: Element | null = found.shadowRoot.elementFromPoint(event.clientX, event.clientY)
        if (!inner || inner === found) break
        found = inner
      }
      host.style.pointerEvents = 'auto'
      return found
    }
    const finish = (value: PickedElement | null) => {
      host.remove()
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('wolfpack-stop-pointing', stop)
      // Let the highlight disappear before the caller takes a picture.
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(value)))
    }
    const stop = () => finish(null)
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !event.isTrusted) return
      event.preventDefault()
      event.stopImmediatePropagation()
      stop()
    }
    const path = (element: Element) => {
      const parts: string[] = []
      for (let node: Element | null = element; node && parts.length < 5; node = node.parentElement) {
        if (node.id && !/\d{4,}/.test(node.id)) {
          parts.unshift('#' + CSS.escape(node.id))
          break
        }
        const same = [...(node.parentElement?.children ?? [])].filter((n) => n.tagName === node!.tagName)
        const name = node.tagName.toLowerCase()
        parts.unshift(same.length > 1 ? `${name}:nth-of-type(${same.indexOf(node) + 1})` : name)
      }
      return parts.join(' > ')
    }
    host.addEventListener('mousemove', (event) => {
      const element = under(event)
      if (!element) return
      const box = element.getBoundingClientRect()
      Object.assign(frame.style, {
        opacity: '1',
        left: box.x + 'px',
        top: box.y + 'px',
        width: box.width + 'px',
        height: box.height + 'px',
      })
    })
    host.addEventListener('click', (event) => {
      if (!event.isTrusted) return
      event.preventDefault()
      event.stopPropagation()
      const element = under(event)
      if (!element) return finish(null)
      const box = element.getBoundingClientRect()
      const look = getComputedStyle(element)
      const styles: Record<string, string> = {}
      for (const name of [
        'font-size',
        'font-weight',
        'line-height',
        'color',
        'background-color',
        'padding',
        'margin',
        'display',
      ])
        styles[name] = look.getPropertyValue(name)
      const field = element.matches('input, textarea, select, [contenteditable]')
      finish({
        tag: element.tagName.toLowerCase(),
        path: path(element),
        label: (
          element.getAttribute('aria-label') ??
          element.getAttribute('alt') ??
          element.getAttribute('placeholder') ??
          ''
        ).slice(0, 200),
        text: field ? '' : ((element as HTMLElement).innerText ?? '').trim().slice(0, 2000),
        styles,
        box: { x: box.x, y: box.y, width: box.width, height: box.height, ratio: devicePixelRatio },
      })
    })
    window.addEventListener('keydown', key, true)
    window.addEventListener('wolfpack-stop-pointing', stop)
    document.documentElement.append(host)
  })
}

export function stopPointing() {
  window.dispatchEvent(new Event('wolfpack-stop-pointing'))
}

/** Types into the field the owner last used. It never submits the form. */
export function insertText(text: string): 'done' | 'no-field' {
  let field = document.activeElement
  while (field?.shadowRoot?.activeElement) field = field.shadowRoot.activeElement
  if (
    field instanceof HTMLTextAreaElement ||
    (field instanceof HTMLInputElement && /^(text|search|url|email|)$/.test(field.type))
  ) {
    if (field.readOnly || field.disabled) return 'no-field'
    if (field.type === 'email') field.value = text
    else
      field.setRangeText(
        text,
        field.selectionStart ?? field.value.length,
        field.selectionEnd ?? field.value.length,
        'end',
      )
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }))
    return 'done'
  }
  if (field instanceof HTMLElement && field.isContentEditable) {
    field.focus()
    return document.execCommand('insertText', false, text) ? 'done' : 'no-field'
  }
  return 'no-field'
}
