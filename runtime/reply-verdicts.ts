// Shared by the owner controls, the Pack and the local evaluator.
export const replyVerdicts = ['nailed', 'missed', 'expensive', 'unnecessary', 'shouldAsk', 'forgot'] as const
export type ReplyVerdict = (typeof replyVerdicts)[number]
export const verdictLabels: Record<ReplyVerdict, string> = {
  nailed: 'Nailed it',
  missed: 'Missed it',
  expensive: 'Too expensive',
  unnecessary: 'Unnecessary question',
  shouldAsk: 'Should have asked',
  forgot: 'Already told you',
}
