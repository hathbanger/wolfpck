import { defineExtension, z } from 'wolfpack/extension'

export default defineExtension({
  hooks: {
    releaseTarget: ({ settings }) => ({
      repository: String(settings.repository), health: settings.origin + '/healthz', smoke: settings.origin + '/smoke',
      evidenceTool: 'release.evidence', label: 'Widgets',
    }),
  },
  tools: {
    'release.evidence': {
      group: 'Project', label: 'Release evidence', verb: 'read', context: true,
      description: 'Read the release fixture evidence.',
      input: {}, output: z.object({ ok: z.boolean() }),
      allowed: c => c.actor === 'owner' ? c.ownerReleaseEvidence === true : false,
      run: async () => ({ data: { ok: true }, summary: 'Release evidence is available.' }),
    },
  },
})
