import { formats, formatLabels, groupFormatCatalog } from '../../runtime/group-room.ts'
import { wolfColors } from '../../ui/wolf-shape.ts'

export const pack = [
  { name: 'Ada', role: 'coordinator', color: 'coral' },
  { name: 'Rowan', role: 'engineer', color: 'jade' },
  { name: 'Iris', role: 'reviewer', color: 'blue' },
  { name: 'Moss', role: 'researcher', color: 'gold' },
]
export const coats = Object.fromEntries(pack.map(({ color }) => [color, wolfColors[color]]))

export const trails = [
  {
    id: 'fix', label: 'Ship a fix', steps: [
      ['you', 'The parser crashes on empty input. Fix it, get it reviewed and merge it.', 'Saved before anything else happens. Asking for the merge is the approval, so nobody has to ask you again.'],
      ['Ada', 'On it. I’m reproducing the crash first.', 'Ada’s role, memory and tools are loaded, then her turn starts.'],
      ['Ada', 'Reproduced. The tokenizer never checks for zero length.', 'The test ran in a macOS sandbox around the project folder.', 'computer.run'],
      ['Ada', 'Fixed, with a test that failed before and passes now.', 'The edit is applied to the project and a receipt is kept.', 'workspace.edit'],
      ['Ada', 'Iris, can you review this one?', 'Iris receives the task, the evidence and your approval. She can narrow it, never widen it.', 'team.consult'],
      ['Iris', 'Reviewed. One edge case added. Good to merge.', 'Iris works with her own role and her own permissions.', 'github.pull_request'],
      ['Ada', 'Merged. The crash is fixed and checks are green.', 'Required checks still had to pass. The whole trail stays inspectable.'],
    ],
  },
  {
    id: 'watch', label: 'Watch a PR', steps: [
      ['you', 'Babysit #42 until it’s merged.', 'This becomes a watch that outlives the chat, the app and a restart.'],
      ['Ada', 'Watching #42. I’ll speak up when something changes.', 'Checked about once a minute while the Mac is awake.', 'github.watch'],
      ['Ada', 'CI failed on a type error. I’m fixing it.', 'A failed check wakes the agent. Quiet checks don’t.', 'computer.run'],
      ['Ada', 'Fixed and pushed. Checks are running again.', 'Pushed to the pull request’s own branch.', 'workspace.push'],
      ['Ada', '#42 is merged.', 'The watch ends by itself.'],
    ],
  },
  {
    id: 'decide', label: 'Settle a question', steps: [
      ['you', 'SQLite or Postgres for the sync service? Bring evidence.', 'No teammate named, so Ada decides who is worth asking.'],
      ['Ada', 'Moss, what have we already learned about this?', 'Ada chooses by role and past work.', 'team.consult'],
      ['Moss', 'We measured write contention in March. SQLite held up at our volume.', 'Answers cite the project’s own documents.', 'knowledge.search'],
      ['Ada', 'How many people will write at the same time in a year?', 'Agents stop only for what you alone can answer.', 'team.ask_owner'],
      ['you', 'Under fifty.', 'Your answer resumes the same task.'],
      ['Ada', 'SQLite. I’ve written up why, and what would change my mind.', 'Published privately. You choose who else can open it.', 'pages.publish'],
    ],
  },
]

