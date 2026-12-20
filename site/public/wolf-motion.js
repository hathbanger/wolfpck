(() => {
  const wolf = document.querySelector('[data-wolf]')
  if (!wolf) return

  const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
  // Blinks and ear flicks are common idle movements. Larger expressions are rarer.
  const expressions = [
    { name: 'blink', duration: 340, weight: 5 },
    { name: 'ear-twitch', duration: 620, weight: 2.4 },
    { name: 'attention', duration: 1900, weight: 1.8 },
    { name: 'double-blink', duration: 850, weight: 1.3 },
    { name: 'curious', duration: 2300, weight: 1 },
    { name: 'squint', duration: 1800, weight: 1.2 },
    { name: 'alert', duration: 1500, weight: .8 },
  ]
  let previous
  let timer
  let activeEar

  const enabled = () => !motion.matches && !document.hidden
  const delay = (min, max) => min + Math.random() * (max - min)

  function reset() {
    clearTimeout(timer)
    if (activeEar) {
      activeEar.endElement()
      activeEar = undefined
    }
    delete wolf.dataset.expression
    delete wolf.dataset.side
  }

  function schedule(first = false) {
    reset()
    if (!enabled()) return
    timer = setTimeout(play, first ? delay(650, 2000) : delay(2100, 6200))
  }

  function play() {
    if (!enabled()) return
    const available = expressions.filter(expression => expression.name !== previous)
    let position = Math.random() * available.reduce((sum, expression) => sum + expression.weight, 0)
    const expression = available.find(item => (position -= item.weight) < 0) ?? available.at(-1)
    previous = expression.name
    wolf.dataset.side = Math.random() < .5 ? 'left' : 'right'
    wolf.dataset.expression = expression.name
    const ear = wolf.querySelector(`[data-ear-motion="${expression.name}-${wolf.dataset.side}"]`)
    if (ear && typeof ear.beginElement === 'function') {
      activeEar = ear
      activeEar.beginElement()
    }
    timer = setTimeout(() => schedule(), expression.duration)
  }

  wolf.classList.add('wolf-random')
  motion.addEventListener('change', () => schedule(true))
  document.addEventListener('visibilitychange', () => schedule(true))
  window.addEventListener('pagehide', reset)
  window.addEventListener('pageshow', () => schedule(true))
  schedule(true)
})()
