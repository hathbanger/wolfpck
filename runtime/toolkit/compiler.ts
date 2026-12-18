import ts from 'typescript-compiler'
import { parentPort, workerData } from 'node:worker_threads'
import { posix } from 'node:path'

// No filesystem, compiler plugins, project scripts or tsconfig loaders in the host passed to TS.
const files = new Map<string, string>(
  workerData.files.map((f: { path: string; body: string }) => [
    '/src/' + f.path,
    f.body,
  ]),
)
const options: ts.CompilerOptions = {
  allowJs: true,
  checkJs: true,
  noLib: true,
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.Preserve,
}
const host: ts.LanguageServiceHost = {
  getScriptFileNames: () => [...files.keys()],
  getScriptVersion: () => '1',
  getCompilationSettings: () => options,
  getScriptSnapshot: (f) =>
    files.has(f) ? ts.ScriptSnapshot.fromString(files.get(f)!) : undefined,
  getCurrentDirectory: () => '/src',
  getDefaultLibFileName: () => '/lib.d.ts',
  readFile: (f) => files.get(f),
  fileExists: (f) => files.has(f),
  readDirectory: () => [],
  directoryExists: (d) => [...files.keys()].some((f) => f.startsWith(d + '/')),
  useCaseSensitiveFileNames: () => true,
}
const lang = ts.createLanguageService(host)
parentPort!.on('message', (a) => {
  try {
    const file = '/src/' + a.path
    const program = lang.getProgram()!,
      source = program.getSourceFile(file)
    if (!source) throw Error('File is outside the TypeScript workspace.')
    const pos = source.getPositionOfLineAndCharacter(a.line - 1, a.column - 1)
    function loc(f: string, start: number) {
      const src = program.getSourceFile(f)
      if (!src || !files.has(f)) return null
      const point = src.getLineAndCharacterOfPosition(start)
      return {
        path: posix.relative('/src', f),
        line: point.line + 1,
        column: point.character + 1,
      }
    }
    let results: unknown[] = []
    switch (a.operation) {
      case 'type': {
        const info = lang.getQuickInfoAtPosition(file, pos)
        if (info)
          results = [
            {
              ...loc(file, pos),
              type: ts.displayPartsToString(info.displayParts),
            },
          ]
        break
      }
      case 'dependencies': {
        const info = ts.preProcessFile(source.text, true, true)
        results = info.importedFiles.map((f) => {
          const resolved = ts.resolveModuleName(
            f.fileName,
            file,
            options,
            host,
          ).resolvedModule
          return {
            specifier: f.fileName,
            site: loc(file, f.pos),
            target: resolved ? loc(resolved.resolvedFileName, 0) : null,
          }
        })
        break
      }
      case 'callers':
        results = lang
          .provideCallHierarchyIncomingCalls(file, pos)
          .map((c) => ({
            name: c.from.name,
            location: loc(c.from.file, c.from.selectionSpan.start),
            calls: c.fromSpans
              .slice(0, 8)
              .map((s) => loc(c.from.file, s.start)),
          }))
        break
      default: {
        const list =
          a.operation === 'references'
            ? lang.getReferencesAtPosition(file, pos)
            : a.operation === 'definition'
              ? lang.getDefinitionAtPosition(file, pos)
              : lang.getImplementationAtPosition(file, pos)
        results = (list ?? [])
          .map((v) => loc(v.fileName, v.textSpan.start))
          .filter(Boolean)
      }
    }
    parentPort!.postMessage({
      results: results.slice(0, 60),
      truncated: results.length > 60,
      coverage:
        'Compiler analysis of approved JS/TS files. External libraries and project-specific path aliases may be unresolved.',
    })
  } catch {
    parentPort!.postMessage({ failed: true })
  }
})
