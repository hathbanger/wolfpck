import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const sourceFolder = /['"`](?:\.\.?\/)*(?:runtime|server|ui|ios|desktop|native|macos|console|scripts)\//
const declaration = /\b(?:const|let)\s+(\w+)\s*=\s*([^\n]+)/g
const assertion = /\bassert\.(?:match|doesNotMatch)\s*\(\s*(\w+)\b|\bassert\.(?:ok|equal)\s*\(\s*!?(\w+)\.(?:includes|indexOf|startsWith|endsWith)\s*\(/g

export function sourceTextAssertions(text: string): number {
  if (!/\breadFile(?:Sync)?\b/.test(text)) return 0
  const declarations = [...text.matchAll(declaration)]
  const held = new Set<string>()
  for (const [, name, value] of declarations) if (sourceFolder.test(value)) held.add(name)
  for (let grew = true; grew; ) {
    grew = false
    for (const [, name, value] of declarations) {
      if (held.has(name)) continue
      if ((value.match(/[A-Za-z_$][\w$]*/g) ?? []).some((word) => held.has(word))) {
        held.add(name)
        grew = true
      }
    }
  }
  let count = 0
  for (const match of text.matchAll(assertion)) if (held.has(match[1] ?? match[2])) count++
  return count
}

export function sourceGuards(repo: string): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const name of readdirSync(join(repo, 'tests')).filter((file) => file.endsWith('.test.ts') && file !== 'source-guards.test.ts').sort()) {
    const count = sourceTextAssertions(readFileSync(join(repo, 'tests', name), 'utf8'))
    if (count) counts[name] = count
  }
  return counts
}
