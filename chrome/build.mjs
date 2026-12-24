// Builds the unpacked extension into dist-chrome/. Load that folder from chrome://extensions.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createCanvas } from '@napi-rs/canvas'
import { build } from 'vite'
import { drawWolf } from '../ui/wolf-shape.ts'

const root = import.meta.dirname
const outDir = resolve(process.argv[2] ?? join(root, '../dist-chrome'))
await build({
  configFile: false,
  root,
  base: './',
  publicDir: false,
  logLevel: 'warn',
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    outDir,
    emptyOutDir: true,
    modulePreload: { polyfill: false },
    rollupOptions: {
      input: { panel: join(root, 'panel.html'), background: join(root, 'src/background.ts') },
      output: { entryFileNames: '[name].js', chunkFileNames: 'assets/[name]-[hash].js' },
    },
  },
})
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'))
manifest.version = JSON.parse(readFileSync(join(root, '../package.json'), 'utf8')).version
writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
mkdirSync(join(outDir, 'icons'), { recursive: true })
// The coral wolf fills the whole icon: Chrome draws it only 16 points wide, on light and dark toolbars.
const large = createCanvas(1024, 1024)
drawWolf(large, 'alpha', 'coral')
const { data } = large.getContext('2d').getImageData(0, 0, 1024, 1024)
let [left, top, right, bottom] = [1024, 1024, 0, 0]
for (let i = 3; i < data.length; i += 4) {
  if (data[i] < 8) continue
  const x = ((i - 3) / 4) % 1024
  const y = Math.floor((i - 3) / 4 / 1024)
  left = Math.min(left, x)
  right = Math.max(right, x + 1)
  top = Math.min(top, y)
  bottom = Math.max(bottom, y + 1)
}
for (const size of [16, 32, 48, 128]) {
  const canvas = createCanvas(size, size)
  const ctx = canvas.getContext('2d')
  ctx.imageSmoothingQuality = 'high'
  const scale = size / Math.max(right - left, bottom - top)
  const [width, height] = [(right - left) * scale, (bottom - top) * scale]
  ctx.drawImage(large, left, top, right - left, bottom - top, (size - width) / 2, (size - height) / 2, width, height)
  writeFileSync(join(outDir, `icons/${size}.png`), canvas.toBuffer('image/png'))
}
console.log('Built Wolfpack for Chrome in ' + outDir)
