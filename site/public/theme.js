(() => {
  const key = 'wolfpack.web.theme'
  const root = document.documentElement
  const chromeColors = Array.from(document.querySelectorAll('meta[name="theme-color"]'), meta => [meta, meta.content])
  const normalize = value => value === 'light' || value === 'dark' ? value : 'system'
  let preference = 'system'
  let picker

  const apply = value => {
    preference = normalize(value)
    if (preference === 'system') delete root.dataset.theme
    else root.dataset.theme = preference
    const color = preference === 'dark' ? '#101824' : '#f8fcff'
    for (const [meta, original] of chromeColors) meta.content = preference === 'system' ? original : color
    if (picker) picker.value = preference
  }

  try { apply(localStorage.getItem(key)) } catch { apply('system') }

  document.addEventListener('DOMContentLoaded', () => {
    picker = document.querySelector('[data-theme-picker]')
    if (!picker) return
    picker.value = preference
    picker.addEventListener('change', () => {
      apply(picker.value)
      try {
        if (preference === 'system') localStorage.removeItem(key)
        else localStorage.setItem(key, preference)
      } catch {}
    })
    picker.closest('label').hidden = false
  })

  window.addEventListener('storage', event => {
    if (event.key !== key && event.key !== null) return
    try { if (event.storageArea === localStorage) apply(event.newValue) } catch {}
  })
})()
