export const automaticResume = 'Wolfpack will continue it shortly.'
export const groupToolLimit = 'Toolkit allowance exhausted. Retrying this group task keeps the same allowance.'
const ownerInstructions = ['Continue it with a fresh allowance.', 'Continue this task to use a fresh allowance.']

// Old receipts can contain both the manual and automatic next step.
export function allowanceText(message: string, current = true) {
  if (current && !message.includes(automaticResume)) return message
  for (const instruction of ownerInstructions) message = message.replace(instruction, '')
  if (!current) message = message.replace(automaticResume, '').replace('It now waits for you.', '')
  return message.replace(/ {2,}/g, ' ').trim()
}
