import ts from 'typescript-compiler'

export function fileImports(path: string, body: string) {
  if (/\.[cm]?[jt]sx?$/i.test(path) && !/\.min\./.test(path))
    return {
      origin: 'source',
      targets: ts
        .preProcessFile(body, true, true)
        .importedFiles.map((r) => r.fileName),
    }
  const syntax = /\.py$/i.test(path)
    ? /^\s*(?:from|import)\s+([\w.]+)/gm
    : /\.rs$/i.test(path)
      ? /^\s*(?:pub\s+)?(?:use|mod)\s+([\w:]+)/gm
      : /\.go$/i.test(path)
        ? /(?:^\s*import\s+|^\s+)(?:[\w.]+\s+)?"([\w./-]+)"/gm
        : /\.(?:swift|kt|java)$/i.test(path)
          ? /^\s*import\s+([\w.]+)/gm
          : null
  return {
    origin: 'inferred import',
    targets: syntax ? Array.from(body.matchAll(syntax), (m) => m[1]) : [],
  }
}
