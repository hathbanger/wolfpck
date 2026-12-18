import { defineConfig } from 'vite'
import tailwind from '@tailwindcss/vite'
import { checkoutBuild } from './runtime/version.ts'
import { rendererIdentityFile, sourceBuildIdentity } from './scripts/build-identity.ts'
import { gameIcons } from './scripts/game-icons.ts'

export default defineConfig(({ command }) => {
  const root = process.cwd()
  const identity = command === 'build' ? sourceBuildIdentity(root) : undefined
  const ui = { ...(identity ?? checkoutBuild(root)), built: Date.now() }
  return {
    define: { __WOLFPACK_UI__: JSON.stringify(ui) },
    base: './',
    plugins: [tailwind(), gameIcons(), {
      name: 'wolfpack-build-identity',
      apply: 'build',
      generateBundle() {
        if (!identity || sourceBuildIdentity(root).sourceFingerprint !== identity.sourceFingerprint) {
          throw Error('Wolfpack source inputs changed during the renderer build. Run npm run build again.')
        }
        this.emitFile({ type: 'asset', fileName: rendererIdentityFile, source: JSON.stringify(identity) + '\n' })
      },
    }],
    build: { rollupOptions: { input: ['index.html', 'notification-face.html', 'browser.html', 'console.html'] }, modulePreload: { polyfill: false } },
  }
})
