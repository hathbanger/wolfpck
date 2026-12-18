export type Build = { version: string; commit: string | null; dirty: boolean; sourceFingerprint?: string; built?: number; started?: number }

declare const __WOLFPACK_UI__: Build

export const uiBuild: Build = typeof __WOLFPACK_UI__ !== 'undefined' ? __WOLFPACK_UI__ : { version: 'dev', commit: null, dirty: false }

export const buildLabel = (b: Build) => b.commit ? `${b.version} · ${b.commit}${b.dirty ? '+' : ''}` : b.version

export const sameBuild = (a: Build, b: Build) => a.sourceFingerprint && b.sourceFingerprint
  ? a.sourceFingerprint === b.sourceFingerprint
  : !a.commit || !b.commit || (a.commit === b.commit && a.dirty === b.dirty)
