import { existsSync, readdirSync } from 'node:fs'

// The tests of our own CI scripts live beside them. A public checkout doesn't have that folder.
const folder = new URL('../private/fly-ci/', import.meta.url)
if (existsSync(folder))
  for (const name of readdirSync(folder)) if (name.endsWith('.test.mjs')) await import(new URL(name, folder).href)
