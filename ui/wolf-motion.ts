import type { AgentGlasses, AgentPattern } from '../runtime/agent-colors'
import {
  drawWolf,
  type WolfColor,
  type WolfGesture,
  type WolfPose,
} from './wolf-shape'

const idleGesture: Record<WolfPose, WolfGesture> = {
  alpha: 'scent',
  scout: 'listen',
  sentinel: 'watch',
  howler: 'lift',
}

export function startWolfMotion(root: HTMLElement) {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  const seen = new Set<string>()
  let current: HTMLElement | undefined
  let last = ''
  let timer = 0
  let frame = 0
  const canvas = document.createElement('canvas')
  let stopped = false
  const allowed = () => !stopped && !reduced.matches && !document.hidden

  function schedule(delay: number) {
    window.clearTimeout(timer)
    if (allowed()) timer = window.setTimeout(choose, delay)
  }
  function release() {
    window.cancelAnimationFrame(frame)
    canvas.remove()
    if (current) delete current.dataset.motion
    current = undefined
  }
  function play(face: HTMLElement, gesture: WolfGesture) {
    if (!allowed() || current) return
    const layer = face.querySelector('.wolf-motion-layer')
    if (!layer) return
    current = face
    last = face.dataset.wolf!
    seen.add(last)
    const duration = gesture === 'blink' ? 270 : 880 + Math.random() * 540
    const pose = face.dataset.pose as WolfPose
    const color = face.dataset.color as WolfColor
    const pattern = face.dataset.pattern as AgentPattern
    const glasses = face.dataset.glasses as AgentGlasses
    const pixels = Math.max(
      32,
      Math.ceil(face.getBoundingClientRect().width * window.devicePixelRatio),
    )
    canvas.width = canvas.height = pixels
    drawWolf(canvas, pose, color, undefined, 0, pattern, glasses)
    layer.append(canvas)
    face.dataset.motion = gesture
    window.clearTimeout(timer)
    const start = performance.now()
    function animate(now: number) {
      const phase = Math.max(0, (now - start) / duration)
      if (
        phase >= 1 ||
        !face.isConnected ||
        !allowed() ||
        face.dataset.pattern !== pattern ||
        face.dataset.glasses !== glasses ||
        face.dataset.color !== color
      ) {
        release()
        schedule(1200 + Math.random() * 2500)
        return
      }
      drawWolf(canvas, pose, color, gesture, phase, pattern, glasses)
      frame = window.requestAnimationFrame(animate)
    }
    frame = window.requestAnimationFrame(animate)
  }
  function choose() {
    // Keep transcript duplicates still. Prefer a large portrait when visible.
    const visible = new Map<string, HTMLElement>()
    for (const face of root.querySelectorAll<HTMLElement>(
      '.rail .face, .intro-face, .pack-faces .face',
    )) {
      const box = face.getBoundingClientRect()
      if (
        box.width &&
        document
          .elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
          ?.closest('.face') === face
      )
        visible.set(face.dataset.wolf!, face)
    }
    if (!visible.size) {
      schedule(1600)
      return
    }
    let choices = [...visible.values()].filter(
      (face) => !seen.has(face.dataset.wolf!),
    )
    if (!choices.length) {
      seen.clear()
      choices = [...visible.values()].filter(
        (face) => visible.size === 1 || face.dataset.wolf !== last,
      )
    }
    const face = choices[Math.floor(Math.random() * choices.length)]
    const gesture = idleGesture[face.dataset.pose as WolfPose]
    play(face, Math.random() < 0.23 ? 'blink' : gesture)
  }
  function attend(event: PointerEvent | FocusEvent) {
    const target = event.target
    if (!(target instanceof Element)) return
    const button = target.closest(
      '.rail-agent, .pack-picker > summary, .identity > summary',
    )
    if (
      !button ||
      (event.relatedTarget instanceof Node &&
        button.contains(event.relatedTarget))
    )
      return
    const face = button.querySelector<HTMLElement>('.face')
    if (face) play(face, 'listen')
  }
  function reset() {
    window.clearTimeout(timer)
    release()
    schedule(700 + Math.random() * 1100)
  }
  root.addEventListener('pointerover', attend)
  root.addEventListener('focusin', attend)
  document.addEventListener('visibilitychange', reset)
  reduced.addEventListener('change', reset)
  reset()
  return () => {
    stopped = true
    reset()
    root.removeEventListener('pointerover', attend)
    root.removeEventListener('focusin', attend)
    document.removeEventListener('visibilitychange', reset)
    reduced.removeEventListener('change', reset)
  }
}
