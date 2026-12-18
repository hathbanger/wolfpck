import { basename, extname } from 'node:path'
import type { AuditRepo, Inventory } from './team-evidence.ts'
import { scrub } from './toolkit/contracts.ts'
export type Suggestion = {
  id: string
  name: string
  title: string
  role: string
  specialties?: string
  ownership?: string
  firstTask: string
  evidence: string[]
}
export type TeamReport = {
  files: number
  sampled: number
  skipped: number
  limited: boolean
  description: string
  stack: string[]
  repos: AuditRepo[]
  team: Suggestion[]
}
export function projectOverview(input: Inventory): TeamReport {
  const { files, samples, repos } = input
  const stack: string[] = []
  const frameworks = [
    'React Native',
    'React',
    'Vue',
    'Svelte',
    'Angular',
    'Electron',
    'SwiftUI',
    'Flutter',
    'Next',
    'FastAPI',
    'Django',
    'Express',
    'Axum',
    'Prisma',
    'SQLite',
    'Postgres',
    'Pytest',
    'Playwright',
    'Vite',
    'Terraform',
    'Docker',
  ]
  const metadata = samples.filter((s) => s.kind === 'manifest')
  const stackText = metadata.map((s) => s.text).join('\n')
  for (const name of frameworks)
    if (
      new RegExp('\\b' + name.replace(' ', '[- ]') + '\\b', 'i').test(stackText)
    )
      stack.push(name)
  const languages: Record<string, string> = {
    ts: 'TypeScript',
    tsx: 'TypeScript',
    js: 'JavaScript',
    jsx: 'JavaScript',
    py: 'Python',
    rs: 'Rust',
    go: 'Go',
    swift: 'Swift',
    kt: 'Kotlin',
    rb: 'Ruby',
    java: 'Java',
    cs: 'C#',
    dart: 'Dart',
    cpp: 'C++',
    sql: 'SQL',
  }
  const counts = new Map<string, number>()
  for (const file of files) {
    const lang = languages[extname(file).slice(1).toLowerCase()]
    if (lang) counts.set(lang, (counts.get(lang) ?? 0) + 1)
  }
  stack.unshift(
    ...[...counts]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([k]) => k),
  )
  const readme =
    samples.find((s) => /^readme\./i.test(basename(s.path))) ??
    samples.find((s) => s.kind === 'doc')
  const description =
    readme?.text
      .split('\n')
      .map((l) => l.trim())
      .find(
        (l) => l.length >= 30 && !/^[#<|!`*>[{-]|https?:|\[redacted\]/i.test(l),
      )
      ?.slice(0, 220) ?? ''
  return {
    files: files.length,
    sampled: samples.length,
    skipped: input.skipped,
    limited: input.limited,
    description: scrub(description),
    stack: stack.slice(0, 12),
    repos,
    team: [],
  }
}
