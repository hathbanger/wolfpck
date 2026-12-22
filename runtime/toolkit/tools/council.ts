import { z } from 'zod'
import { defineTool, tool, assessmentInput, str, num } from './fields.ts'

export const councilTools = {
  'council.convene': defineTool(
    tool(
      'Council',
      'Wolfpack',
      'publish',
      'Start a council review from direct owner chat, including Slack. Pass the council name the owner used and the proposal: the PR or issue link and any brief, in the owner’s words. Returns a public read-only watch link to share right away. When the chair files the report, Wolfpack posts the report page and watch link here by itself, so do not poll or promise to come back. To draft a concise GitHub comment from the report, pass issueComment as the exact issue URL in this Pack. The owner can review and post it from Council settings.',
      {
        council: z.string().trim().min(1).max(140),
        proposal: z.string().trim().min(1).max(16000),
        title: z.string().trim().max(80).optional(),
        issueComment: z.string().trim().max(300).optional(),
      },
    ),
    z.object({ council: str, session: str, watch: str, phase: str, next: str }),
  ),
  'council.records': defineTool(
    tool(
      'Council',
      'Wolfpack',
      'read',
      'Find councils and read a hearing docket in direct owner chat. Pass pack only to look in a Pack the owner named (Workshop Engineer, subscribed Packs). Omit council and hearing to list councils. Pass a council name or ID for its latest hearing, or a hearing ID for that hearing. Pass item to read its full guest answer, prompt and ruling.',
      {
        pack: z.string().trim().min(1).max(140).optional(),
        council: z.string().trim().min(1).max(140).optional(),
        hearing: z.uuid().optional(),
        item: z.number().int().positive().optional(),
      },
    ),
    z.object({
      pack: str,
      councils: z.array(z.object({ id: str, name: str, sessions: num, latestHearing: str.nullable() })).optional(),
      council: str.optional(),
      hearing: z.object({ id: str, name: str, state: str, opened: num, closed: num.nullable() }).nullable().optional(),
      items: z
        .array(
          z.object({
            n: num,
            kind: str,
            owner: str.nullable(),
            title: str,
            answered: z.boolean(),
            detail: str.optional(),
            answer: str.nullable().optional(),
            ruling: str.nullable(),
            reason: str.nullable(),
          }),
        )
        .optional(),
    }),
  ),
  'council.read_source': defineTool(
    tool(
      'Council',
      'Homebase',
      'read',
      'Read a relative homebase file at a cited commit SHA, or HEAD when no revision is cited. Set base to another SHA for the file diff. Cite the resolved revision, path and lines.',
      {
        path: z.string().min(1).max(360),
        revision: z.string().max(64).optional(),
        base: z.string().max(64).optional(),
        from: z.number().int().positive().optional(),
        lines: z.number().int().min(1).max(120).optional(),
      },
    ),
    z.object({
      path: str,
      revision: str,
      base: str.optional(),
      from: num,
      to: num,
      total: num,
      text: str,
      next: num.optional(),
    }),
  ),
  'council.read_artifact': defineTool(
    tool(
      'Council',
      'Wolfpack',
      'read',
      'Read a line range of a document attached to this Council. Start from the outline in your instructions and follow next to continue. Returns at most 400 lines per call.',
      {
        artifact: z.uuid(),
        from: z.number().int().min(1).optional(),
        lines: z.number().int().min(1).max(400).optional(),
      },
    ),
    z.object({ artifact: str, name: str, from: num, to: num, total: num, text: str, next: num.optional() }),
  ),
  'council.assess': defineTool(
    tool(
      'Council',
      'Wolfpack',
      'record',
      'File your independent assessment of the proposal from your lens. Label each finding confirmed, assumption or estimate and cite the document and lines for confirmed ones. This ends your turn.',
      assessmentInput,
    ),
    z.object({ session: str, stance: str }),
  ),
  'council.ask': defineTool(
    tool(
      'Council',
      'Wolfpack',
      'record',
      'Put one direct question to a named Council member during the discussion. Name them by name or lens. They answer in the chat straight away, and your turn continues.',
      { member: z.string().min(1).max(60), question: z.string().min(8).max(600) },
    ),
    z.object({ question: str, to: str }),
  ),
  'council.position': defineTool(
    tool(
      'Council',
      'Wolfpack',
      'record',
      'Record your position on one numbered finding from another member’s assessment: agree, dispute or need_evidence, with your reason. The chair’s report shows these.',
      {
        member: z.string().min(1).max(60),
        finding: z.number().int().min(1).max(40),
        position: z.enum(['agree', 'dispute', 'need_evidence']),
        reason: z.string().min(8).max(400),
      },
    ),
    z.object({ target: str, finding: num, position: str }),
  ),
  'council.temperature': defineTool(
    tool(
      'Council',
      'Wolfpack',
      'record',
      'Set your live gauge of how warm you are to the proposal: 0 is cold (do not pursue), 50 undecided, 100 hot (pursue as written). Update it whenever your read moves. Your turn continues.',
      { value: z.number().min(0).max(100), note: z.string().max(600).optional() },
    ),
    z.object({ value: num }),
  ),
  'council.post': defineTool(
    tool(
      'Council',
      'Wolfpack',
      'record',
      'Publish your closing take on the proposal as one post of 280 characters or fewer, in your own voice. Calling it again replaces your post. Your turn continues.',
      { text: z.string().min(10).max(280) },
    ),
    z.object({ posted: num }),
  ),
  'council.rule': defineTool(
    tool(
      'Council',
      'Wolfpack',
      'record',
      'Rule on an outside session’s answer to a docket item you own: settled (its evidence closes the point), unproven (plausible but not shown) or unanswered (it does not address the point), with your reason. Your turn continues.',
      {
        item: z.number().int().positive(),
        ruling: z.enum(['settled', 'unproven', 'unanswered']),
        reason: z.string().min(8).max(1200),
      },
    ),
    z.object({ ruling: str, item: num }),
  ),
  'council.report': defineTool(
    tool(
      'Council',
      'Wolfpack',
      'record',
      'File the Council’s one-page report as Markdown, 600 words or fewer. The host adds the title, the draft status and the list of assessors. Also pass headline (one plain sentence on whether this is ready and why) and blockers (what stands between the proposal and a yes). This ends your turn.',
      {
        markdown: z.string().min(200).max(8000),
        headline: z.string().max(600).optional(),
        blockers: z
          .array(
            z.object({
              title: z.string().max(400),
              why: z.string().max(1200).optional(),
              unblock: z.string().max(1200).optional(),
              owner: z.string().max(120).optional(),
            }),
          )
          .max(8)
          .optional(),
      },
    ),
    z.object({ report: str }),
  ),
}
