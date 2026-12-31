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

// Fixed categories keep review labels useful across Packs without collecting another copy of a conversation.
export const feedbackFocuses = ['accuracy', 'verification', 'context', 'clarity', 'initiative', 'efficiency'] as const
export type FeedbackFocus = (typeof feedbackFocuses)[number]
export const focusLabels: Record<FeedbackFocus, string> = {
  accuracy: 'Answer accuracy',
  verification: 'Checking the result',
  context: 'Using prior context',
  clarity: 'Clarity and detail',
  initiative: 'When to ask',
  efficiency: 'Time and cost',
}
