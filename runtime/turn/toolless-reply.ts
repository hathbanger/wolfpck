import type { Pack } from '../store.ts'
import {
  finishMemoryReview,
  memoryReviewForTask,
  memoryReviewInstructions,
  memoryReviewPrompt,
} from '../workshop/memory-reviews.ts'
import { saveScoutExample, scoutExampleForTask } from '../workshop/skill-scout.ts'
import type { JobPath } from './job-path.ts'

type Task = Record<string, any>

// Workshop work that is one model reply without tools: Sage's memory reviews and Dexter's skill examples.
// Neither reports an error in the chat when it stops.
export function toollessReplyPath(p: Pack, t: Task): Partial<JobPath> | undefined {
  const stopped: JobPath['stopped'] = ({ aborted }) => {
    p.finish(t, aborted ? 'interrupted' : 'blocked')
    return true
  }
  const review = memoryReviewForTask(p, t.id)
  if (review)
    return {
      changesModel: false,
      stopped,
      reply: {
        folder: 'memory-review',
        instructions: memoryReviewInstructions,
        prompt: () => memoryReviewPrompt(p, review),
        skip: () => finishMemoryReview(p, t, review, '[]'),
        save: (text) => finishMemoryReview(p, t, review, text),
      },
    }
  const example = scoutExampleForTask(p, t.id)
  if (example)
    return {
      stopped,
      reply: {
        folder: 'skill-scout',
        instructions:
          'Demonstrate a draft skill on fictional input. Use only the supplied facts. This is a practice run. You have no tools and cannot perform any real action.',
        prompt: () => example.prompt,
        skip: () => p.finish(t, 'blocked'),
        save: (text) => saveScoutExample(p, t, text),
      },
    }
}
