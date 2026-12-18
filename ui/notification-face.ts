import { drawWolf } from './wolf-shape'
import { faceTraits } from './face-traits'
import type { Row } from './cards'

function notificationFace(sender: Row) {
  const { portrait, color, pattern, glasses, badge } = faceTraits(sender)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 192
  drawWolf(canvas, portrait, color, undefined, 0, pattern, glasses)
  if (badge) {
    const ctx = canvas.getContext('2d')!
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = '#fcfcfb'
    ctx.fillRect(122, 138, 70, 54)
    ctx.font = 'bold 46px system-ui'
    ctx.fillStyle = '#221f1e'
    ctx.textAlign = 'center'
    ctx.fillText(badge, 157, 181, 68)
  }
  return canvas.toDataURL('image/png')
}
Object.assign(window, { notificationFace })
