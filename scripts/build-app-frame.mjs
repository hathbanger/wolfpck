import { build } from 'vite'
await build({
  configFile: false,
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    outDir: process.argv[2] || 'dist',
    emptyOutDir: false,
    lib: {
      entry: 'runtime/apps/frame.tsx',
      name: 'WolfpackFrame',
      formats: ['iife'],
      fileName: () => 'agent-frame.js',
    },
  },
})
