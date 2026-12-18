import { defineConfig } from 'vite'
import tailwind from '@tailwindcss/vite'
import desktop from './vite.config.ts'

export default defineConfig(env => ({
  define: desktop(env).define,
  base: '/w/',
  publicDir: false,
  plugins: [tailwind()],
  build: {
    outDir: 'dist/council-watch',
    emptyOutDir: true,
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    rollupOptions: { input: ['council-watch.html'] },
  },
}))
