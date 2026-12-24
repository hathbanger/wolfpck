import type { PickedElement } from './message.ts'

export type Picture = { name: string; bytes: string; preview: string }
const longest = 1600
const largest = 5 * 1024 * 1024

/** The visible part of the tab, or the area around one element. */
export async function takePicture(windowId: number, box?: PickedElement['box']): Promise<Picture> {
  const shot = await createImageBitmap(
    await (await fetch(await chrome.tabs.captureVisibleTab(windowId, { format: 'png' }))).blob(),
  )
  const edge = 24
  const area = { x: 0, y: 0, width: shot.width, height: shot.height }
  if (box) {
    area.x = Math.max(0, (box.x - edge) * box.ratio)
    area.y = Math.max(0, (box.y - edge) * box.ratio)
    area.width = Math.min(shot.width, (box.x + box.width + edge) * box.ratio) - area.x
    area.height = Math.min(shot.height, (box.y + box.height + edge) * box.ratio) - area.y
    if (area.width < 1 || area.height < 1) throw Error('That part of the page is out of view.')
  }
  const scale = Math.min(1, longest / Math.max(area.width, area.height))
  const canvas = new OffscreenCanvas(
    Math.max(1, Math.round(area.width * scale)),
    Math.max(1, Math.round(area.height * scale)),
  )
  canvas.getContext('2d')!.drawImage(shot, area.x, area.y, area.width, area.height, 0, 0, canvas.width, canvas.height)
  let blob = await canvas.convertToBlob({ type: 'image/png' })
  let name = 'Page picture.png'
  if (blob.size > largest) {
    blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 })
    name = 'Page picture.jpg'
  }
  const preview = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(Error('The picture could not be read.'))
    reader.readAsDataURL(blob)
  })
  return { name, preview, bytes: preview.slice(preview.indexOf(',') + 1) }
}
