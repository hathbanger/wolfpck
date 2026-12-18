import { z } from 'zod'
import { isAbsolute } from 'node:path'
import type { Pack } from '../../store.ts'

export const codingTools = {
  'coding.serena': {
    name: 'Serena',
    version: '2.1.0',
    setup:
      'uv tool install --python 3.12 serena-agent==2.1.0 and npm install --prefix ~/.local/share/wolfpack/coding-tools --save-exact typescript@5.9.3 typescript-language-server@5.1.3',
    scope: 'TypeScript and TSX symbols in an isolated copy of indexed source.',
  },
  'coding.context7': {
    name: 'Context7',
    version: 'remote',
    setup:
      'Allow mcp.context7.com. Anonymous access or an approved Context7 Vault credential.',
    scope:
      'Sends a public library name, version and short API question to Context7.',
  },
  'browser.verify': {
    name: 'Playwright',
    version: '1.65.1',
    setup:
      'Install Chromium with the project’s playwright install chromium command, then set the preview origin in Toolkit.',
    scope: 'Ephemeral Chromium context on the approved local preview origin.',
  },
  'coding.ast_grep': {
    name: 'ast-grep',
    version: '0.51.3',
    setup:
      'npm install --prefix ~/.local/share/wolfpack/coding-tools --save-exact @ast-grep/cli@0.51.3',
    scope:
      'Structural search and reviewed single-file rewrites in indexed source.',
  },
  'coding.semgrep': {
    name: 'Semgrep',
    version: '1.187.0',
    setup: 'uv tool install --python 3.12 semgrep==1.187.0',
    scope:
      'Local OSS scan with bundled rules. Telemetry, remote rules and uploads are disabled.',
  },
} as const
export type CodingId = keyof typeof codingTools
export const isCoding = (id: string): id is CodingId =>
  Object.hasOwn(codingTools, id)
export const options = z.strictObject({
  executable: z
    .string()
    .trim()
    .max(1024)
    .refine((s) => !s || (isAbsolute(s) && !s.includes('\0'))),
  excluded: z
    .array(
      z
        .string()
        .regex(/^!?[\w.@ /-]{1,180}$/)
        .refine(
          (s) =>
            !s
              .replace(/^!/, '')
              .split('/')
              .some((v) => ['', '..', '.'].includes(v)),
        ),
    )
    .max(40),
  timeout: z.number().int().min(3).max(120),
  concurrency: z.number().int().min(1).max(4),
  credential: z.union([z.literal(''), z.uuid()]),
})
export type Options = z.infer<typeof options>
export const defaults: Options = {
  executable: '',
  excluded: ['generated', '__generated__'],
  timeout: 60,
  concurrency: 2,
  credential: '',
}
export function config(p: Pack, id: CodingId): Options {
  const row = p.rows('select options from kit_coding where tool=?', id)[0]
  return row ? options.parse(JSON.parse(row.options)) : { ...defaults }
}
export function codingSettings(p: Pack) {
  const disabled = new Set(
    p.rows('select tool from kit_disabled').map((r) => r.tool),
  )
  return {
    tools: Object.entries(codingTools).map(([id, meta]) => ({
      ...meta,
      id,
      ...p.rows(
        'select state,detail,detected,location,used,checked from kit_coding where tool=?',
        id,
      )[0],
      enabled: !disabled.has(id),
      options: config(p, id as CodingId),
    })),
    credentials: p.rows(
      "select ref,member from grants where scope='toolkit.context7' and enabled=1",
    ),
  }
}
export const codingMigration = `
CREATE TABLE IF NOT EXISTS kit_coding(tool TEXT PRIMARY KEY,options TEXT NOT NULL,state TEXT,detail TEXT,detected TEXT,location TEXT,used INTEGER,checked INTEGER);
CREATE TABLE IF NOT EXISTS kit_coding_edits(id TEXT PRIMARY KEY REFERENCES kit_activity,source TEXT NOT NULL,path TEXT NOT NULL,base TEXT NOT NULL,target TEXT NOT NULL,body TEXT NOT NULL,patch TEXT NOT NULL,fingerprint TEXT NOT NULL,state TEXT NOT NULL,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS kit_coding_cache(key TEXT PRIMARY KEY,request TEXT NOT NULL,result TEXT NOT NULL,expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS kit_coding_request ON kit_coding_cache(request,expires);
CREATE TABLE IF NOT EXISTS kit_browser_targets(member TEXT,session TEXT,root TEXT,token TEXT,destination TEXT,PRIMARY KEY(member,session,root,token,destination),FOREIGN KEY(member,session,root,token) REFERENCES kit_receipts(member,session,root,token) ON DELETE CASCADE);
INSERT OR IGNORE INTO kit_disabled VALUES('coding.serena'),('coding.context7'),('coding.semgrep'),('coding.ast_grep');
PRAGMA user_version=44;`
