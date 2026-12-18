import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { KitError, type Row } from '../contracts.ts'
import {
  digest,
  materialize,
  run,
  safeDiagnostic,
  scratch,
  type Snapshot,
} from './local.ts'

export const rules = fileURLToPath(new URL('./typescript.yml', import.meta.url))
export const languages: Record<string, string[]> = {
  typescript: ['.ts', '.mts', '.cts'],
  tsx: ['.tsx'],
  jsx: ['.jsx'],
  javascript: ['.js', '.mjs', '.cjs'],
  rust: ['.rs'],
  python: ['.py'],
  go: ['.go'],
}
export async function astGrep(
  exe: string,
  s: Snapshot,
  a: Row,
  signal: AbortSignal,
) {
  const dir = await scratch()
  try {
    await materialize(join(dir, 'src'), s.files)
    await fs.writeFile(join(dir, 'sgconfig.yml'), 'ruleDirs: []\n')
    if (a.rewrite !== undefined && (!a.path || !s.files.has(a.path)))
      throw new KitError(
        'failed',
        'Choose one indexed file to preview its rewrite.',
      )
    if (!s.files.size) return { matches: [], total: 0, truncated: false }
    const configHash = digest('ruleDirs: []\n'),
      patternHash = digest(
        JSON.stringify([a.language, a.pattern, a.rewrite ?? null]),
      )
    const r = await run(
      exe,
      [
        'run',
        '--custom-languages',
        'ignore',
        '--config',
        'sgconfig.yml',
        '--lang',
        a.language,
        '--pattern',
        a.pattern,
        '--json=compact',
        ...(a.rewrite === undefined ? [] : ['--rewrite', a.rewrite]),
        '--',
        'src',
      ],
      dir,
      signal,
    )
    if (r.code > 1 || (r.code === 1 && r.stderr.trim()))
      throw new KitError(
        'failed',
        'ast-grep rejected the pattern or configuration. ' +
          safeDiagnostic(r.stderr, dir).slice(0, 240),
      )
    const rows: Row[] = JSON.parse(r.stdout.trim() || '[]')
    const matches = rows.slice(0, 60).map((r) => ({
      path: r.file.replace(/^src\//, ''),
      range: r.range,
      text: String(r.text).slice(0, 700),
      captures: Object.fromEntries(
        Object.entries(r.metaVariables?.single ?? {}).map(([k, v]) => [
          k,
          String((v as Row).text).slice(0, 300),
        ]),
      ),
      multiCaptures: Object.fromEntries(
        Object.entries(r.metaVariables?.multi ?? {}).map(([k, v]) => [
          k,
          (v as Row[]).slice(0, 12).map((n) => String(n.text).slice(0, 200)),
        ]),
      ),
    }))
    let after: string | undefined
    if (a.rewrite !== undefined && rows.length) {
      const bytes = Buffer.from(s.files.get(a.path)!),
        parts: Buffer[] = []
      let cursor = 0
      for (const r of rows.sort(
        (x, y) => x.replacementOffsets.start - y.replacementOffsets.start,
      )) {
        const { start, end } = r.replacementOffsets
        if (
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) ||
          start < cursor ||
          end < start ||
          end > bytes.length ||
          r.file !== 'src/' + a.path ||
          typeof r.replacement !== 'string'
        )
          throw new KitError(
            'conflict',
            'Overlapping or invalid replacements. Narrow the pattern.',
          )
        parts.push(bytes.subarray(cursor, start), Buffer.from(r.replacement))
        cursor = end
      }
      after = Buffer.concat([...parts, bytes.subarray(cursor)]).toString()
    }
    return {
      configHash,
      patternHash,
      pattern: a.pattern,
      total: rows.length,
      matches,
      truncated: rows.length > matches.length,
      after,
      exitCode: r.code,
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}
export async function semgrep(exe: string, s: Snapshot, signal: AbortSignal) {
  const dir = await scratch()
  try {
    await fs.mkdir(join(dir, 'src'))
    await materialize(join(dir, 'src'), s.files)
    await fs.writeFile(
      join(dir, '.semgrepignore'),
      '# File selection already enforced by the Pack snapshot.\n',
    )
    const ruleHash = digest(await fs.readFile(rules))
    const args = [
      'scan',
      '--oss-only',
      '--config',
      rules,
      '--json',
      '--metrics=off',
      '--disable-version-check',
      '--no-git-ignore',
      '--jobs=1',
      '--timeout=8',
      '--max-target-bytes=262144',
      '--no-rewrite-rule-ids',
      ...(s.files.size ? [...s.files.keys()].map((p) => 'src/' + p) : ['src']),
    ]
    const r = await run(exe, args, dir, signal, true)
    let json: Row
    try {
      json = JSON.parse(r.stdout)
    } catch {
      throw new KitError(
        'failed',
        'Semgrep did not return a scan report. ' +
          safeDiagnostic(r.stderr, dir).slice(0, 200),
      )
    }
    if (
      r.code !== 0 ||
      !Array.isArray(json.results) ||
      !Array.isArray(json.paths?.scanned)
    )
      throw new KitError(
        'failed',
        'Semgrep could not complete the local scan. Check the pinned rules and executable.',
      )
    const pathOf = (v: string) => v.replace(/^\.\/|^src\//g, '')
    const scanned = new Set<string>(json.paths.scanned.map(pathOf))
    const missed = [...s.files.keys()].filter((x) => !scanned.has(x))
    const findings = json.results.slice(0, 80).map((f: Row) => {
      const path = pathOf(f.path)
      const snippet = (s.files.get(path) ?? '')
        .split('\n')
        .slice(f.start.line - 1, f.end.line)
        .join('\n')
        .slice(0, 450)
      return {
        rule: f.check_id,
        severity: f.extra.severity,
        message: f.extra.message,
        path,
        start: f.start,
        end: f.end,
        snippet,
        fix: f.extra.fix ?? null,
      }
    })
    return {
      ruleHash,
      exitCode: r.code,
      engine: 'OSS local',
      findings,
      total: json.results.length,
      truncated: json.results.length > 80,
      scanned: scanned.size,
      missed: missed.slice(0, 40),
      errors: (json.errors ?? []).slice(0, 20).map((e: Row) => ({
        type: e.type,
        level: e.level,
        path: pathOf(String(e.path ?? '')),
      })),
      partial: !!(
        missed.length ||
        json.errors?.length ||
        s.coverage.skipped ||
        s.coverage.indexState !== 'ready'
      ),
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}
