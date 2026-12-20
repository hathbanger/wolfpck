(() => {
  const wolf = document.querySelector('[data-wolf]')
  if (!wolf) return

  const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
  const expressions = [
    { name: 'blink', duration: 390 },
    { name: 'attention', duration: 1800 },
    { name: 'double-blink', duration: 780 },
    { name: 'curious', duration: 2100 },
    { name: 'squint', duration: 1600 },
    { name: 'alert', duration: 1400 },
  ]
  let previous
  let timer

  const enabled = () => !motion.matches && !document.hidden
  const delay = (min, max) => min + Math.random() * (max - min)

  function schedule(first = false) {
    clearTimeout(timer)
    delete wolf.dataset.expression
    if (!enabled()) return
    timer = setTimeout(play, first ? delay(900, 2600) : delay(3000, 7500))
  }

  function play() {
    if (!enabled()) return
    const available = expressions.filter(expression => expression.name !== previous)
    const expression = available[Math.floor(Math.random() * available.length)]
    previous = expression.name
    wolf.dataset.expression = expression.name
    timer = setTimeout(() => schedule(), expression.duration)
  }

  // Disable the SVG's simple CSS idle loop only after the scheduler is ready.
  wolf.classList.add('wolf-random')
  motion.addEventListener('change', () => schedule(true))
  document.addEventListener('visibilitychange', () => schedule(true))
  window.addEventListener('pagehide', () => {
    clearTimeout(timer)
    delete wolf.dataset.expression
  })
  window.addEventListener('pageshow', () => schedule(true))
  schedule(true)
})()
