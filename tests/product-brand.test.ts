import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'
import { createCanvas, loadImage, Path2D } from '@napi-rs/canvas'
import { productMarkPath, productMarkBounds } from '../runtime/product-mark.ts'
import { wolfpackBrandMark } from '../runtime/public-brand.ts'

const read = (file: string) => readFileSync(new URL('../' + file, import.meta.url))
const canonical = read('brand/wolfpack-product.svg').toString()

test('all product marks derive from the approved vector and retain transparent cutouts', async () => {
  const path = /\bd="([\s\S]*?)"/.exec(canonical)![1].trim().replace(/\s+/g, ' ')
  assert.equal(productMarkPath, path)
  assert.ok(wolfpackBrandMark.includes(productMarkPath))
  assert.match(wolfpackBrandMark, /fill-rule="evenodd"/)
  const master = await loadImage(read('brand/wolfpack-product-master.png'))
  const product = await loadImage(Buffer.from(wolfpackBrandMark))
  const canvas = createCanvas(512, 512), ctx = canvas.getContext('2d')
  for (const image of [master, product]) {
    ctx.clearRect(0, 0, 512, 512)
    ctx.drawImage(image, 0, 0, 512, 512)
    // These are within an eye, the muzzle cutout and the solid central forehead.
    const alpha = (x: number, y: number) => ctx.getImageData(x, y, 1, 1).data[3]
    assert.equal(alpha(190, 274), 0)
    assert.equal(alpha(322, 274), 0)
    assert.equal(alpha(256, 425), 0)
    assert.equal(alpha(256, 180), 255)
    assert.equal(alpha(0, 0), 0)
  }
  assert.deepEqual(read('ios/WolfpackUI/Sources/WolfpackUI/Resources/Brand.xcassets/ProductMark.imageset/ProductMark.png'),read('brand/wolfpack-product-master.png'))
})

test('both native menu bars use the exact approved 1x and Retina templates', async () => {
  for (const [suffix, size] of [['',18],['@2x',36]] as const) {
    const source = read(`brand/wolfpackTemplate${suffix}.png`)
    for (const dir of ['desktop/tray','macos/WolfpackServer/Resources']) {
      assert.deepEqual(read(`${dir}/wolfpackTrayTemplate${suffix}.png`), source)
    }
    const image = await loadImage(source)
    assert.deepEqual([image.width,image.height],[size,size])
  }
  assert.deepEqual(read('macos/WolfpackServer/Resources/Wolfpack.icns'),read('desktop/Wolfpack.icns'))
})

test('the installed iPhone icon family and PWA assets retain the expected sizes', async () => {
  const directory = new URL('../ios/App/Assets.xcassets/',import.meta.url)
  const icons = readdirSync(directory).filter(name=>name.endsWith('.appiconset'))
  assert.ok(icons.length >= 13)
  for (const icon of icons) {
    const image = await loadImage(read(`ios/App/Assets.xcassets/${icon}/${icon==='AppIcon.appiconset'?'Wolfpack':'Icon'}.png`))
    const preview = await loadImage(read(`ios/App/Assets.xcassets/${icon.replace('.appiconset','Preview.imageset')}/Preview.png`))
    assert.deepEqual([image.width,image.height],[1024,1024],icon)
    assert.deepEqual([preview.width,preview.height],[192,192],icon)
  }
  for (const [asset,size] of [['wolfpack-192.png',192],['wolfpack-512.png',512],['wolfpack-maskable-512.png',512],['apple-touch-icon.png',180]] as const) {
    const image = await loadImage(read(`public/icons/${asset}`))
    assert.deepEqual([image.width,image.height],[size,size],asset)
  }
})


test('the replacement leaves every pixel outside the Predator silhouette in the theme masters intact', async () => {
  const size = 1024
  const canvas = createCanvas(size, size)
  const ctx = canvas.getContext('2d')
  const themes = readdirSync(new URL('../brand/ios-backgrounds/', import.meta.url)).filter(name => name.endsWith('.png'))
  assert.equal(themes.length, 13)
  for (const file of themes) {
    const name = file.replace('.png', '')
    const isDefault = name === 'Default'
    const asset = `ios/App/Assets.xcassets/AppIcon${isDefault ? '' : '-' + name}.appiconset/${isDefault ? 'Wolfpack' : 'Icon'}.png`
    const background = await loadImage(read(`brand/ios-backgrounds/${file}`))
    const icon = await loadImage(read(asset))
    ctx.clearRect(0, 0, size, size)
    ctx.drawImage(background, 0, 0)
    const original = ctx.getImageData(0, 0, size, size).data
    ctx.drawImage(icon, 0, 0)
    const actual = ctx.getImageData(0, 0, size, size).data
    ctx.clearRect(0, 0, size, size)
    const extent = size * (isDefault ? .84 : .74)
    ctx.save()
    ctx.translate((size - extent) / 2, (size - extent) / 2)
    ctx.scale(extent / productMarkBounds.size, extent / productMarkBounds.size)
    ctx.translate(-productMarkBounds.x, -productMarkBounds.y)
    ctx.fill(new Path2D(productMarkPath), 'evenodd')
    ctx.restore()
    const mask = ctx.getImageData(0, 0, size, size).data
    let changed = 0
    for (let i = 0; i < actual.length; i += 4) {
      if (mask[i + 3] === 0 && (original[i] !== actual[i] || original[i + 1] !== actual[i + 1] || original[i + 2] !== actual[i + 2])) changed++
    }
    assert.equal(changed, 0, name)
  }
})