const [lead, second, third, fourth] = pack.map(member => member.name)
const everyone = [lead, second, third, fourth]
const turns = {
  open: [[lead, 'Answers you']],
  roundtable: [...everyone.map(name => [name, 'One new point, or “Pass.”']), [lead, 'Agreed, disputed, next step']],
  work: [[lead, 'Splits the job and names an owner for each piece']],
  review: [...[second, third, fourth].map(name => [name, 'Blocking, Should or Nit']), [lead, 'Ship, ship with changes, or don’t']],
  debate: [[second, 'Argues for'], [third, 'Argues against'], [second, 'Rebuts'], [third, 'Rebuts'], [lead, 'Recommends']],
  brainstorm: [...everyone.map(name => [name, 'Up to 3 new ideas']), [lead, 'Ranks the top 3']],
  standup: [...everyone.map(name => [name, 'Done / Next / Blocked']), [lead, 'Blockers, and who needs what']],
  office_hours: [[third, 'The best-suited member answers']],
  build: [[lead, 'Turns the plan into owned tasks'], [second, 'Builds and tests'], [third, 'Builds and tests'], [fourth, 'Builds and tests'], [lead, 'Checks every criterion. Up to 3 cycles']],
}
const best = {
  open: 'Everyday questions', roundtable: 'Hearing from everyone once', work: 'Splitting up a job',
  review: 'Checking a doc or a PR', debate: 'Choosing between two options', brainstorm: 'Finding ideas',
  standup: 'Catching up', office_hours: 'Finding the right expert', build: 'Turning a plan into a product',
}
export const formatPlayer = formats.map(id => {
  if (!turns[id] || !best[id]) throw new Error(`Add the ${id} group format to site/docs/demos.mjs`)
  return { id, label: formatLabels[id], best: best[id], turns: turns[id], hint: groupFormatCatalog.find(entry => entry.id === id).hint }
})

export const exits = [
  { code: 0, label: 'Done', meaning: 'The result is printed.', next: 'Read it. If the work changed something, check the change itself.' },
  { code: 3, label: 'Needs you', meaning: 'The agent has a question.', next: 'Run `wolfpack answer`. Pass the question on if only the owner can answer it.' },
  { code: 5, label: 'Failed', meaning: 'The reply or the work failed, was cancelled or was stopped.', next: 'Run `wolfpack trace <task id>` before you try again.' },
  { code: 6, label: 'Undelivered', meaning: 'The work finished, but its delivery is blocked or unverified.', next: 'Check the destination, such as the PR, before repeating anything.' },
  { code: 124, label: 'Still going', meaning: 'Your timeout ran out. The default is 900 seconds.', next: 'Nothing was cancelled. Run `wolfpack tasks --watch`. Don’t send it again.' },
]

export const map = [
  { id: 'clients', label: 'Clients', side: 'left', items: 'Mac app, iPhone, browser, Slack, Telegram, `wolfpack`, HTTP API', text: 'They show state and send commands. None of them holds your data, so you can close any of them mid-task.', link: ['/devices', 'Connect one'] },
  { id: 'server', label: 'wolfpackd', side: 'core', items: 'The server', text: 'Runs every agent, schedule and watch. It’s the only process allowed to write, so two clients can’t corrupt a Pack.', link: ['/server', 'Run it'] },
  { id: 'packs', label: 'Packs', side: 'core', items: 'One SQLite database each', text: 'Members, chats, tasks, memory and receipts. Every Pack keeps its own.', link: ['/packs', 'Shape a Pack'] },
  { id: 'secrets', label: 'Secrets', side: 'core', items: 'Encrypted, key in Keychain', text: 'The server makes provider calls itself. An agent gets the answer, not the key.', link: ['/permissions', 'How access works'] },
  { id: 'models', label: 'Models', side: 'right', items: 'Codex, Claude Code, Gemini, OpenAI, Anthropic, OpenRouter, Vercel, Ollama', text: 'Chosen per agent. Swap one without losing its memory or history.', link: ['/models', 'Choose a model'] },
  { id: 'tools', label: 'Tools', side: 'right', items: 'Sandboxed commands, browser, git, GitHub, your project', text: 'Every call is checked against the agent’s grants and leaves a receipt.', link: ['/reference/tools', 'See every tool'] },
  { id: 'extensions', label: 'Extensions', side: 'right', items: 'Plugins you install', text: 'New tools, schedules and connections, loaded into the server. Turned on per Pack.', link: ['/extensions', 'Write one'] },
]

export const roles = [
  { id: 'viewer', text: 'Look at chats, tasks and state' },
  { id: 'member', text: 'Send messages, answer questions, steer and cancel work' },
  { id: 'operator', text: 'Set up Packs, tools and automation. The default for a new device' },
  { id: 'admin', text: 'Pair and revoke devices, change access, read the audit log' },
]
