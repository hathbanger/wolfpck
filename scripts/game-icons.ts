// Build standalone images from the installed, pinned Game Icons collection.
import { gameIconFile } from '../runtime/game-icon-path.ts'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as collection from 'react-icons/gi'
import type { Plugin } from 'vite'

export function gameIcons(): Plugin {
  const names = Object.keys(collection)
    .filter((name) => /^Gi[A-Za-z0-9]+$/.test(name))
    .sort()
  const files = new Map(names.map((n) => [gameIconFile(n), n]))
  const index = 'virtual:wolfpack-game-icons'
  function svg(name: string) {
    const Icon = collection[name as keyof typeof collection]
    return renderToStaticMarkup(
      createElement(Icon, { xmlns: 'http://www.w3.org/2000/svg', size: 48 }),
    )
  }
  return {
    name: 'wolfpack-game-icons',
    resolveId(id) {
      if (id === index) return '\0' + index
    },
    load(id) {
      if (id === '\0' + index) return 'export default ' + JSON.stringify(names)
    },
    generateBundle() {
      for (const name of names)
        this.emitFile({
          type: 'asset',
          fileName: 'game-icons/' + gameIconFile(name),
          source: svg(name),
        })
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const name = files.get((req.url ?? '').replace(/^\/game-icons\//, ''))
        if (!name || !Object.hasOwn(collection, name)) return next()
        res.setHeader('Content-Type', 'image/svg+xml')
        res.end(svg(name))
      })
    },
  }
}
