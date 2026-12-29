import { configureIssueBuildWorkflow, startIssueBatch } from '../issue-batches.ts'
import { runTriage } from '../routines.ts'
import { slackChannelTask } from '../slack-channel.ts'
import { runSlackChannelTask } from '../slack-channel-run.ts'
import type { Pack } from '../store.ts'
import type { JobPath } from './job-path.ts'

// Jobs the host takes over before an ordinary turn starts: a Slack channel request, a batch of issues and a triage routine.
export function hostStartPath(p: Pack, t: Record<string, any>): Pick<JobPath, 'channel' | 'batch' | 'routine'> {
  return {
    channel: async ({ binding, agent, broker, signal, deadline }) => {
      const request = slackChannelTask(p, t.root)
      if (!request) return false
      await runSlackChannelTask(p, t, binding, request, agent, broker, signal, deadline)
      return true
    },
    batch: async (signal) => !!(configureIssueBuildWorkflow(p, t) || (await startIssueBatch(p, t, signal))),
    routine: async (signal) => {
      if (!p.rows('select 1 from routine_runs where task=?', t.id).length) return false
      await runTriage(p, t, signal)
      return true
    },
  }
}
