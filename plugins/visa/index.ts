import { join } from 'node:path'
import { defineExtension, KitError, z } from 'wolfpack/extension'
import { runVisaCli } from './lib/cli.ts'
import { enrolledVisaAgent, requestVisaEnrollment, visaEnrollmentMigration, visaEnrollmentWorker, visaMemberHome } from './lib/enrollment.ts'
import { visaEnrollmentRequest } from './lib/intent.ts'

const text = z.string().trim().min(1).max(500)

export default defineExtension({
  migrations: [{ id: '001-enrollments', sql: visaEnrollmentMigration }],
  hooks: {
    ownerIntents: [{
      matches: visaEnrollmentRequest,
      adminOnly: true,
      unavailable: 'Open the agent’s personal chat to connect it to Visa.',
      start: ({ p }, { thread, key, text, surface }) => {
        const started = requestVisaEnrollment(p, thread, key, text)
        if (!started) throw Error(surface === 'chief' ? 'Open Chief’s personal chat to connect to Visa.' : 'Open the agent’s personal chat to connect it to Visa.')
        return started
      },
    }],
    worker: ({ packs }) => visaEnrollmentWorker(packs),
  },
  tools: {
    'visa.cli': {
      group: 'Connectors', label: 'Visa CLI', verb: 'read', timeoutMs: 45000, shared: true,
      description: 'Visa CLI version, readiness, merchant quotes, Taskmarket and purchase reads.',
      input: {
        action: z.enum(['version', 'status', 'discover', 'tasks', 'history']), query: text.optional(), target: z.url().max(1800).optional(),
        method: z.enum(['GET', 'POST']).optional(), marketplaces: z.literal(true).optional(), guide: z.string().regex(/^[a-z][a-z0-9_]{1,31}$/).optional(),
        taskId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/).optional(), operation: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/).optional(),
        cursor: z.string().regex(/^[a-zA-Z0-9._:+=-]{1,2048}$/).optional(), limit: z.number().int().min(1).max(12).optional(),
      },
      output: z.record(z.string(), z.unknown()),
      run: async (a, ctx) => {
        const { p, c, signal } = ctx
        if ((a.action === 'history' || a.action === 'status' && a.operation) && (!c.privateAccess || c.council || c.scheduled))
          throw new KitError('denied', 'Look up purchase history and operations in the owner’s personal chat.')
        const profile = enrolledVisaAgent(p, c.member)
        if (!profile && !['version', 'discover'].includes(a.action) && (a.action !== 'tasks' || a.taskId))
          throw new KitError('setup_required', 'Ask this agent to connect to Visa CLI from its personal chat.')
        const data = await runVisaCli(a, signal, profile ?? { home: join(visaMemberHome(p, c.member), 'discovery') })
        ctx.access()
        if ((data as { ok?: unknown }).ok === false) return { data, outcome: 'failed', summary: 'Visa CLI returned a refusal.' }
        return { data, summary: 'Visa CLI returned the requested check.' }
      },
    },
  },
})
